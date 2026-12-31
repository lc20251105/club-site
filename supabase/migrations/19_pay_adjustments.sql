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
