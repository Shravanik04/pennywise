alter table public.expenses
  add column if not exists entry_type text not null default 'expense'
  check (entry_type in ('expense', 'income'));

create table if not exists public.businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 2 and 120),
  owner_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.business_memberships (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('owner', 'manager', 'employee')),
  created_at timestamptz not null default now(),
  unique (business_id, user_id)
);

create table if not exists public.expense_requests (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  requester_id uuid not null references auth.users (id) on delete cascade,
  purpose text not null check (length(trim(purpose)) between 2 and 500),
  merchant text check (merchant is null or length(trim(merchant)) <= 160),
  amount numeric(12, 2) not null check (amount > 0),
  currency text not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  category text not null default 'Other' check (length(trim(category)) between 1 and 80),
  transaction_date date not null default current_date,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  decided_by uuid references auth.users (id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'pending' and decided_by is null and decided_at is null)
    or (status <> 'pending' and decided_by is not null and decided_at is not null))
);

create table if not exists public.approvals (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.expense_requests (id) on delete cascade,
  actor_id uuid not null references auth.users (id) on delete restrict,
  decision text not null check (decision in ('approved', 'rejected')),
  decided_at timestamptz not null default now(),
  note text check (note is null or length(note) <= 1000),
  unique (request_id)
);

create table if not exists public.receipts (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  uploaded_by uuid not null references auth.users (id) on delete cascade,
  expense_id uuid references public.expenses (id) on delete cascade,
  request_id uuid references public.expense_requests (id) on delete cascade,
  storage_path text not null unique,
  file_name text not null check (length(trim(file_name)) between 1 and 255),
  content_type text not null check (content_type in ('image/jpeg', 'image/png', 'image/webp', 'image/bmp', 'application/pdf')),
  byte_size bigint not null check (byte_size > 0 and byte_size <= 15728640),
  created_at timestamptz not null default now(),
  check (num_nonnulls(expense_id, request_id) = 1)
);

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.expense_requests (id) on delete cascade,
  amount numeric(12, 2) not null check (amount > 0),
  currency text not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  status text not null default 'pending' check (status in ('pending', 'successful', 'failed')),
  provider text,
  provider_reference text,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.bank_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete cascade,
  business_id uuid references public.businesses (id) on delete cascade,
  imported_by uuid not null references auth.users (id) on delete cascade,
  transaction_date date not null,
  description text not null check (length(trim(description)) between 1 and 500),
  amount numeric(12, 2) not null check (amount <> 0),
  currency text not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  provider_reference text,
  transaction_fingerprint text not null check (transaction_fingerprint ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now(),
  check (num_nonnulls(user_id, business_id) = 1),
  check (user_id is null or user_id = imported_by)
);

create unique index if not exists bank_transactions_user_fingerprint_idx
  on public.bank_transactions (user_id, transaction_fingerprint) where user_id is not null;
create unique index if not exists bank_transactions_business_fingerprint_idx
  on public.bank_transactions (business_id, transaction_fingerprint) where business_id is not null;

create table if not exists public.reconciliation_results (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  request_id uuid references public.expense_requests (id) on delete cascade,
  bank_transaction_id uuid references public.bank_transactions (id) on delete cascade,
  reason text not null check (reason in ('missing_receipt', 'unmatched_transaction', 'duplicate_transaction', 'duplicate_request', 'unusual_expense', 'amount_difference', 'payment_pending', 'payment_failed', 'missing_payment')),
  details text not null check (length(trim(details)) between 1 and 1000),
  status text not null default 'open' check (status in ('open', 'resolved')),
  resolution text check (resolution is null or length(resolution) <= 1000),
  resolved_by uuid references auth.users (id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  check ((status = 'open' and resolved_by is null and resolved_at is null)
    or (status = 'resolved' and resolved_by is not null and resolved_at is not null))
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  business_id uuid references public.businesses (id) on delete cascade,
  request_id uuid references public.expense_requests (id) on delete cascade,
  kind text not null check (kind in ('request_submitted', 'request_decided', 'payment_changed', 'reconciliation_changed')),
  message text not null check (length(trim(message)) between 1 and 500),
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.audit_events (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  actor_id uuid references auth.users (id) on delete set null,
  entity_type text not null check (entity_type in ('expense_request', 'payment', 'reconciliation')),
  entity_id uuid not null,
  action text not null,
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now()
);

create table if not exists public.request_authorizations (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.expense_requests (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  otp_hash text not null check (otp_hash ~ '^[a-f0-9]{64}$'),
  qr_reference_hash text not null check (qr_reference_hash ~ '^[a-f0-9]{64}$'),
  attempts integer not null default 0 check (attempts between 0 and 5),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  qr_expires_at timestamptz not null,
  used_at timestamptz,
  check (expires_at > created_at and qr_expires_at > created_at)
);

create index if not exists business_memberships_user_idx on public.business_memberships (user_id, business_id);
create index if not exists expense_requests_business_status_date_idx on public.expense_requests (business_id, status, transaction_date desc);
create index if not exists expense_requests_requester_date_idx on public.expense_requests (requester_id, transaction_date desc);
create index if not exists approvals_actor_date_idx on public.approvals (actor_id, decided_at desc);
create index if not exists receipts_expense_idx on public.receipts (expense_id) where expense_id is not null;
create index if not exists receipts_request_idx on public.receipts (request_id) where request_id is not null;
create index if not exists payments_request_updated_idx on public.payments (request_id, updated_at desc);
create unique index if not exists payments_provider_reference_idx
  on public.payments (provider, provider_reference) where provider_reference is not null;
create index if not exists bank_transactions_business_date_idx on public.bank_transactions (business_id, transaction_date desc) where business_id is not null;
create index if not exists bank_transactions_user_date_idx on public.bank_transactions (user_id, transaction_date desc) where user_id is not null;
create index if not exists reconciliation_business_status_idx on public.reconciliation_results (business_id, status, created_at desc);
create index if not exists notifications_user_created_idx on public.notifications (user_id, created_at desc);
create index if not exists audit_events_business_created_idx on public.audit_events (business_id, created_at desc);
create index if not exists request_authorizations_active_idx on public.request_authorizations (request_id, owner_id, created_at desc) where used_at is null;

create or replace function public.has_business_role_for_user(p_business_id uuid, p_user_id uuid, p_role text)
returns boolean
language sql
stable
security definer
set search_path = public, auth, pg_temp
as $$
  select exists (
    select 1 from public.business_memberships m
    where m.business_id = p_business_id and m.user_id = p_user_id and m.role = p_role
  );
$$;

create or replace function public.has_business_role(p_business_id uuid, p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = public, auth, pg_temp
as $$
  select exists (
    select 1 from public.business_memberships m
    where m.business_id = p_business_id
      and m.user_id = (select auth.uid())
      and m.role = any(p_roles)
  );
$$;

create or replace function public.can_read_expense_request(p_request_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, auth, pg_temp
as $$
  select exists (
    select 1 from public.expense_requests r
    where r.id = p_request_id
      and (r.requester_id = (select auth.uid())
        or public.has_business_role(r.business_id, array['owner', 'manager']))
  );
$$;

create or replace function public.can_access_receipt_path(p_path text, p_actor uuid)
returns boolean
language sql
stable
security definer
set search_path = public, auth, pg_temp
as $$
  select exists (
    select 1 from public.receipts r
    where r.storage_path = p_path
      and (r.owner_user_id = p_actor
        or (r.expense_id is not null and exists (
          select 1 from public.expenses e where e.id = r.expense_id and e.user_id = p_actor
        ))
        or (r.request_id is not null and (
          exists (select 1 from public.expense_requests q where q.id = r.request_id and q.requester_id = p_actor)
          or exists (select 1 from public.expense_requests q where q.id = r.request_id and public.has_business_role(q.business_id, array['owner', 'manager']))
        )))
  );
$$;

create or replace function public.can_delete_receipt_path(p_path text, p_actor uuid)
returns boolean
language sql
stable
security definer
set search_path = public, auth, pg_temp
as $$
  select exists (
    select 1 from public.receipts r
    where r.storage_path = p_path
      and (r.uploaded_by = p_actor
        or (r.request_id is not null and exists (
          select 1 from public.expense_requests q where q.id = r.request_id and public.has_business_role(q.business_id, array['owner'])
        )))
  );
$$;

create or replace function public.add_business_owner_membership()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.business_memberships (business_id, user_id, role)
  values (new.id, new.owner_id, 'owner');
  return new;
end;
$$;

create or replace function public.prevent_business_owner_change()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.owner_id is distinct from old.owner_id then
    raise exception 'Business ownership cannot be changed directly.';
  end if;
  return new;
end;
$$;

drop trigger if exists businesses_prevent_owner_change on public.businesses;
create trigger businesses_prevent_owner_change
  before update of owner_id on public.businesses
  for each row execute function public.prevent_business_owner_change();

drop trigger if exists businesses_add_owner_membership on public.businesses;
create trigger businesses_add_owner_membership
  after insert on public.businesses
  for each row execute function public.add_business_owner_membership();

create or replace function public.record_request_activity()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  business_owner uuid;
begin
  select b.owner_id into business_owner from public.businesses b where b.id = new.business_id;
  if tg_op = 'INSERT' then
    insert into public.notifications (user_id, business_id, request_id, kind, message)
    values (business_owner, new.business_id, new.id, 'request_submitted', 'A business expense request needs review.');
    insert into public.audit_events (business_id, actor_id, entity_type, entity_id, action, details)
    values (new.business_id, new.requester_id, 'expense_request', new.id, 'submitted', jsonb_build_object('amount', new.amount, 'currency', new.currency));
  elsif old.status is distinct from new.status then
    insert into public.approvals (request_id, actor_id, decision, decided_at)
    values (new.id, new.decided_by, new.status, new.decided_at);
    insert into public.notifications (user_id, business_id, request_id, kind, message)
    values (new.requester_id, new.business_id, new.id, 'request_decided', 'Your business expense request was ' || new.status || '.');
    insert into public.audit_events (business_id, actor_id, entity_type, entity_id, action, details)
    values (new.business_id, new.decided_by, 'expense_request', new.id, new.status, jsonb_build_object('amount', new.amount, 'currency', new.currency));
  end if;
  return new;
end;
$$;

drop trigger if exists expense_requests_record_activity on public.expense_requests;
create trigger expense_requests_record_activity
  after insert or update of status on public.expense_requests
  for each row execute function public.record_request_activity();

create or replace function public.record_payment_activity()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  request_business uuid;
  request_owner uuid;
begin
  select r.business_id, r.requester_id into request_business, request_owner
  from public.expense_requests r where r.id = new.request_id;
  if tg_op = 'INSERT' or old.status is distinct from new.status then
    insert into public.notifications (user_id, business_id, request_id, kind, message)
    values (request_owner, request_business, new.request_id, 'payment_changed', 'Payment status changed to ' || new.status || '.');
    insert into public.audit_events (business_id, actor_id, entity_type, entity_id, action, details)
    values (request_business, null, 'payment', new.id, new.status, jsonb_build_object('provider', new.provider, 'reference', new.provider_reference));
  end if;
  return new;
end;
$$;

create or replace function public.record_reconciliation_activity()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
begin
  if tg_op = 'INSERT' or old.status is distinct from new.status or old.resolution is distinct from new.resolution then
    insert into public.audit_events (business_id, actor_id, entity_type, entity_id, action, details)
    values (new.business_id, auth.uid(), 'reconciliation', new.id, new.status,
      jsonb_build_object('reason', new.reason, 'resolution', new.resolution));
  end if;
  return new;
end;
$$;

create or replace function public.validate_reconciliation_links()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.request_id is not null and not exists (
    select 1 from public.expense_requests r where r.id = new.request_id and r.business_id = new.business_id
  ) then
    raise exception 'Reconciliation request must belong to the same business.';
  end if;
  if new.bank_transaction_id is not null and not exists (
    select 1 from public.bank_transactions t where t.id = new.bank_transaction_id and t.business_id = new.business_id
  ) then
    raise exception 'Reconciliation transaction must belong to the same business.';
  end if;
  return new;
end;
$$;

drop trigger if exists reconciliation_validate_links on public.reconciliation_results;
create trigger reconciliation_validate_links
  before insert or update of business_id, request_id, bank_transaction_id on public.reconciliation_results
  for each row execute function public.validate_reconciliation_links();
drop trigger if exists reconciliation_record_activity on public.reconciliation_results;
create trigger reconciliation_record_activity
  after insert or update of status, resolution on public.reconciliation_results
  for each row execute function public.record_reconciliation_activity();

drop trigger if exists payments_record_activity on public.payments;
create trigger payments_record_activity
  after insert or update of status on public.payments
  for each row execute function public.record_payment_activity();

alter table public.businesses enable row level security;
alter table public.business_memberships enable row level security;
alter table public.expense_requests enable row level security;
alter table public.approvals enable row level security;
alter table public.receipts enable row level security;
alter table public.payments enable row level security;
alter table public.bank_transactions enable row level security;
alter table public.reconciliation_results enable row level security;
alter table public.notifications enable row level security;
alter table public.audit_events enable row level security;
alter table public.request_authorizations enable row level security;

create policy "Business members can read their businesses" on public.businesses
  for select to authenticated using (public.has_business_role(id, array['owner', 'manager', 'employee']));
create policy "Signed-in users can create their businesses" on public.businesses
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy "Owners can update their businesses" on public.businesses
  for update to authenticated using (public.has_business_role(id, array['owner']))
  with check (public.has_business_role(id, array['owner']));
create policy "Owners can delete their businesses" on public.businesses
  for delete to authenticated using (public.has_business_role(id, array['owner']));

create policy "Members can read permitted memberships" on public.business_memberships
  for select to authenticated using (
    user_id = (select auth.uid()) or public.has_business_role(business_id, array['owner', 'manager'])
  );
create policy "Owners can add managers and employees" on public.business_memberships
  for insert to authenticated with check (
    public.has_business_role(business_id, array['owner'])
    and role in ('manager', 'employee')
  );
create policy "Owners can update non-owner memberships" on public.business_memberships
  for update to authenticated using (
    role <> 'owner' and public.has_business_role(business_id, array['owner'])
  ) with check (
    role in ('manager', 'employee') and public.has_business_role(business_id, array['owner'])
  );
create policy "Owners can remove non-owner memberships" on public.business_memberships
  for delete to authenticated using (
    role <> 'owner' and public.has_business_role(business_id, array['owner'])
  );

create policy "Members can read permitted requests" on public.expense_requests
  for select to authenticated using (
    requester_id = (select auth.uid()) or public.has_business_role(business_id, array['owner', 'manager'])
  );
create policy "Members can submit requests" on public.expense_requests
  for insert to authenticated with check (
    requester_id = (select auth.uid())
    and public.has_business_role(business_id, array['owner', 'manager', 'employee'])
    and status = 'pending' and decided_by is null and decided_at is null
  );

create policy "Participants can read approvals" on public.approvals
  for select to authenticated using (public.can_read_expense_request(request_id));

create policy "Authorized members can read receipt records" on public.receipts
  for select to authenticated using (
    owner_user_id = (select auth.uid())
    or (expense_id is not null and exists (select 1 from public.expenses e where e.id = expense_id and e.user_id = (select auth.uid())))
    or (request_id is not null and public.can_read_expense_request(request_id))
  );
create policy "Users can attach receipts to their own expenses or requests" on public.receipts
  for insert to authenticated with check (
    uploaded_by = (select auth.uid())
    and ((expense_id is not null and owner_user_id = (select auth.uid())
        and exists (select 1 from public.expenses e where e.id = expense_id and e.user_id = (select auth.uid())))
      or (request_id is not null and exists (select 1 from public.expense_requests q where q.id = request_id and q.requester_id = (select auth.uid()))))
  );
create policy "Uploaders or business owners can delete receipt records" on public.receipts
  for delete to authenticated using (
    uploaded_by = (select auth.uid())
    or (request_id is not null and exists (
      select 1 from public.expense_requests q where q.id = request_id and public.has_business_role(q.business_id, array['owner'])
    ))
  );

create policy "Participants can read request payments" on public.payments
  for select to authenticated using (public.can_read_expense_request(request_id));
revoke insert, update, delete on public.payments from authenticated;

create policy "Users and business managers can read imported transactions" on public.bank_transactions
  for select to authenticated using (
    user_id = (select auth.uid())
    or (business_id is not null and public.has_business_role(business_id, array['owner', 'manager']))
  );
create policy "Users and business managers can import transactions" on public.bank_transactions
  for insert to authenticated with check (
    imported_by = (select auth.uid())
    and ((user_id = (select auth.uid()) and business_id is null)
      or (user_id is null and business_id is not null and public.has_business_role(business_id, array['owner', 'manager'])))
  );
create policy "Business owners and managers can update imported transactions" on public.bank_transactions
  for update to authenticated using (
    user_id = (select auth.uid())
    or (business_id is not null and public.has_business_role(business_id, array['owner', 'manager']))
  ) with check (
    user_id = (select auth.uid())
    or (business_id is not null and public.has_business_role(business_id, array['owner', 'manager']))
  );
create policy "Users and business managers can delete imported transactions" on public.bank_transactions
  for delete to authenticated using (
    user_id = (select auth.uid())
    or (business_id is not null and public.has_business_role(business_id, array['owner', 'manager']))
  );

create policy "Business managers can read reconciliation results" on public.reconciliation_results
  for select to authenticated using (public.has_business_role(business_id, array['owner', 'manager']));
create policy "Business managers can create reconciliation results" on public.reconciliation_results
  for insert to authenticated with check (public.has_business_role(business_id, array['owner', 'manager']));
create policy "Business managers can update reconciliation results" on public.reconciliation_results
  for update to authenticated using (public.has_business_role(business_id, array['owner', 'manager']))
  with check (public.has_business_role(business_id, array['owner', 'manager']));
create policy "Business managers can delete reconciliation results" on public.reconciliation_results
  for delete to authenticated using (public.has_business_role(business_id, array['owner', 'manager']));

create policy "Users can read their notifications" on public.notifications
  for select to authenticated using (user_id = (select auth.uid()));
create policy "Users can mark their notifications read" on public.notifications
  for update to authenticated using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "Business participants can read audit history" on public.audit_events
  for select to authenticated using (
    actor_id = (select auth.uid()) or public.has_business_role(business_id, array['owner', 'manager'])
  );

revoke all on public.request_authorizations from anon, authenticated;
grant select, insert, update, delete on public.businesses, public.business_memberships, public.expense_requests,
  public.approvals, public.receipts, public.payments, public.bank_transactions,
  public.reconciliation_results, public.notifications, public.audit_events to authenticated;
grant execute on function public.has_business_role(uuid, text[]) to authenticated;
grant execute on function public.can_read_expense_request(uuid) to authenticated;
revoke all on function public.has_business_role(uuid, text[]) from public, anon;
revoke all on function public.can_read_expense_request(uuid) from public, anon;
grant execute on function public.has_business_role(uuid, text[]) to authenticated;
grant execute on function public.can_read_expense_request(uuid) to authenticated;

create or replace function public.decide_expense_request(
  p_request_id uuid,
  p_actor_id uuid,
  p_decision text,
  p_otp_hash text,
  p_qr_reference_hash text
)
returns text
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  auth_row public.request_authorizations%rowtype;
  req public.expense_requests%rowtype;
begin
  if p_decision not in ('approved', 'rejected') then return 'invalid_decision'; end if;
  select * into req from public.expense_requests where id = p_request_id for update;
  if not found then return 'not_found'; end if;
  if not public.has_business_role_for_user(req.business_id, p_actor_id, 'owner') then return 'forbidden'; end if;
  if req.status <> 'pending' then return 'already_decided'; end if;

  select * into auth_row
  from public.request_authorizations a
  where a.request_id = p_request_id and a.owner_id = p_actor_id and a.used_at is null
  order by a.created_at desc limit 1 for update;
  if not found then return 'authorization_unavailable'; end if;
  if auth_row.expires_at <= now() or auth_row.qr_expires_at <= now() then
    update public.request_authorizations set used_at = now() where id = auth_row.id;
    return 'expired';
  end if;
  if auth_row.attempts >= 5 then return 'attempt_limit'; end if;
  if auth_row.otp_hash <> p_otp_hash or auth_row.qr_reference_hash <> p_qr_reference_hash then
    update public.request_authorizations set attempts = attempts + 1 where id = auth_row.id;
    return 'invalid_code';
  end if;

  update public.request_authorizations set used_at = now() where id = auth_row.id;
  update public.expense_requests
    set status = p_decision, decided_by = p_actor_id, decided_at = now(), updated_at = now()
    where id = p_request_id;
  return 'ok';
end;
$$;

create or replace function public.create_payment_from_verified_callback(
  p_request_id uuid,
  p_amount numeric,
  p_status text,
  p_provider text,
  p_reference text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  payment_id uuid;
  existing_status text;
begin
  if p_status not in ('pending', 'successful', 'failed') or p_amount <= 0
    or p_provider is null or length(trim(p_provider)) = 0
    or p_reference is null or length(trim(p_reference)) = 0 then
    raise exception 'Invalid verified payment callback.';
  end if;
  if not exists (
    select 1 from public.expense_requests r
    where r.id = p_request_id and r.status = 'approved' and r.amount = p_amount
  ) then
    raise exception 'Payment does not match an approved request and amount.';
  end if;
  insert into public.payments (request_id, amount, status, provider, provider_reference)
  values (p_request_id, p_amount, p_status, p_provider, p_reference)
  on conflict (provider, provider_reference) where provider_reference is not null do nothing
  returning id into payment_id;
  if payment_id is null then
    select id, status into payment_id, existing_status from public.payments
    where provider = p_provider and provider_reference = p_reference
      and request_id = p_request_id and amount = p_amount;
    if payment_id is null then raise exception 'Payment reference was already used for a different transaction.'; end if;
    if existing_status = 'successful' and p_status <> 'successful' then return payment_id; end if;
    update public.payments set status = p_status, updated_at = now() where id = payment_id;
  end if;
  return payment_id;
end;
$$;

revoke all on function public.decide_expense_request(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.decide_expense_request(uuid, uuid, text, text, text) to service_role;
revoke all on function public.has_business_role_for_user(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.has_business_role_for_user(uuid, uuid, text) to service_role;
revoke all on function public.create_payment_from_verified_callback(uuid, numeric, text, text, text) from public, anon, authenticated;
grant execute on function public.create_payment_from_verified_callback(uuid, numeric, text, text, text) to service_role;
revoke all on function public.can_access_receipt_path(text, uuid) from public, anon;
grant execute on function public.can_access_receipt_path(text, uuid) to authenticated;
revoke all on function public.can_delete_receipt_path(text, uuid) from public, anon;
grant execute on function public.can_delete_receipt_path(text, uuid) to authenticated;
revoke all on function public.add_business_owner_membership() from public, anon, authenticated;
revoke all on function public.record_request_activity() from public, anon, authenticated;
revoke all on function public.record_payment_activity() from public, anon, authenticated;
revoke all on function public.record_reconciliation_activity() from public, anon, authenticated;
revoke all on function public.prevent_business_owner_change() from public, anon, authenticated;
revoke all on function public.validate_reconciliation_links() from public, anon, authenticated;
revoke all on public.notifications from anon, authenticated;
grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('pennywise-receipts', 'pennywise-receipts', false, 15728640,
  array['image/jpeg', 'image/png', 'image/webp', 'image/bmp', 'application/pdf'])
on conflict (id) do update
set public = false, file_size_limit = 15728640,
    allowed_mime_types = excluded.allowed_mime_types;

create policy "Users can upload receipt files to their own folder" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'pennywise-receipts' and (storage.foldername(name))[1] = (select auth.uid())::text
  );
create policy "Authorized users can read receipt files" on storage.objects
  for select to authenticated using (
    bucket_id = 'pennywise-receipts' and public.can_access_receipt_path(name, (select auth.uid()))
  );
create policy "Authorized users can delete receipt files" on storage.objects
  for delete to authenticated using (
    bucket_id = 'pennywise-receipts' and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or public.can_delete_receipt_path(name, (select auth.uid()))
    )
  );

do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'businesses', 'business_memberships', 'expense_requests', 'approvals',
    'receipts', 'payments', 'bank_transactions', 'reconciliation_results',
    'notifications', 'audit_events'
  ] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = table_name
    ) then
      execute format('alter publication supabase_realtime add table public.%I', table_name);
    end if;
  end loop;
end
$$;
