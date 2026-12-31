-- 07 開打、回報、確認、爭議、逾時、小費、評價
create function public.start_order(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id);
begin
  if me is null or not exists (select 1 from order_slots where order_id = p_order and player_id = me) then perform app.deny(); end if;
  if o.status <> '已排定' then perform app.fail('這張單目前不能開始'); end if;
  update orders set status = '進行中' where id = p_order;
  perform app.log(p_order, app.pname(me), '開始服務');
end $$;

create function public.report_done(p_order uuid, p_actual text, p_note text, p_images text[], p_result jsonb default null) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id); t text;
begin
  if me is null or not exists (select 1 from order_slots where order_id = p_order and player_id = me) then perform app.deny(); end if;
  if o.status <> '進行中' then perform app.fail('這張單目前不能回報'); end if;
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

create function public.confirm_done(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order);
begin
  if not app.is_order_customer(p_order) then perform app.deny(); end if;
  if o.status <> '待顧客確認' then perform app.fail('這張單目前不能確認'); end if;
  perform app.complete(p_order, app.cust_actor(o.club_id));
  perform app.recalc(p_order);
end $$;

create function public.raise_dispute(p_order uuid, p_reason text, p_images text[] default '{}') returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); t text;
begin
  if not app.is_order_customer(p_order) then perform app.deny(); end if;
  if o.status <> '待顧客確認' then perform app.fail('這張單目前不能提出爭議'); end if;
  if btrim(coalesce(p_reason,'')) = '' then perform app.fail('請寫下問題'); end if;
  perform app.check_images(p_order, p_images, 0);
  update orders set status = '有爭議', dispute_at = now(), dispute_reason = left(btrim(p_reason),300), dispute_images = coalesce(p_images,'{}'),
    dispute_result = null, dispute_note = null, dispute_by = null where id = p_order;
  perform app.log(p_order, app.cust_actor(o.club_id), '回報有問題，交給客服');
  t := '訂單 ' || o.order_no || ' 有爭議，待客服處理';
  perform app.notify_roles(p_order, '{cs,owner}', t);
  perform app.notify_players(p_order, t);
end $$;

create function public.resolve_dispute(p_order uuid, p_result text, p_note text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); v_actor text; v_received int; t text;
begin
  perform app.require_role(o.club_id, 'cs', 'owner');
  perform app.guard_own_order(p_order, o.club_id);
  if o.status <> '有爭議' then perform app.fail('這張單沒有待處理的爭議'); end if;
  if p_result not in ('完成','取消／退款') or p_result is null then perform app.fail('裁定結果不正確'); end if;
  if btrim(coalesce(p_note,'')) = '' then perform app.fail('請寫處理說明'); end if;
  v_actor := app.actor(o.club_id);
  update orders set dispute_result = p_result, dispute_note = left(btrim(p_note),300), dispute_by = v_actor where id = p_order;
  perform app.log(p_order, v_actor, '裁定：' || p_result);
  if p_result = '完成' then
    perform app.complete(p_order, v_actor);
  else
    select received into v_received from order_finance where order_id = p_order;
    update order_bills set pay_status = '已退款',
      note = case when v_received > 0 then btrim(note || ' （已退款，原收 ' || app.money(v_received) || '）') else note end where order_id = p_order;
    update order_finance set received = 0 where order_id = p_order;
    update orders set status = '已取消', closed_at = null where id = p_order;
  end if;
  t := '訂單 ' || o.order_no || ' 爭議已裁定：' || p_result;
  perform app.notify_customer(p_order, t);
  perform app.notify_players(p_order, t);
  perform app.recalc(p_order);
end $$;

-- 排程呼叫（90_cron.sql）；不開放給一般使用者
create function public.auto_complete_due() returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare r record; n int := 0;
begin
  for r in select id from orders where status = '待顧客確認' and report_at <= now() - interval '24 hours' for update skip locked loop
    perform app.complete(r.id, '系統（逾時自動完成）');
    perform app.recalc(r.id);
    n := n + 1;
  end loop;
  return n;
end $$;

-- p_parts：依位置順序的金額陣列，例 {70,30}
create function public.add_tip(p_order uuid, p_parts int[], p_method uuid, p_report text) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); v_total int; v_id uuid;
begin
  if not app.is_order_customer(p_order) then perform app.deny(); end if;
  p_parts := array(select unnest(p_parts));   -- 索引一律從 1 起算
  if o.status <> '已結單' then perform app.fail('訂單完成後才能給小費'); end if;
  if coalesce(cardinality(p_parts),0) <> (select count(*) from order_slots where order_id = p_order)
     or exists (select 1 from unnest(p_parts) x where x is null or x < 0 or x > 1000000)
     or exists (select 1 from order_slots where order_id = p_order and player_id is null and p_parts[idx+1] <> 0) then perform app.fail('小費金額不正確'); end if;
  v_total := (select sum(x) from unnest(p_parts) x);
  if v_total <= 0 then perform app.fail('請選擇小費金額'); end if;
  if btrim(coalesce(p_report,'')) = '' then perform app.fail('請填小費的付款末五碼或說明'); end if;
  if not exists (select 1 from payment_methods where id = p_method and club_id = o.club_id and active) then perform app.fail('付款方式不存在'); end if;
  insert into tips (order_id, club_id, amount, parts, method_id, report) values (p_order, o.club_id, v_total, p_parts, p_method, left(btrim(p_report),60)) returning id into v_id;
  perform app.log(p_order, app.cust_actor(o.club_id), '回報小費付款');
  perform app.notify_roles(p_order, '{accountant,owner}', '訂單 ' || o.order_no || ' 有一筆小費待確認');
  update orders set updated_at = now() where id = p_order;
  return v_id;
end $$;

create function public.confirm_tip(p_tip uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare t tips; o orders;
begin
  select * into t from tips where id = p_tip;
  if not found then perform app.deny(); end if;
  o := app.lock_order(t.order_id);
  perform app.require_role(o.club_id, 'accountant', 'owner');
  update tips set status = '已收款' where id = p_tip and status = '待確認';
  if not found then perform app.fail('這筆小費已經處理過了'); end if;
  update slot_finance set tip_share = tip_share + coalesce(t.parts[idx+1], 0) where order_id = o.id;
  perform app.log(o.id, app.actor(o.club_id), '確認小費入帳');
  perform app.notify_players(o.id, '你收到訂單 ' || o.order_no || ' 的顧客小費');
  perform app.notify_customer(o.id, '訂單 ' || o.order_no || ' 的小費已確認');
  perform app.recalc(o.id);
end $$;

-- p_stars：{"<player_id>": 5, ...}；沒有打手的單用 {"": 5}
create function public.add_review(p_order uuid, p_stars jsonb, p_text text default '') returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); k text; v text; pid uuid; c customers;
begin
  if not app.is_order_customer(p_order) then perform app.deny(); end if;
  if o.status <> '已結單' then perform app.fail('訂單完成後才能評價'); end if;
  if exists (select 1 from reviews where order_id = p_order) then perform app.fail('這張單已經評價過了'); end if;
  if p_stars is null or p_stars = '{}' then perform app.fail('請選擇星數'); end if;
  select * into c from customers where id = o.customer_id;
  for k, v in select * from jsonb_each_text(p_stars) loop
    pid := nullif(k,'')::uuid;
    if pid is not null and not exists (select 1 from order_slots where order_id = p_order and player_id = pid) then perform app.fail('這位打手不在這張單上'); end if;
    if pid is null and exists (select 1 from order_slots where order_id = p_order and player_id is not null) then perform app.fail('請替打手評分'); end if;
    insert into reviews (club_id, order_id, customer_id, nickname, player_id, plan_id, stars, text)
    values (o.club_id, p_order, c.id, coalesce(nullif(c.nick,''),'匿名老闆'), pid, o.plan_id, v::int,
            coalesce(nullif(left(btrim(coalesce(p_text,'')),200),''), '撤離成功！'));
  end loop;
end $$;
