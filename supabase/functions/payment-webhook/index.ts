import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const response = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const toHex = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')

async function sign(value: string, secret: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return toHex(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value))))
}

function constantTimeEqual(left: string, right: string) {
  if (left.length !== right.length) return false
  let mismatch = 0
  for (let index = 0; index < left.length; index += 1) mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index)
  return mismatch === 0
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return response({ error: 'method_not_allowed' }, 405)
  const webhookSecret = Deno.env.get('PAYMENT_WEBHOOK_SECRET')
  const providerName = Deno.env.get('PAYMENT_PROVIDER_NAME')
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!webhookSecret || !providerName || !supabaseUrl || !serviceKey) return response({ error: 'payment_callback_unavailable' }, 503)

  const rawBody = await request.text()
  const receivedSignature = (request.headers.get('x-pennywise-signature') ?? '').replace(/^sha256=/i, '').toLowerCase()
  const expectedSignature = await sign(rawBody, webhookSecret)
  if (!/^[a-f0-9]{64}$/.test(receivedSignature) || !constantTimeEqual(receivedSignature, expectedSignature)) {
    return response({ error: 'invalid_signature' }, 401)
  }

  let event: { requestId?: string; amount?: number; status?: string; reference?: string }
  try {
    event = JSON.parse(rawBody)
  } catch {
    return response({ error: 'invalid_payload' }, 400)
  }
  if (!event.requestId || !/^[0-9a-f-]{36}$/i.test(event.requestId)
    || !Number.isFinite(event.amount) || Number(event.amount) <= 0
    || (event.status !== 'pending' && event.status !== 'successful' && event.status !== 'failed')
    || !event.reference || event.reference.length > 200) {
    return response({ error: 'invalid_payload' }, 400)
  }

  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
  const { data, error } = await admin.rpc('create_payment_from_verified_callback', {
    p_request_id: event.requestId,
    p_amount: event.amount,
    p_status: event.status,
    p_provider: providerName,
    p_reference: event.reference,
  })
  if (error) return response({ error: 'payment_record_rejected' }, 409)
  return response({ received: true, paymentId: data })
})
