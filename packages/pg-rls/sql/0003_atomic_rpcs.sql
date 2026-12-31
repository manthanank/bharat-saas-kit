-- =============================================================================
-- @bharat-saas-kit/pg-rls — 0003_atomic_rpcs.sql
-- Server-side / service_role atomic PostgreSQL RPCs:
--   1. bsk_confirm_upi_payment: idempotent event check, FOR UPDATE lock, exact
--      integer-paise verification, atomic IST daily token counter increment.
--   2. bsk_expire_stale_orders: bulk TTL expiry for unpaid orders.
--   3. bsk_claim_outbox_batch: worker-safe FOR UPDATE SKIP LOCKED claiming.
-- =============================================================================

create or replace function public.bsk_confirm_upi_payment(
  p_order_id uuid,
  p_payment_ref text,
  p_amount_paise integer,
  p_provider text,
  p_event_id text,
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.bsk_orders%rowtype;
  v_today date;
  v_token integer;
  v_existing_event public.bsk_webhook_events%rowtype;
begin
  select * into v_existing_event
  from public.bsk_webhook_events
  where event_id = p_event_id;

  if found then
    if v_existing_event.order_id is distinct from p_order_id then
      return jsonb_build_object(
        'ok', false,
        'duplicate', true,
        'code', 'EVENT_ID_ORDER_MISMATCH',
        'error', 'Event ID was already recorded for a different order'
      );
    end if;
    if v_existing_event.status <> 'CONFIRMED' and v_existing_event.status <> 'DUPLICATE_ALREADY_PAID' then
      return jsonb_build_object(
        'ok', false,
        'duplicate', true,
        'code', v_existing_event.status,
        'error', format('Event ID was previously rejected with status %s', v_existing_event.status)
      );
    end if;
    select * into v_order from public.bsk_orders where id = p_order_id;
    return jsonb_build_object(
      'ok', true,
      'duplicate', true,
      'order_id', p_order_id,
      'token_number', v_order.token_number,
      'status', v_order.status
    );
  end if;

  select * into v_order
  from public.bsk_orders
  where id = p_order_id
  for update;

  if not found then
    insert into public.bsk_webhook_events (provider, event_id, payment_ref, signature_valid, amount_paise, payload, status)
    values (p_provider, p_event_id, p_payment_ref, true, p_amount_paise, p_payload, 'ORDER_NOT_FOUND');
    return jsonb_build_object(
      'ok', false,
      'code', 'ORDER_NOT_FOUND',
      'error', format('Order not found: %s', p_order_id)
    );
  end if;

  if v_order.payment_status = 'PAID' then
    insert into public.bsk_webhook_events (provider, event_id, payment_ref, order_id, signature_valid, amount_paise, payload, status)
    values (p_provider, p_event_id, p_payment_ref, v_order.id, true, p_amount_paise, p_payload, 'DUPLICATE_ALREADY_PAID');
    return jsonb_build_object(
      'ok', true,
      'duplicate', true,
      'order_id', v_order.id,
      'token_number', v_order.token_number,
      'status', v_order.status
    );
  end if;

  if p_amount_paise is null or p_amount_paise <= 0 or p_amount_paise is distinct from v_order.total_paise then
    insert into public.bsk_webhook_events (provider, event_id, payment_ref, order_id, signature_valid, amount_paise, payload, status)
    values (p_provider, p_event_id, p_payment_ref, v_order.id, true, p_amount_paise, p_payload, 'AMOUNT_MISMATCH');
    return jsonb_build_object(
      'ok', false,
      'code', 'AMOUNT_MISMATCH',
      'error', format('Amount mismatch: expected %s, got %s', v_order.total_paise, p_amount_paise)
    );
  end if;

  if v_order.status = 'CANCELLED' or v_order.payment_status = 'REFUNDED' then
    insert into public.bsk_webhook_events (provider, event_id, payment_ref, order_id, signature_valid, amount_paise, payload, status)
    values (p_provider, p_event_id, p_payment_ref, v_order.id, true, p_amount_paise, p_payload, 'ORDER_NOT_PAYABLE');
    return jsonb_build_object(
      'ok', false,
      'code', 'ORDER_NOT_PAYABLE',
      'error', format('Order is in non-payable state: %s', v_order.status)
    );
  end if;

  v_today := app.ist_business_date(now());

  insert into public.bsk_daily_counters (tenant_id, business_date, last_token)
  values (v_order.tenant_id, v_today, 1)
  on conflict (tenant_id, business_date)
  do update set last_token = public.bsk_daily_counters.last_token + 1
  returning last_token into v_token;

  update public.bsk_orders
  set
    business_date = v_today,
    token_number = v_token,
    payment_status = 'PAID',
    status = 'PREPARING',
    payment_ref = p_payment_ref,
    paid_at = now()
  where id = v_order.id
  returning * into v_order;

  insert into public.bsk_webhook_events (provider, event_id, payment_ref, order_id, signature_valid, amount_paise, payload, status)
  values (p_provider, p_event_id, p_payment_ref, v_order.id, true, p_amount_paise, p_payload, 'CONFIRMED');

  return jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'order_id', v_order.id,
    'tenant_id', v_order.tenant_id,
    'token_number', v_order.token_number,
    'business_date', v_order.business_date,
    'status', v_order.status,
    'payment_status', v_order.payment_status,
    'paid_at', v_order.paid_at
  );
end;
$$;

create or replace function public.bsk_expire_stale_orders()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  update public.bsk_orders
  set
    status = 'EXPIRED',
    payment_status = case when payment_status = 'UNPAID' then 'FAILED' else payment_status end
  where status = 'PENDING_PAYMENT'
    and expires_at < now();

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.bsk_claim_outbox_batch(p_limit integer default 20)
returns setof public.bsk_outbox_entries
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  with due as (
    select id
    from public.bsk_outbox_entries
    where (
        status in ('pending', 'retrying')
        and next_retry_at <= now()
      )
      or (
        status = 'processing'
        and (claimed_at is null or claimed_at < now() - interval '5 minutes')
      )
    order by next_retry_at asc
    limit greatest(1, least(coalesce(p_limit, 20), 200))
    for update skip locked
  )
  update public.bsk_outbox_entries o
  set status = 'processing', claimed_at = now()
  from due
  where o.id = due.id
  returning o.*;
end;
$$;

-- Restrict RPC execution strictly to server/service_role
revoke execute on function public.bsk_confirm_upi_payment(uuid, text, integer, text, text, jsonb) from public;
revoke execute on function public.bsk_expire_stale_orders() from public;
revoke execute on function public.bsk_claim_outbox_batch(integer) from public;
