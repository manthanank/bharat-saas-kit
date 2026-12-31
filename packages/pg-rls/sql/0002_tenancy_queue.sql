-- =============================================================================
-- @bharat-saas-kit/pg-rls — 0002_tenancy_queue.sql
-- Multi-tenant schema blueprint with FORCE RLS, private non-recursive role
-- checks, safe public view (security_invoker), webhook idempotency table,
-- durable outbox queue, and append-only audit log.
-- =============================================================================

do $$ begin
  create type public.bsk_member_role as enum ('OWNER', 'MANAGER', 'CASHIER', 'STAFF');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.bsk_order_status as enum (
    'PENDING_PAYMENT',
    'PREPARING',
    'READY',
    'COMPLETED',
    'CANCELLED',
    'EXPIRED'
  );
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.bsk_payment_status as enum ('UNPAID', 'PAID', 'FAILED', 'REFUNDED');
exception when duplicate_object then null; end $$;

create table if not exists public.bsk_tenants (
  id         uuid primary key default gen_random_uuid(),
  slug       text not null unique check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  name       text not null check (char_length(name) between 2 and 120),
  upi_vpa    text not null check (char_length(upi_vpa) between 5 and 120 and upi_vpa ~ '^[^@\s]{2,}@[^@\s]{2,}$'),
  currency   text not null default 'INR' check (currency = 'INR'),
  timezone   text not null default 'Asia/Kolkata' check (timezone = 'Asia/Kolkata'),
  is_open    boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.bsk_tenant_members (
  user_id    uuid not null,
  tenant_id  uuid not null references public.bsk_tenants(id) on delete cascade,
  role       public.bsk_member_role not null,
  created_at timestamptz not null default now(),
  primary key (user_id, tenant_id)
);

create table if not exists public.bsk_daily_counters (
  tenant_id     uuid not null references public.bsk_tenants(id) on delete cascade,
  business_date date not null,
  last_token    integer not null default 0 check (last_token >= 0),
  primary key (tenant_id, business_date)
);

create table if not exists public.bsk_orders (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.bsk_tenants(id) on delete cascade,
  business_date   date not null default app.ist_business_date(now()),
  token_number    integer check (token_number is null or token_number > 0),
  status          public.bsk_order_status not null default 'PENDING_PAYMENT',
  payment_status  public.bsk_payment_status not null default 'UNPAID',
  payment_ref     text unique,
  total_paise     integer not null check (total_paise > 0 and total_paise <= 50000000),
  idempotency_key text not null unique check (char_length(idempotency_key) between 8 and 128),
  expires_at      timestamptz not null,
  paid_at         timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create unique index if not exists bsk_orders_tenant_date_token_uidx
  on public.bsk_orders (tenant_id, business_date, token_number)
  where token_number is not null;

create index if not exists bsk_orders_pending_expiry_idx
  on public.bsk_orders (expires_at)
  where status = 'PENDING_PAYMENT';

create table if not exists public.bsk_webhook_events (
  id              uuid primary key default gen_random_uuid(),
  provider        text not null,
  event_id        text not null unique,
  payment_ref     text,
  order_id        uuid references public.bsk_orders(id) on delete set null,
  signature_valid boolean not null default false,
  amount_paise    integer,
  payload         jsonb not null default '{}'::jsonb,
  status          text not null default 'RECEIVED',
  processed_at    timestamptz not null default now()
);

create table if not exists public.bsk_outbox_entries (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.bsk_tenants(id) on delete cascade,
  aggregate_id     uuid not null,
  event_type       text not null,
  target_url       text,
  payload          jsonb not null default '{}'::jsonb,
  signature_hmac   text not null,
  status           text not null default 'pending' check (status in ('pending', 'processing', 'retrying', 'delivered', 'dead_letter')),
  attempt_count    integer not null default 0 check (attempt_count >= 0),
  max_attempts     integer not null default 5 check (max_attempts >= 1),
  next_retry_at    timestamptz not null default now(),
  claimed_at       timestamptz,
  last_http_status integer,
  last_error       text,
  delivered_at     timestamptz,
  created_at       timestamptz not null default now()
);

create index if not exists bsk_outbox_due_idx
  on public.bsk_outbox_entries (next_retry_at)
  where status in ('pending', 'retrying');

create table if not exists public.bsk_audit_logs (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid references public.bsk_tenants(id) on delete set null,
  actor_id    uuid,
  action      text not null,
  target_type text not null,
  target_id   text,
  metadata    jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

-- updated_at triggers
drop trigger if exists bsk_tenants_touch on public.bsk_tenants;
create trigger bsk_tenants_touch before update on public.bsk_tenants
  for each row execute function private.touch_updated_at();

drop trigger if exists bsk_orders_touch on public.bsk_orders;
create trigger bsk_orders_touch before update on public.bsk_orders
  for each row execute function private.touch_updated_at();

-- Non-recursive SECURITY DEFINER role membership check
create or replace function private.has_tenant_role(
  p_tenant_id uuid,
  p_roles public.bsk_member_role[]
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select app.current_user_id() is not null and exists (
    select 1
    from public.bsk_tenant_members m
    where m.tenant_id = p_tenant_id
      and m.user_id = app.current_user_id()
      and m.role = any(p_roles)
  );
$$;

-- Safe public view (never exposes private upi_vpa!)
create or replace view public.bsk_tenants_public
with (security_invoker = true) as
select id, slug, name, currency, timezone, is_open, created_at
from public.bsk_tenants;

-- FORCE ROW LEVEL SECURITY on every single table
alter table public.bsk_tenants enable row level security;
alter table public.bsk_tenants force row level security;

alter table public.bsk_tenant_members enable row level security;
alter table public.bsk_tenant_members force row level security;

alter table public.bsk_daily_counters enable row level security;
alter table public.bsk_daily_counters force row level security;

alter table public.bsk_orders enable row level security;
alter table public.bsk_orders force row level security;

alter table public.bsk_webhook_events enable row level security;
alter table public.bsk_webhook_events force row level security;

alter table public.bsk_outbox_entries enable row level security;
alter table public.bsk_outbox_entries force row level security;

alter table public.bsk_audit_logs enable row level security;
alter table public.bsk_audit_logs force row level security;

-- Tenant-scoped policies
drop policy if exists bsk_tenants_select_member on public.bsk_tenants;
create policy bsk_tenants_select_member on public.bsk_tenants
  for select using (
    private.has_tenant_role(id, array['OWNER','MANAGER','CASHIER','STAFF']::public.bsk_member_role[])
  );

drop policy if exists bsk_orders_select_member on public.bsk_orders;
create policy bsk_orders_select_member on public.bsk_orders
  for select using (
    private.has_tenant_role(tenant_id, array['OWNER','MANAGER','CASHIER','STAFF']::public.bsk_member_role[])
  );

drop policy if exists bsk_counters_select_finance on public.bsk_daily_counters;
create policy bsk_counters_select_finance on public.bsk_daily_counters
  for select using (
    private.has_tenant_role(tenant_id, array['OWNER','MANAGER','CASHIER']::public.bsk_member_role[])
  );

drop policy if exists bsk_outbox_select_manager on public.bsk_outbox_entries;
create policy bsk_outbox_select_manager on public.bsk_outbox_entries
  for select using (
    private.has_tenant_role(tenant_id, array['OWNER','MANAGER']::public.bsk_member_role[])
  );

-- Append-only audit logs (block UPDATE/DELETE universally)
drop policy if exists bsk_audit_select_manager on public.bsk_audit_logs;
create policy bsk_audit_select_manager on public.bsk_audit_logs
  for select using (
    tenant_id is not null
    and private.has_tenant_role(tenant_id, array['OWNER','MANAGER']::public.bsk_member_role[])
  );

drop policy if exists bsk_audit_insert_auth on public.bsk_audit_logs;
create policy bsk_audit_insert_auth on public.bsk_audit_logs
  for insert with check (
    app.current_user_id() is not null
    and actor_id = app.current_user_id()
    and tenant_id is not null
    and private.has_tenant_role(tenant_id, array['OWNER','MANAGER','CASHIER','STAFF']::public.bsk_member_role[])
  );

drop policy if exists bsk_audit_no_update on public.bsk_audit_logs;
create policy bsk_audit_no_update on public.bsk_audit_logs
  for update using (false);

drop policy if exists bsk_audit_no_delete on public.bsk_audit_logs;
create policy bsk_audit_no_delete on public.bsk_audit_logs
  for delete using (false);

-- Note: bsk_webhook_events intentionally has zero client policies (service_role only).
