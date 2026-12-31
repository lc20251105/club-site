begin;
-- 33 每個帳號限購、限時特價每帳號次數、老闆自訂背景音樂的儲存空間。要在換上新版前端之前跑。
-- 限購只剩一套機制：sub_plans.limit_count／limit_period／limit_group／new_only。
-- 舊的 limit_kind（首單體驗＝once_per_customer、每月限一單＝monthly_group）在本檔轉成新欄位，行為不變。
-- 期間一律用台北時間的「下單時間」：天、週（週一起算）、月（1 號起算）；沒用完的次數不累積到下一期。

alter table public.sub_plans
  add column limit_count int check (limit_count >= 1),                 -- null = 不限購
  add column limit_period text not null default 'forever' check (limit_period in ('forever','day','week','month')),
  add column new_only boolean not null default false;                  -- 限首次下單的新客（沒有任何未取消的訂單）

/* 這張單算在哪個限購額度上。quota_sub＝子方案；quota_group＝下單當下的共用額度組名（限購中的項目才記） */
alter table public.orders
  add column quota_sub uuid,
  add column quota_group text not null default '';
create index if not exists orders_customer_idx on public.orders (customer_id, created_at);

alter table public.flash_sales
  add column per_account_count int check (per_account_count >= 1),     -- null = 不限
  add column per_account_period text not null default 'forever' check (per_account_period in ('forever','day','week','month'));

/* ── 舊資料轉換 ── */
/* 同一家把同一個組名同時用在「每人一單」和「每月一單」時，兩邊原本各算各的；改名讓它們繼續分開 */
create temporary table limit_rename as
  select distinct club_id, limit_group old_name, left(limit_group, 60) || '（永久）' new_name from public.sub_plans a
  where limit_kind = 'once_per_customer' and limit_group <> ''
    and exists (select 1 from public.sub_plans b where b.club_id = a.club_id and b.limit_group = a.limit_group and b.limit_kind = 'monthly_group');

/* 回填舊訂單時不要動到 updated_at 之類的欄位 */
alter table public.orders disable trigger user;
/* 舊訂單：下單時的限購種類和現在的子方案一致才算數（和原本的判斷相同） */
update public.orders o set quota_sub = s.id from public.sub_plans s
  where o.limit_kind <> 'none' and s.club_id = o.club_id and s.limit_kind = o.limit_kind and s.limit_group = '' and s.id::text = o.limit_key;
update public.orders o set
    quota_group = coalesce((select new_name from limit_rename r where r.club_id = o.club_id and r.old_name = o.limit_key and o.limit_kind = 'once_per_customer'), o.limit_key),
    quota_sub = (select s.id from public.sub_plans s where s.plan_id = o.plan_id and s.name = o.sub_name and s.limit_kind = o.limit_kind and s.limit_group = o.limit_key limit 1)
  where o.limit_kind <> 'none' and exists (select 1 from public.sub_plans s where s.club_id = o.club_id and s.limit_kind = o.limit_kind
    and s.limit_group <> '' and s.limit_group = o.limit_key);
/* 原本就沒限購的項目：記下子方案，老闆之後開限購時算得到 */
update public.orders o set quota_sub = s.id from public.sub_plans s
  where o.limit_kind = 'none' and s.club_id = o.club_id and s.limit_kind = 'none'
    and (s.id::text = o.limit_key or (s.limit_group <> '' and s.limit_group = o.limit_key and s.plan_id = o.plan_id and s.name = o.sub_name));
alter table public.orders enable trigger user;

update public.sub_plans s set limit_group = r.new_name from limit_rename r
  where s.club_id = r.club_id and s.limit_group = r.old_name and s.limit_kind = 'once_per_customer';
update public.sub_plans set limit_count = 1, limit_period = case limit_kind when 'monthly_group' then 'month' else 'forever' end where limit_kind <> 'none';
update public.sub_plans set limit_kind = 'none' where limit_kind <> 'none';
drop table limit_rename;

/* limit_kind 只剩「舊寫法的入口」（種子菜單、還沒換版的舊網頁）：寫進來就翻成新欄位，欄位本身一律存 none */
create function app.sub_limit_legacy() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if (tg_op = 'INSERT' and new.limit_kind <> 'none' and new.limit_count is null)
     or (tg_op = 'UPDATE' and new.limit_kind is distinct from old.limit_kind
         and new.limit_count is not distinct from old.limit_count and new.limit_period = old.limit_period) then
    new.limit_count := case when new.limit_kind = 'none' then null else 1 end;
    new.limit_period := case new.limit_kind when 'monthly_group' then 'month' else 'forever' end;
  end if;
  new.limit_kind := 'none';
  new.limit_group := btrim(new.limit_group);
  return new;
end $$;
create trigger sub_limit_legacy before insert or update on public.sub_plans for each row execute function app.sub_limit_legacy();

/* ── 期間 ── */
create function app.period_start(p_period text, p_at timestamptz) returns timestamptz language sql stable as
$$ select case when p_period = 'forever' then null else date_trunc(p_period, p_at at time zone 'Asia/Taipei') at time zone 'Asia/Taipei' end $$;
create function app.period_next(p_period text, p_at timestamptz) returns timestamptz language sql stable as
$$ select case when p_period = 'forever' then null
  else (date_trunc(p_period, p_at at time zone 'Asia/Taipei') + ('1 ' || p_period)::interval) at time zone 'Asia/Taipei' end $$;

/* ── 限購 ──
   回傳 {count, period, new_only, used, remaining, next, old_customer}。p_at 給測試指定「現在」 */
create function app.limit_status(p_customer uuid, p_sub uuid, p_at timestamptz default now()) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare sb sub_plans; v_used int := 0; v_from timestamptz; v_to timestamptz; v_old boolean := false;
begin
  select * into sb from sub_plans where id = p_sub;
  if not found then return null; end if;
  if sb.limit_count is not null and p_customer is not null then
    v_from := app.period_start(sb.limit_period, p_at); v_to := app.period_next(sb.limit_period, p_at);
    select coalesce(sum(o.qty), 0) into v_used from orders o
      where o.customer_id = p_customer and o.status <> '已取消'
        and (o.quota_sub = sb.id or (sb.limit_group <> '' and o.quota_group = sb.limit_group))
        and (v_from is null or (o.created_at >= v_from and o.created_at < v_to));
  end if;
  if sb.new_only and p_customer is not null then
    v_old := exists (select 1 from orders o where o.customer_id = p_customer and o.status <> '已取消');
  end if;
  return jsonb_build_object('count', sb.limit_count, 'period', sb.limit_period, 'new_only', sb.new_only, 'used', v_used,
    'remaining', case when v_old then 0 when sb.limit_count is not null then greatest(sb.limit_count - v_used, 0) end,
    'next', case when not v_old and sb.limit_count is not null and v_used >= sb.limit_count
              then to_char(app.period_next(sb.limit_period, p_at) at time zone 'Asia/Taipei', 'YYYY-MM-DD') end,
    'old_customer', v_old);
end $$;

/* 這次要買 p_qty 個：不行就回原因，否則 null。p_staff＝訊息是給代客下單的員工看 */
create function app.limit_reason(p_customer uuid, p_sub uuid, p_qty int, p_staff boolean default false, p_at timestamptz default now()) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare s jsonb := app.limit_status(p_customer, p_sub, p_at); v_who text := case when p_staff then '這位顧客' else '你' end;
  v_n int; v_left int; v_period text; v_every text; v_now text; v_next date;
begin
  if s is null or p_customer is null then return null; end if;
  if (s->>'old_customer')::boolean then return '這個項目限首次下單的新客，' || v_who || '已經下過單了'; end if;
  v_n := (s->>'count')::int;
  if v_n is null then return null; end if;
  v_left := (s->>'remaining')::int; v_period := s->>'period';
  if coalesce(p_qty, 1) <= v_left then return null; end if;
  v_every := case v_period when 'day' then '這個項目每天限購 ' when 'week' then '這個項目每週限購 ' when 'month' then '這個項目每月限購 ' else '每個帳號限購 ' end || v_n || ' 次';
  v_now := case v_period when 'day' then '今天' when 'week' then '這週' when 'month' then '這個月' else '' end;
  if v_left > 0 then return v_every || '，' || v_who || v_now || '還能買 ' || v_left || ' 次，請減少數量'; end if;
  if v_period = 'forever' then return v_every || '，' || v_who || '已經買過了'; end if;
  v_next := (s->>'next')::date;
  return v_every || '，' || v_who || v_now || '已經買過了，' || to_char(v_next, 'FMMM/FMDD') || ' 起可以再買';
end $$;

/* 顧客自己：每個有限購的子方案目前還能不能買（方案清單、方案彈窗用） */
create function public.my_purchase_limits(p_club uuid) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_cust uuid;
begin
  if auth.uid() is null or not app.is_member(p_club) then return '[]'; end if;
  select id into v_cust from customers where club_id = p_club and user_id = auth.uid();
  if v_cust is null then return '[]'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('sub_plan_id', s.id, 'available', r.reason is null, 'reason', r.reason,
        'remaining', t.st->'remaining', 'next', t.st->'next')), '[]')
    from sub_plans s
    cross join lateral (select app.limit_status(v_cust, s.id) st) t
    cross join lateral (select app.limit_reason(v_cust, s.id, 1) reason) r
    where s.club_id = p_club and (s.limit_count is not null or s.new_only));
end $$;

/* ── 限時特價：每個帳號可用次數（算訂單張數，取消的不算） ── */
create function app.flash_account_used(p_flash uuid, p_customer uuid, p_period text, p_at timestamptz default now()) returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::int from order_bills b join orders o on o.id = b.order_id
  where b.flash_sale_id = p_flash and o.customer_id = p_customer and o.status <> '已取消'
    and (p_period = 'forever' or (o.created_at >= app.period_start(p_period, p_at) and o.created_at < app.period_next(p_period, p_at))) $$;

drop function public.flash_sale_list(uuid);
create function public.flash_sale_list(p_club uuid) returns table (
  id uuid, sub_plan_id uuid, item_name text, label text, price int, list_price int, starts_at timestamptz, ends_at timestamptz,
  quota int, used int, remaining int, active boolean, per_account_count int, per_account_period text)
language sql stable security definer set search_path = public, pg_temp as $$
  select f.id, f.sub_plan_id, coalesce(p.name || '・' || s.name, f.item_name), f.label, f.price, s.price, f.starts_at, f.ends_at, f.quota,
    case when me.owner or f.quota is not null then u.n end,
    case when f.quota is not null then greatest(f.quota - u.n, 0) end, f.active, f.per_account_count, f.per_account_period
  from flash_sales f
  left join sub_plans s on s.id = f.sub_plan_id
  left join plans p on p.id = s.plan_id
  cross join lateral (select app.flash_used(f.id) n) u
  cross join (select app.has_role(p_club, 'owner') owner) me
  where f.club_id = p_club and (me.owner or (app.feature_on(p_club, 'flash') and f.active and f.ends_at > now() and p.active and p.billing <> 'hourly'))
  order by f.starts_at desc, f.id $$;

/* 與 28 相同，多兩個參數 p_per_account（null＝不限）、p_period */
drop function public.save_flash_sale(uuid, uuid, uuid, int, timestamptz, timestamptz, int, text, boolean);
create function public.save_flash_sale(p_club uuid, p_id uuid, p_sub uuid, p_price int, p_starts timestamptz, p_ends timestamptz,
  p_quota int default null, p_label text default '', p_active boolean default true, p_per_account int default null, p_period text default 'forever') returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare f flash_sales; v_id uuid := p_id; v_sub uuid := p_sub; v_name text;
  v_label text := coalesce(nullif(btrim(coalesce(p_label, '')), ''), '限時特價'); v_on boolean := coalesce(p_active, true);
  v_period text := coalesce(p_period, 'forever');
begin
  perform app.require_role(p_club, 'owner');
  if not app.feature_on(p_club, 'flash') then perform app.fail('本店目前未開放限時特價'); end if;
  if p_id is not null then
    select * into f from flash_sales where id = p_id and club_id = p_club for update;
    if not found then perform app.fail('找不到這個特價'); end if;
    v_sub := f.sub_plan_id;
  end if;
  if p_price is null or p_price <= 0 then perform app.fail('特價要大於 0'); end if;
  if p_starts is null or p_ends is null then perform app.fail('請填開始與結束時間'); end if;
  if p_ends <= p_starts then perform app.fail('結束時間要晚於開始時間'); end if;
  if p_quota is not null and p_quota < 1 then perform app.fail('限量單數至少 1，不限量請留空'); end if;
  if p_per_account is not null and p_per_account < 1 then perform app.fail('每個帳號可用特價至少 1 次，不限請留空'); end if;
  if v_period not in ('forever','day','week','month') then perform app.fail('期間不正確'); end if;
  if char_length(v_label) > 20 then perform app.fail('標籤最多 20 個字'); end if;
  if p_id is null and p_ends <= now() then perform app.fail('結束時間已經過了'); end if;
  if v_on and p_ends > now() then perform app.flash_check(p_club, p_id, v_sub, p_price); end if;
  select p.name || '・' || s.name into v_name from sub_plans s join plans p on p.id = s.plan_id where s.id = v_sub and s.club_id = p_club;
  if p_id is null then
    if v_name is null then perform app.fail('找不到子方案'); end if;
    insert into flash_sales (club_id, sub_plan_id, item_name, price, starts_at, ends_at, quota, label, active, per_account_count, per_account_period)
    values (p_club, v_sub, v_name, p_price, p_starts, p_ends, p_quota, v_label, v_on, p_per_account, v_period) returning id into v_id;
  else
    update flash_sales set item_name = coalesce(v_name, item_name), price = p_price, starts_at = p_starts, ends_at = p_ends,
      quota = p_quota, label = v_label, active = v_on, per_account_count = p_per_account, per_account_period = v_period where id = p_id;
  end if;
  return v_id;
end $$;


drop function app.quote(uuid, uuid, uuid, int, int, uuid[], uuid[], boolean[]);

/* ── 報價：與 30 相同，多一個 p_customer（看這個帳號的特價次數） ── */
create function app.quote(p_club uuid, p_plan uuid, p_sub uuid, p_qty int, p_team int, p_players uuid[], p_addons uuid[], p_designate boolean[], p_customer uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare pl plans; sb sub_plans; pr players; n int; i int; amounts int[] := '{}'; fees int[] := '{}'; base int[]; v_addons jsonb; v_addon_total int; f int; v_h double precision; v_long double precision;
  fs flash_sales; v_list int; v_unit int; v_flash jsonb; v_def boolean := app.duo_default(p_club); v_used_up boolean := false;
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
    /* 這個帳號的特價次數用完：照原價算（仍可下單） */
    if fs.id is not null and p_customer is not null and fs.per_account_count is not null
       and app.flash_account_used(fs.id, p_customer, fs.per_account_period) >= fs.per_account_count then
      v_used_up := true; fs := null;
    end if;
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
    'hours_min', sb.hours_is_minimum, 'flash', v_flash, 'flash_used_up', v_used_up, 'long', v_h > v_long, 'reserved_hours', least(v_h, v_long));
end $$;

/* ── 試算：與 30 相同，加上限購與特價次數 ── */
create or replace function public.quote_order(p_club uuid, p_input jsonb) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare ids uuid[] := array(select nullif(v,'')::uuid from jsonb_array_elements_text(coalesce(p_input->'player_ids','[]')) with ordinality x(v,ord) order by ord);
  q jsonb; v_cust uuid; v_staff boolean; v_block text; v_sub uuid := (p_input->>'sub_plan_id')::uuid; v_qty int := coalesce((p_input->>'qty')::int, 1); s jsonb;
begin
  if exists (select 1 from memberships where club_id = p_club and user_id = auth.uid() and not active) then perform app.deny(); end if;
  if not exists (select 1 from plans where id = (p_input->>'plan_id')::uuid and club_id = p_club and active) then perform app.fail('找不到方案'); end if;
  -- 限購與特價次數：看呼叫者自己；客服／老闆可帶 customer_id（或新來客的 customer_phone）查該顧客
  v_staff := app.has_role(p_club, 'cs', 'owner') and (p_input ? 'customer_id' or p_input ? 'customer_phone');
  if v_staff then
    if nullif(p_input->>'customer_id', '') is not null then
      select id into v_cust from customers where id = (p_input->>'customer_id')::uuid and club_id = p_club;
    else   -- 和 create_order 找來客的方式相同
      select id into v_cust from customers where club_id = p_club and user_id is null and phone = app.phone(p_input->>'customer_phone') and phone <> '' order by created_at limit 1;
    end if;
  else
    select id into v_cust from customers where club_id = p_club and user_id = auth.uid();
  end if;
  q := app.quote(p_club, (p_input->>'plan_id')::uuid, v_sub, v_qty,
    (p_input->>'team_size')::int, ids, array(select v::uuid from jsonb_array_elements_text(coalesce(p_input->'addon_ids','[]')) v),
    array(select x is not null from unnest(ids) x), v_cust);
  s := app.limit_status(v_cust, v_sub);
  v_block := app.limit_reason(v_cust, v_sub, v_qty, v_staff);
  return q || jsonb_build_object('limit', s || jsonb_build_object('available', v_block is null, 'reason', v_block));
end $$;

/* ── 下單：與 31 相同，限購改用 app.limit_reason（老闆代客下單可勾「不受限購限制」） ── */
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
  v_override boolean := coalesce((p_input->>'override_limit')::boolean, false); v_block text;
begin
  if auth.uid() is null or not app.is_member(p_club) then perform app.deny(); end if;
  if v_wallet and v_manual then perform app.fail('代客下單不能扣顧客的儲值'); end if;
  if v_override and not (v_manual and app.has_role(p_club, 'owner')) then perform app.fail('只有老闆能略過限購限制'); end if;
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
  /* 上面的顧客鎖讓同一帳號的下單排隊：輪到時下一個敘述看得到前一張單，不會超過限購 */
  v_block := app.limit_reason(v_cust.id, sb.id, v_qty, v_manual);
  if v_block is not null and not v_override then perform app.fail(v_block); end if;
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
                 array(select v::uuid from jsonb_array_elements_text(coalesce(p_input->'addon_ids','[]')) v), v_designate, v_cust.id);
  v_flash := nullif(q->'flash', 'null'::jsonb);
  if v_flash is not null and (v_flash->>'id')::uuid is distinct from v_flash_id then
    perform app.fail('特價內容剛剛更新，請再確認一次'); end if;
  /* 前端帶了畫面上的金額：和現在算出來的不一樣就不成立，讓顧客看過新價格再送一次 */
  if nullif(p_input->>'expected_total', '') is not null and (p_input->>'expected_total')::numeric <> (q->>'due')::int then
    if (q->>'flash_used_up')::boolean then
      perform app.fail(case when v_manual then '這位顧客' else '你' end || '已用過本次特價，價格已更新為原價，請再確認一次');
    end if;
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
    rules, quota_sub, quota_group, by_staff, reserved_hours, is_long, hours_min)
  values (p_club, v_no, v_cust.id, pl.id, pl.name, sb.name, sb.unit, pl.billing, v_qty, v_hours, v_n, v_date, v_hour, v_from, v_to,
    sb.rules, sb.id, case when sb.limit_count is not null then sb.limit_group else '' end, v_manual,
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
  if v_override and v_block is not null then
    perform app.log_internal(v_id, app.actor(p_club), '老闆略過限購限制：' || v_block);
  end if;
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

drop function app.limit_block(uuid, uuid);
drop function app.limit_key(public.sub_plans);

revoke execute on function app.sub_limit_legacy(), app.period_start(text, timestamptz), app.period_next(text, timestamptz),
  app.limit_status(uuid, uuid, timestamptz), app.limit_reason(uuid, uuid, int, boolean, timestamptz),
  app.flash_account_used(uuid, uuid, text, timestamptz), app.quote(uuid, uuid, uuid, int, int, uuid[], uuid[], boolean[], uuid) from public, anon, authenticated;
revoke execute on function public.my_purchase_limits(uuid), public.flash_sale_list(uuid),
  public.save_flash_sale(uuid, uuid, uuid, int, timestamptz, timestamptz, int, text, boolean, int, text) from public, anon, authenticated;
grant execute on function public.flash_sale_list(uuid) to anon, authenticated;
grant execute on function public.my_purchase_limits(uuid),
  public.save_flash_sale(uuid, uuid, uuid, int, timestamptz, timestamptz, int, text, boolean, int, text) to authenticated;

/* ── 背景音樂的儲存空間 public-media（公開讀；只有該店老闆能寫 <club_id>/music/檔名） ──
   不放寬 public-images（那邊維持只收圖片、2MB）。本機測試沒有 storage schema，下面第二段會跳過 */
create function app.can_write_public_media(p_name text) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select case when split_part(p_name,'/',1) ~ '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$' and split_part(p_name,'/',2) = 'music' and split_part(p_name,'/',3) <> ''
     then app.has_role(split_part(p_name,'/',1)::uuid, 'owner') else false end $$;
revoke execute on function app.can_write_public_media(text) from public, anon;
grant execute on function app.can_write_public_media(text) to authenticated;

do $storage$
begin
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then return; end if;
  execute $q$ insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('public-media', 'public-media', true, 8388608, array['audio/mpeg','audio/mp4','audio/ogg','audio/wav'])
    on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types $q$;
  execute 'drop policy if exists public_media_read on storage.objects';
  execute 'drop policy if exists public_media_insert on storage.objects';
  execute 'drop policy if exists public_media_update on storage.objects';
  execute 'drop policy if exists public_media_delete on storage.objects';
  execute $q$ create policy public_media_read on storage.objects for select using (bucket_id = 'public-media') $q$;
  execute $q$ create policy public_media_insert on storage.objects for insert to authenticated with check (bucket_id = 'public-media' and app.can_write_public_media(name)) $q$;
  execute $q$ create policy public_media_update on storage.objects for update to authenticated using (bucket_id = 'public-media' and app.can_write_public_media(name))
    with check (bucket_id = 'public-media' and app.can_write_public_media(name)) $q$;
  execute $q$ create policy public_media_delete on storage.objects for delete to authenticated using (bucket_id = 'public-media' and app.can_write_public_media(name)) $q$;
end $storage$;

commit;
