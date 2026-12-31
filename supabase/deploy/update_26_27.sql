begin;
-- 26 「客人匯款回報」開關（每家俱樂部各自設定，只有老闆能改；預設開啟＝原本的行為）。
-- 關閉時顧客不能在網站回報匯款（訂單、儲值、小費），改把明細傳到官方 LINE，由會計／老闆直接確認收款。
-- 會計端不用改：confirm_payment 本來就能從「未付款」直接確認；儲值用 staff_topup；小費仍由顧客登記金額、會計 confirm_tip。
alter table public.club_settings add column payment_report_enabled boolean not null default true;
grant update (payment_report_enabled) on public.club_settings to authenticated;   -- 更新 policy 本來就限老闆

create function app.report_on(p_club uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select payment_report_enabled from club_settings where club_id = p_club $$;
revoke execute on function app.report_on(uuid) from public, anon, authenticated;


create or replace function public.report_payment(p_order uuid, p_text text, p_images text[] default '{}') returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); v_status text;
begin
  if not app.is_order_customer(p_order) then perform app.deny(); end if;
  if not app.report_on(o.club_id) then perform app.fail('本店不需在網站回報匯款，請將明細傳至官方 LINE'); end if;
  select pay_status into v_status from order_bills where order_id = p_order;
  if o.status = '已取消' or v_status <> '未付款' then perform app.fail('這張單目前不能回報付款'); end if;
  if btrim(coalesce(p_text,'')) = '' then perform app.fail('請填寫末五碼或說明'); end if;
  perform app.check_images(p_order, p_images, 0);
  update order_bills set pay_status = '已回報', pay_report = left(btrim(p_text), 60), pay_images = coalesce(p_images,'{}') where order_id = p_order;
  update orders set updated_at = now() where id = p_order;
  perform app.log(p_order, app.cust_actor(o.club_id), '回報付款');
  perform app.notify_roles(p_order, '{accountant,owner}', '訂單 ' || o.order_no || ' 顧客回報付款，待確認');
end $$;

create or replace function public.request_topup(p_club uuid, p_plan uuid, p_method uuid, p_report text, p_images text[] default '{}')
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare c customers; pl wallet_plans; v_id uuid; prefix text;
begin
  if auth.uid() is null or not app.is_member(p_club) then perform app.deny(); end if;
  if not app.report_on(p_club) then perform app.fail('本店不需在網站回報匯款，請將明細傳至官方 LINE'); end if;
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

create or replace function public.add_tip(p_order uuid, p_parts int[], p_method uuid, p_report text) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); v_total int; v_id uuid; v_ids uuid[];
begin
  if not app.is_order_customer(p_order) then perform app.deny(); end if;
  p_parts := array(select unnest(p_parts));   -- 索引一律從 1 起算
  if o.status <> '已結單' then perform app.fail('訂單完成後才能給小費'); end if;
  v_ids := array(select x.player_id from app.participants(p_order) x order by x.idx, x.seq);
  if coalesce(cardinality(p_parts),0) <> cardinality(v_ids)
     or exists (select 1 from unnest(p_parts) x where x is null or x < 0 or x > 1000000)
     or exists (select 1 from unnest(v_ids, p_parts) u(pid, amt) where u.pid is null and u.amt <> 0) then perform app.fail('小費金額不正確'); end if;
  v_total := (select sum(x) from unnest(p_parts) x);
  if v_total <= 0 then perform app.fail('請選擇小費金額'); end if;
  /* 關閉回報時：小費金額照樣由顧客填（不算匯款回報），但不收末五碼或說明；舊網頁帶著回報內容會被擋下 */
  if app.report_on(o.club_id) then
    if btrim(coalesce(p_report,'')) = '' then perform app.fail('請填小費的付款末五碼或說明'); end if;
  elsif btrim(coalesce(p_report,'')) <> '' then perform app.fail('本店不需在網站回報匯款，請將明細傳至官方 LINE');
  end if;
  if not exists (select 1 from payment_methods where id = p_method and club_id = o.club_id and active) then perform app.fail('付款方式不存在'); end if;
  insert into tips (order_id, club_id, amount, parts, player_ids, method_id, report) values (p_order, o.club_id, v_total, p_parts, v_ids, p_method, left(btrim(coalesce(p_report,'')),60)) returning id into v_id;
  perform app.log(p_order, app.cust_actor(o.club_id), '回報小費付款');
  perform app.notify_roles(p_order, '{accountant,owner}', '訂單 ' || o.order_no || ' 有一筆小費待確認');
  update orders set updated_at = now() where id = p_order;
  return v_id;
end $$;

-- 27 「結單要顧客確認」開關（每家俱樂部各自設定，只有老闆能改；預設關閉，既有的俱樂部也是關閉）。
-- 關閉：打手回報完成就直接結單，走和顧客確認／自動完成相同的結單流程（app.complete＋app.recalc）；顧客之後的評分、小費只是回饋。
-- 開啟：原本的流程（待顧客確認）。切換不改任何訂單：已經在「待顧客確認／有爭議」的單照原本流程走完（確認、爭議、自動完成都照舊）。
alter table public.club_settings add column customer_confirm_required boolean not null default false;
grant update (customer_confirm_required) on public.club_settings to authenticated;   -- 更新 policy 本來就限老闆

create function app.confirm_required(p_club uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select customer_confirm_required from club_settings where club_id = p_club $$;

/* 與 04 相同，多一個「由打手回報直接結單」的情況（只換時間軸與通知的文字） */
drop function app.complete(uuid, text);
create function app.complete(p_order uuid, p_actor text, p_by_report boolean default false) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare no text; v_reporter uuid; t text;
begin
  update orders set status = '已結單', closed_at = now() where id = p_order returning order_no, report_by into no, v_reporter;
  if p_by_report then
    perform app.log(p_order, p_actor, '打手回報完成，訂單直接結單（不需顧客確認）');
    t := '訂單 ' || no || '：打手回報完成，已結單';
    perform app.notify_customer(p_order, '訂單 ' || no || '：打手已回報完成，歡迎留下評分');
    perform app.notify_players(p_order, t, v_reporter);
    perform app.notify_roles(p_order, '{cs}', t);
  else
    perform app.log(p_order, p_actor, '確認完成，訂單結單');
    perform app.notify_players(p_order, '訂單 ' || no || ' 已確認完成');
    perform app.notify_roles(p_order, '{cs}', '訂單 ' || no || ' 已確認完成');
  end if;
end $$;

/* 與 25 相同；開關關閉時接著結單。先照舊寫成「待顧客確認」（同一個交易內，外面看不到），
   讓掛在狀態變動上的處理（逾時紀錄等）和原本完全一樣，再走共用的結單流程。
   結單條件和原本進入「待顧客確認」相同：單上任一位目前拿著位置的打手回報即可（雙人單也是）。 */
create or replace function public.report_done(p_order uuid, p_actual text, p_note text, p_images text[], p_result jsonb default null) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id); t text; v_confirm boolean;
begin
  if me is null or not exists (select 1 from order_slots where order_id = p_order and player_id = me) then perform app.deny(); end if;
  if o.status <> '進行中' and not (o.status = '已排定' and o.ends_at <= now() and not o.is_long) then perform app.fail('這張單目前不能回報'); end if;
  if btrim(coalesce(p_actual,'')) = '' then perform app.fail('請填實際局數或時數'); end if;
  perform app.check_images(p_order, p_images, 1);
  if p_result is not null and (jsonb_typeof(p_result) <> 'object' or length(p_result::text) > 2000) then perform app.fail('成果資料格式不正確'); end if;
  v_confirm := app.confirm_required(o.club_id);
  update orders set status = '待顧客確認', report_by = me, report_at = now(), report_actual = left(btrim(p_actual),30),
    report_note = left(coalesce(p_note,''),200), report_images = p_images, report_result = p_result where id = p_order;
  perform app.log(p_order, app.pname(me), '回報打完了');
  if v_confirm then
    t := '訂單 ' || o.order_no || '：打手回報完成，等顧客確認';
    perform app.notify_customer(p_order, t);
    perform app.notify_roles(p_order, '{cs}', t);
    perform app.notify_players(p_order, t, me);
  else
    perform app.complete(p_order, app.pname(me), true);
    perform app.recalc(p_order);
  end if;
end $$;

/* 結單後的「回報問題」（只在開關關閉時）：通知客服與老闆、記在時間軸；不改訂單狀態與金額，由員工人工處理。
   結單後 72 小時內，每張單最多 3 次。 */
create function public.report_issue(p_order uuid, p_text text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); v_text text := left(btrim(coalesce(p_text,'')), 300);
begin
  if not app.is_order_customer(p_order) then perform app.deny(); end if;
  if app.confirm_required(o.club_id) then perform app.fail('這張單目前不能回報問題'); end if;
  if o.status <> '已結單' or o.closed_at is null then perform app.fail('這張單目前不能回報問題'); end if;
  if o.closed_at <= now() - interval '72 hours' then perform app.fail('結單超過 72 小時，請直接聯絡客服'); end if;
  if v_text = '' then perform app.fail('請寫下問題'); end if;
  if (select count(*) from order_events where order_id = p_order and starts_with(text, '回報問題：')) >= 3 then
    perform app.fail('已經回報過了，請直接聯絡客服'); end if;
  perform app.log(p_order, app.cust_actor(o.club_id), '回報問題：' || v_text);
  perform app.notify_roles(p_order, '{cs,owner}', '訂單 ' || o.order_no || ' 顧客回報問題：' || v_text);
  update orders set updated_at = now() where id = p_order;
end $$;

revoke execute on function app.confirm_required(uuid), app.complete(uuid, text, boolean) from public, anon, authenticated;
revoke execute on function public.report_issue(uuid, text) from public, anon, authenticated;
grant execute on function public.report_issue(uuid, text) to authenticated;

commit;
