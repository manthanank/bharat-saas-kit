-- =============================================================================
-- @bharat-saas-kit/pg-rls — verify_rls.sql
-- Self-contained PostgreSQL 16 integration verification wrapped in ROLLBACK.
-- Run after 0001_helpers.sql, 0002_tenancy_queue.sql, and 0003_atomic_rpcs.sql.
-- =============================================================================

begin;

-- 1. Create a non-superuser app role subject to FORCE ROW LEVEL SECURITY
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'bsk_app') then
    create role bsk_app nologin nobypassrls;
  end if;
end $$;

grant usage on schema public, app, private to bsk_app;
grant select on public.bsk_tenants, public.bsk_tenants_public, public.bsk_orders,
  public.bsk_daily_counters, public.bsk_outbox_entries, public.bsk_webhook_events,
  public.bsk_audit_logs to bsk_app;
grant insert, update, delete on public.bsk_audit_logs to bsk_app;
grant execute on function private.has_tenant_role(uuid, public.bsk_member_role[]) to bsk_app;

-- 2. Verify safe public view omits private upi_vpa column
do $$
declare
  v_has_vpa boolean;
begin
  select exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'bsk_tenants_public'
      and column_name = 'upi_vpa'
  ) into v_has_vpa;

  if v_has_vpa then
    raise exception 'FAIL: bsk_tenants_public must NOT expose upi_vpa';
  end if;
end $$;

-- 3. Seed synthetic multi-tenant fixtures
insert into public.bsk_tenants (id, slug, name, upi_vpa) values
  ('10000000-0000-4000-8000-000000000001', 'tenant-alpha', 'Tenant Alpha', 'alpha@okaxis'),
  ('20000000-0000-4000-8000-000000000002', 'tenant-beta',  'Tenant Beta',  'beta@okaxis');

insert into public.bsk_tenant_members (user_id, tenant_id, role) values
  ('aaaaaaaa-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'OWNER'),
  ('bbbbbbbb-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', 'OWNER');

insert into public.bsk_orders (id, tenant_id, total_paise, idempotency_key, expires_at, status) values
  ('00000000-0000-4000-8000-000000000011', '10000000-0000-4000-8000-000000000001', 12600, 'idem_alpha_order_01', now() + interval '5 minutes', 'PENDING_PAYMENT'),
  ('00000000-0000-4000-8000-000000000012', '10000000-0000-4000-8000-000000000001', 5000,  'idem_alpha_order_02', now() + interval '5 minutes', 'PENDING_PAYMENT'),
  ('00000000-0000-4000-8000-000000000013', '10000000-0000-4000-8000-000000000001', 3000,  'idem_alpha_order_03', now() + interval '5 minutes', 'CANCELLED'),
  ('00000000-0000-4000-8000-000000000014', '10000000-0000-4000-8000-000000000001', 2500,  'idem_alpha_expired',  now() - interval '1 minute',  'PENDING_PAYMENT'),
  ('00000000-0000-4000-8000-000000000021', '20000000-0000-4000-8000-000000000002', 9900,  'idem_beta_order_01',  now() + interval '5 minutes', 'PENDING_PAYMENT');

insert into public.bsk_outbox_entries (id, tenant_id, aggregate_id, event_type, signature_hmac, status, next_retry_at) values
  ('c0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000011', 'order.ready', 'sha256=deadbeef', 'pending',  now() - interval '5 seconds'),
  ('c0000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000012', 'order.ready', 'sha256=deadbeef', 'pending',  now() + interval '2 hours');

insert into public.bsk_audit_logs (tenant_id, actor_id, action, target_type, target_id) values
  ('10000000-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'TENANT_CREATED', 'tenant', 'tenant-alpha');

-- 4. Test atomic UPI confirmation RPC (as owner/service_role)
do $$
declare
  v_res jsonb;
  v_rejected boolean := false;
  v_cancelled_rejected boolean := false;
  v_expired integer;
  v_claimed integer;
begin
  -- Amount mismatch must return structured error AND persist audit row
  v_res := public.bsk_confirm_upi_payment(
    '00000000-0000-4000-8000-000000000011',
    'pay_bad',
    12599,
    'razorpay',
    'evt_bad_amount',
    '{}'::jsonb
  );
  if (v_res->>'ok')::boolean <> false or v_res->>'code' <> 'AMOUNT_MISMATCH' then
    raise exception 'FAIL: expected AMOUNT_MISMATCH result, got %', v_res;
  end if;
  if not exists (select 1 from public.bsk_webhook_events where event_id = 'evt_bad_amount' and status = 'AMOUNT_MISMATCH') then
    raise exception 'FAIL: expected AMOUNT_MISMATCH audit event to persist';
  end if;

  -- NULL amount must be rejected (cannot bypass <>)
  v_res := public.bsk_confirm_upi_payment(
    '00000000-0000-4000-8000-000000000011',
    'pay_null',
    null,
    'razorpay',
    'evt_null_amount',
    '{}'::jsonb
  );
  if (v_res->>'ok')::boolean <> false or v_res->>'code' <> 'AMOUNT_MISMATCH' then
    raise exception 'FAIL: expected AMOUNT_MISMATCH for NULL amount, got %', v_res;
  end if;

  -- Valid confirmation -> token #1
  v_res := public.bsk_confirm_upi_payment(
    '00000000-0000-4000-8000-000000000011',
    'pay_alpha_1',
    12600,
    'razorpay',
    'evt_alpha_1',
    '{}'::jsonb
  );
  if (v_res->>'duplicate')::boolean <> false or (v_res->>'token_number')::integer <> 1 then
    raise exception 'FAIL: expected token #1 non-duplicate, got %', v_res;
  end if;

  -- Replay same event_id on DIFFERENT order must be rejected
  v_res := public.bsk_confirm_upi_payment(
    '00000000-0000-4000-8000-000000000012',
    'pay_alpha_1',
    5000,
    'razorpay',
    'evt_alpha_1',
    '{}'::jsonb
  );
  if (v_res->>'ok')::boolean <> false or v_res->>'code' <> 'EVENT_ID_ORDER_MISMATCH' then
    raise exception 'FAIL: expected EVENT_ID_ORDER_MISMATCH on cross-order replay, got %', v_res;
  end if;

  -- Replay same event_id -> duplicate=true, same token #1
  v_res := public.bsk_confirm_upi_payment(
    '00000000-0000-4000-8000-000000000011',
    'pay_alpha_1',
    12600,
    'razorpay',
    'evt_alpha_1',
    '{}'::jsonb
  );
  if (v_res->>'duplicate')::boolean <> true or (v_res->>'token_number')::integer <> 1 then
    raise exception 'FAIL: expected idempotent duplicate token #1, got %', v_res;
  end if;

  -- Second order on same tenant -> token #2
  v_res := public.bsk_confirm_upi_payment(
    '00000000-0000-4000-8000-000000000012',
    'pay_alpha_2',
    5000,
    'cashfree',
    'evt_alpha_2',
    '{}'::jsonb
  );
  if (v_res->>'token_number')::integer <> 2 then
    raise exception 'FAIL: expected sequential token #2, got %', v_res;
  end if;

  -- Cancelled order must return structured error AND persist audit row
  v_res := public.bsk_confirm_upi_payment(
    '00000000-0000-4000-8000-000000000013',
    'pay_cancelled',
    3000,
    'razorpay',
    'evt_cancelled',
    '{}'::jsonb
  );
  if (v_res->>'ok')::boolean <> false or v_res->>'code' <> 'ORDER_NOT_PAYABLE' then
    raise exception 'FAIL: expected ORDER_NOT_PAYABLE for cancelled order, got %', v_res;
  end if;

  -- Expiry sweeps only past-due PENDING_PAYMENT orders
  v_expired := public.bsk_expire_stale_orders();
  if v_expired <> 1 then
    raise exception 'FAIL: expected exactly 1 expired order, got %', v_expired;
  end if;

  -- SKIP LOCKED outbox claim takes only the 1 due entry (ignores future quiet-hours entry)
  select count(*) into v_claimed from public.bsk_claim_outbox_batch(null);
  if v_claimed <> 1 then
    raise exception 'FAIL: expected exactly 1 claimed outbox row, got %', v_claimed;
  end if;
end $$;

-- 5. Switch to non-superuser role and verify cross-tenant RLS isolation + append-only audit logs
set local role bsk_app;

-- Anonymous: zero rows everywhere
do $$
declare
  v_count integer;
begin
  select count(*) into v_count from public.bsk_orders;
  if v_count <> 0 then raise exception 'FAIL: anon saw % orders', v_count; end if;

  select count(*) into v_count from public.bsk_tenants;
  if v_count <> 0 then raise exception 'FAIL: anon saw % tenants', v_count; end if;

  select count(*) into v_count from public.bsk_webhook_events;
  if v_count <> 0 then raise exception 'FAIL: anon saw % webhook events', v_count; end if;
end $$;

-- Tenant Beta OWNER: sees ONLY Beta's 1 order, 0 Alpha rows, 0 webhook events
select set_config('app.current_user_id', 'bbbbbbbb-0000-4000-8000-000000000002', true);
select set_config('app.current_user_role', 'OWNER', true);
select set_config('app.current_tenant_id', '20000000-0000-4000-8000-000000000002', true);

do $$
declare
  v_count integer;
begin
  select count(*) into v_count from public.bsk_orders;
  if v_count <> 1 then raise exception 'FAIL: Beta expected 1 order, saw %', v_count; end if;

  select count(*) into v_count from public.bsk_tenants;
  if v_count <> 1 then raise exception 'FAIL: Beta expected 1 tenant, saw %', v_count; end if;

  select count(*) into v_count from public.bsk_outbox_entries;
  if v_count <> 0 then raise exception 'FAIL: Beta expected 0 outbox entries, saw %', v_count; end if;

  select count(*) into v_count from public.bsk_webhook_events;
  if v_count <> 0 then raise exception 'FAIL: Beta expected 0 webhook events, saw %', v_count; end if;

  select count(*) into v_count from public.bsk_audit_logs;
  if v_count <> 0 then raise exception 'FAIL: Beta expected 0 audit logs, saw %', v_count; end if;
end $$;

-- Tenant Alpha OWNER: sees Alpha's audit log but CANNOT update or delete it
select set_config('app.current_user_id', 'aaaaaaaa-0000-4000-8000-000000000001', true);
select set_config('app.current_user_role', 'OWNER', true);
select set_config('app.current_tenant_id', '10000000-0000-4000-8000-000000000001', true);

do $$
declare
  v_count integer;
begin
  select count(*) into v_count from public.bsk_audit_logs;
  if v_count <> 1 then raise exception 'FAIL: Alpha expected 1 audit log, saw %', v_count; end if;

  update public.bsk_audit_logs set action = 'TAMPERED';
  get diagnostics v_count = row_count;
  if v_count <> 0 then raise exception 'FAIL: audit log UPDATE affected % rows', v_count; end if;

  delete from public.bsk_audit_logs;
  get diagnostics v_count = row_count;
  if v_count <> 0 then raise exception 'FAIL: audit log DELETE affected % rows', v_count; end if;

  -- Alpha MUST NOT be able to forge an audit log for Beta
  begin
    insert into public.bsk_audit_logs (tenant_id, actor_id, action, target_type, target_id)
    values ('20000000-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', 'FORGED', 'tenant', 'tenant-beta');
    raise exception 'FAIL: cross-tenant audit log forgery succeeded';
  exception when insufficient_privilege then
    null;
  end;
end $$;

\echo 'PASS: All @bharat-saas-kit/pg-rls RLS isolation and atomic RPC checks succeeded.'
rollback;
