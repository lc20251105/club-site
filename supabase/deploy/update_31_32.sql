begin;
-- 31 把寫死的業務規則打開給老闆調整。要在換上新版前端之前跑。
-- 全部存在 club_settings.rules（jsonb，只放改過的鍵；沒放的用預設）。預設值＝原本的行為，套用本檔不改任何既有行為與資料。
-- 只有該店老闆能改（沿用 club_settings 的更新 policy）；型別與範圍由觸發器檢查；規則一律在資料庫函式裡執行。

alter table public.club_settings add column rules jsonb not null default '{}';
grant update (rules) on public.club_settings to authenticated;

create function app.rule_defaults() returns jsonb language sql immutable as $$
  select '{"qty_max_customer":8,"qty_max_staff":12,"unpaid_max":3,"booking_days":0,"min_lead_minutes":0,"order_prefix":"A",
    "notify_new_order":["cs","owner"],"notify_payment":["accountant","owner"],"issue_hours":72,"issue_max":3,
    "self_cancel_hours":0,"cs_cancel_closed":false,"cs_refund":false,
    "relay_max":4,"extend_choices":[30,60,120],"locked_pickable":false,"player_can_quit":true,"player_sees_contact":true,"report_shot_required":true,
    "tip_min":1,"tip_max":0,"tip_choices":[50,100,200]}'::jsonb $$;

create function app.rule(p_club uuid, p_key text) returns jsonb language sql stable security definer set search_path = public, pg_temp as
$$ select coalesce((select rules -> p_key from club_settings where club_id = p_club), app.rule_defaults() -> p_key) $$;
create function app.rule_int(p_club uuid, p_key text) returns int language sql stable security definer set search_path = public, pg_temp as
$$ select (app.rule(p_club, p_key) #>> '{}')::int $$;
create function app.rule_bool(p_club uuid, p_key text) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select (app.rule(p_club, p_key) #>> '{}')::boolean $$;
create function app.rule_text(p_club uuid, p_key text) returns text language sql stable security definer set search_path = public, pg_temp as
$$ select app.rule(p_club, p_key) #>> '{}' $$;
create function app.rule_list(p_club uuid, p_key text) returns text[] language sql stable security definer set search_path = public, pg_temp as
$$ select array(select v from jsonb_array_elements_text(app.rule(p_club, p_key)) with ordinality x(v, n) order by n) $$;

create function app.check_rules() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare k text; v jsonb; e jsonb; lo int; hi int; ok boolean;
  ints constant jsonb := '{"qty_max_customer":[1,50],"qty_max_staff":[1,99],"unpaid_max":[0,50],"booking_days":[0,60],"min_lead_minutes":[0,10080],
    "issue_hours":[1,720],"issue_max":[1,20],"self_cancel_hours":[0,168],"relay_max":[2,4],"tip_min":[1,1000000],"tip_max":[0,2000000]}';
begin
  if new.rules is null or jsonb_typeof(new.rules) <> 'object' then perform app.fail('規則設定格式不正確'); end if;
  for k, v in select * from jsonb_each(new.rules) loop
    ok := false;
    if ints ? k then
      lo := (ints->k->>0)::int; hi := (ints->k->>1)::int;
      ok := jsonb_typeof(v) = 'number' and (v #>> '{}') ~ '^[0-9]{1,7}$';
      if ok then ok := (v #>> '{}')::int between lo and hi; end if;
      if not ok then perform app.fail('規則「' || k || '」要是 ' || lo || ' 到 ' || hi || ' 的整數'); end if;
    elsif k in ('cs_cancel_closed','cs_refund','locked_pickable','player_can_quit','player_sees_contact','report_shot_required') then
      ok := jsonb_typeof(v) = 'boolean';
    elsif k = 'order_prefix' then
      ok := jsonb_typeof(v) = 'string' and (v #>> '{}') ~ '^[A-Za-z0-9]{0,4}$';
    elsif k in ('extend_choices','tip_choices') then
      if jsonb_typeof(v) = 'array' and jsonb_array_length(v) between 1 and 6 then
        ok := true; hi := case when k = 'extend_choices' then 480 else 1000000 end;
        for e in select * from jsonb_array_elements(v) loop
          if jsonb_typeof(e) <> 'number' or (e #>> '{}') !~ '^[0-9]{1,7}$' then ok := false;
          elsif (e #>> '{}')::int not between 1 and hi then ok := false;
          end if;
        end loop;
      end if;
    elsif k in ('notify_new_order','notify_payment') then
      if jsonb_typeof(v) = 'array' and jsonb_array_length(v) between 1 and 3 then
        ok := not exists (select 1 from jsonb_array_elements(v) x where jsonb_typeof(x) <> 'string' or (x #>> '{}') not in ('cs','accountant','owner'));
      end if;
    else
      perform app.fail('不認得的規則：' || k);
    end if;
    if not ok then perform app.fail('規則「' || k || '」的值不正確'); end if;
  end loop;
  if coalesce((new.rules->>'tip_max')::int, 0) > 0 and (new.rules->>'tip_max')::int < coalesce((new.rules->>'tip_min')::int, 1) then
    perform app.fail('規則「小費」：上限不能比下限低'); end if;
  return new;
end $$;
create trigger check_rules before insert or update of rules on public.club_settings for each row execute function app.check_rules();

revoke execute on function app.rule_defaults(), app.rule(uuid, text), app.rule_int(uuid, text), app.rule_bool(uuid, text),
  app.rule_text(uuid, text), app.rule_list(uuid, text), app.check_rules() from public, anon, authenticated;


/* ── 下單：數量上限、未付款上限、可預約天數、最少提前時間、單號開頭、新訂單通知對象（其餘與 30 相同） ── */
create or replace function public.create_order(p_club uuid, p_input jsonb) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_manual boolean := (p_input ? 'customer_id') or (p_input ? 'customer_nick');
  v_cust customers; pl plans; sb sub_plans; q jsonb; st text;
  v_qty int := coalesce((p_input->>'qty')::int, 1);
  v_ids uuid[]; v_designate boolean[]; v_date date := (p_input->>'date')::date; v_hour double precision; v_hours double precision; v_reserved double precision; v_n int; i int;
  v_from timestamptz; v_to timestamptz; v_method uuid := nullif(p_input->>'pay_method_id','')::uuid;
  v_wallet boolean := coalesce((p_input->>'pay_with_wallet')::boolean, false);
  v_amounts int[]; v_fees int[]; v_due int; v_base numeric; v_no text; v_id uuid; v_day date; v_seq int; v_phone text;
  v_flash_id uuid; v_flash jsonb;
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

  if not v_manual and not app.feature_on(p_club, 'designate')
     and exists (select 1 from jsonb_array_elements_text(coalesce(p_input->'player_ids','[]')) x(v) where nullif(x.v, '') is not null) then
    perform app.fail('本店目前不開放指定打手，由客服安排');
  end if;
  if (p_input->>'team_size')::int = 2 and not app.feature_on(p_club, 'duo') then perform app.fail('本店目前不開放雙人單'); end if;

  select * into pl from plans where id = (p_input->>'plan_id')::uuid and club_id = p_club and active;
  if not found then perform app.fail('找不到方案'); end if;
  select * into sb from sub_plans where id = (p_input->>'sub_plan_id')::uuid and plan_id = pl.id;
  if not found then perform app.fail('找不到子方案'); end if;
  perform pg_advisory_xact_lock(hashtextextended('customer:' || v_cust.id::text, 0));   -- 限購與未付款上限要排隊
  if app.limit_block(v_cust.id, sb.id) is not null then perform app.fail(app.limit_block(v_cust.id, sb.id)); end if;
  if not v_manual and not v_wallet and (select count(*) from orders o join order_bills b on b.order_id = o.id
       where o.customer_id = v_cust.id and not o.by_staff and o.status not in ('已取消','已結單') and b.pay_status in ('未付款','已回報')) >= nullif(app.rule_int(p_club, 'unpaid_max'), 0) then
    perform app.fail('你已經有 ' || app.rule_int(p_club, 'unpaid_max') || ' 筆尚未完成付款的訂單，請先付款或取消');
  end if;
  if v_qty < 1 then perform app.fail('數量不正確'); end if;
  if v_qty > app.rule_int(p_club, case when v_manual then 'qty_max_staff' else 'qty_max_customer' end) then
    perform app.fail('數量不正確，一張單最多 ' || app.rule_int(p_club, case when v_manual then 'qty_max_staff' else 'qty_max_customer' end)); end if;
  if v_date is null or coalesce(p_input->>'start','') !~ '^([01][0-9]|2[0-3]):(00|30)$' then perform app.fail('請選擇預約日期與時間'); end if;
  if v_wallet then v_method := null; end if;
  if v_method is null and not v_manual and not v_wallet then perform app.fail('請選擇付款方式'); end if;
  if v_method is not null and not exists (select 1 from payment_methods where id = v_method and club_id = p_club and (active or v_manual)) then
    perform app.fail('付款方式不存在'); end if;

  v_ids := array(select nullif(v,'')::uuid from jsonb_array_elements_text(coalesce(p_input->'player_ids','[]')) with ordinality x(v,ord) order by ord);
  v_designate := case when v_manual
    then array(select v::boolean from jsonb_array_elements_text(coalesce(p_input->'designate','[]')) with ordinality x(v,ord) order by ord)
    else array(select x is not null from unnest(v_ids) with ordinality u(x,ord) order by ord) end;
  /* 限時特價：先鎖住特價那一列再算價錢。同時搶最後一個名額的人在這裡排隊，
     輪到時下一個敘述看得到前一張單，名額已滿就自動用原價 */
  select f.id into v_flash_id from flash_sales f
    where f.sub_plan_id = sb.id and f.active and f.starts_at <= now() and f.ends_at > now() for update;
  q := app.quote(p_club, pl.id, sb.id, v_qty, (p_input->>'team_size')::int, v_ids,
                 array(select v::uuid from jsonb_array_elements_text(coalesce(p_input->'addon_ids','[]')) v), v_designate);
  v_flash := nullif(q->'flash', 'null'::jsonb);
  if v_flash is not null and (v_flash->>'id')::uuid is distinct from v_flash_id then
    perform app.fail('特價內容剛剛更新，請再確認一次'); end if;
  /* 前端帶了畫面上的金額：和現在算出來的不一樣就不成立，讓顧客看過新價格再送一次 */
  if nullif(p_input->>'expected_total', '') is not null and (p_input->>'expected_total')::numeric <> (q->>'due')::int then
    if exists (select 1 from flash_sales where sub_plan_id = sb.id)
       and not (app.duo_default(p_club) and (q->>'team_size')::int = 1) then   -- 單護本來就不套特價
      perform app.fail('特價已結束或名額已滿，價格已更新，請再確認一次');
    end if;
    perform app.fail('價格已更新，請再確認一次');
  end if;
  v_n := (q->>'team_size')::int; v_hours := (q->>'hours')::double precision; v_reserved := (q->>'reserved_hours')::double precision;
  v_amounts := array(select v::int from jsonb_array_elements_text(q->'amounts') with ordinality x(v,ord) order by ord);
  v_fees := array(select v::int from jsonb_array_elements_text(q->'fees') with ordinality x(v,ord) order by ord);
  v_due := (q->>'due')::int;
  v_ids := v_ids[1:v_n];
  if v_ids[1] is not null and v_ids[1] = v_ids[2] then perform app.fail('兩個位置不能是同一人'); end if;
  if v_manual and p_input ? 'due_override' and (p_input->>'due_override')::int <> v_due then
    v_flash := null;   -- 員工自己改了應收：這張單不算用特價、不占名額
    declare parts int[] := app.split(greatest(0, (p_input->>'due_override')::int - (q->>'addon_total')::int - (select sum(x)::int from unnest(v_fees) x)), v_n);
    begin
      for i in 1..v_n loop v_amounts[i] := parts[i] + v_fees[i]; end loop;
      v_due := (select sum(x) from unnest(v_amounts) x) + (q->>'addon_total')::int;
    end;
  end if;

  v_hour := app.hm(p_input->>'start');
  if v_hour < app.open_hour(p_club) then v_hour := v_hour + 24; end if;
  if not v_manual and app.rule_int(p_club, 'booking_days') > 0
     and v_date > (select (now() at time zone timezone)::date from clubs where id = p_club) + app.rule_int(p_club, 'booking_days') - 1 then
    perform app.fail('只開放預約 ' || app.rule_int(p_club, 'booking_days') || ' 天內的時段'); end if;
  v_from := app.ts(p_club, v_date, v_hour); v_to := app.ts(p_club, v_date, v_hour + v_reserved);
  perform app.lock_players(v_ids);
  for i in 1..v_n loop
    if v_ids[i] is not null and not exists (select 1 from players where id = v_ids[i] and active) then perform app.fail('這位打手目前未上架'); end if;
    if v_manual then
      if v_ids[i] is not null and app.is_booked(v_ids[i], v_from, v_to) then perform app.fail('有打手該時段已被預約'); end if;
    else
      if v_hour >= app.close_hour(p_club) then perform app.fail('不在營業時段'); end if;
      st := app.slot_state(p_club, v_ids[i], v_date, v_hour, v_reserved);
      if st <> 'past' and app.rule_int(p_club, 'min_lead_minutes') > 0
         and app.ts(p_club, v_date, v_hour) < now() + make_interval(mins => app.rule_int(p_club, 'min_lead_minutes')) then
        perform app.fail('至少要提前 ' || app.rule_int(p_club, 'min_lead_minutes') || ' 分鐘預約'); end if;
      if st <> 'ok' then perform app.fail('這個時段無法預約（' || case st when 'past' then '已過' when 'off' then '沒上班' when 'full' then '已滿' else '時間不足' end || '）'); end if;
    end if;
  end loop;

  select (now() at time zone timezone)::date into v_day from clubs where id = p_club;
  insert into app.order_counters as c values (p_club, v_day, 1) on conflict (club_id, day) do update set n = c.n + 1 returning n into v_seq;
  v_no := app.rule_text(p_club, 'order_prefix') || to_char(v_day, 'YYYYMMDD') || '-' || lpad(v_seq::text, greatest(3, length(v_seq::text)), '0');
  select commission_pct into v_base from club_private where club_id = p_club;

  insert into orders (club_id, order_no, customer_id, plan_id, plan_name, sub_name, unit, billing, qty, hours, team_size, play_date, start_hour, starts_at, ends_at,
    rules, limit_kind, limit_key, by_staff, reserved_hours, is_long, hours_min)
  values (p_club, v_no, v_cust.id, pl.id, pl.name, sb.name, sb.unit, pl.billing, v_qty, v_hours, v_n, v_date, v_hour, v_from, v_to,
    sb.rules, sb.limit_kind, app.limit_key(sb), v_manual,
    v_reserved, (q->>'long')::boolean, (q->>'hours_min')::boolean) returning id into v_id;
  insert into order_bills (order_id, club_id, addons, addon_total, due, pay_method_id, note, flash_sale_id, flash_label, flash_price, flash_list_price)
  values (v_id, p_club, q->'addons', (q->>'addon_total')::int, v_due, v_method, left(coalesce(p_input->>'note',''), 200),
    (v_flash->>'id')::uuid, v_flash->>'label', (v_flash->>'unit_price')::int, (v_flash->>'list_unit_price')::int);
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
  perform app.notify_roles(v_id, app.rule_list(p_club, 'notify_new_order'), '新訂單 ' || v_no || '（' || pl.name || '）');
  perform app.notify_players(v_id, '你被指定了新訂單 ' || v_no);
  if v_manual then perform app.settle_full(v_id, app.actor(p_club)); end if;
  perform app.recalc(v_id);
  if v_wallet then perform app.wallet_pay(v_id); end if;   -- 餘額不足會整筆退回，訂單不會成立
  return jsonb_build_object('id', v_id, 'order_no', v_no, 'due', v_due);
end $$;

/* 付款回報通知對象可調 */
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
  perform app.notify_roles(p_order, app.rule_list(o.club_id, 'notify_payment'), '訂單 ' || o.order_no || ' 顧客回報付款，待確認');
end $$;

/* 付款回報通知對象可調 */
create or replace function public.request_topup(p_club uuid, p_plan uuid, p_method uuid, p_report text, p_images text[] default '{}')
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare c customers; pl wallet_plans; v_id uuid; prefix text;
begin
  if auth.uid() is null or not app.is_member(p_club) then perform app.deny(); end if;
  if not app.feature_on(p_club, 'wallet') then perform app.fail('本店目前未開放儲值'); end if;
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
  perform app.notify_club(p_club, app.rule_list(p_club, 'notify_payment'), '顧客 ' || coalesce(nullif(c.nick,''),'（未命名）') || ' 回報儲值 ' || app.money(pl.pay_amount) || '，待確認');
  return v_id;
end $$;

/* ── 小費上下限、通知對象 ── */
create or replace function public.add_tip(p_order uuid, p_parts int[], p_method uuid, p_report text) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); v_total int; v_id uuid; v_ids uuid[];
begin
  if not app.is_order_customer(p_order) then perform app.deny(); end if;
  if not app.feature_on(o.club_id, 'tips') then perform app.fail('本店目前未開放小費'); end if;
  p_parts := array(select unnest(p_parts));   -- 索引一律從 1 起算
  if o.status <> '已結單' then perform app.fail('訂單完成後才能給小費'); end if;
  v_ids := array(select x.player_id from app.participants(p_order) x order by x.idx, x.seq);
  if coalesce(cardinality(p_parts),0) <> cardinality(v_ids)
     or exists (select 1 from unnest(p_parts) x where x is null or x < 0 or x > 1000000)
     or exists (select 1 from unnest(v_ids, p_parts) u(pid, amt) where u.pid is null and u.amt <> 0) then perform app.fail('小費金額不正確'); end if;
  v_total := (select sum(x) from unnest(p_parts) x);
  if v_total <= 0 then perform app.fail('請選擇小費金額'); end if;
  if v_total < app.rule_int(o.club_id, 'tip_min') then perform app.fail('小費最少 ' || app.money(app.rule_int(o.club_id, 'tip_min'))); end if;
  if app.rule_int(o.club_id, 'tip_max') > 0 and v_total > app.rule_int(o.club_id, 'tip_max') then
    perform app.fail('小費最多 ' || app.money(app.rule_int(o.club_id, 'tip_max'))); end if;
  /* 關閉回報時：小費金額照樣由顧客填（不算匯款回報），但不收末五碼或說明；舊網頁帶著回報內容會被擋下 */
  if app.report_on(o.club_id) then
    if btrim(coalesce(p_report,'')) = '' then perform app.fail('請填小費的付款末五碼或說明'); end if;
  elsif btrim(coalesce(p_report,'')) <> '' then perform app.fail('本店不需在網站回報匯款，請將明細傳至官方 LINE');
  end if;
  if not exists (select 1 from payment_methods where id = p_method and club_id = o.club_id and active) then perform app.fail('付款方式不存在'); end if;
  insert into tips (order_id, club_id, amount, parts, player_ids, method_id, report) values (p_order, o.club_id, v_total, p_parts, v_ids, p_method, left(btrim(coalesce(p_report,'')),60)) returning id into v_id;
  perform app.log(p_order, app.cust_actor(o.club_id), '回報小費付款');
  perform app.notify_roles(p_order, app.rule_list(o.club_id, 'notify_payment'), '訂單 ' || o.order_no || ' 有一筆小費待確認');
  update orders set updated_at = now() where id = p_order;
  return v_id;
end $$;

/* ── 結單後回報問題：時限與次數 ── */
create or replace function public.report_issue(p_order uuid, p_text text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); v_text text := left(btrim(coalesce(p_text,'')), 300);
begin
  if not app.is_order_customer(p_order) then perform app.deny(); end if;
  if app.confirm_required(o.club_id) then perform app.fail('這張單目前不能回報問題'); end if;
  if o.status <> '已結單' or o.closed_at is null then perform app.fail('這張單目前不能回報問題'); end if;
  if o.closed_at <= now() - make_interval(hours => app.rule_int(o.club_id, 'issue_hours')) then
    perform app.fail('結單超過 ' || app.rule_int(o.club_id, 'issue_hours') || ' 小時，請直接聯絡客服'); end if;
  if v_text = '' then perform app.fail('請寫下問題'); end if;
  if (select count(*) from order_events where order_id = p_order and starts_with(text, '回報問題：')) >= app.rule_int(o.club_id, 'issue_max') then
    perform app.fail('已經回報過了，請直接聯絡客服'); end if;
  perform app.log(p_order, app.cust_actor(o.club_id), '回報問題：' || v_text);
  perform app.notify_roles(p_order, '{cs,owner}', '訂單 ' || o.order_no || ' 顧客回報問題：' || v_text);
  update orders set updated_at = now() where id = p_order;
end $$;

/* ── 取消：顧客自行取消的期限、客服能不能取消已結單（其餘與 29 相同） ── */
create or replace function public.cancel_order(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order);
begin
  if app.has_role(o.club_id, 'cs', 'owner') then
    if o.status = '已取消' then perform app.fail('訂單已經取消'); end if;
    if o.status = '已結單' and not app.has_role(o.club_id, 'owner') then
      if not app.rule_bool(o.club_id, 'cs_cancel_closed') then perform app.require_role(o.club_id, 'owner'); end if;
      perform app.guard_own_order(p_order, o.club_id);
    end if;
    if o.status in ('待顧客確認','有爭議') then perform app.guard_own_order(p_order, o.club_id); end if;
  elsif app.is_order_customer(p_order) then
    if o.status <> '已取消' and exists (select 1 from order_bills where order_id = p_order and (pay_status <> '未付款' or wallet or money_received)) then
      perform app.fail('已付款的訂單不能自行取消，請聯絡客服'); end if;
    if not app.feature_on(o.club_id, 'self_cancel') then perform app.fail('本店不開放自行取消訂單，請聯絡客服'); end if;
    if o.status <> '待確認' then perform app.fail('這張單已經不能取消，請聯絡客服'); end if;
    if app.rule_int(o.club_id, 'self_cancel_hours') > 0 and o.starts_at < now() + make_interval(hours => app.rule_int(o.club_id, 'self_cancel_hours')) then
      perform app.fail('開始前 ' || app.rule_int(o.club_id, 'self_cancel_hours') || ' 小時內不能自行取消，請聯絡客服'); end if;
  else
    perform app.deny();
  end if;
  perform app.log(p_order, case when app.has_role(o.club_id, 'cs', 'owner') then app.actor(o.club_id) else app.cust_actor(o.club_id) end, '訂單狀態改為「已取消」');
  perform app.do_cancel(p_order);
  perform app.recalc(p_order);
end $$;

/* 誰能「退款並取消」：老闆；老闆打開 cs_refund 後客服也行（自己接的單除外） */
create function app.require_refunder(p_order uuid, p_club uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if app.has_role(p_club, 'owner') then return; end if;
  if not app.rule_bool(p_club, 'cs_refund') then perform app.require_role(p_club, 'owner'); end if;
  perform app.require_role(p_club, 'cs');
  perform app.guard_own_order(p_order, p_club);
end $$;
revoke execute on function app.require_refunder(uuid, uuid) from public, anon, authenticated;

create or replace function public.refund_preview(p_order uuid) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order);
begin
  perform app.require_refunder(p_order, o.club_id);
  return jsonb_build_object('paid', app.refund_paid_players(p_order));
end $$;

create or replace function public.refund_and_cancel(p_order uuid, p_reason text default '') returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); b order_bills; v_received int; v_paid jsonb; t text;
  v_reason text := regexp_replace(coalesce(p_reason, ''), '^\s+|\s+$', '', 'g');
begin
  perform app.require_refunder(p_order, o.club_id);
  if o.status = '已取消' then perform app.fail('訂單已經取消'); end if;
  if char_length(v_reason) > 100 then perform app.fail('原因最多 100 個字'); end if;
  select * into b from order_bills where order_id = p_order for update;
  select received into v_received from order_finance where order_id = p_order;
  if not (b.pay_status in ('已回報','已收款') or v_received > 0 or (b.wallet and b.wallet_refunded_at is null)) then
    perform app.fail('這張單沒有收款紀錄，不需要退款，直接取消訂單即可'); end if;
  v_paid := app.refund_paid_players(p_order);   -- 取消後 closed_at 會清掉，要先查
  perform app.log(p_order, app.actor(o.club_id), '退款並取消' || case when v_reason <> '' then '（原因：' || v_reason || '）' else '' end);
  perform public.cancel_order(p_order);
  if not b.wallet and not app.has_role(o.club_id, 'accountant', 'owner') then
    /* 客服沒有改帳的權限：這裡只做「標記已退款」這一件事，寫法與 update_order_finance 相同 */
    if b.pay_status <> '已退款' then
      update order_bills set pay_status = '已退款',
        note = case when v_received > 0 then btrim(note || ' （已退款，原收 ' || app.money(v_received) || '）') else note end where order_id = p_order;
      perform app.log(p_order, app.actor(o.club_id), '標記已退款');
    end if;
    update order_finance set received = 0, handler = app.actor(o.club_id) where order_id = p_order;
    perform app.recalc(p_order);
  elsif not b.wallet then
    perform public.update_order_finance(p_order, case when b.pay_status = '已退款' then '{"received":0}'::jsonb else '{"pay_status":"已退款"}'::jsonb end);
  end if;
  t := '訂單 ' || o.order_no || ' 已退款並取消'
    || case when b.wallet then '，款項已退回儲值餘額' else '，退款事宜請洽客服' end
    || case when v_reason <> '' then '（原因：' || v_reason || '）' else '' end;
  perform app.notify_customer(p_order, t);
  return jsonb_build_object('paid', v_paid);
end $$;

/* ── 一個位置最多幾位接力 ── */
create or replace function public.add_relay(p_order uuid, p_slot int, p_player uuid, p_note text default '')
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); s order_slots; f slot_finance; v_actor text; v_pct numeric; v_seq int; v_old uuid;
begin
  perform app.require_role(o.club_id, 'cs', 'owner');
  if not app.feature_on(o.club_id, 'relay') then perform app.fail('本店目前未開放中途換打手'); end if;
  if o.status not in ('已排定','進行中','待顧客確認','有爭議') then perform app.fail('只有已排定或進行中（尚未結單）的訂單可以加接手打手'); end if;
  if o.status in ('待顧客確認','有爭議') then perform app.guard_own_order(p_order, o.club_id); end if;
  select * into s from order_slots where order_id = p_order and idx = p_slot;
  if not found or s.player_id is null then perform app.fail('這個位置還沒有打手'); end if;
  if not exists (select 1 from players where id = p_player and club_id = o.club_id and active) then perform app.fail('找不到打手'); end if;
  if exists (select 1 from app.participants(p_order) x where x.player_id = p_player)
     or exists (select 1 from order_slots where order_id = p_order and invite_player_id = p_player) then perform app.fail('這位打手已經在這張單上'); end if;
  if (select count(*) from slot_members where order_id = p_order and idx = p_slot) >= app.rule_int(o.club_id, 'relay_max') then
    perform app.fail('一個位置最多 ' || app.rule_int(o.club_id, 'relay_max') || ' 位打手接力'); end if;
  perform app.lock_players(array[p_player]);
  -- 只看剩下的時段有沒有撞單
  if app.is_booked(p_player, greatest(now(), o.starts_at), greatest(o.ends_at, now() + interval '30 minutes'), p_order) then perform app.fail('這位打手該時段有單'); end if;
  v_actor := app.actor(o.club_id); v_old := s.player_id;
  select * into f from slot_finance where order_id = p_order and idx = p_slot;
  if not exists (select 1 from slot_members where order_id = p_order and idx = p_slot) then
    insert into slot_members (order_id, idx, seq, club_id, player_id, source) values (p_order, p_slot, 0, o.club_id, s.player_id, s.source);
    insert into slot_member_contribs (order_id, idx, seq, club_id) values (p_order, p_slot, 0, o.club_id);
    insert into slot_member_finance (order_id, idx, seq, club_id, commission_pct, tip_share, fee_commissioned) values (p_order, p_slot, 0, o.club_id, f.commission_pct, f.tip_share, f.fee_commissioned);
  end if;
  select max(seq) + 1 into v_seq from slot_members where order_id = p_order and idx = p_slot;
  select coalesce((select commission_pct from player_private where player_id = p_player), base_rate) into v_pct from order_finance where order_id = p_order;
  insert into slot_members (order_id, idx, seq, club_id, player_id, source) values (p_order, p_slot, v_seq, o.club_id, p_player, '接手');
  insert into slot_member_contribs (order_id, idx, seq, club_id, note) values (p_order, p_slot, v_seq, o.club_id, left(btrim(coalesce(p_note,'')), 100));
  insert into slot_member_finance (order_id, idx, seq, club_id, commission_pct, fee_commissioned) values (p_order, p_slot, v_seq, o.club_id, v_pct, f.fee_commissioned);
  update order_slots set player_id = p_player, source = '客服指派' where order_id = p_order and idx = p_slot;
  update slot_finance set commission_pct = v_pct where order_id = p_order and idx = p_slot;
  perform app.log(p_order, v_actor, '接手打手 ' || app.pname(p_player) || ' 加入（接 ' || app.pname(v_old) || '）');
  perform app.log_self(p_order, p_player, 'assign');
  perform app.notify_player(p_order, p_player, '你被加入接手訂單 ' || o.order_no || '，打完記得回報，並填「打了多少」');
  perform app.notify_players(p_order, '訂單 ' || o.order_no || ' 由 ' || app.pname(p_player) || ' 接手，請填「打了多少」', p_player);
  perform app.notify_customer(p_order, '訂單 ' || o.order_no || ' 已安排打手 ' || app.pname(p_player) || ' 接手');
  update order_finance set handler = v_actor where order_id = p_order;
  perform app.recalc(p_order);
end $$;

/* ── 逾時鎖定中的打手，顧客能不能指定 ── */
create or replace function app.guard_locked() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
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
  /* 老闆允許時，顧客仍能指定逾時中的打手（員工指派、打手自己接單照舊擋） */
  if not self_service and not mine and not app.is_staff(new.club_id) and app.rule_bool(new.club_id, 'locked_pickable') then return new; end if;
  if mine then perform app.fail('你有逾時未回報的訂單，暫時不能接單'); end if;
  if self_service or app.is_staff(new.club_id) then perform app.fail('這位打手有逾時未回報的訂單，暫時不能接單'); end if;
  perform app.fail('這位打手目前無法預約，請改選其他打手');   -- 顧客不該知道原因
  return new;
end $$;

/* ── 打手能不能自己退單 ── */
create or replace function public.withdraw_slot(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id); s order_slots; v_name text;
begin
  if me is null then perform app.deny(); end if;
  if not app.rule_bool(o.club_id, 'player_can_quit') then perform app.fail('本店不開放打手自行退單，請聯絡客服'); end if;
  select * into s from order_slots where order_id = p_order and player_id = me;
  if not found or o.status not in ('待確認','已排定') then perform app.fail('開始後不能退單'); end if;
  if app.feature_on(o.club_id, 'overdue') and o.status = '已排定' and not o.is_long and o.ends_at <= now() then perform app.fail('已超過預計結束時間，不能退單；請回報結單或聯絡客服'); end if;
  if exists (select 1 from slot_members where order_id = p_order and idx = s.idx) then perform app.fail('接力中的單不能退單，請聯絡客服'); end if;
  v_name := app.pname(me);
  perform app.drop_fee(p_order, s.idx, v_name);
  perform app.empty_slot(p_order, s.idx);
  update order_slots set invite_player_id = null, invite_from_player_id = null, invite_at = null where order_id = p_order and invite_from_player_id = me;
  update orders set status = '待確認' where id = p_order;
  if app.feature_on(o.club_id, 'hall') then   -- 大廳關閉時只退回待確認，由客服重新指派
    insert into bounties (order_id, club_id, amount, note, posted_by) values (p_order, o.club_id, s.bonus, '有人退單，徵人補位', v_name)
      on conflict (order_id) do update set solo = false;
  end if;
  perform app.log(p_order, v_name, case when app.feature_on(o.club_id, 'hall') then '退單，退回搶單大廳' else '退單，等客服重新安排' end);
  perform app.notify_roles(p_order, '{cs,owner}', v_name || ' 退出訂單 ' || o.order_no || case when app.feature_on(o.club_id, 'hall') then '，已回到搶單大廳' else '，請重新指派打手' end);
  perform app.recalc(p_order);
end $$;

/* ── 打手看不看得到顧客的遊戲 ID／LINE ID ── */
create or replace function public.order_contact(p_order uuid) returns table (nick text, game_id text, line_id text, phone text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare o orders; v_staff boolean; v_mine boolean; v_player boolean;
begin
  select * into o from orders where id = p_order;
  if not found or auth.uid() is null then perform app.deny(); end if;
  v_staff := app.is_staff(o.club_id); v_mine := app.is_order_customer(p_order);
  v_player := exists (select 1 from order_slots s where s.order_id = p_order and s.player_id = app.my_player_id(o.club_id));
  if not (v_staff or v_mine or v_player or app.is_order_player(p_order)) then perform app.deny(); end if;
  return query select c.nick,
    case when v_staff or v_mine or (v_player and o.status not in ('待確認','已取消') and app.rule_bool(o.club_id, 'player_sees_contact')) then c.game_id end,
    case when v_staff or v_mine or (v_player and o.status not in ('待確認','已取消') and app.rule_bool(o.club_id, 'player_sees_contact')) then c.line_id end,
    case when v_staff or v_mine then c.phone end
  from customers c where c.id = o.customer_id;
end $$;

/* ── 回報打完要不要附截圖 ── */
create or replace function public.report_done(p_order uuid, p_actual text, p_note text, p_images text[], p_result jsonb default null) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id); t text; v_confirm boolean;
begin
  if me is null or not exists (select 1 from order_slots where order_id = p_order and player_id = me) then perform app.deny(); end if;
  if o.status <> '進行中' and not (o.status = '已排定' and o.ends_at <= now() and not o.is_long) then perform app.fail('這張單目前不能回報'); end if;
  if btrim(coalesce(p_actual,'')) = '' then perform app.fail('請填實際局數或時數'); end if;
  perform app.check_images(p_order, p_images, case when app.rule_bool(o.club_id, 'report_shot_required') then 1 else 0 end);
  if p_result is not null and (jsonb_typeof(p_result) <> 'object' or length(p_result::text) > 2000) then perform app.fail('成果資料格式不正確'); end if;
  v_confirm := app.confirm_required(o.club_id);
  update orders set status = '待顧客確認', report_by = me, report_at = now(), report_actual = left(btrim(p_actual),30),
    report_note = left(coalesce(p_note,''),200), report_images = coalesce(p_images, '{}'), report_result = p_result where id = p_order;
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

-- 32 顧客自己改資料（update_my_customer）、老闆更換顧客的手機號碼（change_account_phone）。
-- update_customer 的本體搬到 app.update_customer_core，員工版與本人版共用同一套檢查與副本更新。

/* 不做權限檢查，只能由下面兩個函式呼叫。p_self＝本人自己改 */
create function app.update_customer_core(p_customer uuid, p_nick text, p_game_id text, p_line_id text, p_self boolean)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c customers; v_nick text; v_game text; v_line text; v_fields text[] := '{}';
  v_reserved constant text[] := array['系統','老闆','客服','會計','顧客'];
  v_texts constant text[] := array['建立訂單','回報付款','回報有問題，交給客服','回報小費付款','以儲值餘額付款','確認完成，訂單結單','訂單狀態改為「已取消」'];
  v_nicks text[]; v_others text[]; v_player uuid; v_pname text; v_shared boolean;
begin
  select * into c from customers where id = p_customer for update;
  if not found then perform app.deny(); end if;
  v_nick := regexp_replace(p_nick, '^\s+|\s+$', '', 'g');
  v_game := regexp_replace(p_game_id, '^\s+|\s+$', '', 'g');
  v_line := regexp_replace(p_line_id, '^\s+|\s+$', '', 'g');
  if v_nick = '' then perform app.fail('請填暱稱'); end if;
  if char_length(v_nick) > 30 then perform app.fail('暱稱最多 30 個字'); end if;
  if char_length(v_game) > 40 then perform app.fail('遊戲 ID 最多 40 個字'); end if;
  if char_length(v_line) > 40 then perform app.fail('LINE ID 最多 40 個字'); end if;
  if v_nick is distinct from c.nick and v_nick is not null then v_fields := v_fields || '暱稱'::text; end if;
  if v_game is distinct from c.game_id and v_game is not null then v_fields := v_fields || '遊戲 ID'::text; end if;
  if v_line is distinct from c.line_id and v_line is not null then v_fields := v_fields || 'LINE ID'::text; end if;

  /* 比對密碼會讓呼叫者知道「猜對了沒」，所以只在他本來就能重設這個帳號密碼（或就是本人）時比對，
     範圍與 reset_password 相同。其他情況（例如客服改員工的資料）照改、不比對。 */
  if c.user_id is not null and (c.user_id = auth.uid()
      or (app.has_role(c.club_id, 'owner') and not exists (select 1 from memberships t where t.user_id = c.user_id and t.club_id <> c.club_id
            and t.roles && array['player','cs','accountant','owner'] and not app.has_role(t.club_id, 'owner')))
      or (not app.has_role(c.club_id, 'owner') and app.is_customer_only(c.user_id))) then
    if ('暱稱' = any(v_fields) and (app.nick_is_password(c.user_id, p_nick) or app.nick_is_password(c.user_id, v_nick)))
       or ('遊戲 ID' = any(v_fields) and (app.nick_is_password(c.user_id, p_game_id) or app.nick_is_password(c.user_id, v_game)))
       or ('LINE ID' = any(v_fields) and (app.nick_is_password(c.user_id, p_line_id) or app.nick_is_password(c.user_id, v_line))) then
      perform app.fail('暱稱、遊戲 ID、LINE ID 不能和密碼一樣');
    end if;
  end if;

  update customers set nick = coalesce(v_nick, nick), game_id = coalesce(v_game, game_id), line_id = coalesce(v_line, line_id) where id = c.id;

  if v_nick is not null then
    select p.id, p.name into v_player, v_pname from player_private pp join players p on p.id = pp.player_id
      where pp.club_id = c.club_id and pp.user_id = c.user_id;
    update reviews set nickname = v_nick where club_id = c.club_id and customer_id = c.id and nickname not in ('匿名老闆', v_nick);

    /* 時間軸署名沒有帳號欄位：這位顧客自己的動作上出現過的署名，就是他用過的暱稱（含改過的舊暱稱） */
    select coalesce(array_agg(distinct x.actor), '{}') into v_nicks from (
      select e.actor from order_events e join orders o on o.id = e.order_id
        where o.club_id = c.club_id and o.customer_id = c.id and e.text = any(v_texts)
      union all select c.nick) x
      where x.actor <> '' and x.actor <> all(v_reserved);
    select coalesce(array_agg(name), '{}') into v_others from players where club_id = c.club_id and id is distinct from v_player;
    update order_events e set actor = v_nick from orders o
      where o.id = e.order_id and o.club_id = c.club_id and o.customer_id = c.id and e.actor = any(v_nicks) and e.actor <> v_nick
        and (e.text = any(v_texts) or e.actor <> all(v_others));

    /* 儲值流水帳有經手帳號，認得出哪幾列是顧客本人（打手身分時署名是打手名稱，不動） */
    update wallet_txns set actor = v_nick
      where club_id = c.club_id and customer_id = c.id and actor_id = c.user_id and actor <> all(v_reserved)
        and actor <> v_nick and actor is distinct from v_pname;

    /* 打手名稱是從暱稱帶過去的（公開看得到）：和舊暱稱一字不差才一起改 */
    if v_pname = c.nick and c.nick <> '' and c.nick <> v_nick then
      /* 本人自己改時：不能改成別的打手的名字；舊名字別人也在用時，不做全俱樂部的署名替換（分不出是誰的） */
      if p_self and v_nick = any(v_others) then perform app.fail('這個暱稱和其他打手的名稱重複，請換一個'); end if;
      v_shared := p_self and (c.nick = any(v_others)
        or exists (select 1 from customers x where x.club_id = c.club_id and x.id <> c.id and x.nick = c.nick));
      update players set name = v_nick where id = v_player;
      if not v_shared then
        update order_events set actor = v_nick where club_id = c.club_id and actor = c.nick and c.nick <> all(v_reserved);
        update bounties set posted_by = v_nick where club_id = c.club_id and posted_by = c.nick and c.nick <> all(v_reserved);
      end if;
    end if;
  end if;

  /* 讓開著的畫面重新抓顧客資料 */
  update orders set updated_at = now() where club_id = c.club_id and customer_id = c.id;
  if cardinality(v_fields) > 0 then
    -- target：有帳號記帳號，LINE 來客記顧客資料 id；內容只寫改了哪些欄位
    perform app.audit(c.club_id, coalesce(c.user_id, c.id), 'update_customer', array_to_string(v_fields, '、'));
  end if;
end $$;
revoke execute on function app.update_customer_core(uuid, text, text, text, boolean) from public, anon, authenticated;

create or replace function public.update_customer(p_customer uuid, p_nick text default null, p_game_id text default null, p_line_id text default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_club uuid;
begin
  if auth.uid() is null then perform app.deny(); end if;
  select club_id into v_club from customers where id = p_customer;
  if v_club is null or not app.has_role(v_club, 'owner', 'cs') then perform app.deny(); end if;
  perform app.update_customer_core(p_customer, p_nick, p_game_id, p_line_id, false);
end $$;

/* 本人改自己在這家俱樂部的資料。null＝不改；遊戲 ID、LINE ID 傳空字串＝清掉 */
create function public.update_my_customer(p_club uuid, p_nick text, p_game_id text default null, p_line_id text default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  if auth.uid() is null or not app.is_member(p_club) then perform app.deny(); end if;
  select id into v_id from customers where club_id = p_club and user_id = auth.uid();
  if v_id is null then perform app.deny(); end if;
  if p_nick is null then perform app.fail('請填暱稱'); end if;
  perform app.update_customer_core(v_id, p_nick, p_game_id, p_line_id, true);
end $$;

/* ── 更換手機號碼（＝登入帳號）。只有老闆，且對方在任何俱樂部都沒有員工身分。
      帳號是跨俱樂部共用的：改了之後每一家都用新號碼登入，密碼、訂單、儲值都不動。
      正式版的 auth.identities／email_change* 欄位用動態 SQL，欄位不存在就跳過 ── */
create function public.change_account_phone(p_club uuid, p_user uuid, p_new_phone text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_new text := app.phone(p_new_phone); v_old text; v_email text; v_new_email text; v_col text;
begin
  perform app.require_role(p_club, 'owner');
  if not exists (select 1 from memberships where club_id = p_club and user_id = p_user) then perform app.deny(); end if;
  if exists (select 1 from memberships where user_id = p_user and roles && array['player','cs','accountant','owner']) then
    perform app.fail('員工帳號的號碼請聯絡系統管理者處理'); end if;
  -- 和註冊同一個規則：09 開頭的 10 碼（886 開頭會轉成 0）
  if v_new !~ '^09[0-9]{8}$' then perform app.fail('請輸入 09 開頭的 10 碼手機號碼'); end if;
  select email into v_email from auth.users where id = p_user for update;
  -- 只處理「<手機>@<網域>」這種帳號；網域沿用原本的
  if coalesce(v_email, '') !~ '^09[0-9]{8}@.+$' then perform app.fail('這個帳號不是用手機號碼登入的，請聯絡系統管理者處理'); end if;
  v_old := split_part(v_email, '@', 1);
  if v_new = v_old then perform app.fail('新號碼和目前的號碼一樣'); end if;
  if exists (select 1 from auth.users where id <> p_user and (split_part(email, '@', 1) = v_new or app.phone(phone) = v_new)) then
    perform app.fail('這個號碼已經有人註冊'); end if;
  v_new_email := v_new || '@' || split_part(v_email, '@', 2);

  begin
    update auth.users set email = v_new_email where id = p_user;
  exception when unique_violation then
    perform app.fail('這個號碼已經有人註冊');
  end;
  for v_col in select column_name from information_schema.columns where table_schema = 'auth' and table_name = 'users'
      and column_name in ('email_change', 'email_change_token_new', 'email_change_token_current') loop
    execute format('update auth.users set %I = %L where id = $1', v_col, '') using p_user;
  end loop;
  if exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'updated_at') then
    execute 'update auth.users set updated_at = now() where id = $1' using p_user;
  end if;
  if exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'raw_user_meta_data') then
    execute $q$update auth.users set raw_user_meta_data = raw_user_meta_data
      || case when raw_user_meta_data ? 'email' then jsonb_build_object('email', $2) else '{}'::jsonb end
      || case when raw_user_meta_data ? 'phone' then jsonb_build_object('phone', $3) else '{}'::jsonb end
      where id = $1 and raw_user_meta_data ?| array['email','phone']$q$ using p_user, v_new_email, v_new;
  end if;
  if to_regclass('auth.identities') is not null then
    -- email 欄位是由 identity_data 產生的，不能直接寫；provider_id 一般是使用者 id，只有存舊信箱的才換
    execute $q$update auth.identities set identity_data = identity_data || jsonb_build_object('email', $2),
        provider_id = case when lower(provider_id) = lower($3) then $2 else provider_id end, updated_at = now()
      where user_id = $1 and provider = 'email'$q$ using p_user, v_new_email, v_email;
  end if;

  -- 每家俱樂部的顧客資料一起換；LINE 來客（user_id 空）不動、不自動合併
  update customers set phone = v_new where user_id = p_user;
  perform app.audit(p_club, p_user, 'change_phone', '末三碼 ' || right(v_old, 3) || ' → ' || right(v_new, 3));
end $$;

revoke execute on function public.update_my_customer(uuid, text, text, text), public.change_account_phone(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.update_my_customer(uuid, text, text, text), public.change_account_phone(uuid, uuid, text) to authenticated;

commit;
