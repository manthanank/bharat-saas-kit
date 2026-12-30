-- =============================================================================
-- @bharat-saas-kit/pg-rls — 0001_helpers.sql
-- Works on BOTH Supabase (JWT claims) and vanilla PostgreSQL (SET LOCAL GUCs).
-- =============================================================================

create extension if not exists pgcrypto;

create schema if not exists app;
create schema if not exists private;

revoke all on schema private from public;
-- Safe conditional grants for Supabase roles when present
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant usage on schema app to authenticated;
    grant usage on schema private to authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant usage on schema app to service_role;
    grant usage on schema private to service_role;
  end if;
end $$;

-- Current authenticated user UUID from either transaction GUC or Supabase JWT
create or replace function app.current_user_id()
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  v_guc text;
  v_sub text;
begin
  v_guc := nullif(current_setting('app.current_user_id', true), '');
  if v_guc is not null then
    return v_guc::uuid;
  end if;

  v_sub := nullif((current_setting('request.jwt.claims', true)::jsonb ->> 'sub'), '');
  if v_sub is not null then
    return v_sub::uuid;
  end if;

  return null;
exception when others then
  return null;
end;
$$;

-- Current active tenant UUID from transaction GUC or JWT app_metadata.tenant_id
create or replace function app.current_tenant_id()
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  v_guc text;
  v_tid text;
begin
  v_guc := nullif(current_setting('app.current_tenant_id', true), '');
  if v_guc is not null then
    return v_guc::uuid;
  end if;

  v_tid := nullif((current_setting('request.jwt.claims', true)::jsonb -> 'app_metadata' ->> 'tenant_id'), '');
  if v_tid is not null then
    return v_tid::uuid;
  end if;

  return null;
exception when others then
  return null;
end;
$$;

-- Current role text from transaction GUC or JWT app_metadata.role
create or replace function app.current_role_code()
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  v_role text;
begin
  v_role := nullif(current_setting('app.current_user_role', true), '');
  if v_role is not null then
    return upper(v_role);
  end if;

  v_role := nullif((current_setting('request.jwt.claims', true)::jsonb -> 'app_metadata' ->> 'role'), '');
  if v_role is not null then
    return upper(v_role);
  end if;

  return null;
exception when others then
  return null;
end;
$$;

-- Canonical Asia/Kolkata (IST) business date helper
create or replace function app.ist_business_date(p_ts timestamptz default now())
returns date
language sql
immutable
strict
set search_path = ''
as $$
  select (p_ts at time zone 'Asia/Kolkata')::date;
$$;

-- Generic updated_at trigger helper
create or replace function private.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
