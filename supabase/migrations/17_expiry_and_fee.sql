-- 17 儲值使用期限。系統永遠不會自動扣掉或刪除餘額：過期只是「不能拿來付款」，由老闆／會計延長、退款或調整。
--
-- 每個錢包只有一個 expires_at（null＝無期限）。每次儲值入帳時：
--   這筆沒有期限                        → 無期限
--   原本有餘額而且無期限                → 維持無期限
--   原本有餘額而且有期限                → 取「原期限」與「今天起 N 天」較晚的那個（只會延長）
--   原本沒有餘額                        → 今天起 N 天
-- 期限是當地日期第 N 天的 24:00（該日整天可用）。

alter table public.wallet_plans add column valid_days int check (valid_days between 1 and 3650);
alter table public.wallet_topups add column valid_days int check (valid_days between 1 and 3650);
alter table public.wallets add column expires_at timestamptz;

create function app.day_end(p_club uuid, p_date date) returns timestamptz language sql stable security definer set search_path = public, pg_temp as
$$ select (p_date + 1)::timestamp at time zone timezone from clubs where id = p_club $$;
create function app.expired(p_at timestamptz) returns boolean language sql stable as $$ select p_at is not null and p_at <= now() $$;


/* 以下五個函式與 14 相同，只加上期限 */

create or replace function app.credit_topup(p_id uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare t wallet_topups; v_actor text; w wallets; v_new timestamptz; v_today date;
begin
  select * into t from wallet_topups where id = p_id;
  v_actor := app.actor(t.club_id);
  insert into wallets (club_id, customer_id) values (t.club_id, t.customer_id) on conflict do nothing;
  select * into w from wallets where club_id = t.club_id and customer_id = t.customer_id for update;
  if t.valid_days is not null and not (w.principal + w.bonus > 0 and w.expires_at is null) then
    select (now() at time zone timezone)::date into v_today from clubs where id = t.club_id;
    v_new := app.day_end(t.club_id, v_today + t.valid_days);
    if w.principal + w.bonus > 0 then v_new := greatest(w.expires_at, v_new); end if;
  end if;
  update wallets set expires_at = v_new where club_id = t.club_id and customer_id = t.customer_id;
  update wallet_topups set status = '已入帳', decided_at = now(), handler = v_actor where id = p_id;
  perform app.wallet_apply(t.club_id, t.customer_id, 'topup', t.pay_amount, 0, null, p_id, t.plan_name, v_actor);
  if t.bonus_amount > 0 then perform app.wallet_apply(t.club_id, t.customer_id, 'bonus', 0, t.bonus_amount, null, p_id, t.plan_name, v_actor); end if;
  perform app.notify_wallet(t.club_id, t.customer_id, '儲值 ' || app.money(t.pay_amount) || ' 已入帳' || case when t.bonus_amount > 0 then '，另贈 ' || app.money(t.bonus_amount) else '' end);
end $$;

create or replace function public.request_topup(p_club uuid, p_plan uuid, p_method uuid, p_report text, p_images text[] default '{}')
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
  insert into wallet_topups (club_id, customer_id, plan_id, plan_name, pay_amount, bonus_amount, source, method_id, report, images, valid_days)
  values (p_club, c.id, pl.id, pl.name, pl.pay_amount, pl.bonus_amount, 'customer', p_method, left(btrim(p_report),60), coalesce(p_images,'{}'), pl.valid_days) returning id into v_id;
  perform app.notify_club(p_club, '{accountant,owner}', '顧客 ' || coalesce(nullif(c.nick,''),'（未命名）') || ' 回報儲值 ' || app.money(pl.pay_amount) || '，待確認');
  return v_id;
end $$;

drop function public.staff_topup(uuid, uuid, uuid, int, int, uuid, text);

create function public.staff_topup(p_club uuid, p_customer uuid, p_plan uuid default null, p_amount int default null, p_bonus int default 0, p_method uuid default null, p_note text default '', p_days int default null)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare pl wallet_plans; v_id uuid; v_amount int := p_amount; v_bonus int := coalesce(p_bonus,0); v_name text := '自訂儲值'; v_days int := p_days;
begin
  perform app.wallet_staff(p_club, p_customer);
  if p_plan is not null then
    select * into pl from wallet_plans where id = p_plan and club_id = p_club;
    if not found then perform app.fail('找不到這個儲值方案'); end if;
    v_amount := pl.pay_amount; v_bonus := pl.bonus_amount; v_name := pl.name; v_days := pl.valid_days;
  end if;
  if v_amount is null or v_amount < 1 or v_amount > 1000000 or v_bonus < 0 or v_bonus > 1000000 then perform app.fail('儲值金額不正確'); end if;
  if v_days is not null and (v_days < 1 or v_days > 3650) then perform app.fail('有效天數要在 1 到 3650 之間，或留空'); end if;
  if p_method is not null and not exists (select 1 from payment_methods where id = p_method and club_id = p_club) then perform app.fail('付款方式不存在'); end if;
  insert into wallet_topups (club_id, customer_id, plan_id, plan_name, pay_amount, bonus_amount, source, method_id, report, valid_days)
  values (p_club, p_customer, p_plan, v_name, v_amount, v_bonus, 'staff', p_method, left(btrim(coalesce(p_note,'')),60), v_days) returning id into v_id;
  perform app.credit_topup(v_id);
  return v_id;
end $$;

create or replace function app.wallet_pay(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders; v_due int; w wallets; v_p int; v_b int; v_actor text;
begin
  select * into o from orders where id = p_order;
  select due into v_due from order_bills where order_id = p_order;
  v_actor := app.cust_actor(o.club_id);
  select * into w from wallets where club_id = o.club_id and customer_id = o.customer_id for update;
  if app.expired(w.expires_at) and w.principal + w.bonus > 0 then perform app.fail('儲值已過期，請聯絡客服'); end if;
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
      /* 期限不會因合併而縮短：有餘額的那邊無期限就無期限，兩邊都有期限取較晚的 */
      update wallets t set principal = t.principal + s.principal, bonus = t.bonus + s.bonus, updated_at = now(),
        expires_at = case when s.principal + s.bonus = 0 then t.expires_at when t.principal + t.bonus = 0 then s.expires_at
                          when t.expires_at is null or s.expires_at is null then null else greatest(t.expires_at, s.expires_at) end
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

create or replace function public.money_summary(p_club uuid, p_month text) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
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
  select jsonb_build_object('owed_principal', coalesce(sum(principal),0), 'owed_bonus', coalesce(sum(bonus),0),
    'owed_expired', coalesce(sum(principal + bonus) filter (where app.expired(expires_at)),0)) into owed from wallets where club_id = p_club;
  return cash || sales || owed;
end $$;

drop function public.customer_list(uuid);

create function public.customer_list(p_club uuid) returns table (
  customer_id uuid, user_id uuid, nick text, phone text, game_id text, spent int, order_count int, last_date date, principal int, bonus int, tips int, expires_at timestamptz, expired boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform app.require_role(p_club, 'cs', 'accountant', 'owner');
  return query
  select c.id, c.user_id, c.nick, c.phone, c.game_id, coalesce(s.spent,0), coalesce(s.n,0), s.last,
         coalesce(w.principal,0), coalesce(w.bonus,0), coalesce(t.tips,0),
         w.expires_at, app.expired(w.expires_at) and coalesce(w.principal + w.bonus, 0) > 0
  from customers c
  left join lateral (
    select sum(f.received)::int spent, count(*)::int n, max((o.created_at at time zone k.timezone)::date) last
    from orders o join clubs k on k.id = o.club_id join order_bills b on b.order_id = o.id join order_finance f on f.order_id = o.id
    where o.customer_id = c.id and o.club_id = p_club and o.status <> '已取消' and b.pay_status = '已收款') s on true
  left join wallets w on w.club_id = c.club_id and w.customer_id = c.id
  left join lateral (
    select sum(tp.amount)::int tips from tips tp join orders o on o.id = tp.order_id
    where o.customer_id = c.id and tp.club_id = p_club and tp.status = '已收款' and o.status <> '已取消') t on true
  where c.club_id = p_club
  order by coalesce(s.spent,0) desc, c.created_at, c.id;
end $$;


-- 延長期限（或清除）。只有會計、老闆；寫進儲值紀錄與帳號紀錄
create function public.wallet_set_expiry(p_club uuid, p_customer uuid, p_date date, p_note text default '')
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare w wallets; v_today date; v_tz text; v_new timestamptz; v_text text; v_user uuid;
begin
  perform app.wallet_staff(p_club, p_customer);
  select * into w from wallets where club_id = p_club and customer_id = p_customer for update;
  if not found then perform app.fail('這位顧客沒有儲值紀錄'); end if;
  select timezone into v_tz from clubs where id = p_club;
  v_today := (now() at time zone v_tz)::date;
  if p_date is not null then
    if p_date < v_today or p_date > v_today + 3650 then perform app.fail('期限要在今天以後、10 年以內'); end if;
    v_new := app.day_end(p_club, p_date);
  end if;
  update wallets set expires_at = v_new, updated_at = now() where club_id = p_club and customer_id = p_customer;
  v_text := '使用期限：' || coalesce(to_char((w.expires_at - interval '1 second') at time zone v_tz, 'YYYY-MM-DD'), '無期限')
    || ' → ' || coalesce(to_char(p_date, 'YYYY-MM-DD'), '無期限') || case when btrim(coalesce(p_note,'')) <> '' then '（' || left(btrim(p_note),100) || '）' else '' end;
  insert into wallet_txns (club_id, customer_id, type, principal_after, bonus_after, actor, actor_id, note)
  values (p_club, p_customer, 'adjust', w.principal, w.bonus, app.actor(p_club), auth.uid(), v_text);
  select user_id into v_user from customers where id = p_customer;
  if v_user is not null then perform app.audit(p_club, v_user, 'wallet_expiry', v_text); end if;
  perform app.notify_wallet(p_club, p_customer, '儲值' || v_text);
end $$;

/* ── 指定費要不要抽成：下單當下凍結，之後改設定不影響舊單 ── */
alter table public.club_private add column fee_commissioned boolean not null default true;
grant update (fee_commissioned) on public.club_private to authenticated;
alter table public.order_finance add column fee_commissioned boolean not null default true;
alter table public.slot_finance
  add column fee_commissioned boolean not null default true,
  add column fee_exempt int not null default 0;   -- 這個位置實收裡不抽成的指定費

create function app.freeze_fee_flag() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_table_name = 'order_finance' then
    select fee_commissioned into new.fee_commissioned from club_private where club_id = new.club_id;
  else
    select fee_commissioned into new.fee_commissioned from order_finance where order_id = new.order_id;
  end if;
  return new;
end $$;
create trigger freeze_fee before insert on public.order_finance for each row execute function app.freeze_fee_flag();
create trigger freeze_fee before insert on public.slot_finance for each row execute function app.freeze_fee_flag();


/* 與 04 相同，加上指定費不抽成 */

create or replace function app.recalc(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders; fin order_finance; r record; base int; n int; i int := 0; used int := 0; g int; ex int; c int; dead boolean;
begin
  select * into o from orders where id = p_order;
  select * into fin from order_finance where order_id = p_order;
  dead := o.status = '已取消';
  select coalesce(sum(amount),0), count(*) into base, n from order_slots where order_id = p_order;
  for r in select s.idx, s.amount, s.player_id, s.bonus, s.designate_fee, f.commission_pct, f.fee_commissioned, f.extra, f.tip_share
           from order_slots s join slot_finance f using (order_id, idx) where s.order_id = p_order order by s.idx loop
    i := i + 1;
    g := case when i = n then fin.received - used
              else app.jsround(fin.received::float8 * (case when base <> 0 then r.amount::float8 / base::float8 else 1::float8 / n end)) end;
    used := used + g;
    /* 不抽指定費時：指定費整筆給打手，其餘照抽。實收不足時按比例 */
    ex := case when dead or r.fee_commissioned or r.player_id is null or r.designate_fee = 0 or r.amount = 0 then 0
               else app.jsround(r.designate_fee::float8 * least(1::float8, g::float8 / r.amount::float8)) end;
    c := case when dead then 0 else app.jsround((g - ex)::float8 * r.commission_pct::float8 / 100) end;
    update slot_finance f set got = g, fee_exempt = ex,
      club_cut = c,
      player_share = case when dead or r.player_id is null then 0
                     else g - c + r.bonus + r.extra + r.tip_share end
    where f.order_id = p_order and f.idx = r.idx;
  end loop;
  update order_finance set
    cut = x.cut, share = x.share,
    bonus = case when dead then 0 else x.bonus end,
    cust_tip = case when dead then 0 else x.tips end,
    tip = case when dead then 0 else x.bonus + x.extra + x.tips end
  from (select sum(f.club_cut) cut, sum(f.player_share) share, coalesce(sum(s.bonus) filter (where s.player_id is not null), 0) bonus,
               sum(f.extra) extra, sum(f.tip_share) tips
        from order_slots s join slot_finance f using (order_id, idx) where s.order_id = p_order) x
  where order_finance.order_id = p_order;
  update orders set updated_at = now() where id = p_order;   -- 讓即時訂閱收得到
end $$;

/* 與 16 相同，大廳的「可拿多少」也照指定費設定算 */

create or replace function public.hall_list(p_club uuid) returns table (
  order_id uuid, order_no text, plan_name text, sub_name text, qty int, hours double precision, play_date date, start_hour double precision,
  team_size int, open_count int, taken_by text[], inviting text[], invited boolean, mine boolean,
  take_home int, bonus int, solo boolean, solo_take_home int, bounty_amount int, note text, blocked text, reserved_hours double precision, is_long boolean, hours_min boolean)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare me uuid := app.my_player_id(p_club);
begin
  if me is null then perform app.deny(); end if;
  return query
  select o.id, o.order_no, o.plan_name, o.sub_name, o.qty, o.hours, o.play_date, o.start_hour, o.team_size,
    (select count(*)::int from order_slots s where s.order_id = o.id and s.player_id is null),
    array(select app.pname(s.player_id) from order_slots s where s.order_id = o.id and s.player_id is not null order by s.idx),
    array(select app.pname(s.invite_player_id) from order_slots s where s.order_id = o.id and s.invite_player_id is not null order by s.idx),
    exists (select 1 from order_slots s where s.order_id = o.id and s.invite_player_id = me),
    exists (select 1 from order_slots s where s.order_id = o.id and s.player_id = me),
    t.amount - app.jsround((t.amount - case when f.fee_commissioned then 0 else t.designate_fee end)::float8 * pct.p / 100), t.bonus, b.solo,
    (a.amount - app.jsround((a.amount - case when f.fee_commissioned then 0 else a.fee end)::float8 * pct.p / 100)) + a.bonus, b.amount, b.note,
    case when not exists (select 1 from players where id = me and active) then '帳號未上架，無法接單'
         when not exists (select 1 from order_slots s where s.order_id = o.id and s.player_id = me) and app.clash(o.id, me) then '你這時段有單' end,
    o.reserved_hours, o.is_long, o.hours_min
  from bounties b join orders o on o.id = b.order_id and o.status = '待確認'
  join order_finance f on f.order_id = o.id
  cross join lateral (select coalesce((select commission_pct from player_private where player_id = me), f.base_rate)::float8 p) pct
  cross join lateral (select s.amount, s.bonus, s.designate_fee from order_slots s where s.order_id = o.id
    order by (s.invite_player_id = me) desc nulls last, (s.player_id is null and s.invite_player_id is null) desc, (s.player_id = me) desc nulls last, s.idx limit 1) t
  cross join lateral (select sum(s.amount)::int amount, sum(s.bonus)::int bonus, sum(s.designate_fee)::int fee from order_slots s where s.order_id = o.id) a
  where o.club_id = p_club
  order by o.starts_at;
end $$;


revoke execute on function app.day_end(uuid, date), app.expired(timestamptz), app.freeze_fee_flag() from public, anon, authenticated;
revoke execute on function public.staff_topup(uuid, uuid, uuid, int, int, uuid, text, int), public.wallet_set_expiry(uuid, uuid, date, text), public.customer_list(uuid)
  from public, anon, authenticated;
grant execute on function public.staff_topup(uuid, uuid, uuid, int, int, uuid, text, int), public.wallet_set_expiry(uuid, uuid, date, text), public.customer_list(uuid) to authenticated;
