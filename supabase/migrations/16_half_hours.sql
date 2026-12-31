-- 16 半小時為單位的時數、長單、「預估」字樣用的欄位。
-- 時間一律以「營業日的第幾小時」表示，可帶 .5（13.5 = 13:30；25 = 凌晨 1:00）。

alter table public.club_settings add column long_order_hours double precision not null default 8
  check (long_order_hours between 0.5 and 24 and long_order_hours * 2 = floor(long_order_hours * 2));
grant update (long_order_hours) on public.club_settings to authenticated;
alter table public.club_settings drop constraint club_settings_open_time_check, drop constraint club_settings_close_time_check,
  add constraint club_settings_open_time_check check (open_time ~ '^([01][0-9]|2[0-3]):(00|30)$'),
  add constraint club_settings_close_time_check check (close_time ~ '^([01][0-9]|2[0-3]):(00|30)$');

alter table public.sub_plans add column hours_is_minimum boolean not null default false;   -- 必出大紅類：「預估至少 N 小時」
update public.sub_plans set hours = ceil(hours * 2) / 2 where hours * 2 <> floor(hours * 2);
alter table public.sub_plans add constraint sub_plans_half_hours check (hours * 2 = floor(hours * 2));

alter table public.orders drop constraint orders_hours_check, drop constraint orders_start_hour_check;
alter table public.orders alter column hours type double precision, alter column start_hour type double precision;
alter table public.orders
  add constraint orders_hours_check check (hours > 0 and hours * 2 = floor(hours * 2)),
  add constraint orders_start_hour_check check (start_hour between 0 and 47.5 and start_hour * 2 = floor(start_hour * 2)),
  add column reserved_hours double precision,               -- 實際卡打手時段的長度（長單只卡第一段）
  add column is_long boolean not null default false,
  add column hours_min boolean not null default false;
update public.orders set reserved_hours = hours;
alter table public.orders alter column reserved_hours set not null;

drop function app.open_hour(uuid);
drop function app.close_hour(uuid);
drop function app.ts(uuid, date, int);
drop function app.shift_range(uuid, date);
drop function app.slot_state(uuid, uuid, date, int, int);
drop function public.busy_hours(uuid, date);
drop function public.hall_list(uuid);

create function app.hm(p text) returns double precision language sql immutable as
$$ select split_part(p, ':', 1)::int + split_part(p, ':', 2)::int / 60.0::double precision $$;
create function app.open_hour(p_club uuid) returns double precision language sql stable security definer set search_path = public, pg_temp as
$$ select app.hm(open_time) from club_settings where club_id = p_club $$;
create function app.close_hour(p_club uuid) returns double precision language sql stable security definer set search_path = public, pg_temp as
$$ select case when app.hm(close_time) <= app.hm(open_time) then app.hm(close_time) + 24 else app.hm(close_time) end from club_settings where club_id = p_club $$;
create function app.ts(p_club uuid, p_date date, p_hour double precision) returns timestamptz language sql stable security definer set search_path = public, pg_temp as
$$ select (p_date + make_interval(mins => round(p_hour * 60)::int)) at time zone timezone from clubs where id = p_club $$;
create function app.shift_range(p_player uuid, p_date date) returns double precision[] language plpgsql stable security definer set search_path = public, pg_temp as $$
declare sh jsonb; a double precision; b double precision; op double precision;
begin
  select shifts -> extract(dow from p_date)::int::text, app.open_hour(club_id) into sh, op from players where id = p_player;
  if sh is null or jsonb_typeof(sh) <> 'object' then return null; end if;
  a := app.hm(sh->>'s'); if a < op then a := a + 24; end if;
  b := app.hm(sh->>'e'); while b <= a loop b := b + 24; end loop;
  return array[a, b];
end $$;
-- ok / past / off / full / short（p_player 可為 null = 客服安排）。p_dur 是要卡住的長度
create function app.slot_state(p_club uuid, p_player uuid, p_date date, p_hour double precision, p_dur double precision) returns text language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare r double precision[];
begin
  if app.ts(p_club, p_date, p_hour) <= now() then return 'past'; end if;
  if p_player is null then return 'ok'; end if;
  r := app.shift_range(p_player, p_date);
  if r is null or p_hour < r[1] or p_hour >= r[2] then return 'off'; end if;
  if app.is_booked(p_player, app.ts(p_club, p_date, p_hour), app.ts(p_club, p_date, p_hour + 0.5)) then return 'full'; end if;
  if p_hour + p_dur > least(r[2], app.close_hour(p_club))
     or app.is_booked(p_player, app.ts(p_club, p_date, p_hour), app.ts(p_club, p_date, p_hour + p_dur)) then return 'short'; end if;
  return 'ok';
end $$;

-- 公開：某營業日各打手已被佔用的時段（不含任何顧客資料）
create function public.busy_hours(p_club uuid, p_date date) returns table (player_id uuid, from_hour double precision, to_hour double precision)
language sql stable security definer set search_path = public, pg_temp as $$
  select p.id, (extract(epoch from (o.starts_at - app.ts(p_club, p_date, 0))) / 3600)::double precision,
               (extract(epoch from (o.ends_at - app.ts(p_club, p_date, 0))) / 3600)::double precision
  from players p
  join order_slots s on s.player_id in (select app.same_person(p.id)) or s.invite_player_id in (select app.same_person(p.id))
  join orders o on o.id = s.order_id and o.status <> '已取消'
  where p.club_id = p_club and p.active and o.starts_at < app.ts(p_club, p_date, 48) and o.ends_at > app.ts(p_club, p_date, 0)
$$;

create or replace function app.quote(p_club uuid, p_plan uuid, p_sub uuid, p_qty int, p_team int, p_players uuid[], p_addons uuid[], p_designate boolean[]) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare pl plans; sb sub_plans; pr players; n int; i int; amounts int[] := '{}'; fees int[] := '{}'; base int[]; v_addons jsonb; v_addon_total int; f int; v_h double precision; v_long double precision;
begin
  select * into pl from plans where id = p_plan and club_id = p_club;
  if not found then perform app.fail('找不到方案'); end if;
  select * into sb from sub_plans where id = p_sub and plan_id = p_plan;
  if not found then perform app.fail('找不到子方案'); end if;
  if p_qty is null or p_qty < 1 then perform app.fail('數量不正確'); end if;
  n := case when p_team = 2 and sb.allow_duo and (pl.billing = 'hourly' or sb.price_duo is not null) then 2 else 1 end;
  if pl.billing <> 'hourly' then base := app.split((case when n = 2 then sb.price_duo else sb.price end) * p_qty, n); end if;
  for i in 1..n loop
    pr := null;
    if p_players[i] is not null then
      select * into pr from players where id = p_players[i] and club_id = p_club;
      if not found then perform app.fail('找不到打手'); end if;
    end if;
    f := case when pr.id is not null and coalesce(p_designate[i], false) and pl.billing <> 'hourly' and not sb.free_designate then pr.designate_fee else 0 end;
    fees := fees || f;
    amounts := amounts || (f + case when pl.billing = 'hourly' then coalesce(pr.hourly_rate, sb.price) * p_qty else base[i] end);
  end loop;
  select coalesce(jsonb_agg(jsonb_build_object('name', name, 'price', price) order by sort, name), '[]'), coalesce(sum(price), 0)
    into v_addons, v_addon_total from addons where plan_id = p_plan and id = any(coalesce(p_addons, '{}'));
  v_h := greatest(0.5, ceil(sb.hours * p_qty * 2) / 2);
  select long_order_hours into v_long from club_settings where club_id = p_club;
  return jsonb_build_object('team_size', n, 'amounts', to_jsonb(amounts), 'fees', to_jsonb(fees), 'addons', v_addons, 'addon_total', v_addon_total,
    'due', (select sum(x) from unnest(amounts) x) + v_addon_total, 'rules', sb.rules, 'free_designate', sb.free_designate, 'hours', v_h,
    'hours_min', sb.hours_is_minimum, 'long', v_h > v_long, 'reserved_hours', least(v_h, v_long));
end $$;

/* 與 14 相同，只有時間改成半小時單位、長單只卡第一段 */
create or replace function public.create_order(p_club uuid, p_input jsonb) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_manual boolean := (p_input ? 'customer_id') or (p_input ? 'customer_nick');
  v_cust customers; pl plans; sb sub_plans; q jsonb; st text;
  v_qty int := coalesce((p_input->>'qty')::int, 1);
  v_ids uuid[]; v_designate boolean[]; v_date date := (p_input->>'date')::date; v_hour double precision; v_hours double precision; v_reserved double precision; v_n int; i int;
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
  if v_date is null or coalesce(p_input->>'start','') !~ '^([01][0-9]|2[0-3]):(00|30)$' then perform app.fail('請選擇預約日期與時間'); end if;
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
  v_n := (q->>'team_size')::int; v_hours := (q->>'hours')::double precision; v_reserved := (q->>'reserved_hours')::double precision;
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

  v_hour := app.hm(p_input->>'start');
  if v_hour < app.open_hour(p_club) then v_hour := v_hour + 24; end if;
  v_from := app.ts(p_club, v_date, v_hour); v_to := app.ts(p_club, v_date, v_hour + v_reserved);
  perform app.lock_players(v_ids);
  for i in 1..v_n loop
    if v_ids[i] is not null and not exists (select 1 from players where id = v_ids[i] and active) then perform app.fail('這位打手目前未上架'); end if;
    if v_manual then
      if v_ids[i] is not null and app.is_booked(v_ids[i], v_from, v_to) then perform app.fail('有打手該時段已被預約'); end if;
    else
      if v_hour >= app.close_hour(p_club) then perform app.fail('不在營業時段'); end if;
      st := app.slot_state(p_club, v_ids[i], v_date, v_hour, v_reserved);
      if st <> 'ok' then perform app.fail('這個時段無法預約（' || case st when 'past' then '已過' when 'off' then '沒上班' when 'full' then '已滿' else '時間不足' end || '）'); end if;
    end if;
  end loop;

  select (now() at time zone timezone)::date into v_day from clubs where id = p_club;
  insert into app.order_counters as c values (p_club, v_day, 1) on conflict (club_id, day) do update set n = c.n + 1 returning n into v_seq;
  v_no := 'A' || to_char(v_day, 'YYYYMMDD') || '-' || lpad(v_seq::text, greatest(3, length(v_seq::text)), '0');
  select commission_pct into v_base from club_private where club_id = p_club;

  insert into orders (club_id, order_no, customer_id, plan_id, plan_name, sub_name, unit, billing, qty, hours, team_size, play_date, start_hour, starts_at, ends_at,
    rules, limit_kind, limit_key, by_staff, reserved_hours, is_long, hours_min)
  values (p_club, v_no, v_cust.id, pl.id, pl.name, sb.name, sb.unit, pl.billing, v_qty, v_hours, v_n, v_date, v_hour, v_from, v_to,
    sb.rules, sb.limit_kind, app.limit_key(sb), v_manual,
    v_reserved, (q->>'long')::boolean, (q->>'hours_min')::boolean) returning id into v_id;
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

create or replace function public.update_my_profile(p_club uuid, p_bio text default null, p_tags text[] default null, p_shifts jsonb default null, p_photo_path text default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare me uuid := app.my_player_id(p_club); k text; v jsonb;
begin
  if me is null then perform app.deny(); end if;
  if p_shifts is not null then
    if jsonb_typeof(p_shifts) <> 'object' then perform app.fail('班表格式不正確'); end if;
    for k, v in select * from jsonb_each(p_shifts) loop
      if k !~ '^[0-6]$' or coalesce(v->>'s','') !~ '^([01][0-9]|2[0-3]):(00|30)$' or coalesce(v->>'e','') !~ '^([01][0-9]|2[0-3]):(00|30)$' then
        perform app.fail('班表格式不正確'); end if;
    end loop;
  end if;
  if p_photo_path is not null and p_photo_path <> '' and (not starts_with(p_photo_path, p_club || '/players/' || me || '/') or p_photo_path like '%..%') then
    perform app.fail('照片路徑不正確'); end if;
  update players set bio = left(coalesce(p_bio, bio), 300), tags = coalesce(p_tags, tags), shifts = coalesce(p_shifts, shifts),
    photo_path = coalesce(p_photo_path, photo_path) where id = me;
end $$;

create function public.hall_list(p_club uuid) returns table (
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
    t.amount - app.jsround(t.amount::float8 * pct.p / 100), t.bonus, b.solo,
    (a.amount - app.jsround(a.amount::float8 * pct.p / 100)) + a.bonus, b.amount, b.note,
    case when not exists (select 1 from players where id = me and active) then '帳號未上架，無法接單'
         when not exists (select 1 from order_slots s where s.order_id = o.id and s.player_id = me) and app.clash(o.id, me) then '你這時段有單' end,
    o.reserved_hours, o.is_long, o.hours_min
  from bounties b join orders o on o.id = b.order_id and o.status = '待確認'
  join order_finance f on f.order_id = o.id
  cross join lateral (select coalesce((select commission_pct from player_private where player_id = me), f.base_rate)::float8 p) pct
  cross join lateral (select s.amount, s.bonus from order_slots s where s.order_id = o.id
    order by (s.invite_player_id = me) desc nulls last, (s.player_id is null and s.invite_player_id is null) desc, (s.player_id = me) desc nulls last, s.idx limit 1) t
  cross join lateral (select sum(s.amount)::int amount, sum(s.bonus)::int bonus from order_slots s where s.order_id = o.id) a
  where o.club_id = p_club
  order by o.starts_at;
end $$;

revoke execute on function app.hm(text), app.open_hour(uuid), app.close_hour(uuid), app.ts(uuid, date, double precision), app.shift_range(uuid, date),
  app.slot_state(uuid, uuid, date, double precision, double precision) from public, anon, authenticated;
revoke execute on function public.busy_hours(uuid, date), public.hall_list(uuid) from public, anon, authenticated;
grant execute on function public.busy_hours(uuid, date) to anon, authenticated;
grant execute on function public.hall_list(uuid) to authenticated;
