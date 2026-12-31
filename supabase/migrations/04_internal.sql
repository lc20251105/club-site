-- 04 內部函式（app schema，不對外）。算法逐行對應展示版 orders.js。
create function app.fail(msg text) returns void language plpgsql as $$ begin raise exception '%', msg using errcode = 'P0001'; end $$;
create function app.deny() returns void language plpgsql as $$ begin raise exception '沒有權限' using errcode = '42501'; end $$;
create function app.require_role(p_club uuid, variadic p_roles text[]) returns void language plpgsql stable set search_path = public, pg_temp as
$$ begin if auth.uid() is null or not app.has_role(p_club, variadic p_roles) then perform app.deny(); end if; end $$;

-- Math.round
create function app.jsround(x float8) returns int language sql immutable as $$ select floor(x + 0.5)::int $$;
create function app.split(total int, n int) returns int[] language sql immutable as
$$ select array(select total / n + case when i < total % n then 1 else 0 end from generate_series(0, n - 1) i order by i) $$;
create function app.money(n int) returns text language sql immutable as $$ select '$' || trim(to_char(n, 'FM999,999,999')) $$;
create function app.phone(p text) returns text language sql immutable as
$$ select case when d like '886%' then '0' || substr(d, 4) else d end from (select regexp_replace(coalesce(p,''), '\D', '', 'g') d) x $$;

-- 時間軸上的署名：員工動作用員工身分，顧客動作用暱稱
create function app.cust_actor(p_club uuid) returns text language sql stable security definer set search_path = public, pg_temp as
$$ select coalesce((select nullif(nick,'') from customers where club_id = p_club and user_id = auth.uid()), '顧客') $$;
create function app.actor(p_club uuid) returns text language sql stable security definer set search_path = public, pg_temp as
$$ select case
     when auth.uid() is null then '系統'
     when app.has_role(p_club, 'owner') then '老闆' when app.has_role(p_club, 'cs') then '客服' when app.has_role(p_club, 'accountant') then '會計'
     when app.my_player_id(p_club) is not null then (select name from players where id = app.my_player_id(p_club))
     else app.cust_actor(p_club) end $$;
create function app.pname(p uuid) returns text language sql stable security definer set search_path = public, pg_temp as
$$ select coalesce((select name from players where id = p), '（已移除）') $$;

create function app.log(p_order uuid, p_actor text, p_text text) returns void language sql security definer set search_path = public, pg_temp as
$$ insert into order_events (order_id, club_id, actor, text) select id, club_id, p_actor, p_text from orders where id = p_order $$;

/* ── 通知：每位收件人一列 ── */
-- 一人多身分時只發一則，audience 取清單中第一個符合的身分
create function app.notify_roles(p_order uuid, p_roles text[], p_text text) returns void language sql security definer set search_path = public, pg_temp as
$$ insert into notifications (club_id, user_id, audience, order_id, text)
   select m.club_id, m.user_id, (select r from unnest(p_roles) with ordinality u(r, n) where r = any(m.roles) order by n limit 1), o.id, p_text
   from orders o join memberships m on m.club_id = o.club_id
   where o.id = p_order and m.active and m.roles && p_roles $$;
create function app.notify_player(p_order uuid, p_player uuid, p_text text) returns void language sql security definer set search_path = public, pg_temp as
$$ insert into notifications (club_id, user_id, audience, order_id, text)
   select o.club_id, pp.user_id, 'player', o.id, p_text from orders o join player_private pp on pp.club_id = o.club_id
   where o.id = p_order and pp.player_id = p_player and pp.user_id is not null $$;
create function app.notify_players(p_order uuid, p_text text, p_except uuid default null) returns void language sql security definer set search_path = public, pg_temp as
$$ select app.notify_player(p_order, s.player_id, p_text) from order_slots s
   where s.order_id = p_order and s.player_id is not null and s.player_id is distinct from p_except $$;
create function app.notify_customer(p_order uuid, p_text text) returns void language sql security definer set search_path = public, pg_temp as
$$ insert into notifications (club_id, user_id, audience, order_id, text)
   select o.club_id, c.user_id, 'customer', o.id, p_text from orders o join customers c on c.id = o.customer_id
   where o.id = p_order and c.user_id is not null $$;

/* ── 時段 ── */
create function app.open_hour(p_club uuid) returns int language sql stable security definer set search_path = public, pg_temp as
$$ select split_part(open_time, ':', 1)::int from club_settings where club_id = p_club $$;
create function app.close_hour(p_club uuid) returns int language sql stable security definer set search_path = public, pg_temp as
$$ select case when c <= o then c + 24 else c end from (
     select split_part(close_time, ':', 1)::int c, split_part(open_time, ':', 1)::int o from club_settings where club_id = p_club) x $$;
create function app.ts(p_club uuid, p_date date, p_hour int) returns timestamptz language sql stable security definer set search_path = public, pg_temp as
$$ select (p_date + make_interval(hours => p_hour)) at time zone timezone from clubs where id = p_club $$;

-- 同一個人在兩家俱樂部有兩筆打手資料；撞單要一起看
create function app.same_person(p_player uuid) returns setof uuid language sql stable security definer set search_path = public, pg_temp as
$$ select p_player union
   select b.player_id from player_private a join player_private b on b.user_id = a.user_id where a.player_id = p_player $$;
-- 交易層鎖：避免同一位打手同時被排進兩張重疊的單
create function app.lock_players(p_players uuid[]) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare k uuid;
begin
  for k in select distinct coalesce(pp.user_id, pp.player_id) from player_private pp where pp.player_id = any(p_players) order by 1 loop
    perform pg_advisory_xact_lock(hashtextextended(k::text, 0));
  end loop;
end $$;
create function app.is_booked(p_player uuid, p_from timestamptz, p_to timestamptz, p_except uuid default null) returns boolean language sql volatile security definer set search_path = public, pg_temp as
$$ select exists (
     select 1 from order_slots s join orders o on o.id = s.order_id
     where o.status <> '已取消' and o.id is distinct from p_except and p_from < o.ends_at and o.starts_at < p_to
       and (s.player_id in (select app.same_person(p_player)) or s.invite_player_id in (select app.same_person(p_player)))) $$;
create function app.clash(p_order uuid, p_player uuid) returns boolean language sql volatile security definer set search_path = public, pg_temp as
$$ select app.is_booked(p_player, o.starts_at, o.ends_at, o.id) from orders o where o.id = p_order $$;
create function app.shift_range(p_player uuid, p_date date) returns int[] language plpgsql stable security definer set search_path = public, pg_temp as $$
declare sh jsonb; a int; b int; op int;
begin
  select shifts -> extract(dow from p_date)::int::text, app.open_hour(club_id) into sh, op from players where id = p_player;
  if sh is null or jsonb_typeof(sh) <> 'object' then return null; end if;
  a := split_part(sh->>'s', ':', 1)::int; if a < op then a := a + 24; end if;
  b := split_part(sh->>'e', ':', 1)::int; while b <= a loop b := b + 24; end loop;
  return array[a, b];
end $$;
create function app.on_shift(p_order uuid, p_player uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select coalesce((select o.start_hour >= r[1] and o.start_hour < r[2] from orders o, lateral (select app.shift_range(p_player, o.play_date) r) x where o.id = p_order), false) $$;
-- ok / past / off / full / short（p_player 可為 null = 客服安排）
create function app.slot_state(p_club uuid, p_player uuid, p_date date, p_hour int, p_dur int) returns text language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare r int[];
begin
  if app.ts(p_club, p_date, p_hour) <= now() then return 'past'; end if;
  if p_player is null then return 'ok'; end if;
  r := app.shift_range(p_player, p_date);
  if r is null or p_hour < r[1] or p_hour >= r[2] then return 'off'; end if;
  if app.is_booked(p_player, app.ts(p_club, p_date, p_hour), app.ts(p_club, p_date, p_hour + 1)) then return 'full'; end if;
  if p_hour + p_dur > least(r[2], app.close_hour(p_club))
     or app.is_booked(p_player, app.ts(p_club, p_date, p_hour), app.ts(p_club, p_date, p_hour + p_dur)) then return 'short'; end if;
  return 'ok';
end $$;

/* ── 方案限購（取消的單不算） ── */
create function app.limit_key(p_sub public.sub_plans) returns text language sql immutable as
$$ select coalesce(nullif(p_sub.limit_group, ''), p_sub.id::text) $$;
-- 不能再訂時回傳原因，否則 null
create function app.limit_block(p_customer uuid, p_sub uuid) returns text language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare sb sub_plans;
begin
  select * into sb from sub_plans where id = p_sub;
  if sb.limit_kind = 'none' or p_customer is null then return null; end if;
  if exists (select 1 from orders o where o.customer_id = p_customer and o.status <> '已取消'
             and o.limit_kind = sb.limit_kind and o.limit_key = app.limit_key(sb)
             and (sb.limit_kind = 'once_per_customer'
                  or date_trunc('month', o.created_at at time zone 'Asia/Taipei') = date_trunc('month', now() at time zone 'Asia/Taipei'))) then
    return case sb.limit_kind when 'once_per_customer' then '這個方案每人限一單' else '這個方案每人每月限一單' end;
  end if;
  return null;
end $$;

/* ── 防弊 ── */
-- 呼叫者自己的打手資料是否在這張單上（不看目前有沒有 player 身分）
create function app.holds_slot(p_order uuid) returns boolean language sql volatile security definer set search_path = public, pg_temp as
$$ select exists (select 1 from order_slots s join player_private pp on pp.player_id = s.player_id where s.order_id = p_order and pp.user_id = auth.uid()) $$;
create function app.guard_own_order(p_order uuid, p_club uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if app.holds_slot(p_order) and not app.has_role(p_club, 'owner') then
    raise exception '你有接這張單，不能自己處理，請找其他客服或老闆' using errcode = '42501';
  end if;
end $$;
create function app.log_self(p_order uuid, p_player uuid, p_action text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from player_private where player_id = p_player and user_id = auth.uid()) then return; end if;
  insert into self_assign_log (club_id, order_id, user_id, player_id, action) select club_id, id, auth.uid(), p_player, p_action from orders where id = p_order;
  perform app.log(p_order, app.pname(p_player), case p_action when 'claim_own_bounty' then '接了自己發出的懸賞（已留紀錄）' else '派單給自己（已留紀錄）' end);
end $$;
create function app.check_own_bounty(p_order uuid, p_player uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from bounties where order_id = p_order and posted_by_user = auth.uid()) then
    perform app.log_self(p_order, p_player, 'claim_own_bounty'); end if;
end $$;

/* ── 金額 ── */
create function app.quote(p_club uuid, p_plan uuid, p_sub uuid, p_qty int, p_team int, p_players uuid[], p_addons uuid[], p_designate boolean[]) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare pl plans; sb sub_plans; pr players; n int; i int; amounts int[] := '{}'; fees int[] := '{}'; base int[]; v_addons jsonb; v_addon_total int; f int;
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
  return jsonb_build_object('team_size', n, 'amounts', to_jsonb(amounts), 'fees', to_jsonb(fees), 'addons', v_addons, 'addon_total', v_addon_total,
    'due', (select sum(x) from unnest(amounts) x) + v_addon_total, 'rules', sb.rules, 'free_designate', sb.free_designate, 'hours', greatest(1, ceil(sb.hours * p_qty))::int);
end $$;

/* 實收依各位置應收比例分攤（含加購），尾差給最後一個位置。用 float8 是為了和瀏覽器算出一樣的值 */
create function app.recalc(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders; fin order_finance; r record; base int; n int; i int := 0; used int := 0; g int; dead boolean;
begin
  select * into o from orders where id = p_order;
  select * into fin from order_finance where order_id = p_order;
  dead := o.status = '已取消';
  select coalesce(sum(amount),0), count(*) into base, n from order_slots where order_id = p_order;
  for r in select s.idx, s.amount, s.player_id, s.bonus, f.commission_pct, f.extra, f.tip_share
           from order_slots s join slot_finance f using (order_id, idx) where s.order_id = p_order order by s.idx loop
    i := i + 1;
    g := case when i = n then fin.received - used
              else app.jsround(fin.received::float8 * (case when base <> 0 then r.amount::float8 / base::float8 else 1::float8 / n end)) end;
    used := used + g;
    update slot_finance f set got = g,
      club_cut = case when dead then 0 else app.jsround(g::float8 * r.commission_pct::float8 / 100) end,
      player_share = case when dead or r.player_id is null then 0
                     else g - app.jsround(g::float8 * r.commission_pct::float8 / 100) + r.bonus + r.extra + r.tip_share end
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

/* ── 共用流程 ── */
create function app.lock_order(p_order uuid) returns public.orders language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders;
begin
  if auth.uid() is null then perform app.deny(); end if;
  select * into o from orders where id = p_order for update;
  -- 不是這家俱樂部的人，一律回「沒有權限」，不透露單子是否存在
  if not found or not app.is_member(o.club_id) then perform app.deny(); end if;
  return o;
end $$;

create function app.fill(p_order uuid, p_idx int, p_player uuid, p_source text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update order_slots set player_id = p_player, source = p_source, invite_player_id = null, invite_from_player_id = null, invite_at = null
    where order_id = p_order and idx = p_idx;
  update slot_finance f set commission_pct = coalesce((select commission_pct from player_private where player_id = p_player), o.base_rate)
    from order_finance o where f.order_id = p_order and f.idx = p_idx and o.order_id = p_order;
end $$;

create function app.empty_slot(p_order uuid, p_idx int) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update order_slots set player_id = null, source = '' where order_id = p_order and idx = p_idx;
  update slot_finance f set commission_pct = o.base_rate from order_finance o where f.order_id = p_order and f.idx = p_idx and o.order_id = p_order;
end $$;

/* 顧客指定的人不在這個位置了，指定費一併取消 */
create function app.drop_fee(p_order uuid, p_idx int, p_actor text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare fee int; v_due int; v_received int; no text;
begin
  select designate_fee into fee from order_slots where order_id = p_order and idx = p_idx;
  if coalesce(fee, 0) = 0 then return; end if;
  update order_slots set amount = amount - fee, designate_fee = 0 where order_id = p_order and idx = p_idx;
  update order_bills set due = due - fee where order_id = p_order returning due into v_due;
  perform app.log(p_order, p_actor, '指定的打手異動，取消指定費');
  select received into v_received from order_finance where order_id = p_order;
  if v_received > v_due then
    update order_bills set note = btrim(note || ' （指定費 ' || app.money(fee) || ' 已取消，需退差額）') where order_id = p_order;
    select order_no into no from orders where id = p_order;
    perform app.notify_roles(p_order, '{accountant,owner}', '訂單 ' || no || ' 指定費取消，需退差額給顧客');
  end if;
end $$;

/* 位置全滿 → 已排定 */
create function app.settle_full(p_order uuid, p_actor text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders; t text;
begin
  select * into o from orders where id = p_order;
  if o.status <> '待確認' or exists (select 1 from order_slots where order_id = p_order and player_id is null) then return; end if;
  update orders set status = '已排定' where id = p_order;
  delete from bounties where order_id = p_order;
  perform app.log(p_order, p_actor, '人員到齊，訂單已排定');
  t := '訂單 ' || o.order_no || ' 人員到齊，已排定';
  perform app.notify_customer(p_order, t);
  perform app.notify_roles(p_order, '{cs,owner}', t);
  perform app.notify_players(p_order, t);
end $$;

create function app.complete(p_order uuid, p_actor text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare no text;
begin
  update orders set status = '已結單', closed_at = now() where id = p_order returning order_no into no;
  perform app.log(p_order, p_actor, '確認完成，訂單結單');
  perform app.notify_players(p_order, '訂單 ' || no || ' 已確認完成');
  perform app.notify_roles(p_order, '{cs}', '訂單 ' || no || ' 已確認完成');
end $$;

create function app.do_cancel(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare no text;
begin
  update orders set status = '已取消', closed_at = null where id = p_order returning order_no into no;
  delete from bounties where order_id = p_order;
  update order_slots set invite_player_id = null, invite_from_player_id = null, invite_at = null where order_id = p_order;
  perform app.notify_players(p_order, '訂單 ' || no || ' 已取消');
  perform app.notify_customer(p_order, '訂單 ' || no || ' 已取消');
end $$;

-- 截圖路徑必須是 <club_id>/<order_id>/檔名（Storage 權限靠這個路徑）
create function app.check_images(p_order uuid, p_images text[], p_min int) returns void language plpgsql stable security definer set search_path = public, pg_temp as $$
declare prefix text; n int := coalesce(cardinality(p_images), 0);
begin
  select club_id || '/' || id || '/' into prefix from orders where id = p_order;
  if n < p_min then perform app.fail('請至少上傳 1 張截圖'); end if;
  if n > 3 then perform app.fail('截圖最多 3 張'); end if;
  if exists (select 1 from unnest(coalesce(p_images,'{}')) u where u is null or not starts_with(u, prefix) or length(u) = length(prefix) or u like '%..%') then
    perform app.fail('截圖路徑不正確'); end if;
end $$;
