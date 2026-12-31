-- 05 下單、付款、派單、改狀態、取消
create function public.quote_order(p_club uuid, p_input jsonb) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare ids uuid[] := array(select nullif(v,'')::uuid from jsonb_array_elements_text(coalesce(p_input->'player_ids','[]')) with ordinality x(v,ord) order by ord);
  q jsonb; v_cust uuid; v_block text; v_kind text;
begin
  if exists (select 1 from memberships where club_id = p_club and user_id = auth.uid() and not active) then perform app.deny(); end if;
  if not exists (select 1 from plans where id = (p_input->>'plan_id')::uuid and club_id = p_club and active) then perform app.fail('找不到方案'); end if;
  q := app.quote(p_club, (p_input->>'plan_id')::uuid, (p_input->>'sub_plan_id')::uuid, coalesce((p_input->>'qty')::int, 1),
    coalesce((p_input->>'team_size')::int, 1), ids, array(select v::uuid from jsonb_array_elements_text(coalesce(p_input->'addon_ids','[]')) v),
    array(select x is not null from unnest(ids) x));
  -- 限購：看呼叫者自己；客服／老闆可帶 customer_id 查該顧客
  if app.has_role(p_club, 'cs', 'owner') and p_input ? 'customer_id' then
    select id into v_cust from customers where id = (p_input->>'customer_id')::uuid and club_id = p_club;
  else
    select id into v_cust from customers where club_id = p_club and user_id = auth.uid();
  end if;
  select limit_kind into v_kind from sub_plans where id = (p_input->>'sub_plan_id')::uuid;
  v_block := app.limit_block(v_cust, (p_input->>'sub_plan_id')::uuid);
  return q || jsonb_build_object('limit', jsonb_build_object('kind', v_kind, 'available', v_block is null, 'reason', v_block));
end $$;

-- 公開：某營業日各打手已被佔用的時段（不含任何顧客資料）
create function public.busy_hours(p_club uuid, p_date date) returns table (player_id uuid, from_hour int, to_hour int)
language sql stable security definer set search_path = public, pg_temp as $$
  select p.id, (extract(epoch from (o.starts_at - app.ts(p_club, p_date, 0))) / 3600)::int,
               (extract(epoch from (o.ends_at - app.ts(p_club, p_date, 0))) / 3600)::int
  from players p
  join order_slots s on s.player_id in (select app.same_person(p.id)) or s.invite_player_id in (select app.same_person(p.id))
  join orders o on o.id = s.order_id and o.status <> '已取消'
  where p.club_id = p_club and p.active and o.starts_at < app.ts(p_club, p_date, 48) and o.ends_at > app.ts(p_club, p_date, 0)
$$;

/*
 p_input: { plan_id, sub_plan_id, qty, team_size, player_ids:[uuid|null], addon_ids:[uuid], date:'YYYY-MM-DD', start:'HH:00', note, pay_method_id }
 客服／老闆代客下單另外可帶：customer_id 或 customer_nick(+customer_phone)、designate:[bool]、due_override
 其他任何金額欄位一律忽略。
*/
create function public.create_order(p_club uuid, p_input jsonb) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_manual boolean := (p_input ? 'customer_id') or (p_input ? 'customer_nick');
  v_cust customers; pl plans; sb sub_plans; q jsonb; st text;
  v_qty int := coalesce((p_input->>'qty')::int, 1);
  v_ids uuid[]; v_designate boolean[]; v_date date := (p_input->>'date')::date; v_hour int; v_hours int; v_n int; i int;
  v_from timestamptz; v_to timestamptz; v_method uuid := nullif(p_input->>'pay_method_id','')::uuid;
  v_amounts int[]; v_fees int[]; v_due int; v_base numeric; v_no text; v_id uuid; v_day date; v_seq int; v_phone text;
begin
  if auth.uid() is null or not app.is_member(p_club) then perform app.deny(); end if;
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
  if not v_manual and (select count(*) from orders o join order_bills b on b.order_id = o.id
       where o.customer_id = v_cust.id and not o.by_staff and o.status not in ('已取消','已結單') and b.pay_status in ('未付款','已回報')) >= 3 then
    perform app.fail('你已經有 3 筆尚未完成付款的訂單，請先付款或取消');
  end if;
  if v_qty < 1 or v_qty > (case when v_manual then 12 else 8 end) then perform app.fail('數量不正確'); end if;
  if v_date is null or coalesce(p_input->>'start','') !~ '^([01][0-9]|2[0-3]):00$' then perform app.fail('請選擇預約日期與時間'); end if;
  if v_method is null and not v_manual then perform app.fail('請選擇付款方式'); end if;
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
  return jsonb_build_object('id', v_id, 'order_no', v_no, 'due', v_due);
end $$;

create function public.report_payment(p_order uuid, p_text text, p_images text[] default '{}') returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); v_status text;
begin
  if not app.is_order_customer(p_order) then perform app.deny(); end if;
  select pay_status into v_status from order_bills where order_id = p_order;
  if o.status = '已取消' or v_status <> '未付款' then perform app.fail('這張單目前不能回報付款'); end if;
  if btrim(coalesce(p_text,'')) = '' then perform app.fail('請填寫末五碼或說明'); end if;
  perform app.check_images(p_order, p_images, 0);
  update order_bills set pay_status = '已回報', pay_report = left(btrim(p_text), 60), pay_images = coalesce(p_images,'{}') where order_id = p_order;
  update orders set updated_at = now() where id = p_order;
  perform app.log(p_order, app.cust_actor(o.club_id), '回報付款');
  perform app.notify_roles(p_order, '{accountant,owner}', '訂單 ' || o.order_no || ' 顧客回報付款，待確認');
end $$;

/* 會計／老闆改帳：{ received, extra_total, pay_status, pay_method_id, note }（對應帳務表可編輯的格子） */
create function public.update_order_finance(p_order uuid, p_patch jsonb) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); b order_bills; f order_finance; v_actor text; v_pay text; parts int[]; fixed int; n int; i int;
begin
  perform app.require_role(o.club_id, 'accountant', 'owner');
  v_actor := app.actor(o.club_id);
  select * into b from order_bills where order_id = p_order;
  v_pay := coalesce(p_patch->>'pay_status', b.pay_status);
  if p_patch ? 'pay_method_id' and not exists (select 1 from payment_methods where id = (p_patch->>'pay_method_id')::uuid and club_id = o.club_id) then
    perform app.fail('付款方式不存在'); end if;
  update order_bills set pay_status = v_pay, note = left(coalesce(p_patch->>'note', note), 200),
    pay_method_id = coalesce((p_patch->>'pay_method_id')::uuid, pay_method_id) where order_id = p_order;
  if p_patch ? 'received' then update order_finance set received = greatest(0, (p_patch->>'received')::int) where order_id = p_order; end if;
  if p_patch ? 'extra_total' then
    select count(*), coalesce(sum(s.bonus) filter (where s.player_id is not null),0) + sum(sf.tip_share) into n, fixed
      from order_slots s join slot_finance sf using (order_id, idx) where s.order_id = p_order;
    parts := app.split(greatest(0, (p_patch->>'extra_total')::int - fixed), n);
    for i in 1..n loop update slot_finance set extra = parts[i] where order_id = p_order and idx = i - 1; end loop;
    perform app.log(p_order, v_actor, '調整加給');
  end if;
  if v_pay <> b.pay_status then
    select * into f from order_finance where order_id = p_order;
    if v_pay = '已收款' then
      if f.received = 0 then update order_finance set received = (select due from order_bills where order_id = p_order) where order_id = p_order; end if;
      perform app.log(p_order, v_actor, '確認收款');
      perform app.notify_customer(p_order, '訂單 ' || o.order_no || ' 款項已確認');
      perform app.settle_full(p_order, v_actor);
    elsif v_pay = '已退款' then
      if f.received > 0 then
        update order_bills set note = btrim(note || ' （已退款，原收 ' || app.money(f.received) || '）') where order_id = p_order;
        update order_finance set received = 0 where order_id = p_order;
      end if;
      perform app.log(p_order, v_actor, '標記已退款');
    else
      perform app.log(p_order, v_actor, '付款狀態改為「' || v_pay || '」');
    end if;
  end if;
  update order_finance set handler = v_actor where order_id = p_order;
  perform app.recalc(p_order);
end $$;

create function public.confirm_payment(p_order uuid) returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order);
begin
  perform app.require_role(o.club_id, 'accountant', 'owner');
  if exists (select 1 from order_bills where order_id = p_order and pay_status in ('已收款','已退款')) then perform app.fail('這筆款項已經處理過了'); end if;
  perform public.update_order_finance(p_order, '{"pay_status":"已收款"}');
  return (select received from order_finance where order_id = p_order);
end $$;

-- p_player = null 代表移除。p_slot：0 或 1
create function public.assign_slot(p_order uuid, p_slot int, p_player uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); s order_slots; v_actor text; v_before text; old uuid;
begin
  perform app.require_role(o.club_id, 'cs', 'accountant', 'owner');
  if o.status = '已取消' then perform app.fail('訂單已取消'); end if;
  if o.status = '已結單' then perform app.require_role(o.club_id, 'owner'); end if;
  if o.status in ('待顧客確認','有爭議') then perform app.guard_own_order(p_order, o.club_id); end if;
  select * into s from order_slots where order_id = p_order and idx = p_slot;
  if not found then perform app.fail('沒有這個位置'); end if;
  if s.player_id is not distinct from p_player then return; end if;
  v_actor := app.actor(o.club_id); v_before := o.status; old := s.player_id;
  if p_player is not null then
    if not exists (select 1 from players where id = p_player and club_id = o.club_id and active) then perform app.fail('找不到打手'); end if;
    if exists (select 1 from order_slots where order_id = p_order and idx <> p_slot and player_id = p_player) then perform app.fail('兩個位置不能是同一人'); end if;
    perform app.lock_players(array[p_player]);
    if app.clash(p_order, p_player) then perform app.fail('這位打手該時段有單'); end if;
  end if;
  perform app.drop_fee(p_order, p_slot, v_actor);
  if p_player is not null then
    update order_slots set invite_player_id = null, invite_from_player_id = null, invite_at = null where order_id = p_order and invite_player_id = p_player;
    perform app.fill(p_order, p_slot, p_player, '客服指派');
    update order_slots set bonus = 0 where order_id = p_order and idx = p_slot;
    perform app.log(p_order, v_actor, '指派 ' || app.pname(p_player));
    perform app.notify_player(p_order, p_player, '你被指派了訂單 ' || o.order_no);
    perform app.notify_customer(p_order, '訂單 ' || o.order_no || ' 已安排打手 ' || app.pname(p_player));
    perform app.log_self(p_order, p_player, 'assign');
  else
    perform app.empty_slot(p_order, p_slot);
    perform app.log(p_order, v_actor, '移除打手 ' || app.pname(old));
  end if;
  if v_before = '已排定' and exists (select 1 from order_slots where order_id = p_order and player_id is null) then
    update orders set status = '待確認' where id = p_order;
  else
    perform app.settle_full(p_order, v_actor);
  end if;
  update order_finance set handler = v_actor where order_id = p_order;
  perform app.recalc(p_order);
end $$;

create function public.cancel_order(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order);
begin
  if app.has_role(o.club_id, 'cs', 'owner') then
    if o.status = '已取消' then perform app.fail('訂單已經取消'); end if;
    if o.status = '已結單' then perform app.require_role(o.club_id, 'owner'); end if;
    if o.status in ('待顧客確認','有爭議') then perform app.guard_own_order(p_order, o.club_id); end if;
  elsif app.is_order_customer(p_order) then
    if o.status <> '待確認' then perform app.fail('這張單已經不能取消，請聯絡客服'); end if;
  else
    perform app.deny();
  end if;
  perform app.log(p_order, case when app.has_role(o.club_id, 'cs', 'owner') then app.actor(o.club_id) else app.cust_actor(o.club_id) end, '訂單狀態改為「已取消」');
  perform app.do_cancel(p_order);
  perform app.recalc(p_order);
end $$;

-- 客服／老闆手動改狀態（含「直接結單」）
create function public.set_order_status(p_order uuid, p_status text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); v_actor text;
begin
  perform app.require_role(o.club_id, 'cs', 'owner');
  if p_status = o.status then return; end if;
  if p_status = '已取消' then perform public.cancel_order(p_order); return; end if;
  if o.status in ('待顧客確認','有爭議') or p_status = '已結單' then perform app.guard_own_order(p_order, o.club_id); end if;
  if o.status = '已結單' then perform app.require_role(o.club_id, 'owner'); end if;
  if p_status = '已結單' and exists (select 1 from order_slots where order_id = p_order and player_id is null) then perform app.fail('請先指派打手再結單'); end if;
  v_actor := app.actor(o.club_id);
  update orders set status = p_status, closed_at = case when p_status = '已結單' then now() end where id = p_order;
  perform app.log(p_order, v_actor, '訂單狀態改為「' || p_status || '」');
  update order_finance set handler = v_actor where order_id = p_order;
  perform app.recalc(p_order);
end $$;
