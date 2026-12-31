begin;
-- 28 官方 LINE 連結與功能開關（每家俱樂部各自設定，只有老闆能改）。
-- 要在換上新版前端之前跑。

/* ── 官方 LINE 完整連結（選填）。空白＝前端用 line_id（@ 開頭的官方帳號）組連結 ── */
alter table public.club_settings add column line_url text not null default ''
  check (char_length(line_url) <= 200 and (line_url = '' or line_url ~ '^https://(line\.me|lin\.ee)/[^[:space:]"<>]*$'));
grant update (line_url) on public.club_settings to authenticated;   -- 更新 policy 本來就限老闆

/* ── 功能開關：一律預設開啟（＝原本的行為） ── */
alter table public.club_settings
  add column feat_hall boolean not null default true,
  add column feat_wallet boolean not null default true,
  add column feat_tips boolean not null default true,
  add column feat_ratings boolean not null default true,
  add column feat_flash boolean not null default true,
  add column feat_relay boolean not null default true,
  add column feat_overdue boolean not null default true,
  add column feat_designate boolean not null default true,
  add column feat_self_cancel boolean not null default true,
  add column feat_duo boolean not null default true;
grant update (feat_hall, feat_wallet, feat_tips, feat_ratings, feat_flash, feat_relay, feat_overdue, feat_designate, feat_self_cancel, feat_duo) on public.club_settings to authenticated;   -- 更新 policy 本來就限老闆

create function app.feature_on(p_club uuid, p_name text) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select coalesce((select (to_jsonb(cs) ->> ('feat_' || p_name))::boolean from club_settings cs where cs.club_id = p_club), true) $$;
revoke execute on function app.feature_on(uuid, text) from public, anon, authenticated;

/* ── 搶單大廳 hall ── */
create or replace function app.claim_check(p_order uuid, p_mate uuid default null) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders; me uuid;
begin
  select * into o from orders where id = p_order;
  me := app.my_player_id(o.club_id);
  if me is null then perform app.deny(); end if;
  if not app.feature_on(o.club_id, 'hall') then perform app.fail('本店目前未開放搶單大廳'); end if;
  if not exists (select 1 from players where id = me and active) then perform app.fail('帳號未上架，無法接單'); end if;
  if o.status <> '待確認' or not exists (select 1 from bounties where order_id = p_order) then perform app.fail('這張單已經收回或被接完了'); end if;
  if exists (select 1 from order_slots where order_id = p_order and me in (player_id, invite_player_id)) then perform app.fail('你已經在這張單上'); end if;
  perform app.lock_players(array[me, p_mate]);
  if app.clash(p_order, me) then perform app.fail('你這時段有單'); end if;
  return me;
end $$;

create or replace function public.post_to_hall(p_order uuid, p_amount int default 0, p_note text default '', p_solo boolean default false)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); v_actor text; v_open int[]; parts int[]; i int; v_solo boolean;
begin
  perform app.require_role(o.club_id, 'cs', 'accountant', 'owner');
  if not app.feature_on(o.club_id, 'hall') then perform app.fail('本店目前未開放搶單大廳'); end if;
  v_open := array(select idx from order_slots where order_id = p_order and player_id is null and invite_player_id is null order by idx);
  if o.status <> '待確認' or cardinality(v_open) = 0 then perform app.fail('這張單目前不能發懸賞'); end if;
  if coalesce(p_amount, 0) < 0 then perform app.fail('懸賞金額不正確'); end if;
  v_actor := app.actor(o.club_id);
  v_solo := coalesce(p_solo, false) and o.team_size = 2 and cardinality(v_open) = 2;
  insert into bounties (order_id, club_id, amount, note, solo, posted_by, posted_by_user)
  values (p_order, o.club_id, coalesce(p_amount,0), left(coalesce(p_note,''),100), v_solo, v_actor, auth.uid())
  on conflict (order_id) do update set amount = excluded.amount, note = excluded.note, solo = excluded.solo, posted_at = now(), posted_by = excluded.posted_by, posted_by_user = excluded.posted_by_user;
  parts := app.split(coalesce(p_amount,0), cardinality(v_open));
  for i in 1..cardinality(v_open) loop update order_slots set bonus = parts[i] where order_id = p_order and idx = v_open[i]; end loop;
  perform app.log(p_order, v_actor, '發到搶單大廳');
  perform app.notify_player(p_order, p.id, '搶單大廳有新懸賞：' || o.plan_name) from players p
    where p.club_id = o.club_id and p.active
      and not exists (select 1 from order_slots s where s.order_id = p_order and p.id in (s.player_id, s.invite_player_id));
  perform app.recalc(p_order);
end $$;

create or replace function public.respond_invite(p_order uuid, p_accept boolean) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id); s order_slots;
begin
  if me is null then perform app.deny(); end if;
  select * into s from order_slots where order_id = p_order and invite_player_id = me;
  if not found then perform app.fail('邀請已經取消'); end if;
  if p_accept then
    if not app.feature_on(o.club_id, 'hall') then perform app.fail('本店目前未開放搶單大廳'); end if;
    if not exists (select 1 from players where id = me and active) then perform app.fail('帳號未上架，無法接單'); end if;
    perform app.lock_players(array[me]);
    if app.clash(p_order, me) then perform app.fail('你這時段有單'); end if;
    perform app.check_own_bounty(p_order, me);
    perform app.fill(p_order, s.idx, me, '搶單');
    perform app.log(p_order, app.pname(me), '接受隊友邀請');
    perform app.claimed(p_order, me);
    perform app.settle_full(p_order, '系統');
  else
    update order_slots set invite_player_id = null, invite_from_player_id = null, invite_at = null where order_id = p_order and idx = s.idx;
    perform app.log(p_order, app.pname(me), '婉拒隊友邀請');
    perform app.notify_player(p_order, s.invite_from_player_id, app.pname(me) || ' 婉拒了訂單 ' || o.order_no || ' 的邀請');
    perform app.notify_roles(p_order, '{cs,owner}', app.pname(me) || ' 婉拒了訂單 ' || o.order_no || ' 的邀請');
  end if;
  perform app.recalc(p_order);
end $$;

create or replace function public.hall_list(p_club uuid) returns table (
  order_id uuid, order_no text, plan_name text, sub_name text, qty int, hours double precision, play_date date, start_hour double precision,
  team_size int, open_count int, taken_by text[], inviting text[], invited boolean, mine boolean,
  take_home int, bonus int, solo boolean, solo_take_home int, bounty_amount int, note text, blocked text, reserved_hours double precision, is_long boolean, hours_min boolean)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare me uuid := app.my_player_id(p_club); v_locked boolean;
begin
  if me is null then perform app.deny(); end if;
  if not app.feature_on(p_club, 'hall') then perform app.fail('本店目前未開放搶單大廳'); end if;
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

-- 退單：大廳與逾時兩個開關都有關
create or replace function public.withdraw_slot(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id); s order_slots; v_name text;
begin
  if me is null then perform app.deny(); end if;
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

/* ── 儲值 wallet（只擋新的儲值；已送出的申請仍可確認，餘額照常付款、退款、調整） ── */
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
  perform app.notify_club(p_club, '{accountant,owner}', '顧客 ' || coalesce(nullif(c.nick,''),'（未命名）') || ' 回報儲值 ' || app.money(pl.pay_amount) || '，待確認');
  return v_id;
end $$;

create or replace function public.staff_topup(p_club uuid, p_customer uuid, p_plan uuid default null, p_amount int default null, p_bonus int default 0, p_method uuid default null, p_note text default '', p_days int default null)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare pl wallet_plans; v_id uuid; v_amount int := p_amount; v_bonus int := coalesce(p_bonus,0); v_name text := '自訂儲值'; v_days int := p_days;
begin
  perform app.wallet_staff(p_club, p_customer);
  if not app.feature_on(p_club, 'wallet') then perform app.fail('本店目前未開放儲值'); end if;
  if p_plan is not null then
    select * into pl from wallet_plans where id = p_plan and club_id = p_club;
    if not found then perform app.fail('找不到這個儲值方案'); end if;
    v_amount := pl.pay_amount; v_bonus := pl.bonus_amount; v_name := pl.name; v_days := pl.valid_days;
  end if;
  if v_amount is null or v_amount < 1 or v_amount > 1000000 or v_bonus < 0 or v_bonus > 1000000 then perform app.fail('儲值金額不正確'); end if;
  if v_days is not null and (v_days < 1 or v_days > 3650) then perform app.fail('有效天數要在 1 到 3650 之間，或留空'); end if;
  if p_method is not null and not exists (select 1 from payment_methods where id = p_method and club_id = p_club) then perform app.fail('付款方式不存在'); end if;
  insert into wallet_topups (club_id, customer_id, plan_id, plan_name, pay_amount, bonus_amount, source, method_id, report, valid_days)
  values (p_club, p_customer, p_plan, v_name, v_amount, v_bonus, 'staff', p_method, left(btrim(coalesce(p_note,'')),60), v_days) returning id into v_id;
  perform app.credit_topup(v_id);
  return v_id;
end $$;

/* ── 小費 tips（已送出的小費 confirm_tip 照常確認） ── */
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

/* ── 評分 ratings ── */
create or replace function public.add_ratings(p_order uuid, p_ratings jsonb) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); c customers; e jsonb; k text; pid uuid;
begin
  if not app.is_order_customer(p_order) then perform app.deny(); end if;
  if not app.feature_on(o.club_id, 'ratings') then perform app.fail('本店目前未開放評分'); end if;
  if o.status <> '已結單' then perform app.fail('訂單完成後才能評分'); end if;
  if p_ratings is null or jsonb_typeof(p_ratings) <> 'array' or jsonb_array_length(p_ratings) = 0 then perform app.fail('請填寫評分'); end if;
  select * into c from customers where id = o.customer_id;
  for e in select * from jsonb_array_elements(p_ratings) loop
    foreach k in array array['skill','voice','emotion','overall'] loop
      if jsonb_typeof(e->k) is distinct from 'number' or (e->>k) !~ '^[1-5]$' then perform app.fail('每一項請填 1 到 5 的整數'); end if;
    end loop;
    if coalesce(e->>'player_id','') !~ '^[0-9a-fA-F-]{36}$' then perform app.fail('這位打手不在這張單上'); end if;
    pid := (e->>'player_id')::uuid;
    if not exists (select 1 from order_slots where order_id = p_order and player_id = pid) then perform app.fail('這位打手不在這張單上'); end if;
    if exists (select 1 from reviews where order_id = p_order and player_id = pid) then perform app.fail('這位打手已經評過分了'); end if;
    insert into reviews (club_id, order_id, customer_id, nickname, player_id, plan_id, skill, voice, emotion, overall, comment)
    values (o.club_id, p_order, c.id, coalesce(nullif(c.nick,''),'匿名老闆'), pid, o.plan_id,
            (e->>'skill')::int, (e->>'voice')::int, (e->>'emotion')::int, (e->>'overall')::int, left(btrim(coalesce(e->>'comment','')), 500));
  end loop;
end $$;

create or replace function public.rating_summary(p_club uuid) returns table (
  player_id uuid, rating_count int, skill numeric, voice numeric, emotion numeric, overall numeric, average numeric)
language sql stable security definer set search_path = public, pg_temp as $$
  select r.player_id, count(*)::int, round(avg(r.skill), 2), round(avg(r.voice), 2), round(avg(r.emotion), 2), round(avg(r.overall), 2),
         round(avg((r.skill + r.voice + r.emotion + r.overall) / 4.0), 2)
  from reviews r join players p on p.id = r.player_id and p.club_id = r.club_id
  where r.club_id = p_club and r.published
    and (app.feature_on(p_club, 'ratings') or app.is_staff(p_club))
    and (p.active or app.is_staff(p_club) or p.id = app.my_player_id(p_club))
  group by r.player_id
$$;

create or replace function app.complete(p_order uuid, p_actor text, p_by_report boolean default false) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare no text; v_reporter uuid; t text;
begin
  update orders set status = '已結單', closed_at = now() where id = p_order returning order_no, report_by into no, v_reporter;
  if p_by_report then
    perform app.log(p_order, p_actor, '打手回報完成，訂單直接結單（不需顧客確認）');
    t := '訂單 ' || no || '：打手回報完成，已結單';
    perform app.notify_customer(p_order, '訂單 ' || no || case when app.feature_on((select club_id from orders where id = p_order), 'ratings')
      then '：打手已回報完成，歡迎留下評分' else '：打手已回報完成，訂單已結單' end);
    perform app.notify_players(p_order, t, v_reporter);
    perform app.notify_roles(p_order, '{cs}', t);
  else
    perform app.log(p_order, p_actor, '確認完成，訂單結單');
    perform app.notify_players(p_order, '訂單 ' || no || ' 已確認完成');
    perform app.notify_roles(p_order, '{cs}', '訂單 ' || no || ' 已確認完成');
  end if;
end $$;

/* ── 限時特價 flash（關閉時下單一律原價；已下的單金額不變；停用與刪除照常） ── */
create or replace function app.flash_for(p_sub uuid) returns public.flash_sales language sql stable security definer set search_path = public, pg_temp as $$
  select f.* from flash_sales f join sub_plans s on s.id = f.sub_plan_id join plans p on p.id = s.plan_id
  where f.sub_plan_id = p_sub and app.feature_on(f.club_id, 'flash') and f.active and f.starts_at <= now() and f.ends_at > now()
    and f.price < s.price and p.billing <> 'hourly' and (f.quota is null or app.flash_used(f.id) < f.quota)
  order by f.created_at desc limit 1 $$;

create or replace function public.flash_sale_list(p_club uuid) returns table (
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
  where f.club_id = p_club and (me.owner or (app.feature_on(p_club, 'flash') and f.active and f.ends_at > now() and p.active and p.billing <> 'hourly'))
  order by f.starts_at desc, f.id $$;

create or replace function public.save_flash_sale(p_club uuid, p_id uuid, p_sub uuid, p_price int, p_starts timestamptz, p_ends timestamptz,
  p_quota int default null, p_label text default '', p_active boolean default true) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare f flash_sales; v_id uuid := p_id; v_sub uuid := p_sub; v_name text;
  v_label text := coalesce(nullif(btrim(coalesce(p_label, '')), ''), '限時特價'); v_on boolean := coalesce(p_active, true);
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

create or replace function public.set_flash_sale_active(p_id uuid, p_active boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare f flash_sales;
begin
  select * into f from flash_sales where id = p_id for update;
  if not found then perform app.deny(); end if;
  perform app.require_role(f.club_id, 'owner');
  if coalesce(p_active, false) and not app.feature_on(f.club_id, 'flash') then perform app.fail('本店目前未開放限時特價'); end if;
  if coalesce(p_active, false) and f.ends_at > now() then perform app.flash_check(f.club_id, f.id, f.sub_plan_id, f.price); end if;
  update flash_sales set active = coalesce(p_active, false) where id = p_id;
end $$;

/* ── 中途換打手 relay（只擋新增；既有接力單照常填比例、移除、結單） ── */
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
  if (select count(*) from slot_members where order_id = p_order and idx = p_slot) >= 4 then perform app.fail('一個位置最多 4 位打手接力'); end if;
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

/* ── 逾時警示與鎖定 overdue（due_slots 是唯一的判斷來源：關閉後不警示、不鎖、不通知） ── */
create or replace function app.due_slots(p_club uuid) returns table (
  order_id uuid, idx int, player_id uuid, expected_end timestamptz, deadline timestamptz, overdue_at timestamptz)
language sql volatile security definer set search_path = public, pg_temp as $$
  select o.id, s.idx, s.player_id, o.ends_at, x.d, x.d + make_interval(mins => cs.overdue_grace_minutes)
  from orders o
  join order_slots s on s.order_id = o.id and s.player_id is not null
  join club_settings cs on cs.club_id = o.club_id
  left join slot_overdue v on v.order_id = s.order_id and v.idx = s.idx
  cross join lateral (select greatest(o.ends_at, coalesce(v.extended_until, o.ends_at)) d) x
  where o.club_id = p_club and app.feature_on(p_club, 'overdue') and o.status in ('已排定','進行中') and not o.is_long and o.ends_at <= now()
$$;

create or replace function public.extend_slot(p_order uuid, p_slot int, p_minutes int) returns timestamptz
language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id); v_until timestamptz;
begin
  if me is null or not exists (select 1 from order_slots where order_id = p_order and idx = p_slot and player_id = me) then perform app.deny(); end if;
  if not app.feature_on(o.club_id, 'overdue') then perform app.fail('本店目前未開放逾時警示'); end if;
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

create or replace function public.unlock_overdue(p_order uuid, p_slot int, p_minutes int default 60) returns timestamptz
language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); v_until timestamptz; v_player uuid;
begin
  perform app.require_role(o.club_id, 'cs', 'owner');
  if not app.feature_on(o.club_id, 'overdue') then perform app.fail('本店目前未開放逾時警示'); end if;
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

/* ── 顧客自行取消 self_cancel ── */
create or replace function public.cancel_order(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order);
begin
  if app.has_role(o.club_id, 'cs', 'owner') then
    if o.status = '已取消' then perform app.fail('訂單已經取消'); end if;
    if o.status = '已結單' then perform app.require_role(o.club_id, 'owner'); end if;
    if o.status in ('待顧客確認','有爭議') then perform app.guard_own_order(p_order, o.club_id); end if;
  elsif app.is_order_customer(p_order) then
    if not app.feature_on(o.club_id, 'self_cancel') then perform app.fail('本店不開放自行取消訂單，請聯絡客服'); end if;
    if o.status <> '待確認' then perform app.fail('這張單已經不能取消，請聯絡客服'); end if;
  else
    perform app.deny();
  end if;
  perform app.log(p_order, case when app.has_role(o.club_id, 'cs', 'owner') then app.actor(o.club_id) else app.cust_actor(o.club_id) end, '訂單狀態改為「已取消」');
  perform app.do_cancel(p_order);
  perform app.recalc(p_order);
end $$;

/* ── 指定打手 designate、雙人單 duo（下單時擋；客服代客下單仍可指定打手） ── */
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
  if coalesce((p_input->>'team_size')::int, 1) = 2 and not app.feature_on(p_club, 'duo') then perform app.fail('本店目前不開放雙人單'); end if;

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

update public.club_settings s set line_id = case c.slug when 'lc' then '@847pdweo' when 'mami' then '@045jvqeh' end from public.clubs c where c.id = s.club_id and c.slug in ('lc','mami');
commit;
