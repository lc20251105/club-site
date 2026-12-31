-- 14 儲值（辦卡）。餘額分本金與贈送金；每一次變動都是 wallet_txns 的一列（只增不改），
-- 只能經由本檔的 security definer 函式變動。儲值付款的訂單，取消／退款時由觸發器自動原路退回（只退一次）。

alter table public.club_settings add column wallet_terms text not null default '儲值金僅限本俱樂部使用。退款方式與其他規定請洽 LINE 客服。' check (length(wallet_terms) <= 1000);
grant update (wallet_terms) on public.club_settings to authenticated;

create table public.wallet_plans (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs on delete cascade,
  name text not null check (btrim(name) <> '' and length(name) <= 40),
  pay_amount int not null check (pay_amount between 1 and 1000000),
  bonus_amount int not null default 0 check (bonus_amount between 0 and 1000000),
  active boolean not null default true,
  note text not null default '' check (length(note) <= 200),
  sort int not null default 0,
  created_at timestamptz not null default now()
);
create table public.wallets (
  club_id uuid not null,
  customer_id uuid not null,
  principal int not null default 0 check (principal >= 0),   -- 本金
  bonus int not null default 0 check (bonus >= 0),           -- 贈送金
  updated_at timestamptz not null default now(),
  primary key (club_id, customer_id),
  foreign key (customer_id, club_id) references public.customers (id, club_id)
);
create table public.wallet_topups (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null,
  customer_id uuid not null,
  plan_id uuid references public.wallet_plans on delete set null,
  plan_name text not null,
  pay_amount int not null check (pay_amount between 1 and 1000000),
  bonus_amount int not null check (bonus_amount between 0 and 1000000),
  source text not null check (source in ('customer','staff')),
  method_id uuid references public.payment_methods on delete set null,
  report text not null default '',
  images text[] not null default '{}',
  status text not null default '已回報' check (status in ('已回報','已入帳','已拒絕')),
  reason text not null default '',
  handler text not null default '',
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  foreign key (customer_id, club_id) references public.customers (id, club_id)
);
create index on public.wallet_topups (club_id, status);
create table public.wallet_txns (
  id bigint generated always as identity primary key,
  club_id uuid not null,
  customer_id uuid not null,
  at timestamptz not null default now(),
  type text not null check (type in ('topup','bonus','spend','refund_to_wallet','cash_refund','adjust')),
  principal_delta int not null default 0,
  bonus_delta int not null default 0,
  principal_after int not null,
  bonus_after int not null,
  order_id uuid references public.orders on delete set null,
  topup_id uuid references public.wallet_topups on delete set null,
  actor text not null,
  actor_id uuid,
  note text not null default '',
  foreign key (customer_id, club_id) references public.customers (id, club_id)
);
create index on public.wallet_txns (club_id, customer_id, id);

alter table public.order_bills
  add column wallet boolean not null default false,          -- 用儲值餘額付款
  add column wallet_principal int not null default 0 check (wallet_principal >= 0),
  add column wallet_bonus int not null default 0 check (wallet_bonus >= 0),
  add column wallet_refunded_at timestamptz;                 -- 已退回儲值（只會退一次）

revoke all on public.wallet_plans, public.wallets, public.wallet_topups, public.wallet_txns from public, anon, authenticated;
alter table public.wallet_plans enable row level security;
alter table public.wallets enable row level security;
alter table public.wallet_topups enable row level security;
alter table public.wallet_txns enable row level security;
grant select on public.wallet_plans to anon, authenticated;
grant insert, update, delete on public.wallet_plans to authenticated;
grant select on public.wallets, public.wallet_topups, public.wallet_txns to authenticated;
create policy wallet_plans_read on public.wallet_plans for select using (active or app.is_staff(club_id));
create policy wallet_plans_owner on public.wallet_plans for all to authenticated using (app.has_role(club_id,'owner')) with check (app.has_role(club_id,'owner'));
create policy wallets_read on public.wallets for select to authenticated using (app.is_staff(club_id) or app.is_my_customer(customer_id));
create policy wallet_topups_read on public.wallet_topups for select to authenticated using (app.is_staff(club_id) or app.is_my_customer(customer_id));
create policy wallet_txns_read on public.wallet_txns for select to authenticated using (app.is_staff(club_id) or app.is_my_customer(customer_id));

/* ── 唯一的餘額變動入口：鎖住錢包那一列，不准變成負數，寫一列流水帳 ── */
create function app.wallet_apply(p_club uuid, p_customer uuid, p_type text, p_principal int, p_bonus int, p_order uuid, p_topup uuid, p_note text, p_actor text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare w wallets;
begin
  insert into wallets (club_id, customer_id) values (p_club, p_customer) on conflict do nothing;
  select * into w from wallets where club_id = p_club and customer_id = p_customer for update;
  if w.principal + p_principal < 0 or w.bonus + p_bonus < 0 then perform app.fail('儲值餘額不足'); end if;
  update wallets set principal = principal + p_principal, bonus = bonus + p_bonus, updated_at = now() where club_id = p_club and customer_id = p_customer;
  insert into wallet_txns (club_id, customer_id, type, principal_delta, bonus_delta, principal_after, bonus_after, order_id, topup_id, actor, actor_id, note)
  values (p_club, p_customer, p_type, p_principal, p_bonus, w.principal + p_principal, w.bonus + p_bonus, p_order, p_topup, p_actor, auth.uid(), coalesce(p_note,''));
end $$;

/* 下單時扣款：先扣本金再扣贈送金，整筆付清才行；之後等同「會計已確認收款」 */
create function app.wallet_pay(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders; v_due int; w wallets; v_p int; v_b int; v_actor text;
begin
  select * into o from orders where id = p_order;
  select due into v_due from order_bills where order_id = p_order;
  v_actor := app.cust_actor(o.club_id);
  select * into w from wallets where club_id = o.club_id and customer_id = o.customer_id for update;
  if coalesce(w.principal,0) + coalesce(w.bonus,0) < v_due then perform app.fail('儲值餘額不足'); end if;
  v_p := least(coalesce(w.principal,0), v_due); v_b := v_due - v_p;
  if v_due > 0 then perform app.wallet_apply(o.club_id, o.customer_id, 'spend', -v_p, -v_b, p_order, null, '訂單 ' || o.order_no, v_actor); end if;
  update order_bills set wallet = true, wallet_principal = v_p, wallet_bonus = v_b, pay_status = '已收款' where order_id = p_order;
  update order_finance set received = v_due where order_id = p_order;
  perform app.log(p_order, v_actor, '以儲值餘額付款');
  perform app.notify_customer(p_order, '訂單 ' || o.order_no || ' 已用儲值餘額付款');
  perform app.notify_roles(p_order, '{accountant,owner}', '訂單 ' || o.order_no || ' 已用儲值餘額付款');
  perform app.settle_full(p_order, v_actor);
  perform app.recalc(p_order);
end $$;

create function app.wallet_refund(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare b order_bills; o orders;
begin
  select * into b from order_bills where order_id = p_order for update;
  if not found or not b.wallet or b.wallet_refunded_at is not null then return; end if;
  select * into o from orders where id = p_order;
  update order_bills set wallet_refunded_at = now(), pay_status = '已退款' where order_id = p_order;
  update order_finance set received = 0 where order_id = p_order;
  if b.wallet_principal + b.wallet_bonus > 0 then
    perform app.wallet_apply(o.club_id, o.customer_id, 'refund_to_wallet', b.wallet_principal, b.wallet_bonus, p_order, null, '訂單 ' || o.order_no || ' 退回', app.actor(o.club_id));
    perform app.log(p_order, app.actor(o.club_id), '款項退回儲值餘額');
  end if;
end $$;

/* 取消（任何路徑：顧客、客服、老闆、爭議裁定）→ 退回；已退回的訂單不能復活 */
create function app.wallet_on_order() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_when = 'BEFORE' then
    if old.status = '已取消' and new.status <> '已取消' and exists (select 1 from order_bills where order_id = new.id and wallet_refunded_at is not null) then
      perform app.fail('這張單的儲值金已退回，不能恢復，請重新下單');
    end if;
    return new;
  end if;
  if new.status = '已取消' and old.status <> '已取消' then perform app.wallet_refund(new.id); end if;
  return null;
end $$;
create trigger wallet_guard_order before update of status on public.orders for each row execute function app.wallet_on_order();
create trigger wallet_refund_order after update of status on public.orders for each row execute function app.wallet_on_order();

/* 儲值訂單的帳：付款狀態只能改成「已退款」；金額只會因取消指定費而變少，差額同一交易退回 */
create function app.wallet_on_bill() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders; diff int; db int; dp int;
begin
  if tg_when = 'BEFORE' then
    if old.wallet then
      if not new.wallet or new.pay_method_id is distinct from old.pay_method_id or new.due > old.due
         or (new.pay_status <> old.pay_status and new.pay_status <> '已退款') then
        perform app.fail('儲值付款的訂單不能改付款方式、付款狀態或加價（只能標記已退款或取消訂單）');
      end if;
    end if;
    return new;
  end if;
  if not new.wallet then return null; end if;
  if new.pay_status = '已退款' and old.pay_status <> '已退款' then perform app.wallet_refund(new.order_id); return null; end if;
  if new.due < old.due and new.wallet_refunded_at is null then
    select * into o from orders where id = new.order_id;
    diff := old.due - new.due; db := least(diff, new.wallet_bonus); dp := diff - db;   -- 退回順序與扣款相反
    update order_bills set wallet_principal = wallet_principal - dp, wallet_bonus = wallet_bonus - db where order_id = new.order_id;
    update order_finance set received = new.due where order_id = new.order_id;
    perform app.wallet_apply(o.club_id, o.customer_id, 'refund_to_wallet', dp, db, new.order_id, null, '訂單 ' || o.order_no || ' 金額減少，退回差額', app.actor(o.club_id));
  end if;
  return null;
end $$;
create trigger wallet_guard_bill before update on public.order_bills for each row execute function app.wallet_on_bill();
create trigger wallet_adjust_bill after update of due, pay_status on public.order_bills for each row execute function app.wallet_on_bill();

create function app.wallet_on_finance() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare b order_bills;
begin
  select * into b from order_bills where order_id = new.order_id;
  if b.wallet and new.received <> (case when b.wallet_refunded_at is null then b.due else 0 end) then
    perform app.fail('儲值付款的訂單不能改實收金額');
  end if;
  return new;
end $$;
create trigger wallet_guard_finance before update of received on public.order_finance for each row when (new.received is distinct from old.received) execute function app.wallet_on_finance();

/* ── 顧客申請儲值 → 會計／老闆確認 ── */
create function app.notify_club(p_club uuid, p_roles text[], p_text text) returns void language sql security definer set search_path = public, pg_temp as
$$ insert into notifications (club_id, user_id, audience, text)
   select m.club_id, m.user_id, (select r from unnest(p_roles) with ordinality u(r, n) where r = any(m.roles) order by n limit 1), p_text
   from memberships m where m.club_id = p_club and m.active and m.roles && p_roles $$;
create function app.notify_wallet(p_club uuid, p_customer uuid, p_text text) returns void language sql security definer set search_path = public, pg_temp as
$$ insert into notifications (club_id, user_id, audience, text) select p_club, user_id, 'customer', p_text from customers where id = p_customer and user_id is not null $$;

create function public.request_topup(p_club uuid, p_plan uuid, p_method uuid, p_report text, p_images text[] default '{}')
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare c customers; pl wallet_plans; v_id uuid; prefix text;
begin
  if auth.uid() is null or not app.is_member(p_club) then perform app.deny(); end if;
  select * into c from customers where club_id = p_club and user_id = auth.uid() for update;
  if not found then perform app.fail('請先填寫顧客資料'); end if;
  select * into pl from wallet_plans where id = p_plan and club_id = p_club and active;
  if not found then perform app.fail('找不到這個儲值方案'); end if;
  if not exists (select 1 from payment_methods where id = p_method and club_id = p_club and active) then perform app.fail('付款方式不存在'); end if;
  if btrim(coalesce(p_report,'')) = '' then perform app.fail('請填寫末五碼或說明'); end if;
  prefix := p_club || '/topups/' || c.id || '/';
  if coalesce(cardinality(p_images),0) > 3 then perform app.fail('截圖最多 3 張'); end if;
  if exists (select 1 from unnest(coalesce(p_images,'{}')) u where u is null or not starts_with(u, prefix) or length(u) = length(prefix) or u like '%..%') then perform app.fail('截圖路徑不正確'); end if;
  if (select count(*) from wallet_topups where club_id = p_club and customer_id = c.id and status = '已回報') >= 3 then perform app.fail('你已經有 3 筆儲值等待確認'); end if;
  insert into wallet_topups (club_id, customer_id, plan_id, plan_name, pay_amount, bonus_amount, source, method_id, report, images)
  values (p_club, c.id, pl.id, pl.name, pl.pay_amount, pl.bonus_amount, 'customer', p_method, left(btrim(p_report),60), coalesce(p_images,'{}')) returning id into v_id;
  perform app.notify_club(p_club, '{accountant,owner}', '顧客 ' || coalesce(nullif(c.nick,''),'（未命名）') || ' 回報儲值 ' || app.money(pl.pay_amount) || '，待確認');
  return v_id;
end $$;

create function app.credit_topup(p_id uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare t wallet_topups; v_actor text;
begin
  select * into t from wallet_topups where id = p_id;
  v_actor := app.actor(t.club_id);
  update wallet_topups set status = '已入帳', decided_at = now(), handler = v_actor where id = p_id;
  perform app.wallet_apply(t.club_id, t.customer_id, 'topup', t.pay_amount, 0, null, p_id, t.plan_name, v_actor);
  if t.bonus_amount > 0 then perform app.wallet_apply(t.club_id, t.customer_id, 'bonus', 0, t.bonus_amount, null, p_id, t.plan_name, v_actor); end if;
  perform app.notify_wallet(t.club_id, t.customer_id, '儲值 ' || app.money(t.pay_amount) || ' 已入帳' || case when t.bonus_amount > 0 then '，另贈 ' || app.money(t.bonus_amount) else '' end);
end $$;

/* 鎖住申請那一列：同時按兩次只會入帳一次 */
create function app.lock_topup(p_id uuid) returns public.wallet_topups language plpgsql security definer set search_path = public, pg_temp as $$
declare t wallet_topups;
begin
  if auth.uid() is null then perform app.deny(); end if;
  select * into t from wallet_topups where id = p_id for update;
  if not found or not app.has_role(t.club_id, 'accountant', 'owner') then perform app.deny(); end if;
  if t.status <> '已回報' then perform app.fail('這筆儲值已經處理過了'); end if;
  return t;
end $$;
create function public.confirm_topup(p_id uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare t wallet_topups := app.lock_topup(p_id);
begin
  perform app.credit_topup(t.id);
end $$;
create function public.reject_topup(p_id uuid, p_reason text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare t wallet_topups := app.lock_topup(p_id);
begin
  if btrim(coalesce(p_reason,'')) = '' then perform app.fail('請寫退回原因'); end if;
  update wallet_topups set status = '已拒絕', reason = left(btrim(p_reason),200), decided_at = now(), handler = app.actor(t.club_id) where id = p_id;
  perform app.notify_wallet(t.club_id, t.customer_id, '儲值 ' || app.money(t.pay_amount) || ' 沒有通過：' || left(btrim(p_reason),200));
end $$;

/* ── 員工動作（只有會計、老闆） ── */
create function app.wallet_staff(p_club uuid, p_customer uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform app.require_role(p_club, 'accountant', 'owner');
  if not exists (select 1 from customers where id = p_customer and club_id = p_club) then perform app.fail('找不到顧客'); end if;
end $$;

-- 代客儲值：帶方案，或自訂金額＋贈送金。視為已收到現金
create function public.staff_topup(p_club uuid, p_customer uuid, p_plan uuid default null, p_amount int default null, p_bonus int default 0, p_method uuid default null, p_note text default '')
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare pl wallet_plans; v_id uuid; v_amount int := p_amount; v_bonus int := coalesce(p_bonus,0); v_name text := '自訂儲值';
begin
  perform app.wallet_staff(p_club, p_customer);
  if p_plan is not null then
    select * into pl from wallet_plans where id = p_plan and club_id = p_club;
    if not found then perform app.fail('找不到這個儲值方案'); end if;
    v_amount := pl.pay_amount; v_bonus := pl.bonus_amount; v_name := pl.name;
  end if;
  if v_amount is null or v_amount < 1 or v_amount > 1000000 or v_bonus < 0 or v_bonus > 1000000 then perform app.fail('儲值金額不正確'); end if;
  if p_method is not null and not exists (select 1 from payment_methods where id = p_method and club_id = p_club) then perform app.fail('付款方式不存在'); end if;
  insert into wallet_topups (club_id, customer_id, plan_id, plan_name, pay_amount, bonus_amount, source, method_id, report)
  values (p_club, p_customer, p_plan, v_name, v_amount, v_bonus, 'staff', p_method, left(btrim(coalesce(p_note,'')),60)) returning id into v_id;
  perform app.credit_topup(v_id);
  return v_id;
end $$;

-- 現金退款：只能退本金；p_forfeit 勾了才把贈送金一併收回
create function public.wallet_cash_refund(p_club uuid, p_customer uuid, p_amount int, p_forfeit boolean default false, p_note text default '')
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare w wallets;
begin
  perform app.wallet_staff(p_club, p_customer);
  select * into w from wallets where club_id = p_club and customer_id = p_customer for update;
  if p_amount is null or p_amount < 1 or p_amount > coalesce(w.principal,0) then perform app.fail('退款金額要在 1 到剩餘本金之間'); end if;
  perform app.wallet_apply(p_club, p_customer, 'cash_refund', -p_amount, case when p_forfeit then -w.bonus else 0 end, null, null, left(btrim(coalesce(p_note,'')),200), app.actor(p_club));
  perform app.notify_wallet(p_club, p_customer, '儲值已退款 ' || app.money(p_amount));
end $$;

create function public.wallet_adjust(p_club uuid, p_customer uuid, p_principal int, p_bonus int, p_note text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform app.wallet_staff(p_club, p_customer);
  if btrim(coalesce(p_note,'')) = '' then perform app.fail('調整一定要寫原因'); end if;
  if (coalesce(p_principal,0) = 0 and coalesce(p_bonus,0) = 0) or abs(coalesce(p_principal,0)) > 1000000 or abs(coalesce(p_bonus,0)) > 1000000 then perform app.fail('調整金額不正確'); end if;
  perform app.wallet_apply(p_club, p_customer, 'adjust', coalesce(p_principal,0), coalesce(p_bonus,0), null, null, left(btrim(p_note),200), app.actor(p_club));
  perform app.notify_wallet(p_club, p_customer, '儲值餘額有調整：' || left(btrim(p_note),200));
end $$;

/* ── 現金收入與營業額（分開算，儲值收款不算營業額、儲值付款不算現金） ── */
create function public.cash_rows(p_club uuid, p_month text) returns table (date date, kind text, ref text, customer text, amount int)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_from date := (p_month || '-01')::date; v_to date := ((p_month || '-01')::date + interval '1 month - 1 day')::date;
begin
  perform app.require_role(p_club, 'accountant', 'owner');
  return query
  select x.d, x.k, x.r, coalesce(nullif(cu.nick,''), cu.phone), x.a from (
    select (o.created_at at time zone c.timezone)::date d, '訂單收款'::text k, o.order_no r, o.customer_id cid, f.received a, o.created_at t
      from orders o join clubs c on c.id = o.club_id join order_bills b on b.order_id = o.id join order_finance f on f.order_id = o.id
      where o.club_id = p_club and not b.wallet and f.received > 0
    union all
    select (u.decided_at at time zone c.timezone)::date, '儲值收款', u.plan_name, u.customer_id, u.pay_amount, u.decided_at
      from wallet_topups u join clubs c on c.id = u.club_id where u.club_id = p_club and u.status = '已入帳'
    union all
    select (w.at at time zone c.timezone)::date, '現金退款', w.note, w.customer_id, w.principal_delta, w.at
      from wallet_txns w join clubs c on c.id = w.club_id where w.club_id = p_club and w.type = 'cash_refund'
  ) x join customers cu on cu.id = x.cid where x.d between v_from and v_to order by x.t;
end $$;

create function public.money_summary(p_club uuid, p_month text) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_from date := (p_month || '-01')::date; v_to date := ((p_month || '-01')::date + interval '1 month - 1 day')::date; cash jsonb; sales jsonb; owed jsonb;
begin
  perform app.require_role(p_club, 'accountant', 'owner');
  select jsonb_build_object(
    'cash_orders', coalesce(sum(amount) filter (where kind = '訂單收款'),0), 'cash_topups', coalesce(sum(amount) filter (where kind = '儲值收款'),0),
    'cash_refunds', -coalesce(sum(amount) filter (where kind = '現金退款'),0), 'cash_income', coalesce(sum(amount),0)) into cash from public.cash_rows(p_club, p_month);
  select jsonb_build_object('sales', coalesce(sum(f.received),0), 'sales_wallet', coalesce(sum(f.received) filter (where b.wallet),0),
    'sales_bonus', coalesce(sum(b.wallet_bonus) filter (where b.wallet),0)) into sales
    from orders o join clubs c on c.id = o.club_id join order_bills b on b.order_id = o.id join order_finance f on f.order_id = o.id
    where o.club_id = p_club and o.status <> '已取消' and b.pay_status = '已收款' and (o.created_at at time zone c.timezone)::date between v_from and v_to;
  select jsonb_build_object('owed_principal', coalesce(sum(principal),0), 'owed_bonus', coalesce(sum(bonus),0)) into owed from wallets where club_id = p_club;
  return cash || sales || owed;
end $$;

do $$
declare t text;
begin
  foreach t in array array['wallet_plans','wallets','wallet_topups'] loop
    execute format('create constraint trigger %I after insert or update or delete on public.%I deferrable initially deferred for each row execute function app.bump_version()', 'ver_' || t, t);
  end loop;
end $$;

/* ── 下單：多了 pay_with_wallet（其餘與 05 相同） ── */
create or replace function public.create_order(p_club uuid, p_input jsonb) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_manual boolean := (p_input ? 'customer_id') or (p_input ? 'customer_nick');
  v_cust customers; pl plans; sb sub_plans; q jsonb; st text;
  v_qty int := coalesce((p_input->>'qty')::int, 1);
  v_ids uuid[]; v_designate boolean[]; v_date date := (p_input->>'date')::date; v_hour int; v_hours int; v_n int; i int;
  v_from timestamptz; v_to timestamptz; v_method uuid := nullif(p_input->>'pay_method_id','')::uuid;
  v_wallet boolean := coalesce((p_input->>'pay_with_wallet')::boolean, false);
  v_amounts int[]; v_fees int[]; v_due int; v_base numeric; v_no text; v_id uuid; v_day date; v_seq int; v_phone text;
begin
  if auth.uid() is null or not app.is_member(p_club) then perform app.deny(); end if;
  if v_wallet and v_manual then perform app.fail('代客下單不能扣顧客的儲值'); end if;
  if v_manual then
    perform app.require_role(p_club, 'cs', 'owner');
    if p_input ? 'customer_id' then
      select * into v_cust from customers where id = (p_input->>'customer_id')::uuid and club_id = p_club;
      if not found then perform app.fail('找不到顧客'); end if;
    else
      if btrim(coalesce(p_input->>'customer_nick','')) = '' then perform app.fail('請選擇顧客或輸入新顧客暱稱'); end if;
      v_phone := app.phone(p_input->>'customer_phone');
      -- 電話沒驗證過，只沿用「來客」資料，不自動掛到任何帳號
      select * into v_cust from customers where club_id = p_club and user_id is null and phone = v_phone and v_phone <> '' order by created_at limit 1;
      if not found then
        insert into customers (club_id, phone, nick, note) values (p_club, v_phone, left(btrim(p_input->>'customer_nick'),30), 'LINE 來客') returning * into v_cust;
      end if;
    end if;
  else
    select * into v_cust from customers where club_id = p_club and user_id = auth.uid();
    if not found then perform app.fail('請先填寫顧客資料'); end if;
  end if;

  select * into pl from plans where id = (p_input->>'plan_id')::uuid and club_id = p_club and active;
  if not found then perform app.fail('找不到方案'); end if;
  select * into sb from sub_plans where id = (p_input->>'sub_plan_id')::uuid and plan_id = pl.id;
  if not found then perform app.fail('找不到子方案'); end if;
  perform pg_advisory_xact_lock(hashtextextended('customer:' || v_cust.id::text, 0));   -- 限購與未付款上限要排隊
  if app.limit_block(v_cust.id, sb.id) is not null then perform app.fail(app.limit_block(v_cust.id, sb.id)); end if;
  if not v_manual and not v_wallet and (select count(*) from orders o join order_bills b on b.order_id = o.id
       where o.customer_id = v_cust.id and not o.by_staff and o.status not in ('已取消','已結單') and b.pay_status in ('未付款','已回報')) >= 3 then
    perform app.fail('你已經有 3 筆尚未完成付款的訂單，請先付款或取消');
  end if;
  if v_qty < 1 or v_qty > (case when v_manual then 12 else 8 end) then perform app.fail('數量不正確'); end if;
  if v_date is null or coalesce(p_input->>'start','') !~ '^([01][0-9]|2[0-3]):00$' then perform app.fail('請選擇預約日期與時間'); end if;
  if v_wallet then v_method := null; end if;
  if v_method is null and not v_manual and not v_wallet then perform app.fail('請選擇付款方式'); end if;
  if v_method is not null and not exists (select 1 from payment_methods where id = v_method and club_id = p_club and (active or v_manual)) then
    perform app.fail('付款方式不存在'); end if;

  v_ids := array(select nullif(v,'')::uuid from jsonb_array_elements_text(coalesce(p_input->'player_ids','[]')) with ordinality x(v,ord) order by ord);
  v_designate := case when v_manual
    then array(select v::boolean from jsonb_array_elements_text(coalesce(p_input->'designate','[]')) with ordinality x(v,ord) order by ord)
    else array(select x is not null from unnest(v_ids) with ordinality u(x,ord) order by ord) end;
  q := app.quote(p_club, pl.id, sb.id, v_qty, coalesce((p_input->>'team_size')::int, 1), v_ids,
                 array(select v::uuid from jsonb_array_elements_text(coalesce(p_input->'addon_ids','[]')) v), v_designate);
  v_n := (q->>'team_size')::int; v_hours := (q->>'hours')::int;
  v_amounts := array(select v::int from jsonb_array_elements_text(q->'amounts') with ordinality x(v,ord) order by ord);
  v_fees := array(select v::int from jsonb_array_elements_text(q->'fees') with ordinality x(v,ord) order by ord);
  v_due := (q->>'due')::int;
  v_ids := v_ids[1:v_n];
  if v_ids[1] is not null and v_ids[1] = v_ids[2] then perform app.fail('兩個位置不能是同一人'); end if;
  if v_manual and p_input ? 'due_override' and (p_input->>'due_override')::int <> v_due then
    declare parts int[] := app.split(greatest(0, (p_input->>'due_override')::int - (q->>'addon_total')::int - (select sum(x)::int from unnest(v_fees) x)), v_n);
    begin
      for i in 1..v_n loop v_amounts[i] := parts[i] + v_fees[i]; end loop;
      v_due := (select sum(x) from unnest(v_amounts) x) + (q->>'addon_total')::int;
    end;
  end if;

  v_hour := split_part(p_input->>'start', ':', 1)::int;
  if v_hour < app.open_hour(p_club) then v_hour := v_hour + 24; end if;
  v_from := app.ts(p_club, v_date, v_hour); v_to := app.ts(p_club, v_date, v_hour + v_hours);
  perform app.lock_players(v_ids);
  for i in 1..v_n loop
    if v_ids[i] is not null and not exists (select 1 from players where id = v_ids[i] and active) then perform app.fail('這位打手目前未上架'); end if;
    if v_manual then
      if v_ids[i] is not null and app.is_booked(v_ids[i], v_from, v_to) then perform app.fail('有打手該時段已被預約'); end if;
    else
      if v_hour >= app.close_hour(p_club) then perform app.fail('不在營業時段'); end if;
      st := app.slot_state(p_club, v_ids[i], v_date, v_hour, v_hours);
      if st <> 'ok' then perform app.fail('這個時段無法預約（' || case st when 'past' then '已過' when 'off' then '沒上班' when 'full' then '已滿' else '時間不足' end || '）'); end if;
    end if;
  end loop;

  select (now() at time zone timezone)::date into v_day from clubs where id = p_club;
  insert into app.order_counters as c values (p_club, v_day, 1) on conflict (club_id, day) do update set n = c.n + 1 returning n into v_seq;
  v_no := 'A' || to_char(v_day, 'YYYYMMDD') || '-' || lpad(v_seq::text, greatest(3, length(v_seq::text)), '0');
  select commission_pct into v_base from club_private where club_id = p_club;

  insert into orders (club_id, order_no, customer_id, plan_id, plan_name, sub_name, unit, billing, qty, hours, team_size, play_date, start_hour, starts_at, ends_at,
    rules, limit_kind, limit_key, by_staff)
  values (p_club, v_no, v_cust.id, pl.id, pl.name, sb.name, sb.unit, pl.billing, v_qty, v_hours, v_n, v_date, v_hour, v_from, v_to,
    sb.rules, sb.limit_kind, app.limit_key(sb), v_manual) returning id into v_id;
  insert into order_bills (order_id, club_id, addons, addon_total, due, pay_method_id, note)
  values (v_id, p_club, q->'addons', (q->>'addon_total')::int, v_due, v_method, left(coalesce(p_input->>'note',''), 200));
  insert into order_finance (order_id, club_id, base_rate) values (v_id, p_club, v_base);
  for i in 1..v_n loop
    insert into order_slots (order_id, club_id, idx, amount, designate_fee) values (v_id, p_club, i - 1, v_amounts[i], v_fees[i]);
    insert into slot_finance (order_id, idx, club_id, commission_pct) values (v_id, i - 1, p_club, v_base);
    if v_ids[i] is not null then
      perform app.fill(v_id, i - 1, v_ids[i], case when coalesce(v_designate[i], false) then '顧客指定' else '客服指派' end);
    end if;
  end loop;
  perform app.log(v_id, case when v_manual then app.actor(p_club) else app.cust_actor(p_club) end, '建立訂單');
  if v_manual then
    for i in 1..v_n loop
      if v_ids[i] is not null then perform app.log_self(v_id, v_ids[i], 'create_order'); end if;
    end loop;
  end if;
  perform app.notify_roles(v_id, '{cs,owner}', '新訂單 ' || v_no || '（' || pl.name || '）');
  perform app.notify_players(v_id, '你被指定了新訂單 ' || v_no);
  if v_manual then perform app.settle_full(v_id, app.actor(p_club)); end if;
  perform app.recalc(v_id);
  if v_wallet then perform app.wallet_pay(v_id); end if;   -- 餘額不足會整筆退回，訂單不會成立
  return jsonb_build_object('id', v_id, 'order_no', v_no, 'due', v_due);
end $$;

/* ── 帳務表的付款方式顯示儲值拆分（其餘與 08 相同） ── */
create or replace function public.ledger(p_club uuid, p_from date, p_to date) returns table (
  order_id uuid, order_no text, date date, customer text, plan_name text, sub_name text, team_size int, players text,
  due int, received int, pay_method text, pay_status text, rate text, cut int, share int, tip int, note text, status text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform app.require_role(p_club, 'accountant', 'owner');
  return query
  select o.id, o.order_no, (o.created_at at time zone c.timezone)::date, coalesce(nullif(cu.nick,''), cu.phone), o.plan_name, o.sub_name, o.team_size,
    (select string_agg(coalesce(p.name, '待指派'), '、' order by s.idx) from order_slots s left join players p on p.id = s.player_id where s.order_id = o.id),
    b.due, f.received, case when b.wallet then '儲值（本金 ' || b.wallet_principal || '／贈 ' || b.wallet_bonus || '）' else pm.name end, b.pay_status,
    (select string_agg(r, '／' order by first) from (select trim_scale(sf.commission_pct)::text r, min(sf.idx) first from slot_finance sf where sf.order_id = o.id group by 1) x),
    f.cut, f.share, f.tip, b.note, o.status
  from orders o join clubs c on c.id = o.club_id
  join order_bills b on b.order_id = o.id join order_finance f on f.order_id = o.id
  join customers cu on cu.id = o.customer_id left join payment_methods pm on pm.id = b.pay_method_id
  where o.club_id = p_club and (o.created_at at time zone c.timezone)::date between p_from and p_to
  order by o.created_at, o.order_no;
end $$;

/* ── 合併來客：儲值一起併（其餘與 09 相同） ── */
create or replace function public.link_walkin(p_club uuid, p_walkin_customer_id uuid, p_user_id uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare w customers; v_target uuid;
begin
  perform app.require_role(p_club, 'cs', 'owner');
  select * into w from customers where id = p_walkin_customer_id and club_id = p_club and user_id is null for update;
  if not found then perform app.fail('找不到這筆來客資料'); end if;
  if not exists (select 1 from memberships where club_id = p_club and user_id = p_user_id and active) then perform app.fail('這個帳號還沒加入俱樂部或已停用'); end if;
  select id into v_target from customers where club_id = p_club and user_id = p_user_id;
  if v_target is null then
    update customers set user_id = p_user_id, phone = coalesce(app.account_phone(p_user_id), phone) where id = w.id;
    v_target := w.id;
  else
    update orders set customer_id = v_target where customer_id = w.id;
    update reviews set customer_id = v_target where customer_id = w.id;
    /* 來客的儲值一起併過去 */
    update wallet_topups set customer_id = v_target where customer_id = w.id;
    update wallet_txns set customer_id = v_target where customer_id = w.id;
    if exists (select 1 from wallets where club_id = p_club and customer_id = w.id) then
      insert into wallets (club_id, customer_id) values (p_club, v_target) on conflict do nothing;
      update wallets t set principal = t.principal + s.principal, bonus = t.bonus + s.bonus, updated_at = now()
        from wallets s where t.club_id = p_club and t.customer_id = v_target and s.club_id = p_club and s.customer_id = w.id;
      delete from wallets where club_id = p_club and customer_id = w.id;
      insert into wallet_txns (club_id, customer_id, type, principal_after, bonus_after, actor, actor_id, note)
        select p_club, v_target, 'adjust', principal, bonus, app.actor(p_club), auth.uid(), '合併來客資料' from wallets where club_id = p_club and customer_id = v_target;
    end if;
    delete from customers where id = w.id;
  end if;
  perform app.audit(p_club, p_user_id, 'link_walkin', w.nick || ' ' || w.phone);
  return v_target;
end $$;

revoke execute on function app.wallet_apply(uuid, uuid, text, int, int, uuid, uuid, text, text), app.wallet_pay(uuid), app.wallet_refund(uuid), app.wallet_on_order(), app.wallet_on_bill(),
  app.wallet_on_finance(), app.notify_club(uuid, text[], text), app.notify_wallet(uuid, uuid, text), app.credit_topup(uuid), app.lock_topup(uuid), app.wallet_staff(uuid, uuid)
  from public, anon, authenticated;
revoke execute on function public.request_topup(uuid, uuid, uuid, text, text[]), public.confirm_topup(uuid), public.reject_topup(uuid, text),
  public.staff_topup(uuid, uuid, uuid, int, int, uuid, text), public.wallet_cash_refund(uuid, uuid, int, boolean, text), public.wallet_adjust(uuid, uuid, int, int, text),
  public.cash_rows(uuid, text), public.money_summary(uuid, text) from public, anon, authenticated;
grant execute on function public.request_topup(uuid, uuid, uuid, text, text[]), public.confirm_topup(uuid), public.reject_topup(uuid, text),
  public.staff_topup(uuid, uuid, uuid, int, int, uuid, text), public.wallet_cash_refund(uuid, uuid, int, boolean, text), public.wallet_adjust(uuid, uuid, int, int, text),
  public.cash_rows(uuid, text), public.money_summary(uuid, text) to authenticated;
