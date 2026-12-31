begin;
-- 19 手動加薪／扣薪。一筆一列，只能新增與作廢，不改不刪；寫入一律走 RPC。
-- 打手用 player_id，其他員工用 user_id（恰好填一個）；月份格式與 payroll 相同。
create table public.pay_adjustments (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs,
  player_id uuid,
  user_id uuid,
  month text not null check (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  amount int not null check (amount <> 0 and amount between -1000000 and 1000000),
  reason text not null check (char_length(reason) between 1 and 100),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_by uuid,
  check (num_nonnulls(player_id, user_id) = 1),
  foreign key (player_id, club_id) references public.players (id, club_id),
  foreign key (club_id, user_id) references public.memberships (club_id, user_id)
);
create index on public.pay_adjustments (club_id, month);
alter table public.pay_adjustments enable row level security;
revoke all on public.pay_adjustments from public, anon, authenticated;
-- 直接讀表只給老闆與會計（匯出備份用）；員工看自己的走 my_pay_adjustments
grant select on public.pay_adjustments to authenticated;
create policy pay_adjustments_read on public.pay_adjustments for select to authenticated using (app.has_role(club_id,'owner','accountant'));
create constraint trigger ver_pay_adjustments after insert or update or delete on public.pay_adjustments
  deferrable initially deferred for each row execute function app.bump_version();

create function public.add_pay_adjustment(p_club uuid, p_player uuid, p_user uuid, p_month text, p_amount int, p_reason text)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_player uuid := p_player; v_user uuid := p_user; v_target uuid; v_id uuid;
  v_reason text := regexp_replace(coalesce(p_reason, ''), '^\s+|\s+$', '', 'g');
begin
  perform app.require_role(p_club, 'accountant', 'owner');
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
end $$;

create function public.void_pay_adjustment(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare a pay_adjustments; v_target uuid;
begin
  select * into a from pay_adjustments where id = p_id for update;
  if not found then perform app.deny(); end if;
  perform app.require_role(a.club_id, 'accountant', 'owner');
  v_target := coalesce(a.user_id, (select pp.user_id from player_private pp where pp.player_id = a.player_id));
  if v_target = auth.uid() and not app.has_role(a.club_id, 'owner') then perform app.fail('不能作廢自己的加薪或扣薪，請找老闆'); end if;
  if a.voided_at is not null then perform app.fail('這筆已經作廢了'); end if;
  update pay_adjustments set voided_at = now(), voided_by = auth.uid() where id = p_id;
end $$;

-- 老闆／會計：某月全部紀錄（含作廢）。player_id／user_id 換算成現在薪資表上那一列的身分
create function public.pay_adjustments_list(p_club uuid, p_month text) returns table (
  id uuid, player_id uuid, user_id uuid, name text, month text, amount int, reason text,
  created_at timestamptz, created_by uuid, created_by_name text, voided_at timestamptz, voided_by uuid, voided_by_name text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform app.require_role(p_club, 'accountant', 'owner');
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
end $$;

-- 員工看自己的（不含作廢）。p_month 給 null = 最近 50 筆
create function public.my_pay_adjustments(p_club uuid, p_month text default null) returns table (
  id uuid, month text, amount int, reason text, created_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not app.has_role(p_club, 'player', 'cs', 'accountant', 'owner') then perform app.deny(); end if;
  return query
  select a.id, a.month, a.amount, a.reason, a.created_at from pay_adjustments a
  where a.club_id = p_club and a.voided_at is null and (p_month is null or a.month = p_month)
    and (a.user_id = auth.uid() or a.player_id in (select pp.player_id from player_private pp where pp.club_id = p_club and pp.user_id = auth.uid()))
  order by a.created_at desc, a.id
  limit 50;
end $$;

/* 薪資表加一欄 adjust（手動加扣，作廢的不算），total = share + fixed_pay + adjust。
   回傳欄位改了不能用 create or replace，所以刪掉重建。mark_paid 與 revenue_summary 是 plpgsql，不用重建就會用到新版。 */
drop function public.payroll(uuid, text);
create function public.payroll(p_club uuid, p_month text) returns table (
  user_id uuid, player_id uuid, name text, order_count int, received int, cut int, tip int, share int,
  pay_type text, unit_amount int, units numeric, fixed_pay int, adjust int, total int, paid int, remain int)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_all boolean := app.has_role(p_club, 'accountant', 'owner'); me uuid := app.my_player_id(p_club);
begin
  if auth.uid() is null or not app.has_role(p_club, 'player', 'cs', 'accountant', 'owner') then perform app.deny(); end if;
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
end $$;

-- 扣固定薪資後的淨利也要算進手動加扣（扣薪 = 俱樂部少付）
create or replace function public.revenue_summary(p_club uuid, p_month text) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r jsonb; v_exp int; v_from date; v_to date; v_fixed int; v_adjust int;
begin
  perform app.require_role(p_club, 'accountant', 'owner');
  v_from := (p_month || '-01')::date; v_to := (v_from + interval '1 month - 1 day')::date;
  select coalesce(sum(amount),0) into v_exp from expenses where club_id = p_club and spent_on between v_from and v_to;
  select jsonb_build_object(
    'revenue', coalesce(sum(l.received),0), 'cut', coalesce(sum(l.cut),0), 'share', coalesce(sum(l.share),0), 'tip', coalesce(sum(l.tip),0),
    'due', coalesce(sum(l.due),0), 'bonus', coalesce(sum(f.bonus),0), 'expenses', v_exp,
    'net', coalesce(sum(l.cut),0) - v_exp - coalesce(sum(f.bonus),0), 'orders', count(l.order_id),
    'unpaid', coalesce(sum(case when l.status = '已取消' or l.pay_status = '已退款' then 0 else greatest(0, l.due - l.received) end),0))
  into r from public.ledger(p_club, v_from, v_to) l join order_finance f on f.order_id = l.order_id;
  select coalesce(sum(fixed_pay),0), coalesce(sum(adjust),0) into v_fixed, v_adjust from public.payroll(p_club, p_month);
  return r || jsonb_build_object('fixed_pay', v_fixed, 'adjust', v_adjust, 'net_after_pay', (r->>'net')::int - v_fixed - v_adjust);
end $$;

revoke execute on function public.add_pay_adjustment(uuid, uuid, uuid, text, int, text), public.void_pay_adjustment(uuid),
  public.pay_adjustments_list(uuid, text), public.my_pay_adjustments(uuid, text), public.payroll(uuid, text) from public, anon, authenticated;
grant execute on function public.add_pay_adjustment(uuid, uuid, uuid, text, int, text), public.void_pay_adjustment(uuid),
  public.pay_adjustments_list(uuid, text), public.my_pay_adjustments(uuid, text), public.payroll(uuid, text) to authenticated;

-- 20 員工修改顧客資料、暱稱不得等於密碼、老闆刪除沒收過錢的已取消訂單。
-- 隱私規則：任何紀錄都不存暱稱文字（舊暱稱可能是誤填的密碼）。

/* ── 暱稱＝密碼？只給伺服器內部用。比對失敗（任何錯誤）一律當作「不是」，不擋人。
      crypt 和 reset_password 一樣靠 search_path 找（Supabase 在 extensions schema） ── */
create function app.nick_is_password(p_user uuid, p_text text) returns boolean
language plpgsql stable security definer set search_path = public, extensions, pg_temp as $$
declare h text;
begin
  if p_user is null or coalesce(p_text, '') = '' then return false; end if;
  select encrypted_password into h from auth.users where id = p_user;
  if coalesce(h, '') = '' then return false; end if;
  h := regexp_replace(h, '^\$2[by]\$', '$2a$');   -- pgcrypto 只認 2a／2x；2b、2y 算法相同
  return crypt(p_text, h) = h;
exception when others then
  return false;
end $$;
revoke execute on function app.nick_is_password(uuid, text) from public, anon, authenticated;

/* 與 09 相同，多了「三個欄位都不能和自己的密碼一樣」（原樣與去頭尾空白都比） */
create or replace function public.join_club(p_slug text, p_nick text default null, p_game_id text default null, p_line_id text default null)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_club uuid; v_phone text;
begin
  if auth.uid() is null then perform app.deny(); end if;
  select id into v_club from clubs where slug = p_slug;
  if v_club is null then perform app.fail('找不到俱樂部'); end if;
  if exists (select 1 from memberships where club_id = v_club and user_id = auth.uid() and not active) then
    raise exception '帳號已停用，請聯絡客服' using errcode = '42501'; end if;
  if exists (select 1 from unnest(array[p_nick, p_game_id, p_line_id]) v
             where app.nick_is_password(auth.uid(), v) or app.nick_is_password(auth.uid(), btrim(v))) then
    perform app.fail('暱稱、遊戲 ID、LINE ID 不能和密碼一樣'); end if;
  insert into memberships (club_id, user_id) values (v_club, auth.uid()) on conflict (club_id, user_id) do nothing;
  v_phone := coalesce(app.account_phone(auth.uid()), '');
  -- 電話沒有驗證，所以不自動接手同號碼的來客資料（客服用 link_walkin）
  insert into customers (club_id, user_id, phone) values (v_club, auth.uid(), v_phone) on conflict (club_id, user_id) do nothing;
  update customers set phone = v_phone,
    nick = left(coalesce(nullif(btrim(p_nick),''), nick), 30),
    game_id = left(coalesce(nullif(btrim(p_game_id),''), game_id), 40),
    line_id = left(coalesce(btrim(p_line_id), line_id), 40)
  where club_id = v_club and user_id = auth.uid();
  return v_club;
end $$;

/* ── 老闆、客服修改顧客的暱稱／遊戲 ID／LINE ID（null＝不改） ──
   訂單本身沒有暱稱或遊戲 ID 的副本（畫面即時讀 customers）；抄過暱稱的欄位：
   reviews.nickname、order_events.actor、wallet_txns.actor，以及由暱稱建立的打手名稱。 */
create function public.update_customer(p_customer uuid, p_nick text default null, p_game_id text default null, p_line_id text default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c customers; v_nick text; v_game text; v_line text; v_fields text[] := '{}';
  v_reserved constant text[] := array['系統','老闆','客服','會計','顧客'];
  v_texts constant text[] := array['建立訂單','回報付款','回報有問題，交給客服','回報小費付款','以儲值餘額付款','確認完成，訂單結單','訂單狀態改為「已取消」'];
  v_nicks text[]; v_others text[]; v_player uuid; v_pname text;
begin
  if auth.uid() is null then perform app.deny(); end if;
  select * into c from customers where id = p_customer for update;
  if not found or not app.has_role(c.club_id, 'owner', 'cs') then perform app.deny(); end if;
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
      update players set name = v_nick where id = v_player;
      update order_events set actor = v_nick where club_id = c.club_id and actor = c.nick and c.nick <> all(v_reserved);
      update bounties set posted_by = v_nick where club_id = c.club_id and posted_by = c.nick and c.nick <> all(v_reserved);
    end if;
  end if;

  /* 讓開著的畫面重新抓顧客資料 */
  update orders set updated_at = now() where club_id = c.club_id and customer_id = c.id;
  if cardinality(v_fields) > 0 then
    -- target：有帳號記帳號，LINE 來客記顧客資料 id；內容只寫改了哪些欄位
    perform app.audit(c.club_id, coalesce(c.user_id, c.id), 'update_customer', array_to_string(v_fields, '、'));
  end if;
end $$;

/* ── 刪除訂單：只有老闆、只有「已取消」且從來沒有金流的單 ── */
create table public.order_deletions (
  id bigint generated always as identity primary key,
  club_id uuid not null references public.clubs on delete cascade,
  order_no text not null,
  order_created_at timestamptz not null,
  amount int not null,
  customer_id uuid,                     -- 不設外鍵：來客資料之後可能被合併刪除
  deleted_by uuid not null,
  deleted_at timestamptz not null default now(),
  reason text not null default '' check (char_length(reason) <= 100)
);
create index on public.order_deletions (club_id, deleted_at);
alter table public.order_deletions enable row level security;
revoke all on public.order_deletions from public, anon, authenticated;
grant select on public.order_deletions to authenticated;
create policy order_deletions_read on public.order_deletions for select to authenticated using (app.has_role(club_id,'owner','accountant'));
create constraint trigger ver_order_deletions after insert or update or delete on public.order_deletions
  deferrable initially deferred for each row execute function app.bump_version();

create function public.delete_order(p_order uuid, p_reason text default '')
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); b order_bills; v_reason text := regexp_replace(coalesce(p_reason, ''), '^\s+|\s+$', '', 'g');
begin
  perform app.require_role(o.club_id, 'owner');
  if char_length(v_reason) > 100 then perform app.fail('原因最多 100 個字'); end if;
  select * into b from order_bills where order_id = p_order;
  if o.status <> '已取消'
     or b.pay_status <> '未付款' or b.pay_report <> '' or cardinality(b.pay_images) > 0 or b.wallet
     or exists (select 1 from order_finance where order_id = p_order and received <> 0)
     -- 付款狀態可以被改回「未付款」，時間軸上的紀錄不會消失
     or exists (select 1 from order_events where order_id = p_order and text in ('回報付款','確認收款','標記已退款','以儲值餘額付款','回報小費付款','確認小費入帳'))
     or exists (select 1 from wallet_txns where order_id = p_order)
     or exists (select 1 from tips where order_id = p_order)
     or exists (select 1 from slot_finance where order_id = p_order and (got <> 0 or player_share <> 0 or tip_share <> 0 or extra <> 0))
     -- 結過單、而且單上打手之後領過薪水：發薪金額可能含這張單
     or (exists (select 1 from order_events where order_id = p_order and text in ('確認完成，訂單結單','訂單狀態改為「已結單」','裁定：完成'))
         and exists (select 1 from order_slots s join payouts p on p.player_id = s.player_id where s.order_id = p_order and p.paid_at >= o.created_at)) then
    perform app.fail('只有未付款且已取消的訂單可以刪除');
  end if;
  insert into order_deletions (club_id, order_no, order_created_at, amount, customer_id, deleted_by, reason)
    values (o.club_id, o.order_no, o.created_at, b.due, o.customer_id, auth.uid(), v_reason);
  delete from orders where id = p_order;   -- 子表靠 on delete cascade
end $$;

revoke execute on function public.update_customer(uuid, text, text, text), public.delete_order(uuid, text) from public, anon, authenticated;
grant execute on function public.update_customer(uuid, text, text, text), public.delete_order(uuid, text) to authenticated;

-- 21 會計的薪水只有老闆能動：固定薪資設定、每月時數／單數、手動加扣、標記已發放。
-- 對象帳號有「會計」身分時，操作者必須是老闆。沒有登入者（排程、後端維護）不檢查。
create function app.guard_accountant_pay() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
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
  return r;
end $$;
revoke execute on function app.guard_accountant_pay() from public, anon, authenticated;

create trigger guard_accountant_pay before insert or update or delete on public.member_pay
  for each row execute function app.guard_accountant_pay();
create trigger guard_accountant_pay before insert or update or delete on public.pay_entries
  for each row execute function app.guard_accountant_pay();
create trigger guard_accountant_pay before insert or update on public.pay_adjustments
  for each row execute function app.guard_accountant_pay();
create trigger guard_accountant_pay before insert or update or delete on public.payouts
  for each row execute function app.guard_accountant_pay();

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

-- 23 「待顧客確認」自動結單的時數改成每家俱樂部自己設定（預設 24，可 1～168 小時）。
-- 只有老闆能改（club_settings 的更新 policy 本來就限老闆）。排程沿用 90_cron.sql，不用改。
alter table public.club_settings add column auto_complete_hours int not null default 24
  check (auto_complete_hours between 1 and 168);
grant update (auto_complete_hours) on public.club_settings to authenticated;

create or replace function public.auto_complete_due() returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare r record; n int := 0;
begin
  for r in select o.id from orders o join club_settings cs on cs.club_id = o.club_id
           where o.status = '待顧客確認' and o.report_at <= now() - make_interval(hours => cs.auto_complete_hours)
           for update of o skip locked loop
    perform app.complete(r.id, '系統（逾時自動完成）');
    perform app.recalc(r.id);
    n := n + 1;
  end loop;
  return n;
end $$;

-- 24 中途換打手（接力）：一個位置可以有 2～4 位打手，結單時位置金額依「打了多少」的比例分。
--
-- 資料怎麼放：
--   order_slots.player_id 永遠是「目前拿著這個位置的人」（最後接手者）：開始／回報／評分照舊只看他。
--   只有接力過的位置才有 slot_members（seq 0 = 原本的打手，之後依序是接手的人）。沒接力的單完全不變。
--   slot_members       誰打過（顧客看得到名字）
--   slot_member_contribs  打了多少（員工與單上打手看得到，顧客看不到）
--   slot_member_finance   每人的分攤金額、抽成、分潤（會計、老闆、本人）
--   slot_finance 在接力位置上存的是各人加總，帳務表與營收不用改算法。

create table public.slot_members (
  order_id uuid not null,
  idx int not null,
  seq int not null check (seq >= 0),
  club_id uuid not null,
  player_id uuid not null,
  source text not null default '',     -- 原打手：原本的來源（顧客指定…）；接手的人：'接手'
  added_at timestamptz not null default now(),
  primary key (order_id, idx, seq),
  unique (order_id, player_id),
  foreign key (order_id, idx) references public.order_slots (order_id, idx) on delete cascade,
  foreign key (player_id, club_id) references public.players (id, club_id)
);
create index on public.slot_members (player_id);
create table public.slot_member_contribs (
  order_id uuid not null,
  idx int not null,
  seq int not null,
  club_id uuid not null,
  contribution numeric(12,2) check (contribution >= 0),   -- null = 還沒填
  note text not null default '',                          -- 客服加入接手時的備註
  primary key (order_id, idx, seq),
  foreign key (order_id, idx, seq) references public.slot_members (order_id, idx, seq) on delete cascade
);
create table public.slot_member_finance (
  order_id uuid not null,
  idx int not null,
  seq int not null,
  club_id uuid not null,
  commission_pct numeric(5,2) not null,   -- 加入時凍結的各人抽成
  got int not null default 0,
  club_cut int not null default 0,
  player_share int not null default 0,
  bonus int not null default 0,
  extra int not null default 0,
  tip_share int not null default 0,
  fee_exempt int not null default 0,
  fee_commissioned boolean not null default true,   -- 同位置的指定費抽成旗標（打手端預估用）
  primary key (order_id, idx, seq),
  foreign key (order_id, idx, seq) references public.slot_members (order_id, idx, seq) on delete cascade
);
create table public.contribution_log (    -- 「打了多少」每次變動：誰、何時、哪個位置、誰的值、舊→新
  id bigint generated always as identity primary key,
  order_id uuid not null,
  club_id uuid not null,
  idx int not null,
  player_id uuid not null,
  old_value numeric(12,2),
  new_value numeric(12,2),
  actor_id uuid,
  actor text not null,
  at timestamptz not null default now(),
  foreign key (order_id, club_id) references public.orders (id, club_id) on delete cascade
);
create index on public.contribution_log (order_id);
alter table public.tips add column player_ids uuid[];   -- 與 parts 一一對應的打手（null = 舊資料，parts 依位置）

/* ── 權限 ── */
create function app.is_my_member(p_order uuid, p_idx int, p_seq int) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select exists (select 1 from slot_members m where m.order_id = p_order and m.idx = p_idx and m.seq = p_seq and m.player_id = app.my_player_id(m.club_id)) $$;

do $$
declare t text;
begin
  foreach t in array array['slot_members','slot_member_contribs','slot_member_finance','contribution_log'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('create constraint trigger %I after insert or update or delete on public.%I deferrable initially deferred for each row execute function app.bump_version()', 'ver_' || t, t);
  end loop;
end $$;
create policy slot_members_read on public.slot_members for select to authenticated using (
  app.is_staff(club_id) or app.is_order_customer(order_id) or app.is_order_player(order_id));
create policy slot_member_contribs_read on public.slot_member_contribs for select to authenticated using (
  app.is_staff(club_id) or app.is_order_player(order_id));
create policy slot_member_finance_read on public.slot_member_finance for select to authenticated using (
  app.has_role(club_id,'owner','accountant') or app.is_my_member(order_id, idx, seq));
create policy contribution_log_read on public.contribution_log for select to authenticated using (app.has_role(club_id,'owner'));

/* 單上的打手包含接力過的人 */
create or replace function app.is_order_player(p_order uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select exists (select 1 from order_slots s where s.order_id = p_order and app.my_player_id(s.club_id) in (s.player_id, s.invite_player_id))
     or exists (select 1 from slot_members m where m.order_id = p_order and m.player_id = app.my_player_id(m.club_id)) $$;
/* 接力位置的 slot_finance 是各人加總，打手只看自己的 slot_member_finance */
create or replace function app.is_my_slot(p_order uuid, p_idx int) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select exists (select 1 from order_slots s where s.order_id = p_order and s.idx = p_idx and s.player_id = app.my_player_id(s.club_id))
     and not exists (select 1 from slot_members m where m.order_id = p_order and m.idx = p_idx) $$;
create or replace function app.holds_slot(p_order uuid) returns boolean language sql volatile security definer set search_path = public, pg_temp as
$$ select exists (select 1 from order_slots s join player_private pp on pp.player_id = s.player_id where s.order_id = p_order and pp.user_id = auth.uid())
     or exists (select 1 from slot_members m join player_private pp on pp.player_id = m.player_id where m.order_id = p_order and pp.user_id = auth.uid()) $$;

/* Storage（80_storage.sql）已經套過的正式環境：讓接力過的打手也看得到這張單的截圖 */
do $$
begin
  if to_regprocedure('app.can_access_shot(text)') is not null then
    execute $f$
      create or replace function app.can_access_shot(p_name text) returns boolean language sql stable security definer set search_path = public, pg_temp as
      $b$ select (split_part(p_name,'/',2) = 'topups'
               and (app.has_role(app.try_uuid(split_part(p_name,'/',1)), 'accountant', 'owner')
                    or exists (select 1 from customers c where c.id = app.try_uuid(split_part(p_name,'/',3))
                               and c.club_id = app.try_uuid(split_part(p_name,'/',1)) and app.is_my_customer(c.id))))
      or exists (select 1 from orders o where o.id = app.try_uuid(split_part(p_name,'/',2)) and o.club_id = app.try_uuid(split_part(p_name,'/',1))
         and (app.is_staff(o.club_id) or app.is_order_customer(o.id)
              or exists (select 1 from order_slots s where s.order_id = o.id and s.player_id = app.my_player_id(o.club_id))
              or exists (select 1 from slot_members m where m.order_id = o.id and m.player_id = app.my_player_id(o.club_id)))) $b$
    $f$;
  end if;
end $$;

/* ── 內部 ── */
-- 每個位置的所有參與者（沒接力的位置就是目前那一位，空位 player_id = null）
create function app.participants(p_order uuid) returns table (idx int, seq int, player_id uuid)
language sql stable security definer set search_path = public, pg_temp as $$
  select s.idx, coalesce(m.seq, 0), coalesce(m.player_id, s.player_id)
  from order_slots s left join slot_members m on m.order_id = s.order_id and m.idx = s.idx
  where s.order_id = p_order
  order by 1, 2
$$;
-- 依比例分成整數，除不盡的尾差全給第一位；全部沒填或合計 0 → 平分。未填的以 0 計
create function app.weighted_split(total int, weights numeric[]) returns int[] language sql immutable as $$
  with w as (select i, coalesce(v, 0) v from unnest(weights) with ordinality u(v, i)),
       x as (select i, case when (select sum(v) from w) > 0 then v else 1 end v from w),
       q as (select i, div(total::numeric * v, (select sum(v) from x))::int q from x)
  select array(select q + case when i = 1 then total - (select sum(q)::int from q) else 0 end from q order by i)
$$;

create or replace function app.notify_players(p_order uuid, p_text text, p_except uuid default null) returns void language sql security definer set search_path = public, pg_temp as
$$ select app.notify_player(p_order, x.player_id, p_text) from app.participants(p_order) x
   where x.player_id is not null and x.player_id is distinct from p_except $$;

/* 與 17 相同，加上接力位置的分攤。指定費整筆留給原本（被指定）的打手，不參與比例 */
create or replace function app.recalc(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders; fin order_finance; r record; m record; base int; n int; i int := 0; used int := 0; g int; ex int; c int; dead boolean;
  w numeric[]; parts int[]; bparts int[]; xparts int[]; k int; fee int; mex int; mc int; ms int; sc int; ss int;
begin
  select * into o from orders where id = p_order;
  select * into fin from order_finance where order_id = p_order;
  dead := o.status = '已取消';
  select coalesce(sum(amount),0), count(*) into base, n from order_slots where order_id = p_order;
  for r in select s.idx, s.amount, s.player_id, s.bonus, s.designate_fee, f.commission_pct, f.fee_commissioned, f.extra, f.tip_share
           from order_slots s join slot_finance f using (order_id, idx) where s.order_id = p_order order by s.idx loop
    i := i + 1;
    g := case when i = n then fin.received - used
              else app.jsround(fin.received::float8 * (case when base <> 0 then r.amount::float8 / base::float8 else 1::float8 / n end)) end;
    used := used + g;
    select array_agg(x.contribution order by x.seq) into w from slot_member_contribs x where x.order_id = p_order and x.idx = r.idx;
    if w is null then
      /* 不抽指定費時：指定費整筆給打手，其餘照抽。實收不足時按比例 */
      ex := case when dead or r.fee_commissioned or r.player_id is null or r.designate_fee = 0 or r.amount = 0 then 0
                 else app.jsround(r.designate_fee::float8 * least(1::float8, g::float8 / r.amount::float8)) end;
      c := case when dead then 0 else app.jsround((g - ex)::float8 * r.commission_pct::float8 / 100) end;
      update slot_finance f set got = g, fee_exempt = ex,
        club_cut = c,
        player_share = case when dead or r.player_id is null then 0
                       else g - c + r.bonus + r.extra + r.tip_share end
      where f.order_id = p_order and f.idx = r.idx;
    else
      fee := case when r.designate_fee = 0 or r.amount = 0 then 0
                  else least(g, app.jsround(r.designate_fee::float8 * least(1::float8, g::float8 / r.amount::float8))) end;
      parts := app.weighted_split(g - fee, w);
      parts[1] := parts[1] + fee;
      bparts := app.weighted_split(r.bonus, w);
      xparts := app.weighted_split(r.extra, w);
      k := 0; sc := 0; ss := 0; ex := 0;
      for m in select x.seq, x.commission_pct, x.tip_share from slot_member_finance x where x.order_id = p_order and x.idx = r.idx order by x.seq loop
        k := k + 1;
        mex := case when dead or r.fee_commissioned or k > 1 then 0 else fee end;
        mc := case when dead then 0 else app.jsround((parts[k] - mex)::float8 * m.commission_pct::float8 / 100) end;
        ms := case when dead then 0 else parts[k] - mc + bparts[k] + xparts[k] + m.tip_share end;
        update slot_member_finance x set got = parts[k], fee_exempt = mex, club_cut = mc, player_share = ms, bonus = bparts[k], extra = xparts[k]
          where x.order_id = p_order and x.idx = r.idx and x.seq = m.seq;
        sc := sc + mc; ss := ss + ms; ex := ex + mex;
      end loop;
      update slot_finance f set got = g, fee_exempt = ex, club_cut = sc, player_share = ss where f.order_id = p_order and f.idx = r.idx;
    end if;
  end loop;
  update order_finance set
    cut = x.cut, share = x.share,
    bonus = case when dead then 0 else x.bonus end,
    cust_tip = case when dead then 0 else x.tips end,
    tip = case when dead then 0 else x.bonus + x.extra + x.tips end
  from (select sum(f.club_cut) cut, sum(f.player_share) share, coalesce(sum(s.bonus) filter (where s.player_id is not null), 0) bonus,
               sum(f.extra) extra, sum(f.tip_share) tips
        from order_slots s join slot_finance f using (order_id, idx) where s.order_id = p_order) x
  where order_finance.order_id = p_order;
  update orders set updated_at = now() where id = p_order;   -- 讓即時訂閱收得到
end $$;

/* 結單時（任何路徑）有人沒填比例 → 通知客服與老闆 */
create function app.relay_on_close() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare r record;
begin
  for r in select c.idx, coalesce(sum(c.contribution), 0) total, bool_or(c.contribution is null) missing
           from slot_member_contribs c where c.order_id = new.id group by c.idx order by c.idx loop
    if r.total = 0 then
      perform app.notify_roles(new.id, '{cs,owner}', '訂單 ' || new.order_no || ' 接力單尚未填比例，將平分（位置 ' || (r.idx + 1) || '）');
    elsif r.missing then
      perform app.notify_roles(new.id, '{cs,owner}', '訂單 ' || new.order_no || ' 接力單有人還沒填比例，未填的以 0 計算（位置 ' || (r.idx + 1) || '）');
    end if;
  end loop;
  return null;
end $$;
create trigger relay_close after update of status on public.orders for each row
  when (new.status = '已結單' and old.status is distinct from '已結單') execute function app.relay_on_close();

/* ── 加入／移除接手打手（客服、老闆） ── */
create function public.add_relay(p_order uuid, p_slot int, p_player uuid, p_note text default '')
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); s order_slots; f slot_finance; v_actor text; v_pct numeric; v_seq int; v_old uuid;
begin
  perform app.require_role(o.club_id, 'cs', 'owner');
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

-- 加錯人時移除最後一位接手者，位置還給前一位
create function public.remove_relay(p_order uuid, p_slot int) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); v_actor text; last slot_members; prev slot_members; v_old numeric;
begin
  perform app.require_role(o.club_id, 'cs', 'owner');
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
end $$;

/* 填「打了多少」。打手只能填自己的（結單前）；客服結單前可填任何人的；老闆隨時可改。
   回傳 {"paid": [名稱…]}：分潤有變、而且那個月已經標記發薪的打手（發薪紀錄不會被改） */
create function public.set_contribution(p_order uuid, p_slot int, p_player uuid, p_value numeric)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id); v_player uuid; m slot_members; v_old numeric;
  v_owner boolean := app.has_role(o.club_id, 'owner'); v_before jsonb; v_paid jsonb := '[]';
begin
  v_player := coalesce(p_player, me);
  if not v_owner then
    if me is not null and v_player = me then null;          -- 自己的
    elsif app.has_role(o.club_id, 'cs') then perform app.guard_own_order(p_order, o.club_id);
    else perform app.deny(); end if;
  end if;
  select * into m from slot_members where order_id = p_order and idx = p_slot and player_id = v_player;
  if not found then
    if v_owner or app.has_role(o.club_id, 'cs') then perform app.fail('這位打手不在這個接力位置上'); else perform app.deny(); end if;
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
end $$;

/* ── 原有函式配合接力 ── */
create or replace function public.start_order(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id);
begin
  if me is null or not exists (select 1 from app.participants(p_order) x where x.player_id = me) then perform app.deny(); end if;
  if o.status <> '已排定' then perform app.fail('這張單目前不能開始'); end if;
  update orders set status = '進行中' where id = p_order;
  perform app.log(p_order, app.pname(me), '開始服務');
end $$;

/* 與 05 相同，加上接力位置不能直接換人 */
create or replace function public.assign_slot(p_order uuid, p_slot int, p_player uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); s order_slots; v_actor text; v_before text; old uuid;
begin
  perform app.require_role(o.club_id, 'cs', 'accountant', 'owner');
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
end $$;

/* 與 06 相同，加上接力中的位置不能退單 */
create or replace function public.withdraw_slot(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id); s order_slots; v_name text;
begin
  if me is null then perform app.deny(); end if;
  select * into s from order_slots where order_id = p_order and player_id = me;
  if not found or o.status not in ('待確認','已排定') then perform app.fail('開始後不能退單'); end if;
  if exists (select 1 from slot_members where order_id = p_order and idx = s.idx) then perform app.fail('接力中的單不能退單，請聯絡客服'); end if;
  v_name := app.pname(me);
  perform app.drop_fee(p_order, s.idx, v_name);
  perform app.empty_slot(p_order, s.idx);
  update order_slots set invite_player_id = null, invite_from_player_id = null, invite_at = null where order_id = p_order and invite_from_player_id = me;
  update orders set status = '待確認' where id = p_order;
  insert into bounties (order_id, club_id, amount, note, posted_by) values (p_order, o.club_id, s.bonus, '有人退單，徵人補位', v_name)
    on conflict (order_id) do update set solo = false;
  perform app.log(p_order, v_name, '退單，退回搶單大廳');
  perform app.notify_roles(p_order, '{cs,owner}', v_name || ' 退出訂單 ' || o.order_no || '，已回到搶單大廳');
  perform app.recalc(p_order);
end $$;

/* 小費：p_parts 依「位置、接手順序」列出每一位參與者（沒接力時就是依位置，和以前一樣） */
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
  if btrim(coalesce(p_report,'')) = '' then perform app.fail('請填小費的付款末五碼或說明'); end if;
  if not exists (select 1 from payment_methods where id = p_method and club_id = o.club_id and active) then perform app.fail('付款方式不存在'); end if;
  insert into tips (order_id, club_id, amount, parts, player_ids, method_id, report) values (p_order, o.club_id, v_total, p_parts, v_ids, p_method, left(btrim(p_report),60)) returning id into v_id;
  perform app.log(p_order, app.cust_actor(o.club_id), '回報小費付款');
  perform app.notify_roles(p_order, '{accountant,owner}', '訂單 ' || o.order_no || ' 有一筆小費待確認');
  update orders set updated_at = now() where id = p_order;
  return v_id;
end $$;

create or replace function public.confirm_tip(p_tip uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare t tips; o orders; r record; v_idx int;
begin
  select * into t from tips where id = p_tip;
  if not found then perform app.deny(); end if;
  o := app.lock_order(t.order_id);
  perform app.require_role(o.club_id, 'accountant', 'owner');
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
end $$;

/* 薪資與明細：接力位置每人一列、用各自的分攤（單數每位參與者都算 1 單） */
create or replace function app.order_rows(p_club uuid, p_month text, p_player uuid) returns table (
  order_id uuid, order_no text, closed_at timestamptz, plan_name text, received int, cut int, tip int, share int)
language sql stable security definer set search_path = public, pg_temp as $$
  select o.id, o.order_no, o.closed_at, o.plan_name, x.got, x.club_cut, x.tip, x.player_share
  from orders o join clubs c on c.id = o.club_id
  join (
    select s.order_id, f.got, f.club_cut, s.bonus + f.extra + f.tip_share as tip, f.player_share
      from order_slots s join slot_finance f on f.order_id = s.order_id and f.idx = s.idx
      where s.player_id = p_player and not exists (select 1 from slot_members m where m.order_id = s.order_id and m.idx = s.idx)
    union all
    select m.order_id, f.got, f.club_cut, f.bonus + f.extra + f.tip_share, f.player_share
      from slot_members m join slot_member_finance f on f.order_id = m.order_id and f.idx = m.idx and f.seq = m.seq
      where m.player_id = p_player
  ) x on x.order_id = o.id
  where o.club_id = p_club and o.status = '已結單' and to_char(o.closed_at at time zone c.timezone, 'YYYY-MM') = p_month
  order by o.closed_at
$$;

/* 帳務表：打手欄列出接力的每一位（用 → 串起來），抽成欄列出各人的 % */
create or replace function public.ledger(p_club uuid, p_from date, p_to date) returns table (
  order_id uuid, order_no text, date date, customer text, plan_name text, sub_name text, team_size int, players text,
  due int, received int, pay_method text, pay_status text, rate text, cut int, share int, tip int, note text, status text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform app.require_role(p_club, 'accountant', 'owner');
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
end $$;

/* 與 20 相同，發薪檢查也算接力過的打手 */
create or replace function public.delete_order(p_order uuid, p_reason text default '')
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); b order_bills; v_reason text := regexp_replace(coalesce(p_reason, ''), '^\s+|\s+$', '', 'g');
begin
  perform app.require_role(o.club_id, 'owner');
  if char_length(v_reason) > 100 then perform app.fail('原因最多 100 個字'); end if;
  select * into b from order_bills where order_id = p_order;
  if o.status <> '已取消'
     or b.pay_status <> '未付款' or b.pay_report <> '' or cardinality(b.pay_images) > 0 or b.wallet
     or exists (select 1 from order_finance where order_id = p_order and received <> 0)
     -- 付款狀態可以被改回「未付款」，時間軸上的紀錄不會消失
     or exists (select 1 from order_events where order_id = p_order and text in ('回報付款','確認收款','標記已退款','以儲值餘額付款','回報小費付款','確認小費入帳'))
     or exists (select 1 from wallet_txns where order_id = p_order)
     or exists (select 1 from tips where order_id = p_order)
     or exists (select 1 from slot_finance where order_id = p_order and (got <> 0 or player_share <> 0 or tip_share <> 0 or extra <> 0))
     -- 結過單、而且單上打手之後領過薪水：發薪金額可能含這張單
     or (exists (select 1 from order_events where order_id = p_order and text in ('確認完成，訂單結單','訂單狀態改為「已結單」','裁定：完成'))
         and exists (select 1 from app.participants(p_order) s join payouts p on p.player_id = s.player_id where p.paid_at >= o.created_at)) then
    perform app.fail('只有未付款且已取消的訂單可以刪除');
  end if;
  insert into order_deletions (club_id, order_no, order_created_at, amount, customer_id, deleted_by, reason)
    values (o.club_id, o.order_no, o.created_at, b.due, o.customer_id, auth.uid(), v_reason);
  delete from orders where id = p_order;   -- 子表靠 on delete cascade
end $$;

revoke execute on function app.is_my_member(uuid, int, int), app.participants(uuid), app.weighted_split(int, numeric[]), app.relay_on_close()
  from public, anon, authenticated;
grant execute on function app.is_my_member(uuid, int, int) to anon, authenticated;
revoke execute on function public.add_relay(uuid, int, uuid, text), public.remove_relay(uuid, int), public.set_contribution(uuid, int, uuid, numeric)
  from public, anon, authenticated;
grant execute on function public.add_relay(uuid, int, uuid, text), public.remove_relay(uuid, int), public.set_contribution(uuid, int, uuid, numeric) to authenticated;

-- 25 逾時沒回報結單：超過預計結束時間（orders.ends_at）＋寬限分鐘仍沒回報 → 該位置「逾時」，打手暫停接單。
-- 是否逾時一律在呼叫當下由資料算（app.due_slots），不靠排程；排程只負責發一次通知與寫紀錄。
-- 長單（is_long，ends_at 只是第一段）不列入。只看「已排定」「進行中」的單。

alter table public.club_settings add column overdue_grace_minutes int not null default 30
  check (overdue_grace_minutes between 0 and 600);
grant update (overdue_grace_minutes) on public.club_settings to authenticated;

/* 顧客看不到逾時相關的任何紀錄：不能放在顧客讀得到的 orders／order_slots 上 */
create table public.slot_overdue (
  order_id uuid not null,
  idx int not null,
  club_id uuid not null,
  extended_until timestamptz,        -- 打手「繼續打」或員工解除鎖定後的新期限
  notified_for timestamptz,          -- 已經替哪一個期限發過逾時通知（同一次逾時只發一次）
  unlocked_by uuid,
  unlocked_at timestamptz,
  primary key (order_id, idx),
  foreign key (order_id, idx) references public.order_slots (order_id, idx) on delete cascade
);
alter table public.slot_overdue enable row level security;
revoke all on public.slot_overdue from public, anon, authenticated;
grant select on public.slot_overdue to authenticated;
create function app.holds_position(p_order uuid, p_idx int) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select exists (select 1 from order_slots s where s.order_id = p_order and s.idx = p_idx and s.player_id = app.my_player_id(s.club_id)) $$;
create policy slot_overdue_read on public.slot_overdue for select to authenticated using (
  app.has_role(club_id,'owner','cs') or app.holds_position(order_id, idx));
create constraint trigger ver_slot_overdue after insert or update or delete on public.slot_overdue
  deferrable initially deferred for each row execute function app.bump_version();

/* 時間軸上的內部紀錄：顧客看不到 */
alter table public.order_events add column internal boolean not null default false;
drop policy events_read on public.order_events;
create policy events_read on public.order_events for select to authenticated using (
  app.is_staff(club_id) or app.is_order_player(order_id) or (not internal and app.is_order_customer(order_id)));
create function app.log_internal(p_order uuid, p_actor text, p_text text) returns void language sql security definer set search_path = public, pg_temp as
$$ insert into order_events (order_id, club_id, actor, text, internal) select id, club_id, p_actor, p_text, true from orders where id = p_order $$;

/* 上線前就已經過了結束時間、還沒回報的舊單：給 24 小時緩衝，避免一套用就把打手全部鎖住 */
insert into public.slot_overdue (order_id, idx, club_id, extended_until)
select o.id, s.idx, o.club_id, now() + interval '24 hours'
from public.orders o join public.order_slots s on s.order_id = o.id
where o.status in ('已排定','進行中') and not o.is_long and o.ends_at <= now() and s.player_id is not null;

/* 已經過了預計結束時間的位置（還沒回報）。deadline = 預計結束或延長後的時間；overdue_at = deadline＋寬限 */
create function app.due_slots(p_club uuid) returns table (
  order_id uuid, idx int, player_id uuid, expected_end timestamptz, deadline timestamptz, overdue_at timestamptz)
language sql volatile security definer set search_path = public, pg_temp as $$
  select o.id, s.idx, s.player_id, o.ends_at, x.d, x.d + make_interval(mins => cs.overdue_grace_minutes)
  from orders o
  join order_slots s on s.order_id = o.id and s.player_id is not null
  join club_settings cs on cs.club_id = o.club_id
  left join slot_overdue v on v.order_id = s.order_id and v.idx = s.idx
  cross join lateral (select greatest(o.ends_at, coalesce(v.extended_until, o.ends_at)) d) x
  where o.club_id = p_club and o.status in ('已排定','進行中') and not o.is_long and o.ends_at <= now()
$$;
create function app.player_locked(p_player uuid) returns boolean language sql volatile security definer set search_path = public, pg_temp as
$$ select exists (select 1 from players p cross join lateral app.due_slots(p.club_id) d
                  where p.id = p_player and d.player_id = p_player and d.overdue_at <= now()) $$;

/* 第一次發現某次逾時：寫內部紀錄（p_notify 時再通知客服、老闆與打手）。同一個期限只做一次 */
create function app.mark_overdue(p_order uuid, p_idx int, p_notify boolean) returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare d record; o orders;
begin
  select * into o from orders where id = p_order;
  select * into d from app.due_slots(o.club_id) x where x.order_id = p_order and x.idx = p_idx and x.overdue_at <= now();
  if not found then return false; end if;
  insert into slot_overdue as v (order_id, idx, club_id, notified_for) values (p_order, p_idx, o.club_id, d.deadline)
    on conflict (order_id, idx) do update set notified_for = excluded.notified_for where v.notified_for is distinct from excluded.notified_for;
  if not found then return false; end if;
  perform app.log_internal(p_order, '系統', '逾時未回報：' || app.pname(d.player_id));
  if p_notify then
    perform app.notify_roles(p_order, '{cs,owner}', '訂單 ' || o.order_no || '：' || app.pname(d.player_id) || ' 超過預計結束時間還沒回報結單');
    perform app.notify_player(p_order, d.player_id, '訂單 ' || o.order_no || ' 已超過預計結束時間，請回報結單或按「繼續打」；處理前暫時不能接單');
  end if;
  return true;
end $$;
create function public.flag_overdue() returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare r record; n int := 0;
begin
  for r in select d.order_id, d.idx from clubs c cross join lateral app.due_slots(c.id) d where d.overdue_at <= now() loop
    if app.mark_overdue(r.order_id, r.idx, true) then n := n + 1; end if;
  end loop;
  return n;
end $$;

/* 與 23 相同，順便處理逾時通知：沿用原本的排程，不用新增 cron */
create or replace function public.auto_complete_due() returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare r record; n int := 0;
begin
  for r in select o.id from orders o join club_settings cs on cs.club_id = o.club_id
           where o.status = '待顧客確認' and o.report_at <= now() - make_interval(hours => cs.auto_complete_hours)
           for update of o skip locked loop
    perform app.complete(r.id, '系統（逾時自動完成）');
    perform app.recalc(r.id);
    n := n + 1;
  end loop;
  perform public.flag_overdue();
  return n;
end $$;

/* ── 鎖定：任何讓打手接到新工作的寫入都經過 order_slots，在這裡統一擋 ── */
create function app.guard_locked() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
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
  if mine then perform app.fail('你有逾時未回報的訂單，暫時不能接單'); end if;
  if self_service or app.is_staff(new.club_id) then perform app.fail('這位打手有逾時未回報的訂單，暫時不能接單'); end if;
  perform app.fail('這位打手目前無法預約，請改選其他打手');   -- 顧客不該知道原因
  return new;
end $$;
create trigger guard_locked before insert or update of player_id, invite_player_id on public.order_slots
  for each row execute function app.guard_locked();

/* 換人（指派、接手、移除接手）時前一位的延長不沿用；已過預計結束時間的單，新接的人重新起算寬限 */
create function app.reset_due(p_order uuid, p_idx int) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from slot_overdue where order_id = p_order and idx = p_idx;
  insert into slot_overdue (order_id, idx, club_id, extended_until)
    select o.id, p_idx, o.club_id, now() from orders o where o.id = p_order and o.ends_at <= now();
end $$;
create function app.on_holder_change() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.player_id is not null and new.player_id is distinct from old.player_id then perform app.reset_due(new.order_id, new.idx); end if;
  return null;
end $$;
create trigger holder_change after update of player_id on public.order_slots for each row execute function app.on_holder_change();

create function app.on_due_status() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare r record;
begin
  if tg_when = 'BEFORE' then
    /* 排程還沒掃到就回報了：逾時紀錄照樣留下 */
    if old.status in ('已排定','進行中') and new.status = '待顧客確認' then
      for r in select idx from order_slots where order_id = old.id loop perform app.mark_overdue(old.id, r.idx, false); end loop;
    end if;
    return new;
  end if;
  /* 過了結束時間才（重新）進入已排定／進行中（晚付款、退回重打）：重新起算，不要立刻鎖人 */
  if new.status in ('已排定','進行中') and old.status not in ('已排定','進行中') and new.ends_at <= now() then
    for r in select idx from order_slots where order_id = new.id loop perform app.reset_due(new.id, r.idx); end loop;
  end if;
  return null;
end $$;
create trigger due_before before update of status on public.orders for each row
  when (old.status is distinct from new.status) execute function app.on_due_status();
create trigger due_after after update of status on public.orders for each row
  when (old.status is distinct from new.status) execute function app.on_due_status();

/* ── RPC ── */
create function public.extend_slot(p_order uuid, p_slot int, p_minutes int) returns timestamptz
language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id); v_until timestamptz;
begin
  if me is null or not exists (select 1 from order_slots where order_id = p_order and idx = p_slot and player_id = me) then perform app.deny(); end if;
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

create function public.unlock_overdue(p_order uuid, p_slot int, p_minutes int default 60) returns timestamptz
language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); v_until timestamptz; v_player uuid;
begin
  perform app.require_role(o.club_id, 'cs', 'owner');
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

-- 逾時清單：只有老闆、客服
create function public.overdue_list(p_club uuid) returns table (
  order_id uuid, order_no text, idx int, player_id uuid, player_name text, expected_end timestamptz, deadline timestamptz, overdue_at timestamptz, status text)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  perform app.require_role(p_club, 'cs', 'owner');
  return query select d.order_id, o.order_no, d.idx, d.player_id, app.pname(d.player_id), d.expected_end, d.deadline, d.overdue_at, o.status
    from app.due_slots(p_club) d join orders o on o.id = d.order_id where d.overdue_at <= now() order by d.overdue_at;
end $$;
-- 打手自己過了預計結束時間、還沒回報的位置
create function public.my_due_slots(p_club uuid) returns table (
  order_id uuid, order_no text, idx int, expected_end timestamptz, deadline timestamptz, overdue_at timestamptz, ask boolean, overdue boolean)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare me uuid := app.my_player_id(p_club);
begin
  if me is null then perform app.deny(); end if;
  return query select d.order_id, o.order_no, d.idx, d.expected_end, d.deadline, d.overdue_at, d.deadline <= now(), d.overdue_at <= now()
    from app.due_slots(p_club) d join orders o on o.id = d.order_id where d.player_id = me order by d.expected_end;
end $$;

/* 與 07 相同；忘了按「開始」、已過預計結束時間的單也能直接回報 */
create or replace function public.report_done(p_order uuid, p_actual text, p_note text, p_images text[], p_result jsonb default null) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id); t text;
begin
  if me is null or not exists (select 1 from order_slots where order_id = p_order and player_id = me) then perform app.deny(); end if;
  if o.status <> '進行中' and not (o.status = '已排定' and o.ends_at <= now() and not o.is_long) then perform app.fail('這張單目前不能回報'); end if;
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

/* 與 17 相同，大廳多一個「逾時鎖定」的原因 */
create or replace function public.hall_list(p_club uuid) returns table (
  order_id uuid, order_no text, plan_name text, sub_name text, qty int, hours double precision, play_date date, start_hour double precision,
  team_size int, open_count int, taken_by text[], inviting text[], invited boolean, mine boolean,
  take_home int, bonus int, solo boolean, solo_take_home int, bounty_amount int, note text, blocked text, reserved_hours double precision, is_long boolean, hours_min boolean)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare me uuid := app.my_player_id(p_club); v_locked boolean;
begin
  if me is null then perform app.deny(); end if;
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

/* 與 24 相同；已過預計結束時間的已排定單不能用退單來躲掉回報 */
create or replace function public.withdraw_slot(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id); s order_slots; v_name text;
begin
  if me is null then perform app.deny(); end if;
  select * into s from order_slots where order_id = p_order and player_id = me;
  if not found or o.status not in ('待確認','已排定') then perform app.fail('開始後不能退單'); end if;
  if o.status = '已排定' and not o.is_long and o.ends_at <= now() then perform app.fail('已超過預計結束時間，不能退單；請回報結單或聯絡客服'); end if;
  if exists (select 1 from slot_members where order_id = p_order and idx = s.idx) then perform app.fail('接力中的單不能退單，請聯絡客服'); end if;
  v_name := app.pname(me);
  perform app.drop_fee(p_order, s.idx, v_name);
  perform app.empty_slot(p_order, s.idx);
  update order_slots set invite_player_id = null, invite_from_player_id = null, invite_at = null where order_id = p_order and invite_from_player_id = me;
  update orders set status = '待確認' where id = p_order;
  insert into bounties (order_id, club_id, amount, note, posted_by) values (p_order, o.club_id, s.bonus, '有人退單，徵人補位', v_name)
    on conflict (order_id) do update set solo = false;
  perform app.log(p_order, v_name, '退單，退回搶單大廳');
  perform app.notify_roles(p_order, '{cs,owner}', v_name || ' 退出訂單 ' || o.order_no || '，已回到搶單大廳');
  perform app.recalc(p_order);
end $$;

revoke execute on function app.holds_position(uuid, int), app.log_internal(uuid, text, text), app.due_slots(uuid), app.player_locked(uuid),
  app.mark_overdue(uuid, int, boolean), app.guard_locked(), app.reset_due(uuid, int), app.on_holder_change(), app.on_due_status()
  from public, anon, authenticated;
grant execute on function app.holds_position(uuid, int) to anon, authenticated;
revoke execute on function public.flag_overdue(), public.extend_slot(uuid, int, int), public.unlock_overdue(uuid, int, int),
  public.overdue_list(uuid), public.my_due_slots(uuid) from public, anon, authenticated;
grant execute on function public.extend_slot(uuid, int, int), public.unlock_overdue(uuid, int, int), public.overdue_list(uuid), public.my_due_slots(uuid) to authenticated;
grant execute on function public.flag_overdue() to service_role;

commit;
