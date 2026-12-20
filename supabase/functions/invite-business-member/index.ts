import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const appOrigin = Deno.env.get('APP_ORIGIN')
const corsHeaders = {
  'Access-Control-Allow-Origin': appOrigin ?? 'null',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)
  if (!appOrigin) return json({ error: 'member_invites_unavailable' }, 503)
  if (request.headers.get('Origin') !== appOrigin) return json({ error: 'origin_not_allowed' }, 403)

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !anonKey || !serviceKey) return json({ error: 'member_invites_unavailable' }, 503)
  const authorization = request.headers.get('Authorization')
  if (!authorization?.startsWith('Bearer ')) return json({ error: 'authentication_required' }, 401)

  const authClient = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authorization } } })
  const { data: { user }, error: authError } = await authClient.auth.getUser()
  if (authError || !user) return json({ error: 'authentication_required' }, 401)

  let input: { businessId?: string; email?: string; role?: string }
  try {
    input = await request.json()
  } catch {
    return json({ error: 'invalid_request' }, 400)
  }
  if (!input.businessId || !/^[0-9a-f-]{36}$/i.test(input.businessId)
    || !input.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)
    || !['manager', 'employee'].includes(input.role ?? '')) {
    return json({ error: 'invalid_request' }, 400)
  }

  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
  const { data: ownerMembership, error: membershipError } = await admin.from('business_memberships')
    .select('role')
    .eq('business_id', input.businessId)
    .eq('user_id', user.id)
    .eq('role', 'owner')
    .maybeSingle()
  if (membershipError) return json({ error: 'membership_lookup_failed' }, 500)
  if (!ownerMembership) return json({ error: 'owner_access_required' }, 403)

  const { data, error } = await admin.auth.admin.inviteUserByEmail(input.email.trim(), {
    redirectTo: `${appOrigin.replace(/\/$/, '')}/`,
    data: { business_id: input.businessId, business_role: input.role },
  })
  if (error || !data.user) return json({ error: error?.message ?? 'invite_failed' }, 502)
  const { data: existingMembership, error: existingError } = await admin.from('business_memberships')
    .select('role')
    .eq('business_id', input.businessId)
    .eq('user_id', data.user.id)
    .maybeSingle()
  if (existingError) return json({ error: 'membership_lookup_failed' }, 500)
  if (existingMembership) return json({ error: 'already_a_business_member' }, 409)

  const { error: addError } = await admin.from('business_memberships').insert({
    business_id: input.businessId,
    user_id: data.user.id,
    role: input.role,
  })
  if (addError) return json({ error: 'membership_create_failed' }, 500)
  return json({ invited: true })
})
