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
