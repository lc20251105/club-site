-- 只給本機測試：模擬 Supabase 的角色、auth schema、預設權限。不要套到真的 Supabase。
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email text unique,              -- 正式版登入帳號：<電話>@phone.invalid
  encrypted_password text,
  phone text unique,
  raw_user_meta_data jsonb not null default '{}',
  email_change text default '',
  email_change_token_new text default '',
  email_change_token_current text default '',
  updated_at timestamptz default now()
);
-- 正式版 GoTrue 另外存的登入身分（email 是由 identity_data 產生的欄位）；只模擬用得到的欄位
create table auth.identities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  provider text not null,
  provider_id text not null,
  identity_data jsonb not null,
  email text generated always as (lower(identity_data ->> 'email')) stored,
  updated_at timestamptz default now(),
  unique (provider_id, provider)
);
create function auth.uid() returns uuid language sql stable as
$$ select nullif(nullif(current_setting('request.jwt.claims', true), '')::json ->> 'sub', '')::uuid $$;
create function auth.role() returns text language sql stable as
$$ select nullif(current_setting('request.jwt.claims', true), '')::json ->> 'role' $$;
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
-- Supabase 預設把 public 裡新建的東西全開給這些角色；照樣模擬，才測得出 migrations 有沒有收乾淨
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
create publication supabase_realtime;
