begin;
/* 39 權限表：老闆自己勾選「客服」「會計」能用哪些後台頁面，資料庫照著擋。要在換上新版前端之前跑。
   - club_settings.perms 只存「和預設不一樣的」：{"cs":{"ledger":true},"accountant":{"payroll":false}}。
     空的（預設）＝行為和套用本檔前完全相同。只有老闆能改。
   - 38 的兩個規則 acct_players／acct_plans 併進這張表：原本打開的店會自動帶過來，規則本身移除。
   - 永遠不在表裡（仍只有老闆）：帳號身分與審核、設定／規則／功能開關／權限表、外觀、網站文字、抽成、刪除訂單、會計的薪水。
   - 逐條對照表（哪個政策／函式算哪一頁、哪些刻意仍照身分判斷）在 supabase/權限盤點.md。
   - 函式的本體是照抄套用本檔前的最後一版，只換權限判斷那幾行。 */

alter table public.club_settings add column perms jsonb not null default '{}';
grant update (perms) on public.club_settings to authenticated;   -- 能不能寫仍由 club_settings_owner（只有老闆）決定

/* ── 頁面與預設值（前端 store.js 的 PERM_DEFAULTS 要和這裡一致） ── */
create function app.perm_pages() returns text[] language sql immutable as
$$ select array['dispatch','orders','customers','hall','ledger','pending','expenses','payroll','export','ratings','plans','players'] $$;

create function app.page_default(p_role text, p_page text) returns boolean language sql immutable as $$
  select coalesce(case p_role
    when 'cs' then p_page in ('dispatch','orders','customers','hall','ratings')
    when 'accountant' then p_page in ('dispatch','customers','ledger','pending','expenses','payroll','export','ratings')
  end, false) $$;

/* ── 權限判斷 ── */
/* 任一頁可用就算：老闆一律可以；客服／會計看權限表（沒寫的用預設）。一個人有兩種身分＝聯集。停用的帳號什麼都沒有 */
create function app.can_any(p_club uuid, variadic p_pages text[]) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from memberships m
    left join club_settings s on s.club_id = m.club_id
    cross join lateral unnest(m.roles) r(role)
    cross join lateral unnest(p_pages) p(page)
    where m.club_id = p_club and m.user_id = auth.uid() and m.active
      and (r.role = 'owner'
           or (r.role in ('cs','accountant') and coalesce((s.perms -> r.role ->> p.page)::boolean, app.page_default(r.role, p.page))))) $$;

create function app.can(p_club uuid, p_page text) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select app.can_any(p_club, p_page) $$;

/* 只看某一個身分（原本只給客服、而另一個身分本來就有同一頁的動作用；老闆不算在內，要另外判斷） */
create function app.role_can(p_club uuid, p_role text, p_page text) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select app.has_role(p_club, p_role)
     and coalesce((select (s.perms -> p_role ->> p_page)::boolean from club_settings s where s.club_id = p_club), app.page_default(p_role, p_page)) $$;

/* 表裡任何一頁都行：員工共用的資料（方案、打手、付款方式） */
create function app.any_page(p_club uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select app.can_any(p_club, variadic app.perm_pages()) $$;

/* 處理訂單（改狀態、取消、裁定、接力、逾時）：原本只有客服和老闆。
   會計預設就有「派單台」，但一直不能做這些事，所以只有「訂單管理」或「客服身分的派單台」算數 */
create function app.can_orders(p_club uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select app.can(p_club, 'orders') or app.role_can(p_club, 'cs', 'dispatch') $$;

/* 看得到全部訂單的人。薪資、支出、方案、打手這幾頁用不到訂單；「評分」只有客服看得到逐份內容（要對訂單編號） */
create function app.reads_orders(p_club uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select app.can_any(p_club, 'dispatch','orders','customers','hall','ledger','pending','export') or app.role_can(p_club, 'cs', 'ratings') $$;

create function app.require_page(p_club uuid, variadic p_pages text[]) returns void language plpgsql set search_path = public, pg_temp as
$$ begin if auth.uid() is null or not app.can_any(p_club, variadic p_pages) then perform app.deny(); end if; end $$;

create function app.require_orders(p_club uuid) returns void language plpgsql set search_path = public, pg_temp as
$$ begin if auth.uid() is null or not app.can_orders(p_club) then perform app.deny(); end if; end $$;

/* 38 的判斷改接權限表（players_owner／plans_owner 等政策、限時特價、推薦、分類、圖片上傳都走這個） */
create or replace function app.can_manage(p_club uuid, p_what text) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select p_what in ('players','plans') and app.can(p_club, p_what) $$;

revoke execute on function app.perm_pages(), app.page_default(text, text), app.can_any(uuid, text[]), app.can(uuid, text), app.role_can(uuid, text, text),
  app.any_page(uuid), app.can_orders(uuid), app.reads_orders(uuid), app.require_page(uuid, text[]), app.require_orders(uuid) from public, anon, authenticated;
/* 政策以呼叫者身分執行，用到的要開執行權；any_page 在「大家都能讀」的政策裡，匿名訪客也要 */
grant execute on function app.can_any(uuid, text[]), app.can(uuid, text), app.role_can(uuid, text, text), app.can_orders(uuid), app.reads_orders(uuid) to authenticated;
grant execute on function app.any_page(uuid) to anon, authenticated;

/* ── 權限表格式檢查 ── */
create function app.check_perms() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare r text; v jsonb; p text; x jsonb;
begin
  if new.perms is null or jsonb_typeof(new.perms) <> 'object' then perform app.fail('權限表格式不正確'); end if;
  for r, v in select * from jsonb_each(new.perms) loop
    if r not in ('cs','accountant') then perform app.fail('權限表只能設定客服和會計，不認得的身分：' || r); end if;
    if jsonb_typeof(v) <> 'object' then perform app.fail('權限表格式不正確'); end if;
    for p, x in select * from jsonb_each(v) loop
      if not p = any(app.perm_pages()) then perform app.fail('權限表沒有這一頁：' || p); end if;
      if jsonb_typeof(x) <> 'boolean' then perform app.fail('權限表「' || p || '」只能是打勾或不打勾'); end if;
    end loop;
  end loop;
  return new;
end $$;
revoke execute on function app.check_perms() from public, anon, authenticated;
create trigger check_perms before insert or update of perms on public.club_settings for each row execute function app.check_perms();

/* ── 38 的兩個規則併進權限表：先帶過來，再從規則清單與現有資料移除 ── */
update public.club_settings set perms = jsonb_build_object('accountant', jsonb_strip_nulls(jsonb_build_object(
    'players', case when rules -> 'acct_players' = 'true'::jsonb then true end,
    'plans', case when rules -> 'acct_plans' = 'true'::jsonb then true end)))
  where rules -> 'acct_players' = 'true'::jsonb or rules -> 'acct_plans' = 'true'::jsonb;

create or replace function app.rule_defaults() returns jsonb language sql immutable as $$
  select '{"qty_max_customer":8,"qty_max_staff":12,"unpaid_max":3,"booking_days":0,"min_lead_minutes":0,"order_prefix":"A",
    "notify_new_order":["cs","owner"],"notify_payment":["accountant","owner"],"issue_hours":72,"issue_max":3,
    "self_cancel_hours":0,"cs_cancel_closed":false,"cs_refund":false,
    "relay_max":4,"extend_choices":[30,60,120],"locked_pickable":false,"player_can_quit":true,"player_sees_contact":true,"report_shot_required":true,
    "player_min_age":0,"show_player_age":true,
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
    elsif k in ('cs_cancel_closed','cs_refund','locked_pickable','player_can_quit','player_sees_contact','report_shot_required','show_player_age') then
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

update public.club_settings set rules = rules - 'acct_players' - 'acct_plans' where rules ?| array['acct_players','acct_plans'];

/* ── 派單：指派、取消邀請、發到大廳、收回（原本 cs＋accountant＋owner） ── */
CREATE OR REPLACE FUNCTION public.assign_slot(p_order uuid, p_slot integer, p_player uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare o orders := app.lock_order(p_order); s order_slots; v_actor text; v_before text; old uuid;
begin
  perform app.require_page(o.club_id, 'dispatch', 'orders', 'hall');
  if o.status = '已取消' then perform app.fail('訂單已取消'); end if;
  if o.status = '已結單' then perform app.require_role(o.club_id, 'owner'); end if;
  if o.status in ('待顧客確認','有爭議') then perform app.guard_own_order(p_order, o.club_id); end if;
  select * into s from order_slots where order_id = p_order and idx = p_slot;
  if not found then perform app.fail('沒有這個位置'); end if;
  if s.player_id is not distinct from p_player then return; end if;
  if exists (select 1 from slot_members where order_id = p_order and idx = p_slot) then perform app.fail('這個位置有接手紀錄，請先「移除接手」再改指派'); end if;
  v_actor := app.actor(o.club_id); v_before := o.status; old := s.player_id;
  if p_player is not null then
    if not exists (select 1 from players where id = p_player and club_id = o.club_id and active) then perform app.fail('找不到打手'); end if;
    if exists (select 1 from order_slots where order_id = p_order and idx <> p_slot and player_id = p_player) then perform app.fail('兩個位置不能是同一人'); end if;
    if exists (select 1 from slot_members where order_id = p_order and player_id = p_player) then perform app.fail('這位打手已經在這張單上'); end if;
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
end $function$;

CREATE OR REPLACE FUNCTION public.cancel_invite(p_order uuid, p_slot integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare o orders := app.lock_order(p_order); s order_slots;
begin
  perform app.require_page(o.club_id, 'dispatch', 'orders', 'hall');
  select * into s from order_slots where order_id = p_order and idx = p_slot and invite_player_id is not null;
  if not found then return; end if;
  perform app.notify_player(p_order, s.invite_player_id, '訂單 ' || o.order_no || ' 的隊友邀請已取消');
  perform app.notify_player(p_order, s.invite_from_player_id, '訂單 ' || o.order_no || ' 的隊友邀請已取消');
  update order_slots set invite_player_id = null, invite_from_player_id = null, invite_at = null where order_id = p_order and idx = p_slot;
  perform app.log(p_order, app.actor(o.club_id), '取消隊友邀請');
  perform app.recalc(p_order);
end $function$;

CREATE OR REPLACE FUNCTION public.post_to_hall(p_order uuid, p_amount integer DEFAULT 0, p_note text DEFAULT ''::text, p_solo boolean DEFAULT false)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare o orders := app.lock_order(p_order); v_actor text; v_open int[]; parts int[]; i int; v_solo boolean;
begin
  perform app.require_page(o.club_id, 'dispatch', 'orders', 'hall');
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
end $function$;

CREATE OR REPLACE FUNCTION public.recall_from_hall(p_order uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare o orders := app.lock_order(p_order);
begin
  perform app.require_page(o.club_id, 'dispatch', 'orders', 'hall');
  delete from bounties where order_id = p_order;
  if not found then perform app.fail('這張單沒有在搶單大廳'); end if;
  update order_slots set bonus = 0, invite_player_id = null, invite_from_player_id = null, invite_at = null where order_id = p_order and player_id is null;
  perform app.log(p_order, app.actor(o.club_id), '收回懸賞');
  perform app.recalc(p_order);
end $function$;


/* ── 處理訂單（原本只有 cs＋owner）：app.can_orders＝有「訂單管理」，或 cs 身分有「派單台」 ── */
CREATE OR REPLACE FUNCTION public.set_order_status(p_order uuid, p_status text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare o orders := app.lock_order(p_order); v_actor text;
begin
  perform app.require_orders(o.club_id);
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
end $function$;

CREATE OR REPLACE FUNCTION public.resolve_dispute(p_order uuid, p_result text, p_note text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare o orders := app.lock_order(p_order); v_actor text; v_received int; t text;
begin
  perform app.require_orders(o.club_id);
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
end $function$;

CREATE OR REPLACE FUNCTION public.add_relay(p_order uuid, p_slot integer, p_player uuid, p_note text DEFAULT ''::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare o orders := app.lock_order(p_order); s order_slots; f slot_finance; v_actor text; v_pct numeric; v_seq int; v_old uuid;
begin
  perform app.require_orders(o.club_id);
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
end $function$;

CREATE OR REPLACE FUNCTION public.remove_relay(p_order uuid, p_slot integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare o orders := app.lock_order(p_order); v_actor text; last slot_members; prev slot_members; v_old numeric;
begin
  perform app.require_orders(o.club_id);
  if o.status in ('已結單','已取消') then perform app.fail('已結單或已取消的訂單不能移除接手打手'); end if;
  if o.status in ('待顧客確認','有爭議') then perform app.guard_own_order(p_order, o.club_id); end if;
  select * into last from slot_members where order_id = p_order and idx = p_slot order by seq desc limit 1;
  if not found or last.seq = 0 then perform app.fail('這個位置沒有接手打手'); end if;
  select * into prev from slot_members where order_id = p_order and idx = p_slot and seq < last.seq order by seq desc limit 1;
  v_actor := app.actor(o.club_id);
  select contribution into v_old from slot_member_contribs where order_id = p_order and idx = p_slot and seq = last.seq;
  if v_old is not null then
    insert into contribution_log (order_id, club_id, idx, player_id, old_value, new_value, actor_id, actor)
    values (p_order, o.club_id, p_slot, last.player_id, v_old, null, auth.uid(), v_actor);
  end if;
  update slot_finance set commission_pct = (select commission_pct from slot_member_finance where order_id = p_order and idx = p_slot and seq = prev.seq)
    where order_id = p_order and idx = p_slot;
  delete from slot_members where order_id = p_order and idx = p_slot and seq = last.seq;
  update order_slots set player_id = prev.player_id, source = case when prev.seq = 0 then prev.source else '客服指派' end
    where order_id = p_order and idx = p_slot;
  if prev.seq = 0 then delete from slot_members where order_id = p_order and idx = p_slot; end if;
  perform app.log(p_order, v_actor, '移除接手打手 ' || app.pname(last.player_id));
  perform app.notify_player(p_order, last.player_id, '訂單 ' || o.order_no || ' 的接手安排已取消');
  update order_finance set handler = v_actor where order_id = p_order;
  perform app.recalc(p_order);
end $function$;

CREATE OR REPLACE FUNCTION public.unlock_overdue(p_order uuid, p_slot integer, p_minutes integer DEFAULT 60)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare o orders := app.lock_order(p_order); v_until timestamptz; v_player uuid;
begin
  perform app.require_orders(o.club_id);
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
end $function$;

CREATE OR REPLACE FUNCTION public.overdue_list(p_club uuid)
 RETURNS TABLE(order_id uuid, order_no text, idx integer, player_id uuid, player_name text, expected_end timestamp with time zone, deadline timestamp with time zone, overdue_at timestamp with time zone, status text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  perform app.require_orders(p_club);
  return query select d.order_id, o.order_no, d.idx, d.player_id, app.pname(d.player_id), d.expected_end, d.deadline, d.overdue_at, o.status
    from app.due_slots(p_club) d join orders o on o.id = d.order_id where d.overdue_at <= now() order by d.overdue_at;
end $function$;

CREATE OR REPLACE FUNCTION public.cancel_order(p_order uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare o orders := app.lock_order(p_order);
begin
  if app.can_orders(o.club_id) then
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
  perform app.log(p_order, case when app.can_orders(o.club_id) then app.actor(o.club_id) else app.cust_actor(o.club_id) end, '訂單狀態改為「已取消」');
  perform app.do_cancel(p_order);
  perform app.recalc(p_order);
end $function$;

CREATE OR REPLACE FUNCTION public.set_contribution(p_order uuid, p_slot integer, p_player uuid, p_value numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id); v_player uuid; m slot_members; v_old numeric;
  v_owner boolean := app.has_role(o.club_id, 'owner'); v_before jsonb; v_paid jsonb := '[]';
begin
  v_player := coalesce(p_player, me);
  if not v_owner then
    if me is not null and v_player = me then null;          -- 自己的
    elsif app.can_orders(o.club_id) then perform app.guard_own_order(p_order, o.club_id);
    else perform app.deny(); end if;
  end if;
  select * into m from slot_members where order_id = p_order and idx = p_slot and player_id = v_player;
  if not found then
    if v_owner or app.can_orders(o.club_id) then perform app.fail('這位打手不在這個接力位置上'); else perform app.deny(); end if;
  end if;
  if o.status = '已取消' then perform app.fail('訂單已取消'); end if;
  if o.status = '已結單' and not v_owner then perform app.fail('訂單已結單，要修改請找老闆'); end if;
  if p_value is not null and (p_value < 0 or p_value > 99999999 or p_value <> round(p_value, 2)) then
    perform app.fail('請填 0 以上的數字，最多 2 位小數'); end if;
  select contribution into v_old from slot_member_contribs where order_id = p_order and idx = p_slot and seq = m.seq;
  if v_old is not distinct from p_value then return jsonb_build_object('paid', v_paid); end if;
  select jsonb_object_agg(seq, player_share) into v_before from slot_member_finance where order_id = p_order and idx = p_slot;
  update slot_member_contribs set contribution = p_value where order_id = p_order and idx = p_slot and seq = m.seq;
  insert into contribution_log (order_id, club_id, idx, player_id, old_value, new_value, actor_id, actor)
  values (p_order, o.club_id, p_slot, v_player, v_old, p_value, auth.uid(), app.actor(o.club_id));
  perform app.recalc(p_order);
  if o.status = '已結單' then
    select coalesce(jsonb_agg(p.name order by f.seq), '[]') into v_paid
    from slot_member_finance f join slot_members x using (order_id, idx, seq) join players p on p.id = x.player_id
    join clubs c on c.id = o.club_id
    where f.order_id = p_order and f.idx = p_slot and f.player_share is distinct from (v_before->>f.seq::text)::int
      and exists (select 1 from payouts po where po.club_id = o.club_id and po.player_id = x.player_id
                  and po.month = to_char(o.closed_at at time zone c.timezone, 'YYYY-MM'));
  end if;
  return jsonb_build_object('paid', v_paid);
end $function$;

CREATE OR REPLACE FUNCTION app.require_refunder(p_order uuid, p_club uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if app.has_role(p_club, 'owner') then return; end if;
  if not app.rule_bool(p_club, 'cs_refund') then perform app.require_role(p_club, 'owner'); end if;
  perform app.require_orders(p_club);
  perform app.guard_own_order(p_order, p_club);
end $function$;

CREATE OR REPLACE FUNCTION public.refund_and_cancel(p_order uuid, p_reason text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if not b.wallet and not app.can(o.club_id, 'ledger') then
    /* 沒有「帳務」權限的人（預設是客服）：這裡只做「標記已退款」這一件事，寫法與 update_order_finance 相同 */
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
end $function$;


/* ── 手動新增訂單／報價（訂單管理） ── */
CREATE OR REPLACE FUNCTION public.create_order(p_club uuid, p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
    perform app.require_page(p_club, 'orders');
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
end $function$;

CREATE OR REPLACE FUNCTION public.quote_order(p_club uuid, p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare ids uuid[] := array(select nullif(v,'')::uuid from jsonb_array_elements_text(coalesce(p_input->'player_ids','[]')) with ordinality x(v,ord) order by ord);
  q jsonb; v_cust uuid; v_staff boolean; v_block text; v_sub uuid := (p_input->>'sub_plan_id')::uuid; v_qty int := coalesce((p_input->>'qty')::int, 1); s jsonb;
begin
  if exists (select 1 from memberships where club_id = p_club and user_id = auth.uid() and not active) then perform app.deny(); end if;
  if not exists (select 1 from plans where id = (p_input->>'plan_id')::uuid and club_id = p_club and active) then perform app.fail('找不到方案'); end if;
  -- 限購與特價次數：看呼叫者自己；客服／老闆可帶 customer_id（或新來客的 customer_phone）查該顧客
  v_staff := app.can(p_club, 'orders') and (p_input ? 'customer_id' or p_input ? 'customer_phone');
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
end $function$;

CREATE OR REPLACE FUNCTION public.order_contact(p_order uuid)
 RETURNS TABLE(nick text, game_id text, line_id text, phone text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare o orders; v_staff boolean; v_mine boolean; v_player boolean;
begin
  select * into o from orders where id = p_order;
  if not found or auth.uid() is null then perform app.deny(); end if;
  v_staff := app.reads_orders(o.club_id); v_mine := app.is_order_customer(p_order);
  v_player := exists (select 1 from order_slots s where s.order_id = p_order and s.player_id = app.my_player_id(o.club_id));
  if not (v_staff or v_mine or v_player or app.is_order_player(p_order)) then perform app.deny(); end if;
  return query select c.nick,
    case when v_staff or v_mine or (v_player and o.status not in ('待確認','已取消') and app.rule_bool(o.club_id, 'player_sees_contact')) then c.game_id end,
    case when v_staff or v_mine or (v_player and o.status not in ('待確認','已取消') and app.rule_bool(o.club_id, 'player_sees_contact')) then c.line_id end,
    case when v_staff or v_mine then c.phone end
  from customers c where c.id = o.customer_id;
end $function$;


/* ── 顧客 ── */
CREATE OR REPLACE FUNCTION public.customer_list(p_club uuid)
 RETURNS TABLE(customer_id uuid, user_id uuid, nick text, phone text, game_id text, spent integer, order_count integer, last_date date, principal integer, bonus integer, tips integer, expires_at timestamp with time zone, expired boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  perform app.require_page(p_club, 'customers');
  return query
  select c.id, c.user_id, c.nick, c.phone, c.game_id, coalesce(s.spent,0), coalesce(s.n,0), s.last,
         coalesce(w.principal,0), coalesce(w.bonus,0), coalesce(t.tips,0),
         w.expires_at, app.expired(w.expires_at) and coalesce(w.principal + w.bonus, 0) > 0
  from customers c
  left join lateral (
    select sum(f.received)::int spent, count(*)::int n, max((o.created_at at time zone k.timezone)::date) last
    from orders o join clubs k on k.id = o.club_id join order_bills b on b.order_id = o.id join order_finance f on f.order_id = o.id
    where o.customer_id = c.id and o.club_id = p_club and o.status <> '已取消' and b.pay_status = '已收款') s on true
  left join wallets w on w.club_id = c.club_id and w.customer_id = c.id
  left join lateral (
    select sum(tp.amount)::int tips from tips tp join orders o on o.id = tp.order_id
    where o.customer_id = c.id and tp.club_id = p_club and tp.status = '已收款' and o.status <> '已取消') t on true
  where c.club_id = p_club
  order by coalesce(s.spent,0) desc, c.created_at, c.id;
end $function$;

CREATE OR REPLACE FUNCTION public.customer_orders(p_club uuid, p_customer uuid)
 RETURNS TABLE(order_id uuid, order_no text, date date, plan_name text, sub_name text, players text, due integer, spent integer, pay_method text, pay_status text, status text, tips integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  perform app.require_page(p_club, 'customers');
  return query
  select o.id, o.order_no, (o.created_at at time zone k.timezone)::date, o.plan_name, o.sub_name,
    (select string_agg(coalesce(p.name, '待指派'), '、' order by s.idx) from order_slots s left join players p on p.id = s.player_id where s.order_id = o.id),
    b.due, case when o.status <> '已取消' and b.pay_status = '已收款' then f.received else 0 end,
    case when b.wallet then '儲值' else coalesce(pm.name, '') end, b.pay_status, o.status,
    case when o.status <> '已取消' then coalesce((select sum(tp.amount)::int from tips tp where tp.order_id = o.id and tp.status = '已收款'), 0) else 0 end
  from orders o join clubs k on k.id = o.club_id join order_bills b on b.order_id = o.id join order_finance f on f.order_id = o.id
  left join payment_methods pm on pm.id = b.pay_method_id
  where o.club_id = p_club and o.customer_id = p_customer
  order by o.created_at desc, o.order_no desc;
end $function$;

CREATE OR REPLACE FUNCTION public.update_customer(p_customer uuid, p_nick text DEFAULT NULL::text, p_game_id text DEFAULT NULL::text, p_line_id text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_club uuid;
begin
  if auth.uid() is null then perform app.deny(); end if;
  select club_id into v_club from customers where id = p_customer;
  if v_club is null or not (app.has_role(v_club, 'owner') or app.role_can(v_club, 'cs', 'customers')) then perform app.deny(); end if;
  perform app.update_customer_core(p_customer, p_nick, p_game_id, p_line_id, false);
end $function$;

CREATE OR REPLACE FUNCTION app.wallet_staff(p_club uuid, p_customer uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  perform app.require_page(p_club, 'customers');
  perform app.require_page(p_club, 'pending');
  if not exists (select 1 from customers where id = p_customer and club_id = p_club) then perform app.fail('找不到顧客'); end if;
end $function$;


/* ── 收款與帳務 ── */
CREATE OR REPLACE FUNCTION app.lock_topup(p_id uuid)
 RETURNS wallet_topups
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare t wallet_topups;
begin
  if auth.uid() is null then perform app.deny(); end if;
  select * into t from wallet_topups where id = p_id for update;
  if not found or not app.can(t.club_id, 'pending') then perform app.deny(); end if;
  if t.status <> '已回報' then perform app.fail('這筆儲值已經處理過了'); end if;
  return t;
end $function$;

CREATE OR REPLACE FUNCTION app.update_order_finance_core(p_order uuid, p_patch jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare o orders := app.lock_order(p_order); b order_bills; f order_finance; v_actor text; v_pay text; parts int[]; fixed int; n int; i int;
begin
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
end $function$;

create or replace function public.update_order_finance(p_order uuid, p_patch jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order);
begin
  perform app.require_page(o.club_id, 'ledger');
  perform app.update_order_finance_core(p_order, p_patch);
end $$;

CREATE OR REPLACE FUNCTION public.confirm_payment(p_order uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare o orders := app.lock_order(p_order);
begin
  perform app.require_page(o.club_id, 'pending');
  if exists (select 1 from order_bills where order_id = p_order and pay_status in ('已收款','已退款')) then perform app.fail('這筆款項已經處理過了'); end if;
  perform app.update_order_finance_core(p_order, '{"pay_status":"已收款"}');
  return (select received from order_finance where order_id = p_order);
end $function$;

CREATE OR REPLACE FUNCTION public.confirm_tip(p_tip uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare t tips; o orders; r record; v_idx int;
begin
  select * into t from tips where id = p_tip;
  if not found then perform app.deny(); end if;
  o := app.lock_order(t.order_id);
  perform app.require_page(o.club_id, 'pending');
  update tips set status = '已收款' where id = p_tip and status = '待確認';
  if not found then perform app.fail('這筆小費已經處理過了'); end if;
  if t.player_ids is null then
    update slot_finance set tip_share = tip_share + coalesce(t.parts[idx+1], 0) where order_id = o.id;
  else
    for r in select u.pid, u.amt from unnest(t.player_ids, t.parts) u(pid, amt) where u.pid is not null and u.amt > 0 loop
      select x.idx into v_idx from app.participants(o.id) x where x.player_id = r.pid;
      -- 回報之後、入帳之前老闆改派過人：記在那個位置上
      if v_idx is null then v_idx := array_position(t.player_ids, r.pid) - 1; end if;
      update slot_finance set tip_share = tip_share + r.amt where order_id = o.id and idx = v_idx;
      update slot_member_finance f set tip_share = f.tip_share + r.amt from slot_members m
        where m.order_id = o.id and m.player_id = r.pid and f.order_id = m.order_id and f.idx = m.idx and f.seq = m.seq;
    end loop;
  end if;
  perform app.log(o.id, app.actor(o.club_id), '確認小費入帳');
  perform app.notify_players(o.id, '你收到訂單 ' || o.order_no || ' 的顧客小費');
  perform app.notify_customer(o.id, '訂單 ' || o.order_no || ' 的小費已確認');
  perform app.recalc(o.id);
end $function$;

CREATE OR REPLACE FUNCTION public.ledger(p_club uuid, p_from date, p_to date)
 RETURNS TABLE(order_id uuid, order_no text, date date, customer text, plan_name text, sub_name text, team_size integer, players text, due integer, received integer, pay_method text, pay_status text, rate text, cut integer, share integer, tip integer, note text, status text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  perform app.require_page(p_club, 'ledger', 'export');
  return query
  select o.id, o.order_no, (o.created_at at time zone c.timezone)::date, coalesce(nullif(cu.nick,''), cu.phone), o.plan_name, o.sub_name, o.team_size,
    (select string_agg(x.names, '、' order by x.idx) from (
       select a.idx, string_agg(coalesce(p.name, '待指派'), '→' order by a.seq) names
       from app.participants(o.id) a left join players p on p.id = a.player_id group by a.idx) x),
    b.due, f.received, case when b.wallet then '儲值（本金 ' || b.wallet_principal || '／贈 ' || b.wallet_bonus || '）' else pm.name end, b.pay_status,
    (select string_agg(r, '／' order by first) from (
       select trim_scale(coalesce(mf.commission_pct, sf.commission_pct))::text r, min(sf.idx * 10 + coalesce(mf.seq, 0)) first
       from slot_finance sf left join slot_member_finance mf on mf.order_id = sf.order_id and mf.idx = sf.idx
       where sf.order_id = o.id group by 1) x),
    f.cut, f.share, f.tip, b.note, o.status
  from orders o join clubs c on c.id = o.club_id
  join order_bills b on b.order_id = o.id join order_finance f on f.order_id = o.id
  join customers cu on cu.id = o.customer_id left join payment_methods pm on pm.id = b.pay_method_id
  where o.club_id = p_club and (o.created_at at time zone c.timezone)::date between p_from and p_to
  order by o.created_at, o.order_no;
end $function$;

CREATE OR REPLACE FUNCTION public.cash_rows(p_club uuid, p_month text)
 RETURNS TABLE(date date, kind text, ref text, customer text, amount integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_from date := (p_month || '-01')::date; v_to date := ((p_month || '-01')::date + interval '1 month - 1 day')::date;
begin
  perform app.require_page(p_club, 'ledger', 'export');
  return query
  select x.d, x.k, x.r, coalesce(nullif(cu.nick,''), cu.phone), x.a from (
    select (o.created_at at time zone c.timezone)::date d, '訂單收款'::text k, o.order_no r, o.customer_id cid, f.received a, o.created_at t
      from orders o join clubs c on c.id = o.club_id join order_bills b on b.order_id = o.id join order_finance f on f.order_id = o.id
      where o.club_id = p_club and not b.wallet and f.received > 0
    union all
    select (u.decided_at at time zone c.timezone)::date, '儲值收款', u.plan_name, u.customer_id, u.pay_amount, u.decided_at
      from wallet_topups u join clubs c on c.id = u.club_id where u.club_id = p_club and u.status = '已入帳'
    union all
    select (w.at at time zone c.timezone)::date, '現金退款', w.note, w.customer_id, w.principal_delta, w.at
      from wallet_txns w join clubs c on c.id = w.club_id where w.club_id = p_club and w.type = 'cash_refund'
  ) x join customers cu on cu.id = x.cid where x.d between v_from and v_to order by x.t;
end $function$;

CREATE OR REPLACE FUNCTION public.money_summary(p_club uuid, p_month text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_from date := (p_month || '-01')::date; v_to date := ((p_month || '-01')::date + interval '1 month - 1 day')::date; cash jsonb; sales jsonb; owed jsonb;
begin
  perform app.require_page(p_club, 'ledger');
  select jsonb_build_object(
    'cash_orders', coalesce(sum(amount) filter (where kind = '訂單收款'),0), 'cash_topups', coalesce(sum(amount) filter (where kind = '儲值收款'),0),
    'cash_refunds', -coalesce(sum(amount) filter (where kind = '現金退款'),0), 'cash_income', coalesce(sum(amount),0)) into cash from public.cash_rows(p_club, p_month);
  select jsonb_build_object('sales', coalesce(sum(f.received),0), 'sales_wallet', coalesce(sum(f.received) filter (where b.wallet),0),
    'sales_bonus', coalesce(sum(b.wallet_bonus) filter (where b.wallet),0)) into sales
    from orders o join clubs c on c.id = o.club_id join order_bills b on b.order_id = o.id join order_finance f on f.order_id = o.id
    where o.club_id = p_club and o.status <> '已取消' and b.pay_status = '已收款' and (o.created_at at time zone c.timezone)::date between v_from and v_to;
  select jsonb_build_object('owed_principal', coalesce(sum(principal),0), 'owed_bonus', coalesce(sum(bonus),0),
    'owed_expired', coalesce(sum(principal + bonus) filter (where app.expired(expires_at)),0)) into owed from wallets where club_id = p_club;
  return cash || sales || owed;
end $function$;


/* ── 薪資 ── */
CREATE OR REPLACE FUNCTION app.payroll_rows(p_club uuid, p_month text, v_all boolean)
 RETURNS TABLE(user_id uuid, player_id uuid, name text, order_count integer, received integer, cut integer, tip integer, share integer, pay_type text, unit_amount integer, units numeric, fixed_pay integer, adjust integer, total integer, paid integer, remain integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare me uuid := app.my_player_id(p_club);
begin
  return query
  with people as (
    select pp.user_id uid, p.id pid, p.name pname, p.active shown from players p join player_private pp on pp.player_id = p.id where p.club_id = p_club
    union all
    select u.uid, null::uuid, coalesce((select nullif(cu.nick,'') from customers cu where cu.club_id = p_club and cu.user_id = u.uid), '（未命名）'), u.shown
    from (
      select mp.user_id uid, true shown from member_pay mp where mp.club_id = p_club
      union all
      -- 沒有固定薪資設定、但這個月有加扣紀錄的員工
      select distinct a.user_id, false from pay_adjustments a where a.club_id = p_club and a.month = p_month and a.user_id is not null
        and not exists (select 1 from member_pay mp where mp.club_id = p_club and mp.user_id = a.user_id)
    ) u
    where not exists (select 1 from player_private pp where pp.club_id = p_club and pp.user_id = u.uid)
  )
  select x.uid, x.pid, x.pname, d.n, d.received, d.cut, d.tip, d.share, mp.pay_type, mp.amount, e.units, fx.v, aj.v,
         d.share + fx.v + aj.v, pd.v, d.share + fx.v + aj.v - pd.v
  from people x
  cross join lateral (select count(*)::int n, coalesce(sum(r.received),0)::int received, coalesce(sum(r.cut),0)::int cut,
      coalesce(sum(r.tip),0)::int tip, coalesce(sum(r.share),0)::int share from app.order_rows(p_club, p_month, x.pid) r) d
  left join member_pay mp on mp.club_id = p_club and mp.user_id = x.uid
  left join memberships m on m.club_id = p_club and m.user_id = x.uid
  left join pay_entries e on e.club_id = p_club and e.user_id = x.uid and e.month = p_month
  cross join lateral (select case
      when mp.amount is null then 0
      when mp.pay_type = 'monthly' then
        case when m.deactivated_at is null or p_month <= to_char(m.deactivated_at at time zone 'Asia/Taipei', 'YYYY-MM') then mp.amount else 0 end
      else app.jsround(mp.amount::float8 * coalesce(e.units, 0)::float8) end v) fx
  cross join lateral (select coalesce(sum(a.amount) filter (where a.voided_at is null),0)::int v, count(*) n from pay_adjustments a
      where a.club_id = p_club and a.month = p_month and (a.player_id = x.pid or (a.player_id is null and a.user_id = x.uid))) aj
  cross join lateral (select coalesce(sum(po.amount),0)::int v from payouts po
      where po.club_id = p_club and po.month = p_month and (po.player_id = x.pid or po.user_id = x.uid)) pd
  where (v_all or x.uid = auth.uid() or x.pid = me)
    and (d.n > 0 or x.shown or mp.pay_type is not null or pd.v <> 0 or aj.n > 0 or x.uid = auth.uid())
  order by x.pname;
end $function$;

CREATE OR REPLACE FUNCTION public.payroll(p_club uuid, p_month text)
 RETURNS TABLE(user_id uuid, player_id uuid, name text, order_count integer, received integer, cut integer, tip integer, share integer, pay_type text, unit_amount integer, units numeric, fixed_pay integer, adjust integer, total integer, paid integer, remain integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if auth.uid() is null or not app.has_role(p_club, 'player', 'cs', 'accountant', 'owner') then perform app.deny(); end if;
  return query select * from app.payroll_rows(p_club, p_month, app.can_any(p_club, 'payroll', 'export'));
end $function$;

CREATE OR REPLACE FUNCTION public.revenue_summary(p_club uuid, p_month text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare r jsonb; v_exp int; v_from date; v_to date; v_fixed int; v_adjust int;
begin
  perform app.require_page(p_club, 'ledger');
  v_from := (p_month || '-01')::date; v_to := (v_from + interval '1 month - 1 day')::date;
  select coalesce(sum(amount),0) into v_exp from expenses where club_id = p_club and spent_on between v_from and v_to;
  select jsonb_build_object(
    'revenue', coalesce(sum(l.received),0), 'cut', coalesce(sum(l.cut),0), 'share', coalesce(sum(l.share),0), 'tip', coalesce(sum(l.tip),0),
    'due', coalesce(sum(l.due),0), 'bonus', coalesce(sum(f.bonus),0), 'expenses', v_exp,
    'net', coalesce(sum(l.cut),0) - v_exp - coalesce(sum(f.bonus),0), 'orders', count(l.order_id),
    'unpaid', coalesce(sum(case when l.status = '已取消' or l.pay_status = '已退款' then 0 else greatest(0, l.due - l.received) end),0))
  into r from public.ledger(p_club, v_from, v_to) l join order_finance f on f.order_id = l.order_id;
  select coalesce(sum(fixed_pay),0), coalesce(sum(adjust),0) into v_fixed, v_adjust from app.payroll_rows(p_club, p_month, true);
  return r || jsonb_build_object('fixed_pay', v_fixed, 'adjust', v_adjust, 'net_after_pay', (r->>'net')::int - v_fixed - v_adjust);
end $function$;

CREATE OR REPLACE FUNCTION public.payroll_detail(p_club uuid, p_month text, p_player uuid)
 RETURNS TABLE(order_id uuid, order_no text, closed_at timestamp with time zone, plan_name text, received integer, cut integer, tip integer, share integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if auth.uid() is null or not (app.can(p_club, 'payroll') or coalesce(app.my_player_id(p_club) = p_player, false)) then perform app.deny(); end if;
  return query select * from app.order_rows(p_club, p_month, p_player);
end $function$;

CREATE OR REPLACE FUNCTION public.mark_paid(p_club uuid, p_month text, p_player uuid DEFAULT NULL::uuid, p_user uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare r record;
begin
  perform app.require_page(p_club, 'payroll');
  select * into r from public.payroll(p_club, p_month) x where x.player_id = p_player or x.user_id = p_user limit 1;
  if not found then perform app.fail('找不到這位員工的薪資'); end if;
  delete from payouts po where po.club_id = p_club and po.month = p_month and (po.player_id = r.player_id or po.user_id = r.user_id);
  insert into payouts (club_id, player_id, user_id, month, amount) values (p_club, r.player_id, r.user_id, p_month, r.total);
  return r.total;
end $function$;

CREATE OR REPLACE FUNCTION public.add_pay_adjustment(p_club uuid, p_player uuid, p_user uuid, p_month text, p_amount integer, p_reason text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_player uuid := p_player; v_user uuid := p_user; v_target uuid; v_id uuid;
  v_reason text := regexp_replace(coalesce(p_reason, ''), '^\s+|\s+$', '', 'g');
begin
  perform app.require_page(p_club, 'payroll');
  -- 打手一律記在打手資料上（即使前端傳的是帳號）
  if v_player is null and v_user is not null then
    select pp.player_id into v_player from player_private pp where pp.club_id = p_club and pp.user_id = v_user;
  end if;
  if v_player is not null then
    select pp.user_id into v_target from player_private pp where pp.club_id = p_club and pp.player_id = v_player;
    if not found then perform app.fail('這位員工不屬於這家俱樂部'); end if;
    v_user := null;
  else
    if not exists (select 1 from memberships m where m.club_id = p_club and m.user_id = v_user
          and (m.roles && array['player','cs','accountant','owner']
               or exists (select 1 from member_pay mp where mp.club_id = p_club and mp.user_id = v_user))) then
      perform app.fail('這位員工不屬於這家俱樂部'); end if;
    v_target := v_user;
  end if;
  if v_target = auth.uid() and not app.has_role(p_club, 'owner') then perform app.fail('不能替自己加薪或扣薪，請找老闆'); end if;
  if p_month is null or p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' then perform app.fail('月份不正確'); end if;
  if p_amount is null or p_amount = 0 then perform app.fail('金額不能是 0'); end if;
  if p_amount < -1000000 or p_amount > 1000000 then perform app.fail('金額最多 1,000,000'); end if;
  if v_reason = '' then perform app.fail('請填寫原因'); end if;
  if char_length(v_reason) > 100 then perform app.fail('原因最多 100 個字'); end if;
  insert into pay_adjustments (club_id, player_id, user_id, month, amount, reason, created_by)
    values (p_club, v_player, v_user, p_month, p_amount, v_reason, auth.uid()) returning id into v_id;
  return v_id;
end $function$;

CREATE OR REPLACE FUNCTION public.pay_adjustments_list(p_club uuid, p_month text)
 RETURNS TABLE(id uuid, player_id uuid, user_id uuid, name text, month text, amount integer, reason text, created_at timestamp with time zone, created_by uuid, created_by_name text, voided_at timestamp with time zone, voided_by uuid, voided_by_name text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  perform app.require_page(p_club, 'payroll');
  return query
  select a.id, w.pid, w.uid,
    coalesce(p.name, (select nullif(cu.nick,'') from customers cu where cu.club_id = p_club and cu.user_id = w.uid), '（未命名）'),
    a.month, a.amount, a.reason, a.created_at,
    a.created_by, coalesce((select nullif(cu.nick,'') from customers cu where cu.club_id = p_club and cu.user_id = a.created_by), '（未命名）'),
    a.voided_at, a.voided_by,
    case when a.voided_by is not null then coalesce((select nullif(cu.nick,'') from customers cu where cu.club_id = p_club and cu.user_id = a.voided_by), '（未命名）') end
  from pay_adjustments a
  cross join lateral (select
    coalesce(a.player_id, (select pp.player_id from player_private pp where pp.club_id = p_club and pp.user_id = a.user_id)) pid,
    coalesce(a.user_id, (select pp.user_id from player_private pp where pp.player_id = a.player_id)) uid) w
  left join players p on p.id = w.pid
  where a.club_id = p_club and a.month = p_month
  order by a.created_at, a.id;
end $function$;

CREATE OR REPLACE FUNCTION public.void_pay_adjustment(p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare a pay_adjustments; v_target uuid;
begin
  select * into a from pay_adjustments where id = p_id for update;
  if not found then perform app.deny(); end if;
  perform app.require_page(a.club_id, 'payroll');
  v_target := coalesce(a.user_id, (select pp.user_id from player_private pp where pp.player_id = a.player_id));
  if v_target = auth.uid() and not app.has_role(a.club_id, 'owner') then perform app.fail('不能作廢自己的加薪或扣薪，請找老闆'); end if;
  if a.voided_at is not null then perform app.fail('這筆已經作廢了'); end if;
  update pay_adjustments set voided_at = now(), voided_by = auth.uid() where id = p_id;
end $function$;

CREATE OR REPLACE FUNCTION public.account_list(p_club uuid)
 RETURNS TABLE(user_id uuid, customer_id uuid, nick text, phone text, roles text[], active boolean, player_id uuid, player_name text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_owner boolean := app.has_role(p_club, 'owner'); v_cs boolean := app.has_role(p_club, 'cs'); v_acc boolean := app.has_role(p_club, 'accountant');
begin
  if auth.uid() is null or not (v_owner or v_cs or v_acc) then perform app.deny(); end if;
  return query
  select m.user_id, c.id, coalesce(c.nick, ''),
         case when v_owner or (v_cs and app.is_customer_only(m.user_id)) then coalesce(nullif(c.phone, ''), app.account_phone(m.user_id), '') end,
         m.roles, m.active, pp.player_id, p.name
  from memberships m
  left join customers c on c.club_id = m.club_id and c.user_id = m.user_id
  left join player_private pp on pp.club_id = m.club_id and pp.user_id = m.user_id
  left join players p on p.id = pp.player_id
  where m.club_id = p_club
    and (v_owner
      or (v_cs and app.is_customer_only(m.user_id))
      or (app.can(p_club, 'payroll') and m.roles && array['player','cs','accountant','owner']))
  order by m.created_at, m.user_id;
end $function$;

/* 薪資頁可以交給會計以外的人了：再加一條「老闆以外的人不能改自己的薪資」（預設情況下只有會計寫得到，原本就擋掉了） */
CREATE OR REPLACE FUNCTION app.guard_accountant_pay()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare r record; v_club uuid; v_user uuid; v_player uuid;
begin
  if tg_op = 'DELETE' then r := old; else r := new; end if;
  if auth.uid() is null then return r; end if;
  v_club := r.club_id;
  if tg_table_name in ('member_pay', 'pay_entries') then
    v_user := r.user_id;
  else
    v_user := r.user_id; v_player := r.player_id;
    if v_user is null and v_player is not null then
      select pp.user_id into v_user from player_private pp where pp.club_id = v_club and pp.player_id = v_player;
    end if;
  end if;
  if v_user is not null and not app.has_role(v_club, 'owner')
     and exists (select 1 from memberships m where m.club_id = v_club and m.user_id = v_user and 'accountant' = any(m.roles)) then
    perform app.fail('會計的薪水只有老闆可以調整');
  end if;
  if v_user = auth.uid() and app.can(v_club, 'payroll') and not app.has_role(v_club, 'owner') then
    perform app.fail('不能改自己的薪資，請找老闆');
  end if;
  return r;
end $function$;


/* ── 評分 ── */
CREATE OR REPLACE FUNCTION public.rating_summary(p_club uuid)
 RETURNS TABLE(player_id uuid, rating_count integer, skill numeric, voice numeric, emotion numeric, overall numeric, average numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select r.player_id, count(*)::int, round(avg(r.skill), 2), round(avg(r.voice), 2), round(avg(r.emotion), 2), round(avg(r.overall), 2),
         round(avg((r.skill + r.voice + r.emotion + r.overall) / 4.0), 2)
  from reviews r join players p on p.id = r.player_id and p.club_id = r.club_id
  where r.club_id = p_club and r.published
    and (app.feature_on(p_club, 'ratings') or app.can(p_club, 'ratings'))
    and (p.active or app.any_page(p_club) or p.id = app.my_player_id(p_club))
  group by r.player_id
$function$;

revoke execute on function app.update_order_finance_core(uuid, jsonb), app.payroll_rows(uuid, text, boolean) from public, anon, authenticated;

/* ── 政策（RLS）。沒列到的政策不變 ── */
/* 訂單與附屬資料：原本 is_staff（客服、會計、老闆） */
alter policy orders_read on public.orders using (app.reads_orders(club_id) or app.is_my_customer(customer_id) or app.is_order_player(id) or app.is_hall_order(id));
alter policy slots_read on public.order_slots using (app.reads_orders(club_id) or app.is_order_customer(order_id) or app.is_order_player(order_id) or app.is_hall_order(order_id));
alter policy slot_members_read on public.slot_members using (app.reads_orders(club_id) or app.is_order_customer(order_id) or app.is_order_player(order_id));
alter policy slot_member_contribs_read on public.slot_member_contribs using (app.reads_orders(club_id) or app.is_order_player(order_id));
alter policy bills_read on public.order_bills using (app.reads_orders(club_id) or app.is_order_customer(order_id));
alter policy events_read on public.order_events using (app.reads_orders(club_id) or app.is_order_player(order_id) or (not internal and app.is_order_customer(order_id)));
alter policy bounties_read on public.bounties using (app.reads_orders(club_id) or app.my_player_id(club_id) is not null);
/* 顧客：客服的「帳號管理」（固定、不在表裡）要能合併 LINE 來客，所以客服一律讀得到還沒綁帳號的來客 */
alter policy customers_read on public.customers using ((user_id = auth.uid() and app.is_member(club_id)) or app.reads_orders(club_id) or (user_id is null and app.has_role(club_id, 'cs')));

/* 金額：原本老闆＋會計 */
alter policy finance_read on public.order_finance using (app.can_any(club_id, 'ledger','pending','export'));
alter policy slot_finance_read on public.slot_finance using (app.can_any(club_id, 'ledger','pending','export') or app.is_my_slot(order_id, idx));
alter policy slot_member_finance_read on public.slot_member_finance using (app.can_any(club_id, 'ledger','pending','export') or app.is_my_member(order_id, idx, seq));
alter policy tips_read on public.tips using (app.can_any(club_id, 'ledger','pending','export') or app.is_order_customer(order_id));

/* 支出：「支出」可讀寫，「匯出」只能讀 */
alter policy expenses_all on public.expenses using (app.can(club_id, 'expenses')) with check (app.can(club_id, 'expenses'));
create policy expenses_read on public.expenses for select to authenticated using (app.can(club_id, 'export'));

/* 薪資 */
alter policy member_pay_read on public.member_pay using (app.can(club_id, 'payroll') or (user_id = auth.uid() and app.is_member(club_id)));
alter policy member_pay_write on public.member_pay using (app.can(club_id, 'payroll')) with check (app.can(club_id, 'payroll'));
alter policy pay_entries_read on public.pay_entries using (app.can(club_id, 'payroll') or (user_id = auth.uid() and app.is_member(club_id)));
alter policy pay_entries_write on public.pay_entries using (app.can(club_id, 'payroll')) with check (app.can(club_id, 'payroll'));
alter policy pay_adjustments_read on public.pay_adjustments using (app.can(club_id, 'payroll'));
alter policy payouts_read on public.payouts using (app.can(club_id, 'payroll') or player_id = app.my_player_id(club_id) or (user_id = auth.uid() and app.is_member(club_id)));

/* 儲值 */
alter policy wallets_read on public.wallets using (app.can(club_id, 'customers') or app.is_my_customer(customer_id));
alter policy wallet_txns_read on public.wallet_txns using (app.can(club_id, 'customers') or app.is_my_customer(customer_id));
alter policy wallet_topups_read on public.wallet_topups using (app.can_any(club_id, 'customers','pending') or app.is_my_customer(customer_id));

/* 逾時清單、逐份評分 */
alter policy slot_overdue_read on public.slot_overdue using (app.can_orders(club_id) or app.holds_position(order_id, idx));
alter policy reviews_read on public.reviews using (app.has_role(club_id, 'owner') or app.role_can(club_id, 'cs', 'ratings') or app.is_order_customer(order_id));

/* 員工共用（停用中的方案／打手／付款方式／儲值方案、打手年齡）：表裡有任何一頁就讀得到 */
alter policy plans_read on public.plans using (active or app.any_page(club_id));
alter policy players_read on public.players using (active or app.any_page(club_id) or app.my_player_id(club_id) = id);
alter policy pay_methods_read on public.payment_methods using (active or app.any_page(club_id));
alter policy wallet_plans_read on public.wallet_plans using (active or app.any_page(club_id));
alter policy player_ages_read on public.player_ages using (app.any_page(club_id) or app.my_player_id(club_id) = player_id);

/* Storage（80_storage.sql）已經套過的正式環境：付款截圖跟著「待確認收款」，訂單截圖跟著看得到訂單的人 */
do $$
begin
  if to_regprocedure('app.can_access_shot(text)') is not null then
    execute $f$
      create or replace function app.can_access_shot(p_name text) returns boolean language sql stable security definer set search_path = public, pg_temp as
      $b$ select (split_part(p_name,'/',2) = 'topups'
               and (app.can(app.try_uuid(split_part(p_name,'/',1)), 'pending')
                    or exists (select 1 from customers c where c.id = app.try_uuid(split_part(p_name,'/',3))
                               and c.club_id = app.try_uuid(split_part(p_name,'/',1)) and app.is_my_customer(c.id))))
      or exists (select 1 from orders o where o.id = app.try_uuid(split_part(p_name,'/',2)) and o.club_id = app.try_uuid(split_part(p_name,'/',1))
         and (app.reads_orders(o.club_id) or app.is_order_customer(o.id)
              or exists (select 1 from order_slots s where s.order_id = o.id and s.player_id = app.my_player_id(o.club_id))
              or exists (select 1 from slot_members m where m.order_id = o.id and m.player_id = app.my_player_id(o.club_id)))) $b$
    $f$;
  end if;
end $$;

commit;
