-- 22 限時特價單：子方案在一段時間內用特價，可限前 N 張訂單。
-- 價錢只由資料庫決定：下單當下（伺服器 now()）在期間內、啟用中、名額還有，就用特價，否則用原價。
-- 「已用名額」不另外存計數器，一律數「用了這個特價、而且沒取消的訂單」，取消的單自動把名額還回去。
-- 計時單的價錢來自打手時薪，不能設特價。

create table public.flash_sales (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs on delete cascade,
  sub_plan_id uuid references public.sub_plans on delete set null,   -- 子方案刪掉後紀錄仍保留
  item_name text not null default '',                               -- 「方案・子方案」，子方案刪掉後清單還認得
  price int not null check (price > 0),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  quota int check (quota >= 1),                                     -- null = 不限單數
  label text not null default '限時特價' check (char_length(label) between 1 and 20),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);
create index on public.flash_sales (sub_plan_id);
create index on public.flash_sales (club_id);

/* 訂單記下用了哪個特價和當時的單價（雙護＝兩位合計），之後改特價或改原價都不影響舊單 */
alter table public.order_bills
  add column flash_sale_id uuid references public.flash_sales,
  add column flash_label text,
  add column flash_price int,
  add column flash_list_price int;
create index on public.order_bills (flash_sale_id) where flash_sale_id is not null;

alter table public.flash_sales enable row level security;
revoke all on public.flash_sales from public, anon, authenticated;
grant select on public.flash_sales to anon, authenticated;
/* 公開：啟用中、還沒結束、而且看得到那個子方案。寫入一律走下面的函式 */
create policy flash_public on public.flash_sales for select using (
  active and ends_at > now() and exists (select 1 from public.sub_plans s where s.id = sub_plan_id));
create policy flash_owner on public.flash_sales for select to authenticated using (app.has_role(club_id,'owner'));
create constraint trigger ver_flash_sales after insert or update or delete on public.flash_sales
  deferrable initially deferred for each row execute function app.bump_version();

create function app.flash_used(p_id uuid) returns int language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::int from order_bills b join orders o on o.id = b.order_id where b.flash_sale_id = p_id and o.status <> '已取消' $$;

/* 這個子方案現在適用的特價；沒有就回全部 null 的列 */
create function app.flash_for(p_sub uuid) returns public.flash_sales language sql stable security definer set search_path = public, pg_temp as $$
  select f.* from flash_sales f join sub_plans s on s.id = f.sub_plan_id join plans p on p.id = s.plan_id
  where f.sub_plan_id = p_sub and f.active and f.starts_at <= now() and f.ends_at > now()
    and f.price < s.price and p.billing <> 'hourly' and (f.quota is null or app.flash_used(f.id) < f.quota)
  order by f.created_at desc limit 1 $$;

/* 清單：老闆拿到全部（含已結束、已停用與已用單數）；其他人（含未登入）只拿到進行中與即將開始的 */
create function public.flash_sale_list(p_club uuid) returns table (
  id uuid, sub_plan_id uuid, item_name text, label text, price int, list_price int, starts_at timestamptz, ends_at timestamptz,
  quota int, used int, remaining int, active boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  select f.id, f.sub_plan_id, coalesce(p.name || '・' || s.name, f.item_name), f.label, f.price, s.price, f.starts_at, f.ends_at, f.quota,
    case when me.owner or f.quota is not null then u.n end,
    case when f.quota is not null then greatest(f.quota - u.n, 0) end, f.active
  from flash_sales f
  left join sub_plans s on s.id = f.sub_plan_id
  left join plans p on p.id = s.plan_id
  cross join lateral (select app.flash_used(f.id) n) u
  cross join (select app.has_role(p_club, 'owner') owner) me
  where f.club_id = p_club and (me.owner or (f.active and f.ends_at > now() and p.active and p.billing <> 'hourly'))
  order by f.starts_at desc, f.id $$;

/* 啟用中且還沒結束的特價要通過的檢查（新增、修改、重新啟用共用） */
create function app.flash_check(p_club uuid, p_id uuid, p_sub uuid, p_price int) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_price int; v_billing text;
begin
  -- 鎖子方案：同一個子方案的兩次儲存排隊，才不會同時出現兩個未結束的特價
  select s.price, p.billing into v_price, v_billing from sub_plans s join plans p on p.id = s.plan_id
    where s.id = p_sub and s.club_id = p_club for update of s;
  if not found then perform app.fail('找不到子方案'); end if;
  if v_billing = 'hourly' then perform app.fail('計時單的價錢依打手時薪計算，不能設定限時特價'); end if;
  if p_price >= v_price then perform app.fail('特價要比原價 ' || app.money(v_price) || ' 低'); end if;
  if exists (select 1 from flash_sales where sub_plan_id = p_sub and id is distinct from p_id and active and ends_at > now()) then
    perform app.fail('這個子方案已經有一個還沒結束的特價，請先停用或修改它'); end if;
end $$;

/* 老闆新增（p_id = null）或修改特價。修改不能換子方案 */
create function public.save_flash_sale(p_club uuid, p_id uuid, p_sub uuid, p_price int, p_starts timestamptz, p_ends timestamptz,
  p_quota int default null, p_label text default '', p_active boolean default true) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare f flash_sales; v_id uuid := p_id; v_sub uuid := p_sub; v_name text;
  v_label text := coalesce(nullif(btrim(coalesce(p_label, '')), ''), '限時特價'); v_on boolean := coalesce(p_active, true);
begin
  perform app.require_role(p_club, 'owner');
  if p_id is not null then
    select * into f from flash_sales where id = p_id and club_id = p_club for update;
    if not found then perform app.fail('找不到這個特價'); end if;
    v_sub := f.sub_plan_id;
  end if;
  if p_price is null or p_price <= 0 then perform app.fail('特價要大於 0'); end if;
  if p_starts is null or p_ends is null then perform app.fail('請填開始與結束時間'); end if;
  if p_ends <= p_starts then perform app.fail('結束時間要晚於開始時間'); end if;
  if p_quota is not null and p_quota < 1 then perform app.fail('限量單數至少 1，不限量請留空'); end if;
  if char_length(v_label) > 20 then perform app.fail('標籤最多 20 個字'); end if;
  if p_id is null and p_ends <= now() then perform app.fail('結束時間已經過了'); end if;
  if v_on and p_ends > now() then perform app.flash_check(p_club, p_id, v_sub, p_price); end if;
  select p.name || '・' || s.name into v_name from sub_plans s join plans p on p.id = s.plan_id where s.id = v_sub and s.club_id = p_club;
  if p_id is null then
    if v_name is null then perform app.fail('找不到子方案'); end if;
    insert into flash_sales (club_id, sub_plan_id, item_name, price, starts_at, ends_at, quota, label, active)
    values (p_club, v_sub, v_name, p_price, p_starts, p_ends, p_quota, v_label, v_on) returning id into v_id;
  else
    update flash_sales set item_name = coalesce(v_name, item_name), price = p_price, starts_at = p_starts, ends_at = p_ends,
      quota = p_quota, label = v_label, active = v_on where id = p_id;
  end if;
  return v_id;
end $$;

create function public.set_flash_sale_active(p_id uuid, p_active boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare f flash_sales;
begin
  select * into f from flash_sales where id = p_id for update;
  if not found then perform app.deny(); end if;
  perform app.require_role(f.club_id, 'owner');
  if coalesce(p_active, false) and f.ends_at > now() then perform app.flash_check(f.club_id, f.id, f.sub_plan_id, f.price); end if;
  update flash_sales set active = coalesce(p_active, false) where id = p_id;
end $$;

/* 只有從來沒有訂單用過的特價能刪；用過的只能停用 */
create function public.delete_flash_sale(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare f flash_sales;
begin
  select * into f from flash_sales where id = p_id for update;
  if not found then perform app.deny(); end if;
  perform app.require_role(f.club_id, 'owner');
  if exists (select 1 from order_bills where flash_sale_id = p_id) then perform app.fail('這個特價已經有訂單使用，不能刪除，請改為停用'); end if;
  delete from flash_sales where id = p_id;
end $$;

/* ── 報價：與 16 相同，一口價的單價改看有沒有適用的特價（指定費、加購、計時單不受影響） ── */
create or replace function app.quote(p_club uuid, p_plan uuid, p_sub uuid, p_qty int, p_team int, p_players uuid[], p_addons uuid[], p_designate boolean[]) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare pl plans; sb sub_plans; pr players; n int; i int; amounts int[] := '{}'; fees int[] := '{}'; base int[]; v_addons jsonb; v_addon_total int; f int; v_h double precision; v_long double precision;
  fs flash_sales; v_list int; v_unit int; v_flash jsonb;
begin
  select * into pl from plans where id = p_plan and club_id = p_club;
  if not found then perform app.fail('找不到方案'); end if;
  select * into sb from sub_plans where id = p_sub and plan_id = p_plan;
  if not found then perform app.fail('找不到子方案'); end if;
  if p_qty is null or p_qty < 1 then perform app.fail('數量不正確'); end if;
  n := case when p_team = 2 and sb.allow_duo and (pl.billing = 'hourly' or sb.price_duo is not null) then 2 else 1 end;
  if pl.billing <> 'hourly' then
    v_list := case when n = 2 then sb.price_duo else sb.price end;
    v_unit := v_list;
    fs := app.flash_for(sb.id);
    if fs.id is not null then
      /* 單人：特價就是新單價。雙護：雙護總價折掉同樣的金額（雙護＝單人價時，結果就是特價） */
      v_unit := case when n = 2 then least(v_list, greatest(fs.price, v_list - (sb.price - fs.price))) else fs.price end;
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

/* ── 下單：與 16 相同，加上特價名額鎖、expected_total 檢查、把特價記在訂單上。
   p_input 多一個選填欄位 expected_total（畫面上顯示的應付金額） ── */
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
  q := app.quote(p_club, pl.id, sb.id, v_qty, coalesce((p_input->>'team_size')::int, 1), v_ids,
                 array(select v::uuid from jsonb_array_elements_text(coalesce(p_input->'addon_ids','[]')) v), v_designate);
  v_flash := nullif(q->'flash', 'null'::jsonb);
  if v_flash is not null and (v_flash->>'id')::uuid is distinct from v_flash_id then
    perform app.fail('特價內容剛剛更新，請再確認一次'); end if;
  /* 前端帶了畫面上的金額：和現在算出來的不一樣就不成立，讓顧客看過新價格再送一次 */
  if nullif(p_input->>'expected_total', '') is not null and (p_input->>'expected_total')::numeric <> (q->>'due')::int then
    if exists (select 1 from flash_sales where sub_plan_id = sb.id) then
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

revoke execute on function app.flash_used(uuid), app.flash_for(uuid), app.flash_check(uuid, uuid, uuid, int) from public, anon, authenticated;
revoke execute on function public.flash_sale_list(uuid), public.save_flash_sale(uuid, uuid, uuid, int, timestamptz, timestamptz, int, text, boolean),
  public.set_flash_sale_active(uuid, boolean), public.delete_flash_sale(uuid) from public, anon, authenticated;
grant execute on function public.flash_sale_list(uuid) to anon, authenticated;
grant execute on function public.save_flash_sale(uuid, uuid, uuid, int, timestamptz, timestamptz, int, text, boolean),
  public.set_flash_sale_active(uuid, boolean), public.delete_flash_sale(uuid) to authenticated;
