begin;
/* 37 抽成級距（依打手當月「體驗單」量）。要在換上新版前端之前跑。
   - club_private.tier_on 預設關閉；關閉時下面的觸發器只寫 orders.tier_count，金額與抽成完全照舊。
   - 級距 tiers：[{"min": 體驗單數, "pct": 抽成 %}]。取 min <= 當月體驗單數裡最大的那一列；沒有符合的用訂單成立時凍結的抽成。
   - 打手有個人抽成（player_private.commission_pct）時，一律用原本凍結的抽成，級距不會動到他。
   - 月份＝結單時間（俱樂部時區），和薪資表同一個算法。已發薪（payouts 有該打手該月）的月份完全不重算。
   - 把開關關掉不會把已經套用的抽成改回去。 */

alter table public.club_private
  add column tier_on boolean not null default false,
  add column tiers jsonb not null default '[]';
/* 和 commission_pct 一樣：老闆、會計讀得到，只有老闆改得動（policy club_private_owner） */
grant update (tier_on, tiers) on public.club_private to authenticated;

create function app.check_tiers() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare e jsonb; v_min numeric; v_pct numeric; seen numeric[] := '{}';
begin
  if jsonb_typeof(new.tiers) <> 'array' then perform app.fail('抽成級距格式不正確'); end if;
  if jsonb_array_length(new.tiers) > 8 then perform app.fail('抽成級距最多 8 列'); end if;
  for e in select value from jsonb_array_elements(new.tiers) loop
    if jsonb_typeof(e) <> 'object' then perform app.fail('抽成級距格式不正確'); end if;
    if jsonb_typeof(e->'min') is distinct from 'number' or jsonb_typeof(e->'pct') is distinct from 'number'
       or (select count(*) from jsonb_object_keys(e)) <> 2 then
      perform app.fail('抽成級距每一列要填「體驗單數」和「抽成 %」'); end if;
    v_min := (e->>'min')::numeric; v_pct := (e->>'pct')::numeric;
    if v_min < 0 or v_min > 100000 or v_min <> trunc(v_min) then perform app.fail('抽成級距的體驗單數要是 0 以上的整數'); end if;
    if v_pct < 0 or v_pct > 100 or v_pct <> round(v_pct, 2) then perform app.fail('抽成級距的抽成要是 0–100（最多 2 位小數）'); end if;
    if v_min = any(seen) then perform app.fail('抽成級距的體驗單數不能重複'); end if;
    seen := seen || v_min;
  end loop;
  return new;
end $$;
create trigger check_tiers before insert or update of tiers on public.club_private for each row execute function app.check_tiers();

/* ── 體驗單：老闆在子方案上勾；訂單成立時凍結 ── */
alter table public.sub_plans add column tier_count boolean not null default false;
alter table public.orders add column tier_count boolean not null default false;

/* create_order 寫入的 quota_sub 就是子方案 id（33 起每張單都有），用它查，不用改 create_order */
create function app.freeze_tier_count() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  new.tier_count := coalesce((select s.tier_count from sub_plans s where s.id = new.quota_sub and s.club_id = new.club_id), false);
  return new;
end $$;
create trigger freeze_tier_count before insert on public.orders for each row execute function app.freeze_tier_count();

/* ── 內部 ── */
/* 某打手某月參與（位置上或接力過）的已結單訂單 */
create function app.tier_orders(p_club uuid, p_player uuid, p_month text) returns table (order_id uuid, trial boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  select o.id, o.tier_count
  from (select s.order_id from order_slots s where s.player_id = p_player
        union select m.order_id from slot_members m where m.player_id = p_player) x
  join orders o on o.id = x.order_id join clubs c on c.id = o.club_id
  where o.club_id = p_club and o.status = '已結單' and to_char(o.closed_at at time zone c.timezone, 'YYYY-MM') = p_month
    and exists (select 1 from app.participants(o.id) p where p.player_id = p_player)
$$;

/* 當月體驗單數：一張單算 1（不論數量）；雙人單兩位各算 1 */
create function app.tier_count(p_club uuid, p_player uuid, p_month text) returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::int from app.tier_orders(p_club, p_player, p_month) t where t.trial
$$;

/* 級距給的抽成；功能關閉、沒有符合的級距、或有個人抽成時回 null */
create function app.tier_rate(p_club uuid, p_player uuid, p_month text) returns numeric
language sql stable security definer set search_path = public, pg_temp as $$
  select (t->>'pct')::numeric
  from club_private c cross join lateral jsonb_array_elements(c.tiers) t
  where c.club_id = p_club and c.tier_on
    and not exists (select 1 from player_private pp where pp.player_id = p_player and pp.commission_pct is not null)
    and (t->>'min')::numeric <= app.tier_count(p_club, p_player, p_month)
  order by (t->>'min')::numeric desc limit 1
$$;

/* 把這位打手這個月所有已結單的單改成現在該用的抽成（級距，沒有就用該單凍結的 base_rate）。
   只改他自己的列；位置上目前的打手是他時，slot_finance 一起改（接力位置的 slot_finance 抽成＝目前拿著位置的人）。
   回傳重算了幾張單 */
create function app.apply_tier(p_club uuid, p_player uuid, p_month text) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_rate numeric; ids uuid[]; changed uuid[]; v_id uuid;
begin
  if not coalesce((select tier_on from club_private where club_id = p_club), false) then return 0; end if;
  if not exists (select 1 from players where id = p_player and club_id = p_club) then return 0; end if;
  if exists (select 1 from player_private where player_id = p_player and commission_pct is not null) then return 0; end if;
  /* 同一打手同一個月的兩張單同時結單：排隊，後面的才數得到前面的 */
  perform pg_advisory_xact_lock(hashtextextended('tier:' || p_player::text || ':' || p_month, 0));
  if exists (select 1 from payouts where club_id = p_club and player_id = p_player and month = p_month) then return 0; end if;

  ids := array(select t.order_id from app.tier_orders(p_club, p_player, p_month) t);
  if cardinality(ids) = 0 then return 0; end if;
  perform 1 from orders where id = any(ids) order by id for update;
  v_rate := app.tier_rate(p_club, p_player, p_month);

  with s as (
    update slot_finance f set commission_pct = coalesce(v_rate, o.base_rate)
    from order_slots sl, order_finance o
    where f.order_id = any(ids) and sl.order_id = f.order_id and sl.idx = f.idx and o.order_id = f.order_id
      and sl.player_id = p_player and f.commission_pct is distinct from coalesce(v_rate, o.base_rate)
    returning f.order_id
  ), m as (
    update slot_member_finance f set commission_pct = coalesce(v_rate, o.base_rate)
    from slot_members x, order_finance o
    where f.order_id = any(ids) and x.order_id = f.order_id and x.idx = f.idx and x.seq = f.seq and o.order_id = f.order_id
      and x.player_id = p_player and f.commission_pct is distinct from coalesce(v_rate, o.base_rate)
    returning f.order_id
  )
  select coalesce(array_agg(distinct u.order_id), '{}') into changed from (select * from s union all select * from m) u;

  foreach v_id in array changed loop perform app.recalc(v_id); end loop;
  return cardinality(changed);
end $$;

/* ── 觸發：延後到交易結束才跑，這時結單流程裡的 recalc、改派都做完了 ── */
/* 訂單進出「已結單」（結單、退款取消、改狀態），或結單時間改了 */
create function app.tier_on_order() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders; tz text; r record;
begin
  select * into o from orders where id = new.id;
  if not found then return null; end if;
  select timezone into tz from clubs where id = o.club_id;
  for r in
    select p.player_id, m.month
    from (select distinct x.player_id from app.participants(o.id) x where x.player_id is not null) p
    cross join (select distinct to_char(v.at at time zone tz, 'YYYY-MM') as month
                from (values (case when old.status = '已結單' then old.closed_at end),
                             (case when new.status = '已結單' then new.closed_at end)) v(at)
                where v.at is not null) m
    order by 1, 2
  loop
    perform app.apply_tier(o.club_id, r.player_id, r.month);
  end loop;
  return null;
end $$;
create constraint trigger tier_close after update of status, closed_at on public.orders
  deferrable initially deferred for each row
  when ((old.status = '已結單' or new.status = '已結單') and (old.status is distinct from new.status or old.closed_at is distinct from new.closed_at))
  execute function app.tier_on_order();

/* 老闆改派已結單的單：原打手少一張、新打手多一張 */
create function app.tier_on_slot() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_month text; v_player uuid;
begin
  select to_char(o.closed_at at time zone c.timezone, 'YYYY-MM') into v_month
  from orders o join clubs c on c.id = o.club_id where o.id = new.order_id and o.status = '已結單';
  if v_month is null then return null; end if;
  for v_player in select x from unnest(array[old.player_id, new.player_id]) x where x is not null order by 1 loop
    perform app.apply_tier(new.club_id, v_player, v_month);
  end loop;
  return null;
end $$;
create constraint trigger tier_holder after update of player_id on public.order_slots
  deferrable initially deferred for each row
  when (old.player_id is distinct from new.player_id)
  execute function app.tier_on_slot();

/* ── RPC ── */
/* 老闆改了級距、打開開關、改了某人的個人抽成之後，把該月重新套一次。已發薪的打手不動 */
create function public.retier(p_club uuid, p_month text) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_player uuid; n int := 0;
begin
  perform app.require_role(p_club, 'owner');
  if p_month is null or p_month !~ '^\d{4}-\d{2}$' then perform app.fail('月份格式不正確'); end if;
  for v_player in
    select distinct x.player_id
    from orders o join clubs c on c.id = o.club_id cross join lateral app.participants(o.id) x
    where o.club_id = p_club and o.status = '已結單' and to_char(o.closed_at at time zone c.timezone, 'YYYY-MM') = p_month
      and x.player_id is not null
    order by 1
  loop
    n := n + app.apply_tier(p_club, v_player, p_month);
  end loop;
  return n;
end $$;

/* 每位打手當月的體驗單數與抽成。會計、老闆看全部，打手只看自己；功能關閉時回空。
   pct：personal＝目前的個人抽成；tier＝級距；base＝俱樂部目前的預設抽成。
   已發薪（locked）的月份不再重算，pct 回各單實際用的抽成；各單不一樣時回 null。
   next_min／next_pct：下一個抽成更低的級距 */
create function public.tier_status(p_club uuid, p_month text) returns table (
  player_id uuid, name text, trial_count int, pct numeric, source text, next_min int, next_pct numeric, locked boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare v_all boolean := app.has_role(p_club, 'accountant', 'owner'); me uuid := app.my_player_id(p_club);
begin
  if auth.uid() is null or not (v_all or me is not null) then perform app.deny(); end if;
  if p_month is null or p_month !~ '^\d{4}-\d{2}$' then perform app.fail('月份格式不正確'); end if;
  if not coalesce((select cp.tier_on from club_private cp where cp.club_id = p_club), false) then return; end if;
  return query
  select p.id, p.name, n.n,
    case when l.locked then used.pct else coalesce(pp.commission_pct, t.pct, cp.commission_pct) end,
    case when pp.commission_pct is not null then 'personal' when t.pct is not null then 'tier' else 'base' end,
    nx.min, nx.pct, l.locked
  from players p
  join club_private cp on cp.club_id = p.club_id
  left join player_private pp on pp.player_id = p.id
  cross join lateral (select app.tier_count(p_club, p.id, p_month) n) n
  cross join lateral (select app.tier_rate(p_club, p.id, p_month) pct) t
  cross join lateral (select exists (select 1 from payouts po where po.club_id = p_club and po.player_id = p.id and po.month = p_month) locked) l
  cross join lateral (
    select case when count(distinct r.pct) = 1 then min(r.pct) end pct
    from app.tier_orders(p_club, p.id, p_month) o
    cross join lateral (
      select f.commission_pct pct from order_slots s join slot_finance f on f.order_id = s.order_id and f.idx = s.idx
        where s.order_id = o.order_id and s.player_id = p.id and not exists (select 1 from slot_members m where m.order_id = s.order_id and m.idx = s.idx)
      union all
      select f.commission_pct from slot_members m join slot_member_finance f on f.order_id = m.order_id and f.idx = m.idx and f.seq = m.seq
        where m.order_id = o.order_id and m.player_id = p.id
    ) r
  ) used
  left join lateral (
    select (x->>'min')::int min, (x->>'pct')::numeric pct from jsonb_array_elements(cp.tiers) x
    where pp.commission_pct is null and not l.locked and (x->>'min')::numeric > n.n
      and (x->>'pct')::numeric < coalesce(t.pct, cp.commission_pct)
    order by (x->>'min')::numeric limit 1
  ) nx on true
  where p.club_id = p_club and (v_all or p.id = me)
    and (p.active or p.id = me or exists (select 1 from app.tier_orders(p_club, p.id, p_month)))
  order by p.name, p.id;
end $$;

revoke execute on function app.check_tiers(), app.freeze_tier_count(), app.tier_orders(uuid, uuid, text), app.tier_count(uuid, uuid, text),
  app.tier_rate(uuid, uuid, text), app.apply_tier(uuid, uuid, text), app.tier_on_order(), app.tier_on_slot() from public, anon, authenticated;
revoke execute on function public.retier(uuid, text), public.tier_status(uuid, text) from public, anon, authenticated;
grant execute on function public.retier(uuid, text), public.tier_status(uuid, text) to authenticated;

/* 既有的店先把客戶給的級距填好（開關仍是關的，老闆可以自己改）：不到 6 單 18%、6 單 14%、20 單 10%、30 單 8% */
update public.club_private set tiers = '[{"min":0,"pct":18},{"min":6,"pct":14},{"min":20,"pct":10},{"min":30,"pct":8}]'::jsonb where tiers = '[]'::jsonb;

commit;
