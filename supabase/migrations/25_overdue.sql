-- 25 逾時沒回報結單：超過預計結束時間（orders.ends_at）＋寬限分鐘仍沒回報 → 該位置「逾時」，打手暫停接單。
-- 是否逾時一律在呼叫當下由資料算（app.due_slots），不靠排程；排程只負責發一次通知與寫紀錄。
-- 長單（is_long，ends_at 只是第一段）不列入。只看「已排定」「進行中」的單。

alter table public.club_settings add column overdue_grace_minutes int not null default 30
  check (overdue_grace_minutes between 0 and 600);
grant update (overdue_grace_minutes) on public.club_settings to authenticated;

/* 顧客看不到逾時相關的任何紀錄：不能放在顧客讀得到的 orders／order_slots 上 */
create table public.slot_overdue (
  order_id uuid not null,
  idx int not null,
  club_id uuid not null,
  extended_until timestamptz,        -- 打手「繼續打」或員工解除鎖定後的新期限
  notified_for timestamptz,          -- 已經替哪一個期限發過逾時通知（同一次逾時只發一次）
  unlocked_by uuid,
  unlocked_at timestamptz,
  primary key (order_id, idx),
  foreign key (order_id, idx) references public.order_slots (order_id, idx) on delete cascade
);
alter table public.slot_overdue enable row level security;
revoke all on public.slot_overdue from public, anon, authenticated;
grant select on public.slot_overdue to authenticated;
create function app.holds_position(p_order uuid, p_idx int) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select exists (select 1 from order_slots s where s.order_id = p_order and s.idx = p_idx and s.player_id = app.my_player_id(s.club_id)) $$;
create policy slot_overdue_read on public.slot_overdue for select to authenticated using (
  app.has_role(club_id,'owner','cs') or app.holds_position(order_id, idx));
create constraint trigger ver_slot_overdue after insert or update or delete on public.slot_overdue
  deferrable initially deferred for each row execute function app.bump_version();

/* 時間軸上的內部紀錄：顧客看不到 */
alter table public.order_events add column internal boolean not null default false;
drop policy events_read on public.order_events;
create policy events_read on public.order_events for select to authenticated using (
  app.is_staff(club_id) or app.is_order_player(order_id) or (not internal and app.is_order_customer(order_id)));
create function app.log_internal(p_order uuid, p_actor text, p_text text) returns void language sql security definer set search_path = public, pg_temp as
$$ insert into order_events (order_id, club_id, actor, text, internal) select id, club_id, p_actor, p_text, true from orders where id = p_order $$;

/* 上線前就已經過了結束時間、還沒回報的舊單：給 24 小時緩衝，避免一套用就把打手全部鎖住 */
insert into public.slot_overdue (order_id, idx, club_id, extended_until)
select o.id, s.idx, o.club_id, now() + interval '24 hours'
from public.orders o join public.order_slots s on s.order_id = o.id
where o.status in ('已排定','進行中') and not o.is_long and o.ends_at <= now() and s.player_id is not null;

/* 已經過了預計結束時間的位置（還沒回報）。deadline = 預計結束或延長後的時間；overdue_at = deadline＋寬限 */
create function app.due_slots(p_club uuid) returns table (
  order_id uuid, idx int, player_id uuid, expected_end timestamptz, deadline timestamptz, overdue_at timestamptz)
language sql volatile security definer set search_path = public, pg_temp as $$
  select o.id, s.idx, s.player_id, o.ends_at, x.d, x.d + make_interval(mins => cs.overdue_grace_minutes)
  from orders o
  join order_slots s on s.order_id = o.id and s.player_id is not null
  join club_settings cs on cs.club_id = o.club_id
  left join slot_overdue v on v.order_id = s.order_id and v.idx = s.idx
  cross join lateral (select greatest(o.ends_at, coalesce(v.extended_until, o.ends_at)) d) x
  where o.club_id = p_club and o.status in ('已排定','進行中') and not o.is_long and o.ends_at <= now()
$$;
create function app.player_locked(p_player uuid) returns boolean language sql volatile security definer set search_path = public, pg_temp as
$$ select exists (select 1 from players p cross join lateral app.due_slots(p.club_id) d
                  where p.id = p_player and d.player_id = p_player and d.overdue_at <= now()) $$;

/* 第一次發現某次逾時：寫內部紀錄（p_notify 時再通知客服、老闆與打手）。同一個期限只做一次 */
create function app.mark_overdue(p_order uuid, p_idx int, p_notify boolean) returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare d record; o orders;
begin
  select * into o from orders where id = p_order;
  select * into d from app.due_slots(o.club_id) x where x.order_id = p_order and x.idx = p_idx and x.overdue_at <= now();
  if not found then return false; end if;
  insert into slot_overdue as v (order_id, idx, club_id, notified_for) values (p_order, p_idx, o.club_id, d.deadline)
    on conflict (order_id, idx) do update set notified_for = excluded.notified_for where v.notified_for is distinct from excluded.notified_for;
  if not found then return false; end if;
  perform app.log_internal(p_order, '系統', '逾時未回報：' || app.pname(d.player_id));
  if p_notify then
    perform app.notify_roles(p_order, '{cs,owner}', '訂單 ' || o.order_no || '：' || app.pname(d.player_id) || ' 超過預計結束時間還沒回報結單');
    perform app.notify_player(p_order, d.player_id, '訂單 ' || o.order_no || ' 已超過預計結束時間，請回報結單或按「繼續打」；處理前暫時不能接單');
  end if;
  return true;
end $$;
create function public.flag_overdue() returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare r record; n int := 0;
begin
  for r in select d.order_id, d.idx from clubs c cross join lateral app.due_slots(c.id) d where d.overdue_at <= now() loop
    if app.mark_overdue(r.order_id, r.idx, true) then n := n + 1; end if;
  end loop;
  return n;
end $$;

/* 與 23 相同，順便處理逾時通知：沿用原本的排程，不用新增 cron */
create or replace function public.auto_complete_due() returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare r record; n int := 0;
begin
  for r in select o.id from orders o join club_settings cs on cs.club_id = o.club_id
           where o.status = '待顧客確認' and o.report_at <= now() - make_interval(hours => cs.auto_complete_hours)
           for update of o skip locked loop
    perform app.complete(r.id, '系統（逾時自動完成）');
    perform app.recalc(r.id);
    n := n + 1;
  end loop;
  perform public.flag_overdue();
  return n;
end $$;

/* ── 鎖定：任何讓打手接到新工作的寫入都經過 order_slots，在這裡統一擋 ── */
create function app.guard_locked() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare p uuid; self_service boolean; mine boolean;
begin
  if auth.uid() is null then return new; end if;
  if new.player_id is not null and (tg_op = 'INSERT' or new.player_id is distinct from old.player_id) then
    p := new.player_id; self_service := new.source = '搶單';
    /* 移除接手時把位置還給前一位，不算接新單 */
    if tg_op = 'UPDATE' and exists (select 1 from slot_members m where m.order_id = new.order_id and m.idx = new.idx and m.player_id = new.player_id)
       and not exists (select 1 from slot_members m where m.order_id = new.order_id and m.idx = new.idx and m.player_id = old.player_id) then p := null; end if;
  elsif new.invite_player_id is not null and (tg_op = 'INSERT' or new.invite_player_id is distinct from old.invite_player_id) then
    p := new.invite_player_id; self_service := true;
  end if;
  if p is null or not app.player_locked(p) then return new; end if;
  mine := exists (select 1 from player_private where player_id = p and user_id = auth.uid());
  -- 老闆可以強制指派（自己搶單、邀請不算）
  if not self_service and app.has_role(new.club_id, 'owner') then return new; end if;
  if mine then perform app.fail('你有逾時未回報的訂單，暫時不能接單'); end if;
  if self_service or app.is_staff(new.club_id) then perform app.fail('這位打手有逾時未回報的訂單，暫時不能接單'); end if;
  perform app.fail('這位打手目前無法預約，請改選其他打手');   -- 顧客不該知道原因
  return new;
end $$;
create trigger guard_locked before insert or update of player_id, invite_player_id on public.order_slots
  for each row execute function app.guard_locked();

/* 換人（指派、接手、移除接手）時前一位的延長不沿用；已過預計結束時間的單，新接的人重新起算寬限 */
create function app.reset_due(p_order uuid, p_idx int) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from slot_overdue where order_id = p_order and idx = p_idx;
  insert into slot_overdue (order_id, idx, club_id, extended_until)
    select o.id, p_idx, o.club_id, now() from orders o where o.id = p_order and o.ends_at <= now();
end $$;
create function app.on_holder_change() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.player_id is not null and new.player_id is distinct from old.player_id then perform app.reset_due(new.order_id, new.idx); end if;
  return null;
end $$;
create trigger holder_change after update of player_id on public.order_slots for each row execute function app.on_holder_change();

create function app.on_due_status() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare r record;
begin
  if tg_when = 'BEFORE' then
    /* 排程還沒掃到就回報了：逾時紀錄照樣留下 */
    if old.status in ('已排定','進行中') and new.status = '待顧客確認' then
      for r in select idx from order_slots where order_id = old.id loop perform app.mark_overdue(old.id, r.idx, false); end loop;
    end if;
    return new;
  end if;
  /* 過了結束時間才（重新）進入已排定／進行中（晚付款、退回重打）：重新起算，不要立刻鎖人 */
  if new.status in ('已排定','進行中') and old.status not in ('已排定','進行中') and new.ends_at <= now() then
    for r in select idx from order_slots where order_id = new.id loop perform app.reset_due(new.id, r.idx); end loop;
  end if;
  return null;
end $$;
create trigger due_before before update of status on public.orders for each row
  when (old.status is distinct from new.status) execute function app.on_due_status();
create trigger due_after after update of status on public.orders for each row
  when (old.status is distinct from new.status) execute function app.on_due_status();

/* ── RPC ── */
create function public.extend_slot(p_order uuid, p_slot int, p_minutes int) returns timestamptz
language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id); v_until timestamptz;
begin
  if me is null or not exists (select 1 from order_slots where order_id = p_order and idx = p_slot and player_id = me) then perform app.deny(); end if;
  if o.status not in ('已排定','進行中') or o.is_long then perform app.fail('這張單目前不用回報延長'); end if;
  if o.ends_at > now() then perform app.fail('還沒到預計結束時間'); end if;
  if p_minutes is null or p_minutes < 1 or p_minutes > 480 then perform app.fail('延長時間最多 8 小時'); end if;
  perform app.mark_overdue(p_order, p_slot, false);
  v_until := now() + make_interval(mins => p_minutes);
  insert into slot_overdue (order_id, idx, club_id, extended_until) values (p_order, p_slot, o.club_id, v_until)
    on conflict (order_id, idx) do update set extended_until = excluded.extended_until;
  perform app.log_internal(p_order, app.pname(me), '還沒打完，延長 ' || p_minutes || ' 分鐘');
  update orders set updated_at = now() where id = p_order;
  return v_until;
end $$;

create function public.unlock_overdue(p_order uuid, p_slot int, p_minutes int default 60) returns timestamptz
language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); v_until timestamptz; v_player uuid;
begin
  perform app.require_role(o.club_id, 'cs', 'owner');
  perform app.guard_own_order(p_order, o.club_id);
  if p_minutes is null or p_minutes < 1 or p_minutes > 480 then perform app.fail('解除時間最多 8 小時'); end if;
  select d.player_id into v_player from app.due_slots(o.club_id) d where d.order_id = p_order and d.idx = p_slot and d.overdue_at <= now();
  if v_player is null then perform app.fail('這個位置目前沒有逾時'); end if;
  perform app.mark_overdue(p_order, p_slot, false);
  v_until := now() + make_interval(mins => p_minutes);
  update slot_overdue set extended_until = v_until, unlocked_by = auth.uid(), unlocked_at = now() where order_id = p_order and idx = p_slot;
  perform app.log_internal(p_order, app.actor(o.club_id), '手動解除鎖定：' || app.pname(v_player) || '，' || p_minutes || ' 分鐘後仍未回報會再次鎖定');
  update orders set updated_at = now() where id = p_order;
  return v_until;
end $$;

-- 逾時清單：只有老闆、客服
create function public.overdue_list(p_club uuid) returns table (
  order_id uuid, order_no text, idx int, player_id uuid, player_name text, expected_end timestamptz, deadline timestamptz, overdue_at timestamptz, status text)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  perform app.require_role(p_club, 'cs', 'owner');
  return query select d.order_id, o.order_no, d.idx, d.player_id, app.pname(d.player_id), d.expected_end, d.deadline, d.overdue_at, o.status
    from app.due_slots(p_club) d join orders o on o.id = d.order_id where d.overdue_at <= now() order by d.overdue_at;
end $$;
-- 打手自己過了預計結束時間、還沒回報的位置
create function public.my_due_slots(p_club uuid) returns table (
  order_id uuid, order_no text, idx int, expected_end timestamptz, deadline timestamptz, overdue_at timestamptz, ask boolean, overdue boolean)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare me uuid := app.my_player_id(p_club);
begin
  if me is null then perform app.deny(); end if;
  return query select d.order_id, o.order_no, d.idx, d.expected_end, d.deadline, d.overdue_at, d.deadline <= now(), d.overdue_at <= now()
    from app.due_slots(p_club) d join orders o on o.id = d.order_id where d.player_id = me order by d.expected_end;
end $$;

/* 與 07 相同；忘了按「開始」、已過預計結束時間的單也能直接回報 */
create or replace function public.report_done(p_order uuid, p_actual text, p_note text, p_images text[], p_result jsonb default null) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id); t text;
begin
  if me is null or not exists (select 1 from order_slots where order_id = p_order and player_id = me) then perform app.deny(); end if;
  if o.status <> '進行中' and not (o.status = '已排定' and o.ends_at <= now() and not o.is_long) then perform app.fail('這張單目前不能回報'); end if;
  if btrim(coalesce(p_actual,'')) = '' then perform app.fail('請填實際局數或時數'); end if;
  perform app.check_images(p_order, p_images, 1);
  if p_result is not null and (jsonb_typeof(p_result) <> 'object' or length(p_result::text) > 2000) then perform app.fail('成果資料格式不正確'); end if;
  update orders set status = '待顧客確認', report_by = me, report_at = now(), report_actual = left(btrim(p_actual),30),
    report_note = left(coalesce(p_note,''),200), report_images = p_images, report_result = p_result where id = p_order;
  perform app.log(p_order, app.pname(me), '回報打完了');
  t := '訂單 ' || o.order_no || '：打手回報完成，等顧客確認';
  perform app.notify_customer(p_order, t);
  perform app.notify_roles(p_order, '{cs}', t);
  perform app.notify_players(p_order, t, me);
end $$;

/* 與 17 相同，大廳多一個「逾時鎖定」的原因 */
create or replace function public.hall_list(p_club uuid) returns table (
  order_id uuid, order_no text, plan_name text, sub_name text, qty int, hours double precision, play_date date, start_hour double precision,
  team_size int, open_count int, taken_by text[], inviting text[], invited boolean, mine boolean,
  take_home int, bonus int, solo boolean, solo_take_home int, bounty_amount int, note text, blocked text, reserved_hours double precision, is_long boolean, hours_min boolean)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare me uuid := app.my_player_id(p_club); v_locked boolean;
begin
  if me is null then perform app.deny(); end if;
  v_locked := app.player_locked(me);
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
         when v_locked and not exists (select 1 from order_slots s where s.order_id = o.id and s.player_id = me) then '你有逾時未回報的訂單，暫時不能接單'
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

/* 與 24 相同；已過預計結束時間的已排定單不能用退單來躲掉回報 */
create or replace function public.withdraw_slot(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id); s order_slots; v_name text;
begin
  if me is null then perform app.deny(); end if;
  select * into s from order_slots where order_id = p_order and player_id = me;
  if not found or o.status not in ('待確認','已排定') then perform app.fail('開始後不能退單'); end if;
  if o.status = '已排定' and not o.is_long and o.ends_at <= now() then perform app.fail('已超過預計結束時間，不能退單；請回報結單或聯絡客服'); end if;
  if exists (select 1 from slot_members where order_id = p_order and idx = s.idx) then perform app.fail('接力中的單不能退單，請聯絡客服'); end if;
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

revoke execute on function app.holds_position(uuid, int), app.log_internal(uuid, text, text), app.due_slots(uuid), app.player_locked(uuid),
  app.mark_overdue(uuid, int, boolean), app.guard_locked(), app.reset_due(uuid, int), app.on_holder_change(), app.on_due_status()
  from public, anon, authenticated;
grant execute on function app.holds_position(uuid, int) to anon, authenticated;
revoke execute on function public.flag_overdue(), public.extend_slot(uuid, int, int), public.unlock_overdue(uuid, int, int),
  public.overdue_list(uuid), public.my_due_slots(uuid) from public, anon, authenticated;
grant execute on function public.extend_slot(uuid, int, int), public.unlock_overdue(uuid, int, int), public.overdue_list(uuid), public.my_due_slots(uuid) to authenticated;
grant execute on function public.flag_overdue() to service_role;
