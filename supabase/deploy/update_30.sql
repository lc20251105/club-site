begin;
-- 30 預設雙護：一張單預設由兩位打手護航，只有老闆勾「可單護」的子方案能只找一位。
-- 要和新版前端一起上（舊網頁預設送 1 位打手，在預設雙護的店會被擋下）。
--
-- 欄位的意思由 club_settings.default_duo 決定（實際生效還要 feat_duo 開著）：
--   true ：sub_plans.price＝雙護價（兩位合計，＝原本的菜單價）、price_solo＝單護價、allow_solo＝可單護；
--          price_duo／allow_duo 不使用（原值保留）。
--   false：與原本完全相同（price＝單人價、price_duo＝雙護總價、allow_duo＝可雙護）。
-- 不改任何既有子方案的價錢，也不改任何訂單。

alter table public.sub_plans
  add column allow_solo boolean not null default false,
  add column price_solo int check (price_solo > 0);

/* 一口價的子方案勾了可單護就一定要有單護價；計時單的價錢看打手時薪，不需要 */
create function app.sub_solo_check() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.allow_solo and new.price_solo is null and (select billing from plans where id = new.plan_id) <> 'hourly' then
    perform app.fail('「' || new.name || '」勾了可單護，請填單護價');
  end if;
  return new;
end $$;
create trigger sub_solo_check before insert or update of allow_solo, price_solo, plan_id on public.sub_plans
  for each row execute function app.sub_solo_check();

/* 既有的兩家與之後新開的店都預設開（俱樂部要求） */
alter table public.club_settings add column default_duo boolean not null default true;
grant update (default_duo) on public.club_settings to authenticated;   -- 更新 policy 本來就限老闆

/* 雙人單功能關閉時整家只有單人單，default_duo 不作用 */
create function app.duo_default(p_club uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select app.feature_on(p_club, 'duo') and coalesce((select default_duo from club_settings where club_id = p_club), true) $$;
revoke execute on function app.duo_default(uuid) from public, anon, authenticated;

/* 提醒：原本雙護總價和菜單價不同的子方案，上線後雙護收的是菜單價（price），請老闆確認 */
do $$
declare r record;
begin
  for r in select c.slug, p.name plan, s.name, s.price, s.price_duo from sub_plans s
      join plans p on p.id = s.plan_id join clubs c on c.id = s.club_id
      where p.billing <> 'hourly' and s.allow_duo and s.price_duo is distinct from s.price and s.price_duo is not null loop
    raise warning '請確認雙護價：% %・% 菜單價 %，原雙護總價 %', r.slug, r.plan, r.name, r.price, r.price_duo;
  end loop;
end $$;

/* ── 報價：與 22 相同，加上預設雙護 ── */
create or replace function app.quote(p_club uuid, p_plan uuid, p_sub uuid, p_qty int, p_team int, p_players uuid[], p_addons uuid[], p_designate boolean[]) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare pl plans; sb sub_plans; pr players; n int; i int; amounts int[] := '{}'; fees int[] := '{}'; base int[]; v_addons jsonb; v_addon_total int; f int; v_h double precision; v_long double precision;
  fs flash_sales; v_list int; v_unit int; v_flash jsonb; v_def boolean := app.duo_default(p_club);
begin
  select * into pl from plans where id = p_plan and club_id = p_club;
  if not found then perform app.fail('找不到方案'); end if;
  select * into sb from sub_plans where id = p_sub and plan_id = p_plan;
  if not found then perform app.fail('找不到子方案'); end if;
  if p_qty is null or p_qty < 1 then perform app.fail('數量不正確'); end if;
  if v_def then
    /* 預設雙護：沒指定人數就是 2 位；只有勾了「可單護」（一口價還要有單護價）的子方案能下 1 位。
       員工、老闆代客下單也一樣 */
    n := case when p_team = 1 then 1 else 2 end;
    if n = 1 and not (sb.allow_solo and (pl.billing = 'hourly' or sb.price_solo is not null)) then
      perform app.fail('這個項目只開放雙護（2 位打手），不能單護下單');
    end if;
  else
    n := case when p_team = 2 and sb.allow_duo and (pl.billing = 'hourly' or sb.price_duo is not null) then 2 else 1 end;
  end if;
  if pl.billing <> 'hourly' then
    /* 預設雙護：price＝雙護價（兩位合計），price_solo＝單護價。原本模式：price＝單人價，price_duo＝雙護總價 */
    v_list := case when v_def then (case when n = 2 then sb.price else sb.price_solo end)
                   else (case when n = 2 then sb.price_duo else sb.price end) end;
    v_unit := v_list;
    /* 預設雙護的店，限時特價只換雙護價；單護一律收單護價 */
    if not (v_def and n = 1) then fs := app.flash_for(sb.id); end if;
    if fs.id is not null then
      /* 單人：特價就是新單價。雙護：雙護總價折掉同樣的金額（雙護＝單人價時，結果就是特價） */
      v_unit := case when n = 2 and not v_def then least(v_list, greatest(fs.price, v_list - (sb.price - fs.price))) else fs.price end;
      if v_unit < v_list then
        v_flash := jsonb_build_object('id', fs.id, 'label', fs.label, 'unit_price', v_unit, 'list_unit_price', v_list,
          'list_total', v_list * p_qty, 'total', v_unit * p_qty, 'ends_at', fs.ends_at,
          'remaining', case when fs.quota is not null then fs.quota - app.flash_used(fs.id) end);
      end if;
    end if;
    base := app.split(v_unit * p_qty, n);
  end if;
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
    'hours_min', sb.hours_is_minimum, 'flash', v_flash, 'long', v_h > v_long, 'reserved_hours', least(v_h, v_long));
end $$;

/* ── 試算、下單：與 05、28 相同，只是沒帶 team_size 時交給 app.quote 決定預設人數 ── */
create or replace function public.quote_order(p_club uuid, p_input jsonb) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare ids uuid[] := array(select nullif(v,'')::uuid from jsonb_array_elements_text(coalesce(p_input->'player_ids','[]')) with ordinality x(v,ord) order by ord);
  q jsonb; v_cust uuid; v_block text; v_kind text;
begin
  if exists (select 1 from memberships where club_id = p_club and user_id = auth.uid() and not active) then perform app.deny(); end if;
  if not exists (select 1 from plans where id = (p_input->>'plan_id')::uuid and club_id = p_club and active) then perform app.fail('找不到方案'); end if;
  q := app.quote(p_club, (p_input->>'plan_id')::uuid, (p_input->>'sub_plan_id')::uuid, coalesce((p_input->>'qty')::int, 1),
    (p_input->>'team_size')::int, ids, array(select v::uuid from jsonb_array_elements_text(coalesce(p_input->'addon_ids','[]')) v),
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
  perform app.notify_roles(v_id, '{cs,owner}', '新訂單 ' || v_no || '（' || pl.name || '）');
  perform app.notify_players(v_id, '你被指定了新訂單 ' || v_no);
  if v_manual then perform app.settle_full(v_id, app.actor(p_club)); end if;
  perform app.recalc(v_id);
  if v_wallet then perform app.wallet_pay(v_id); end if;   -- 餘額不足會整筆退回，訂單不會成立
  return jsonb_build_object('id', v_id, 'order_no', v_no, 'due', v_due);
end $$;

commit;
