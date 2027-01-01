begin;
/* 38 老闆可以讓會計也管理「打手管理」「方案管理」。要在換上新版前端之前跑。
   - 兩個規則 rules.acct_players／acct_plans，預設 false＝行為和套用前完全相同；套用本檔不改任何資料。
   - 打開後仍只有老闆能改的：抽成（個人抽成、club_private、子方案的「算體驗單」、重新套用級距）、
     帳號綁定與身分、密碼與手機、設定與規則、網站文字、外觀。
   - 判斷一律用 app.can_manage(俱樂部, 'players'｜'plans')＝老闆，或規則打開時的會計（只限自己那家）。 */

/* ── 規則（與 34 相同，多 acct_players、acct_plans 兩個布林） ── */
create or replace function app.rule_defaults() returns jsonb language sql immutable as $$
  select '{"qty_max_customer":8,"qty_max_staff":12,"unpaid_max":3,"booking_days":0,"min_lead_minutes":0,"order_prefix":"A",
    "notify_new_order":["cs","owner"],"notify_payment":["accountant","owner"],"issue_hours":72,"issue_max":3,
    "self_cancel_hours":0,"cs_cancel_closed":false,"cs_refund":false,
    "relay_max":4,"extend_choices":[30,60,120],"locked_pickable":false,"player_can_quit":true,"player_sees_contact":true,"report_shot_required":true,
    "player_min_age":0,"show_player_age":true,
    "acct_players":false,"acct_plans":false,
    "tip_min":1,"tip_max":0,"tip_choices":[50,100,200]}'::jsonb $$;

create or replace function app.check_rules() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare k text; v jsonb; e jsonb; lo int; hi int; ok boolean;
  ints constant jsonb := '{"qty_max_customer":[1,50],"qty_max_staff":[1,99],"unpaid_max":[0,50],"booking_days":[0,60],"min_lead_minutes":[0,10080],
    "issue_hours":[1,720],"issue_max":[1,20],"self_cancel_hours":[0,168],"relay_max":[2,4],"tip_min":[1,1000000],"tip_max":[0,2000000],"player_min_age":[0,99]}';
begin
  if new.rules is null or jsonb_typeof(new.rules) <> 'object' then perform app.fail('規則設定格式不正確'); end if;
  for k, v in select * from jsonb_each(new.rules) loop
    ok := false;
    if ints ? k then
      lo := (ints->k->>0)::int; hi := (ints->k->>1)::int;
      ok := jsonb_typeof(v) = 'number' and (v #>> '{}') ~ '^[0-9]{1,7}$';
      if ok then ok := (v #>> '{}')::int between lo and hi; end if;
      if not ok then perform app.fail('規則「' || k || '」要是 ' || lo || ' 到 ' || hi || ' 的整數'); end if;
    elsif k in ('cs_cancel_closed','cs_refund','locked_pickable','player_can_quit','player_sees_contact','report_shot_required','show_player_age','acct_players','acct_plans') then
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

/* ── 權限判斷 ── */
create function app.can_manage(p_club uuid, p_what text) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select app.has_role(p_club, 'owner')
       or (app.has_role(p_club, 'accountant') and coalesce(app.rule_bool(p_club, 'acct_' || p_what), false)) $$;
create function app.require_manage(p_club uuid, p_what text) returns void language plpgsql stable set search_path = public, pg_temp as
$$ begin if auth.uid() is null or not app.can_manage(p_club, p_what) then perform app.deny(); end if; end $$;
revoke execute on function app.can_manage(uuid, text), app.require_manage(uuid, text) from public, anon, authenticated;
grant execute on function app.can_manage(uuid, text) to authenticated;   -- policy 會用到

/* ── 直接寫表的 policy ── */
alter policy players_owner on public.players using (app.can_manage(club_id, 'players')) with check (app.can_manage(club_id, 'players'));
alter policy plans_owner on public.plans using (app.can_manage(club_id, 'plans')) with check (app.can_manage(club_id, 'plans'));
alter policy sub_plans_owner on public.sub_plans using (app.can_manage(club_id, 'plans')) with check (app.can_manage(club_id, 'plans'));
alter policy addons_owner on public.addons using (app.can_manage(club_id, 'plans')) with check (app.can_manage(club_id, 'plans'));
alter policy flash_owner on public.flash_sales using (app.can_manage(club_id, 'plans'));
alter policy featured_owner on public.featured_items using (app.can_manage(club_id, 'plans')) with check (app.can_manage(club_id, 'plans'));
/* player_private（個人抽成、綁定帳號）、club_private、club_settings 的 policy 不動：仍只有老闆 */

/* ── 仍只有老闆：子方案的「算體驗單」（決定抽成級距）。其他人新增一律不算，修改時維持原值 ── */
create function app.guard_tier_count() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null and not app.has_role(new.club_id, 'owner') then
    new.tier_count := case when tg_op = 'UPDATE' then old.tier_count else false end;
  end if;
  return new;
end $$;
create trigger guard_tier_count before insert or update on public.sub_plans for each row execute function app.guard_tier_count();

/* ── 仍只有老闆：刪掉打手會連帶刪掉帳號綁定、個人抽成與發薪紀錄，有這些資料的打手只有老闆能刪 ── */
create function app.guard_player_delete() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null and not app.has_role(old.club_id, 'owner')
     and (exists (select 1 from player_private where player_id = old.id and (user_id is not null or commission_pct is not null))
          or exists (select 1 from payouts where player_id = old.id)) then
    perform app.fail('這位打手有綁定帳號、個人抽成或發薪紀錄，只有老闆能刪除；可以改用下架');
  end if;
  return old;
end $$;
create trigger guard_player_delete before delete on public.players for each row execute function app.guard_player_delete();
revoke execute on function app.guard_tier_count(), app.guard_player_delete() from public, anon, authenticated;

/* ── 打手分類（與 18 相同，只改權限那一行） ── */
create or replace function public.set_player_categories(p_club uuid, p_list text[], p_renames jsonb default '{}')
returns text[] language plpgsql security definer set search_path = public, pg_temp as $$
declare v_list text[] := '{}'; v_name text; r record;
begin
  perform app.require_manage(p_club, 'players');
  foreach v_name in array coalesce(p_list, '{}') loop
    v_name := btrim(v_name);
    if v_name = '' then continue; end if;
    if char_length(v_name) > 12 then perform app.fail('分類名稱最多 12 個字'); end if;
    if v_name = '全部' then perform app.fail('「全部」是保留字，請換一個名稱'); end if;
    if v_name = any(v_list) then perform app.fail('分類名稱重複：' || v_name); end if;
    v_list := v_list || v_name;
  end loop;
  if cardinality(v_list) < 1 then perform app.fail('至少要留一個分類'); end if;
  if cardinality(v_list) > 12 then perform app.fail('分類最多 12 個'); end if;
  for r in select key as old, btrim(value) as new from jsonb_each_text(coalesce(p_renames, '{}')) loop
    if r.new <> '' and r.new <> r.old and r.new = any(v_list) then
      update players set category = r.new where club_id = p_club and category = r.old;
    end if;
  end loop;
  update club_settings set player_categories = v_list where club_id = p_club;
  return v_list;
end $$;

/* ── 限時特價清單（與 33 相同，只改「看得到全部」的判斷） ── */
create or replace function public.flash_sale_list(p_club uuid) returns table (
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
  cross join (select app.can_manage(p_club, 'plans') owner) me
  where f.club_id = p_club and (me.owner or (app.feature_on(p_club, 'flash') and f.active and f.ends_at > now() and p.active and p.billing <> 'hourly'))
  order by f.starts_at desc, f.id $$;

/* ── 限時特價寫入（save 與 33、啟用停用與 28、刪除與 22 相同，只改權限那一行） ── */
create or replace function public.save_flash_sale(p_club uuid, p_id uuid, p_sub uuid, p_price int, p_starts timestamptz, p_ends timestamptz,
  p_quota int default null, p_label text default '', p_active boolean default true, p_per_account int default null, p_period text default 'forever') returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare f flash_sales; v_id uuid := p_id; v_sub uuid := p_sub; v_name text;
  v_label text := coalesce(nullif(btrim(coalesce(p_label, '')), ''), '限時特價'); v_on boolean := coalesce(p_active, true);
  v_period text := coalesce(p_period, 'forever');
begin
  perform app.require_manage(p_club, 'plans');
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

create or replace function public.set_flash_sale_active(p_id uuid, p_active boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare f flash_sales;
begin
  select * into f from flash_sales where id = p_id for update;
  if not found then perform app.deny(); end if;
  perform app.require_manage(f.club_id, 'plans');
  if coalesce(p_active, false) and not app.feature_on(f.club_id, 'flash') then perform app.fail('本店目前未開放限時特價'); end if;
  if coalesce(p_active, false) and f.ends_at > now() then perform app.flash_check(f.club_id, f.id, f.sub_plan_id, f.price); end if;
  update flash_sales set active = coalesce(p_active, false) where id = p_id;
end $$;

create or replace function public.delete_flash_sale(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare f flash_sales;
begin
  select * into f from flash_sales where id = p_id for update;
  if not found then perform app.deny(); end if;
  perform app.require_manage(f.club_id, 'plans');
  if exists (select 1 from order_bills where flash_sale_id = p_id) then perform app.fail('這個特價已經有訂單使用，不能刪除，請改為停用'); end if;
  delete from flash_sales where id = p_id;
end $$;

/* ── 現在推薦排序（與 35 相同，只改權限那一行） ── */
create or replace function public.reorder_featured(p_club uuid, p_ids uuid[]) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform app.require_manage(p_club, 'plans');
  /* 和新增項目用同一把鎖，排序途中不會多出一項 */
  perform pg_advisory_xact_lock(hashtextextended('featured:' || p_club::text, 0));
  if p_ids is null
     or cardinality(p_ids) <> (select count(*) from featured_items where club_id = p_club)
     or cardinality(p_ids) <> (select count(distinct f.id) from featured_items f where f.club_id = p_club and f.id = any(p_ids)) then
    perform app.fail('推薦清單剛剛有變動，請再排一次');
  end if;
  update featured_items f set sort = x.n::int
    from unnest(p_ids) with ordinality as x(id, n)
   where f.id = x.id and f.club_id = p_club and f.sort <> x.n;
end $$;

/* Storage（80_storage.sql）已經套過的正式環境：方案圖（<club_id>/plans/…）、打手照片（<club_id>/players/…）
   跟著同一個判斷。Logo、封面、背景圖放在 <club_id>/檔名，仍只有老闆能寫。
   新環境由 80_storage.sql 建立同一份定義 */
do $$
begin
  if to_regprocedure('app.can_write_public_image(text)') is not null then
    execute $f$
      create or replace function app.can_write_public_image(p_name text) returns boolean language sql stable security definer set search_path = public, pg_temp as
      $b$ select app.has_role(app.try_uuid(split_part(p_name,'/',1)), 'owner')
             or (split_part(p_name,'/',2) = 'plans' and split_part(p_name,'/',3) <> ''
                 and app.can_manage(app.try_uuid(split_part(p_name,'/',1)), 'plans'))
             or (split_part(p_name,'/',2) = 'players'
                 and (app.can_manage(app.try_uuid(split_part(p_name,'/',1)), 'players')
                      or app.my_player_id(app.try_uuid(split_part(p_name,'/',1))) = app.try_uuid(split_part(p_name,'/',3)))) $b$
    $f$;
  end if;
end $$;

commit;
