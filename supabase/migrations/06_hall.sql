-- 06 搶單大廳
create function public.post_to_hall(p_order uuid, p_amount int default 0, p_note text default '', p_solo boolean default false)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); v_actor text; v_open int[]; parts int[]; i int; v_solo boolean;
begin
  perform app.require_role(o.club_id, 'cs', 'accountant', 'owner');
  v_open := array(select idx from order_slots where order_id = p_order and player_id is null and invite_player_id is null order by idx);
  if o.status <> '待確認' or cardinality(v_open) = 0 then perform app.fail('這張單目前不能發懸賞'); end if;
  if coalesce(p_amount, 0) < 0 then perform app.fail('懸賞金額不正確'); end if;
  v_actor := app.actor(o.club_id);
  v_solo := coalesce(p_solo, false) and o.team_size = 2 and cardinality(v_open) = 2;
  insert into bounties (order_id, club_id, amount, note, solo, posted_by, posted_by_user)
  values (p_order, o.club_id, coalesce(p_amount,0), left(coalesce(p_note,''),100), v_solo, v_actor, auth.uid())
  on conflict (order_id) do update set amount = excluded.amount, note = excluded.note, solo = excluded.solo, posted_at = now(), posted_by = excluded.posted_by, posted_by_user = excluded.posted_by_user;
  parts := app.split(coalesce(p_amount,0), cardinality(v_open));
  for i in 1..cardinality(v_open) loop update order_slots set bonus = parts[i] where order_id = p_order and idx = v_open[i]; end loop;
  perform app.log(p_order, v_actor, '發到搶單大廳');
  perform app.notify_player(p_order, p.id, '搶單大廳有新懸賞：' || o.plan_name) from players p
    where p.club_id = o.club_id and p.active
      and not exists (select 1 from order_slots s where s.order_id = p_order and p.id in (s.player_id, s.invite_player_id));
  perform app.recalc(p_order);
end $$;

create function public.recall_from_hall(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order);
begin
  perform app.require_role(o.club_id, 'cs', 'accountant', 'owner');
  delete from bounties where order_id = p_order;
  if not found then perform app.fail('這張單沒有在搶單大廳'); end if;
  update order_slots set bonus = 0, invite_player_id = null, invite_from_player_id = null, invite_at = null where order_id = p_order and player_id is null;
  perform app.log(p_order, app.actor(o.club_id), '收回懸賞');
  perform app.recalc(p_order);
end $$;

-- 接單前共同檢查；回傳呼叫者的打手 id。呼叫前 order 已鎖住
create function app.claim_check(p_order uuid, p_mate uuid default null) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders; me uuid;
begin
  select * into o from orders where id = p_order;
  me := app.my_player_id(o.club_id);
  if me is null then perform app.deny(); end if;
  if not exists (select 1 from players where id = me and active) then perform app.fail('帳號未上架，無法接單'); end if;
  if o.status <> '待確認' or not exists (select 1 from bounties where order_id = p_order) then perform app.fail('這張單已經收回或被接完了'); end if;
  if exists (select 1 from order_slots where order_id = p_order and me in (player_id, invite_player_id)) then perform app.fail('你已經在這張單上'); end if;
  perform app.lock_players(array[me, p_mate]);
  if app.clash(p_order, me) then perform app.fail('你這時段有單'); end if;
  return me;
end $$;
create function app.open_slots(p_order uuid) returns int[] language sql volatile security definer set search_path = public, pg_temp as
$$ select array(select idx from order_slots where order_id = p_order and player_id is null and invite_player_id is null order by idx) $$;
create function app.claimed(p_order uuid, p_player uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare t text;
begin
  select app.pname(p_player) || ' 搶到訂單 ' || order_no into t from orders where id = p_order;
  perform app.notify_roles(p_order, '{cs,owner}', t);
  perform app.notify_customer(p_order, t);
  perform app.notify_players(p_order, t, p_player);
end $$;
create function app.do_claim(p_order uuid, p_me uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_open int[] := app.open_slots(p_order);
begin
  if cardinality(v_open) = 0 then perform app.fail('沒有空位了'); end if;
  perform app.check_own_bounty(p_order, p_me);
  perform app.fill(p_order, v_open[1], p_me, '搶單');
  update bounties set solo = false where order_id = p_order;
  perform app.log(p_order, app.pname(p_me), '接單');
  perform app.claimed(p_order, p_me);
  perform app.settle_full(p_order, '系統');
  perform app.recalc(p_order);
end $$;

-- 我來接（任何有空位的懸賞）
create function public.claim_slot(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform app.lock_order(p_order);
  perform app.do_claim(p_order, app.claim_check(p_order));
end $$;
-- 2 人單且兩位都空：我先接，等隊友
create function public.claim_and_wait(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.claim_check(p_order);
begin
  if o.team_size <> 2 or cardinality(app.open_slots(p_order)) <> 2 then perform app.fail('需要兩個空位'); end if;
  perform app.do_claim(p_order, me);
end $$;
-- 2 人單已有一人：我來補位
create function public.fill_slot(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.claim_check(p_order);
begin
  if o.team_size <> 2 or (select count(*) from order_slots where order_id = p_order and player_id is not null) <> 1 then perform app.fail('這張單目前不是缺一位'); end if;
  perform app.do_claim(p_order, me);
end $$;
-- 帶隊友一起接
create function public.invite_teammate(p_order uuid, p_mate uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.claim_check(p_order, p_mate); v_open int[];
begin
  v_open := app.open_slots(p_order);
  if o.team_size <> 2 or cardinality(v_open) <> 2 then perform app.fail('需要兩個空位'); end if;
  if p_mate is null or p_mate = me
     or not exists (select 1 from players where id = p_mate and club_id = o.club_id and active)
     or not app.on_shift(p_order, p_mate) or app.clash(p_order, p_mate) then perform app.fail('這位隊友該時段沒空'); end if;
  perform app.check_own_bounty(p_order, me);
  perform app.fill(p_order, v_open[1], me, '搶單');
  update order_slots set invite_player_id = p_mate, invite_from_player_id = me, invite_at = now() where order_id = p_order and idx = v_open[2];
  update bounties set solo = false where order_id = p_order;
  perform app.log(p_order, app.pname(me), '接單並邀請 ' || app.pname(p_mate) || ' 一起');
  perform app.notify_player(p_order, p_mate, app.pname(me) || ' 邀請你一起接訂單 ' || o.order_no);
  perform app.claimed(p_order, me);
  perform app.recalc(p_order);
end $$;
create function public.respond_invite(p_order uuid, p_accept boolean) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id); s order_slots;
begin
  if me is null then perform app.deny(); end if;
  select * into s from order_slots where order_id = p_order and invite_player_id = me;
  if not found then perform app.fail('邀請已經取消'); end if;
  if p_accept then
    if not exists (select 1 from players where id = me and active) then perform app.fail('帳號未上架，無法接單'); end if;
    perform app.lock_players(array[me]);
    if app.clash(p_order, me) then perform app.fail('你這時段有單'); end if;
    perform app.check_own_bounty(p_order, me);
    perform app.fill(p_order, s.idx, me, '搶單');
    perform app.log(p_order, app.pname(me), '接受隊友邀請');
    perform app.claimed(p_order, me);
    perform app.settle_full(p_order, '系統');
  else
    update order_slots set invite_player_id = null, invite_from_player_id = null, invite_at = null where order_id = p_order and idx = s.idx;
    perform app.log(p_order, app.pname(me), '婉拒隊友邀請');
    perform app.notify_player(p_order, s.invite_from_player_id, app.pname(me) || ' 婉拒了訂單 ' || o.order_no || ' 的邀請');
    perform app.notify_roles(p_order, '{cs,owner}', app.pname(me) || ' 婉拒了訂單 ' || o.order_no || ' 的邀請');
  end if;
  perform app.recalc(p_order);
end $$;
create function public.cancel_invite(p_order uuid, p_slot int) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); s order_slots;
begin
  perform app.require_role(o.club_id, 'cs', 'accountant', 'owner');
  select * into s from order_slots where order_id = p_order and idx = p_slot and invite_player_id is not null;
  if not found then return; end if;
  perform app.notify_player(p_order, s.invite_player_id, '訂單 ' || o.order_no || ' 的隊友邀請已取消');
  perform app.notify_player(p_order, s.invite_from_player_id, '訂單 ' || o.order_no || ' 的隊友邀請已取消');
  update order_slots set invite_player_id = null, invite_from_player_id = null, invite_at = null where order_id = p_order and idx = p_slot;
  perform app.log(p_order, app.actor(o.club_id), '取消隊友邀請');
  perform app.recalc(p_order);
end $$;
-- 人手不足可單人完成
create function public.claim_solo(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.claim_check(p_order); v_amount int; v_bonus int; v_extra int;
begin
  if not (select solo from bounties where order_id = p_order) or o.team_size <> 2 or cardinality(app.open_slots(p_order)) <> 2 then
    perform app.fail('這張單不能單人接'); end if;
  select sum(s.amount), sum(s.bonus), sum(f.extra) into v_amount, v_bonus, v_extra from order_slots s join slot_finance f using (order_id, idx) where s.order_id = p_order;
  delete from order_slots where order_id = p_order and idx = 1;
  update order_slots set amount = v_amount, bonus = v_bonus where order_id = p_order and idx = 0;
  update slot_finance set extra = v_extra where order_id = p_order and idx = 0;
  update orders set team_size = 1 where id = p_order;
  perform app.check_own_bounty(p_order, me);
  perform app.fill(p_order, 0, me, '搶單');
  perform app.log(p_order, app.pname(me), '單獨接整單（改為 1 人）');
  perform app.notify_roles(p_order, '{cs,owner}', '訂單 ' || o.order_no || ' 由 ' || app.pname(me) || ' 一人完成（原為雙護）');
  perform app.notify_customer(p_order, '訂單 ' || o.order_no || ' 由 ' || app.pname(me) || ' 一人完成（原為雙護）');
  perform app.settle_full(p_order, '系統');
  perform app.recalc(p_order);
end $$;
create function public.withdraw_slot(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id); s order_slots; v_name text;
begin
  if me is null then perform app.deny(); end if;
  select * into s from order_slots where order_id = p_order and player_id = me;
  if not found or o.status not in ('待確認','已排定') then perform app.fail('開始後不能退單'); end if;
  v_name := app.pname(me);
  perform app.drop_fee(p_order, s.idx, v_name);
  perform app.empty_slot(p_order, s.idx);
  update order_slots set invite_player_id = null, invite_from_player_id = null, invite_at = null where order_id = p_order and invite_from_player_id = me;
  update orders set status = '待確認' where id = p_order;
  insert into bounties (order_id, club_id, amount, note, posted_by) values (p_order, o.club_id, s.bonus, '有人退單，徵人補位', v_name)
    on conflict (order_id) do update set solo = false;
  perform app.log(p_order, v_name, '退單，退回搶單大廳');
  perform app.notify_roles(p_order, '{cs,owner}', v_name || ' 退出訂單 ' || o.order_no || '，已回到搶單大廳');
  perform app.recalc(p_order);
end $$;

-- 打手看到的大廳（含扣抽成後可拿多少）
create function public.hall_list(p_club uuid) returns table (
  order_id uuid, order_no text, plan_name text, sub_name text, qty int, hours int, play_date date, start_hour int,
  team_size int, open_count int, taken_by text[], inviting text[], invited boolean, mine boolean,
  take_home int, bonus int, solo boolean, solo_take_home int, bounty_amount int, note text, blocked text)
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
         when not exists (select 1 from order_slots s where s.order_id = o.id and s.player_id = me) and app.clash(o.id, me) then '你這時段有單' end
  from bounties b join orders o on o.id = b.order_id and o.status = '待確認'
  join order_finance f on f.order_id = o.id
  cross join lateral (select coalesce((select commission_pct from player_private where player_id = me), f.base_rate)::float8 p) pct
  cross join lateral (select s.amount, s.bonus from order_slots s where s.order_id = o.id
    order by (s.invite_player_id = me) desc nulls last, (s.player_id is null and s.invite_player_id is null) desc, (s.player_id = me) desc nulls last, s.idx limit 1) t
  cross join lateral (select sum(s.amount)::int amount, sum(s.bonus)::int bonus from order_slots s where s.order_id = o.id) a
  where o.club_id = p_club
  order by o.starts_at;
end $$;
