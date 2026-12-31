-- 01 資料表。所有業務表都有 club_id；跨表用複合外鍵，避免 A 俱樂部的列掛到 B 俱樂部。
create schema if not exists app;
-- reset_password 用 pgcrypto；Supabase 上它在 extensions schema
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create table public.clubs (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  timezone text not null default 'Asia/Taipei',
  created_at timestamptz not null default now()
);
create table public.club_settings (   -- 公開的外觀與營業設定
  club_id uuid primary key references public.clubs on delete cascade,
  tagline text not null default '',
  line_id text not null default '',
  look jsonb not null default '{}',
  open_time text not null default '12:00' check (open_time ~ '^([01][0-9]|2[0-3]):00$'),
  close_time text not null default '04:00' check (close_time ~ '^([01][0-9]|2[0-3]):00$'),
  check (open_time <> close_time)
);
create table public.club_private (    -- 抽成設定
  club_id uuid primary key references public.clubs on delete cascade,
  commission_pct numeric(5,2) not null default 18 check (commission_pct between 0 and 100),
  rate_note text not null default '建議 15–20%'
);

create table public.memberships (
  club_id uuid not null references public.clubs on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  roles text[] not null default '{customer}'   -- 一人可多身分；一定含 customer
    check (roles <@ array['customer','player','cs','accountant','owner'] and 'customer' = any(roles)),
  active boolean not null default true,       -- 停用：資料保留，但這家俱樂部的一切權限失效
  deactivated_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (club_id, user_id)
);

create table public.customers (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs on delete cascade,
  user_id uuid references auth.users on delete set null,   -- 空 = LINE 來客，沒有帳號
  phone text not null default '',
  nick text not null default '',
  game_id text not null default '',
  line_id text not null default '',
  note text not null default '',
  created_at timestamptz not null default now(),
  unique (id, club_id),
  unique (club_id, user_id)
);

create table public.players (         -- 公開檔案，不放電話、抽成、帳號
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs on delete cascade,
  name text not null,
  category text not null default '',
  class text not null default '',
  rating numeric(2,1) not null default 5 check (rating between 0 and 5),
  age int check (age is null or age >= 18),
  tags text[] not null default '{}',
  bio text not null default '',
  roles text[] not null default '{}',
  hourly_rate int not null default 300 check (hourly_rate >= 0),
  designate_fee int not null default 0 check (designate_fee >= 0),
  shifts jsonb not null default '{}',   -- {"1":{"s":"18:00","e":"02:00"}}，0=週日
  look jsonb not null default '{}',
  photo_path text not null default '',
  active boolean not null default true,
  unique (id, club_id)
);
create table public.player_private (
  player_id uuid primary key,
  club_id uuid not null,
  user_id uuid references auth.users on delete set null,
  commission_pct numeric(5,2) check (commission_pct between 0 and 100),  -- 空 = 用俱樂部預設
  unique (club_id, user_id),
  foreign key (player_id, club_id) references public.players (id, club_id) on delete cascade
);

create table public.payment_methods (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs on delete cascade,
  name text not null,
  description text not null default '',
  account text not null default '',
  active boolean not null default true,
  sort int not null default 0,
  unique (id, club_id)
);

create table public.plans (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs on delete cascade,
  name text not null,
  icon text not null default 'gift',
  intro text not null default '',
  tags text[] not null default '{}',
  billing text not null default 'flat' check (billing in ('flat','hourly')),
  image_path text not null default '',
  active boolean not null default true,
  sort int not null default 0,
  unique (id, club_id)
);
create table public.sub_plans (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null,
  plan_id uuid not null,
  name text not null,
  price int not null check (price >= 0),          -- 單護總價；計時單 = 基本時薪
  price_duo int check (price_duo >= 0),           -- 雙護總價
  allow_duo boolean not null default false,
  description text not null default '',
  unit text not null default '單',
  hours numeric(5,2) not null default 1 check (hours > 0),
  sort int not null default 0,
  limit_kind text not null default 'none' check (limit_kind in ('none','once_per_customer','monthly_group')),
  limit_group text not null default '',           -- 同組共用額度
  free_designate boolean not null default false,  -- 指定打手不收指定費
  rules text not null default '',                 -- 完成條件（顧客與打手看得到）
  foreign key (plan_id, club_id) references public.plans (id, club_id) on delete cascade
);
create table public.addons (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null,
  plan_id uuid not null,
  name text not null,
  price int not null check (price >= 0),
  sort int not null default 0,
  foreign key (plan_id, club_id) references public.plans (id, club_id) on delete cascade
);

-- 訂單：拆成幾張表，是因為 RLS 只能管「列」，不能管「欄」
create table public.orders (          -- 顧客、該單打手、員工都看得到（不含金額）
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs on delete cascade,
  order_no text not null,
  created_at timestamptz not null default now(),
  customer_id uuid not null,
  plan_id uuid references public.plans on delete set null,
  plan_name text not null,
  sub_name text not null,
  unit text not null,
  billing text not null check (billing in ('flat','hourly')),
  qty int not null check (qty > 0),
  hours int not null check (hours > 0),
  team_size int not null check (team_size in (1,2)),
  play_date date not null,
  start_hour int not null check (start_hour between 0 and 47),  -- 營業日的第幾點（凌晨 = 24 以上）
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default '待確認' check (status in ('待確認','已排定','進行中','待顧客確認','已結單','有爭議','已取消')),
  closed_at timestamptz,
  report_by uuid references public.players,
  report_at timestamptz,
  report_actual text,
  report_note text,
  report_images text[],
  report_result jsonb,                -- 選填的結構化成果（實際哈夫幣、大紅數…）
  rules text not null default '',     -- 下單當下的完成條件
  limit_kind text not null default 'none',
  limit_key text not null default '',
  by_staff boolean not null default false,
  dispute_at timestamptz,
  dispute_reason text,
  dispute_images text[],
  dispute_result text check (dispute_result in ('完成','取消／退款')),
  dispute_note text,
  dispute_by text,
  updated_at timestamptz not null default now(),
  unique (id, club_id),
  unique (club_id, order_no),
  foreign key (customer_id, club_id) references public.customers (id, club_id)
);
create index on public.orders (club_id, status);
create index on public.orders (club_id, created_at);
create index on public.orders (customer_id);

create table public.order_bills (     -- 顧客與員工看得到（打手看不到）
  order_id uuid primary key,
  club_id uuid not null,
  addons jsonb not null default '[]',
  addon_total int not null default 0,
  due int not null check (due >= 0),
  pay_method_id uuid references public.payment_methods on delete set null,
  pay_status text not null default '未付款' check (pay_status in ('未付款','已回報','已收款','已退款')),
  pay_report text not null default '',
  pay_images text[] not null default '{}',
  note text not null default '',
  foreign key (order_id, club_id) references public.orders (id, club_id) on delete cascade
);
create table public.order_finance (   -- 只有會計與老闆
  order_id uuid primary key,
  club_id uuid not null,
  base_rate numeric(5,2) not null,
  received int not null default 0 check (received >= 0),
  cut int not null default 0,
  share int not null default 0,
  bonus int not null default 0,
  cust_tip int not null default 0,
  tip int not null default 0,
  handler text not null default '',
  foreign key (order_id, club_id) references public.orders (id, club_id) on delete cascade
);
create table public.order_slots (
  order_id uuid not null,
  club_id uuid not null,
  idx int not null check (idx in (0,1)),
  player_id uuid,
  source text not null default '' check (source in ('','顧客指定','客服指派','搶單')),
  amount int not null default 0 check (amount >= 0),
  designate_fee int not null default 0,
  bonus int not null default 0 check (bonus >= 0),       -- 懸賞加給
  invite_player_id uuid,
  invite_from_player_id uuid,
  invite_at timestamptz,
  primary key (order_id, idx),
  unique (order_id, player_id),
  foreign key (order_id, club_id) references public.orders (id, club_id) on delete cascade,
  foreign key (player_id, club_id) references public.players (id, club_id),
  foreign key (invite_player_id, club_id) references public.players (id, club_id)
);
create index on public.order_slots (player_id);
create index on public.order_slots (invite_player_id);
create table public.slot_finance (    -- 會計、老闆、該位置的打手本人
  order_id uuid not null,
  idx int not null,
  club_id uuid not null,
  commission_pct numeric(5,2) not null,
  got int not null default 0,
  club_cut int not null default 0,
  player_share int not null default 0,
  extra int not null default 0,
  tip_share int not null default 0,
  primary key (order_id, idx),
  foreign key (order_id, idx) references public.order_slots (order_id, idx) on delete cascade
);
create table public.bounties (        -- 有這一列 = 搶單中
  order_id uuid primary key,
  club_id uuid not null,
  amount int not null default 0 check (amount >= 0),
  note text not null default '',
  solo boolean not null default false,
  posted_at timestamptz not null default now(),
  posted_by text not null default '',
  posted_by_user uuid,
  foreign key (order_id, club_id) references public.orders (id, club_id) on delete cascade
);
create table public.order_events (
  id bigint generated always as identity primary key,
  order_id uuid not null,
  club_id uuid not null,
  at timestamptz not null default now(),
  actor text not null,
  text text not null,
  foreign key (order_id, club_id) references public.orders (id, club_id) on delete cascade
);
create index on public.order_events (order_id);
create table public.tips (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null,
  club_id uuid not null,
  created_at timestamptz not null default now(),
  amount int not null check (amount > 0),
  parts int[] not null,
  method_id uuid references public.payment_methods on delete set null,
  report text not null default '',
  status text not null default '待確認' check (status in ('待確認','已收款')),
  foreign key (order_id, club_id) references public.orders (id, club_id) on delete cascade
);
create table public.reviews (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null,
  order_id uuid,
  customer_id uuid,
  nickname text not null,
  player_id uuid references public.players on delete set null,
  plan_id uuid references public.plans on delete set null,
  stars int not null check (stars between 1 and 5),
  text text not null default '',
  published boolean not null default true,
  created_at timestamptz not null default now(),
  foreign key (order_id, club_id) references public.orders (id, club_id) on delete cascade
);
create unique index on public.reviews (order_id, player_id);
create table public.payouts (        -- 一人一月一列：打手用 player_id，其他員工用 user_id（兩者可都有）
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null,
  player_id uuid,
  user_id uuid,
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  amount int not null,
  paid_at timestamptz not null default now(),
  check (player_id is not null or user_id is not null),
  unique (player_id, month),
  unique (club_id, user_id, month),
  foreign key (player_id, club_id) references public.players (id, club_id) on delete cascade,
  foreign key (club_id, user_id) references public.memberships (club_id, user_id) on delete cascade
);
create table public.staff_applications (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null,
  user_id uuid not null,
  wanted_roles text[] not null,
  note text not null default '',
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  granted_roles text[],
  created_at timestamptz not null default now(),
  reviewed_by uuid,
  reviewed_at timestamptz,
  foreign key (club_id, user_id) references public.memberships (club_id, user_id) on delete cascade
);
create unique index on public.staff_applications (club_id, user_id) where status = 'pending';
create table public.member_pay (     -- 固定薪資設定（金額預設空白）
  club_id uuid not null,
  user_id uuid not null,
  pay_type text not null check (pay_type in ('monthly','hourly','per_order')),
  amount int check (amount >= 0),
  note text not null default '',
  primary key (club_id, user_id),
  foreign key (club_id, user_id) references public.memberships (club_id, user_id) on delete cascade
);
create table public.pay_entries (    -- 時薪／按單：每月輸入的時數或單數
  club_id uuid not null,
  user_id uuid not null,
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  units numeric(8,2) not null default 0 check (units >= 0),
  note text not null default '',
  primary key (club_id, user_id, month),
  foreign key (club_id, user_id) references public.memberships (club_id, user_id) on delete cascade
);
create table public.self_assign_log ( -- 員工把單派給自己（或搶自己發的懸賞）
  id bigint generated always as identity primary key,
  club_id uuid not null,
  order_id uuid not null,
  user_id uuid not null,
  player_id uuid not null,
  action text not null check (action in ('assign','create_order','claim_own_bounty')),
  at timestamptz not null default now(),
  foreign key (order_id, club_id) references public.orders (id, club_id) on delete cascade
);
create table public.account_audit (   -- 帳號管理紀錄（重設密碼、身分、停用、合併來客）
  id bigint generated always as identity primary key,
  club_id uuid not null references public.clubs on delete cascade,
  actor_id uuid not null,
  target_id uuid not null,
  action text not null,
  detail text not null default '',
  at timestamptz not null default now()
);
create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs on delete cascade,
  spent_on date not null,
  item text not null,
  amount int not null check (amount > 0),
  category text not null default '其他',
  note text not null default ''
);
create table public.notifications (
  id bigint generated always as identity primary key,
  club_id uuid not null references public.clubs on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  audience text not null check (audience in ('customer','player','cs','accountant','owner')),
  order_id uuid references public.orders on delete cascade,
  text text not null,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index on public.notifications (user_id, club_id, id desc);
create table app.order_counters (club_id uuid not null, day date not null, n int not null, primary key (club_id, day));

-- 新俱樂部自動帶設定列；新打手自動帶私有列
create function app.on_club_created() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into club_settings (club_id) values (new.id);
  insert into club_private (club_id) values (new.id);
  return new;
end $$;
create trigger club_created after insert on public.clubs for each row execute function app.on_club_created();
create function app.on_player_created() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into player_private (player_id, club_id) values (new.id, new.club_id);
  return new;
end $$;
create trigger player_created after insert on public.players for each row execute function app.on_player_created();
create function app.touch() returns trigger language plpgsql set search_path = public, pg_temp as $$
begin new.updated_at := now(); return new; end $$;
create trigger orders_touch before update on public.orders for each row execute function app.touch();
