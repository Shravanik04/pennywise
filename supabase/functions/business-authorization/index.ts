import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const appOrigin = Deno.env.get('APP_ORIGIN')
const corsHeaders = {
  'Access-Control-Allow-Origin': appOrigin ?? 'null',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

const hex = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
const randomHex = (size: number) => {
  const bytes = new Uint8Array(size)
  crypto.getRandomValues(bytes)
  return hex(bytes)
}

async function hmac(value: string, secret: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value))))
}

function constantTimeEqual(left: string, right: string) {
  if (left.length !== right.length) return false
  let mismatch = 0
  for (let index = 0; index < left.length; index += 1) mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index)
  return mismatch === 0
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)
  if (!appOrigin) return json({ error: 'authorization_delivery_unavailable' }, 503)
  if (request.headers.get('Origin') !== appOrigin) return json({ error: 'origin_not_allowed' }, 403)

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  const hashSecret = Deno.env.get('OTP_HASH_SECRET')
  const resendKey = Deno.env.get('RESEND_API_KEY')
  const fromEmail = Deno.env.get('OTP_FROM_EMAIL')
  if (!supabaseUrl || !anonKey || !serviceKey || !hashSecret || !resendKey || !fromEmail) {
    return json({ error: 'authorization_delivery_unavailable' }, 503)
  }

  const authorization = request.headers.get('Authorization')
  if (!authorization?.startsWith('Bearer ')) return json({ error: 'authentication_required' }, 401)
  const authClient = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authorization } } })
  const { data: { user }, error: authError } = await authClient.auth.getUser()
  if (authError || !user) return json({ error: 'authentication_required' }, 401)

  let input: { action?: string; requestId?: string; decision?: string; otp?: string; qrReference?: string }
  try {
    input = await request.json()
  } catch {
    return json({ error: 'invalid_request' }, 400)
  }
  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
  if (input.action === 'lookup-qr') {
    if (!input.qrReference || !/^[a-f0-9]{64}$/i.test(input.qrReference)) return json({ error: 'invalid_qr_reference' }, 400)
    const { data: activeAuthorizations, error: authorizationError } = await admin.from('request_authorizations')
      .select('request_id,qr_reference_hash,qr_expires_at')
      .eq('owner_id', user.id)
      .is('used_at', null)
      .gt('qr_expires_at', new Date().toISOString())
      .order('created_at', { ascending: false })
      .limit(20)
    if (authorizationError) return json({ error: 'qr_lookup_failed' }, 500)
    for (const candidate of activeAuthorizations ?? []) {
      const expected = await hmac(`${candidate.request_id}:${input.qrReference}`, hashSecret)
      if (!constantTimeEqual(expected, candidate.qr_reference_hash)) continue
      const { data: reviewRequest, error: reviewError } = await admin.from('expense_requests')
        .select('id,business_id,requester_id,purpose,merchant,amount,currency,category,transaction_date,status,decided_by,decided_at,created_at')
        .eq('id', candidate.request_id)
        .maybeSingle()
      if (reviewError) return json({ error: 'request_lookup_failed' }, 500)
      if (!reviewRequest || reviewRequest.status !== 'pending') return json({ error: 'request_already_decided' }, 409)
      const { data: activeOwner, error: ownerError } = await admin.from('business_memberships')
        .select('role')
        .eq('business_id', reviewRequest.business_id)
        .eq('user_id', user.id)
        .eq('role', 'owner')
        .maybeSingle()
      if (ownerError) return json({ error: 'membership_lookup_failed' }, 500)
      if (!activeOwner) return json({ error: 'owner_access_required' }, 403)
      return json({ requestId: reviewRequest.id, expiresAt: candidate.qr_expires_at, request: reviewRequest })
    }
    return json({ error: 'qr_reference_expired_or_invalid' }, 404)
  }
  if (!input.requestId || !/^[0-9a-f-]{36}$/i.test(input.requestId)) return json({ error: 'invalid_request' }, 400)

  const { data: expenseRequest, error: requestError } = await admin.from('expense_requests')
    .select('id,business_id,status,amount,currency')
    .eq('id', input.requestId)
    .maybeSingle()
  if (requestError) return json({ error: 'request_lookup_failed' }, 500)
  if (!expenseRequest) return json({ error: 'request_not_found' }, 404)
  const { data: ownerMembership, error: membershipError } = await admin.from('business_memberships')
    .select('role')
    .eq('business_id', expenseRequest.business_id)
    .eq('user_id', user.id)
    .eq('role', 'owner')
    .maybeSingle()
  if (membershipError) return json({ error: 'membership_lookup_failed' }, 500)
  if (!ownerMembership) return json({ error: 'owner_access_required' }, 403)

  if (expenseRequest.status !== 'pending') return json({ error: 'request_already_decided' }, 409)

  if (input.action === 'request-otp') {
    if (!user.email) return json({ error: 'owner_email_unavailable' }, 422)
    const { count, error: rateLimitError } = await admin.from('request_authorizations')
      .select('id', { count: 'exact', head: true })
      .eq('request_id', expenseRequest.id)
      .eq('owner_id', user.id)
      .gte('created_at', new Date(Date.now() - 15 * 60_000).toISOString())
    if (rateLimitError) return json({ error: 'authorization_rate_check_failed' }, 500)
    if ((count ?? 0) >= 3) return json({ error: 'otp_rate_limited' }, 429)
    const otp = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0')
    const qrReference = randomHex(32)
    const now = new Date()
    const expiresAt = new Date(now.getTime() + 5 * 60_000).toISOString()
    const qrExpiresAt = new Date(now.getTime() + 5 * 60_000).toISOString()
    const [otpHash, qrReferenceHash] = await Promise.all([
      hmac(`${expenseRequest.id}:${otp}`, hashSecret),
      hmac(`${expenseRequest.id}:${qrReference}`, hashSecret),
    ])
    const { error: invalidateError } = await admin.from('request_authorizations')
      .update({ used_at: now.toISOString() })
      .eq('request_id', expenseRequest.id)
      .eq('owner_id', user.id)
      .is('used_at', null)
    if (invalidateError) return json({ error: 'authorization_setup_failed' }, 500)
    const { error: insertError } = await admin.from('request_authorizations').insert({
      request_id: expenseRequest.id,
      owner_id: user.id,
      otp_hash: otpHash,
      qr_reference_hash: qrReferenceHash,
      expires_at: expiresAt,
      qr_expires_at: qrExpiresAt,
    })
    if (insertError) return json({ error: 'authorization_setup_failed' }, 500)

    const delivery = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: fromEmail,
        to: [user.email],
        subject: 'Pennywise request approval code',
        text: `Your Pennywise code for request ${expenseRequest.id} is ${otp}. It expires in 5 minutes and can be used once. Never share bank-issued OTPs, UPI PINs, or banking passwords.`,
      }),
    })
    if (!delivery.ok) {
      await admin.from('request_authorizations')
        .update({ used_at: new Date().toISOString() })
        .eq('request_id', expenseRequest.id)
        .eq('owner_id', user.id)
        .is('used_at', null)
      return json({ error: 'otp_delivery_failed' }, 502)
    }
    return json({ expiresAt, qrReference })
  }

  if (input.action === 'decide') {
    if (input.decision !== 'approved' && input.decision !== 'rejected') return json({ error: 'invalid_decision' }, 400)
    if (!input.otp || !/^\d{6}$/.test(input.otp) || !input.qrReference || !/^[a-f0-9]{64}$/i.test(input.qrReference)) {
      return json({ error: 'invalid_authorization' }, 400)
    }
    const [otpHash, qrReferenceHash] = await Promise.all([
      hmac(`${expenseRequest.id}:${input.otp}`, hashSecret),
      hmac(`${expenseRequest.id}:${input.qrReference}`, hashSecret),
    ])
    const { data: result, error: decisionError } = await admin.rpc('decide_expense_request', {
      p_request_id: expenseRequest.id,
      p_actor_id: user.id,
      p_decision: input.decision,
      p_otp_hash: otpHash,
      p_qr_reference_hash: qrReferenceHash,
    })
    if (decisionError) return json({ error: 'decision_failed' }, 500)
    if (result !== 'ok') return json({ error: result }, result === 'forbidden' ? 403 : result === 'not_found' ? 404 : 409)
    return json({ status: input.decision })
  }

  return json({ error: 'unsupported_action' }, 400)
})
