-- 08 帳務、營收、薪資（皆檢查身分；客服一律拒絕）
create function public.ledger(p_club uuid, p_from date, p_to date) returns table (
  order_id uuid, order_no text, date date, customer text, plan_name text, sub_name text, team_size int, players text,
  due int, received int, pay_method text, pay_status text, rate text, cut int, share int, tip int, note text, status text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform app.require_role(p_club, 'accountant', 'owner');
  return query
  select o.id, o.order_no, (o.created_at at time zone c.timezone)::date, coalesce(nullif(cu.nick,''), cu.phone), o.plan_name, o.sub_name, o.team_size,
    (select string_agg(coalesce(p.name, '待指派'), '、' order by s.idx) from order_slots s left join players p on p.id = s.player_id where s.order_id = o.id),
    b.due, f.received, pm.name, b.pay_status,
    (select string_agg(r, '／' order by first) from (select trim_scale(sf.commission_pct)::text r, min(sf.idx) first from slot_finance sf where sf.order_id = o.id group by 1) x),
    f.cut, f.share, f.tip, b.note, o.status
  from orders o join clubs c on c.id = o.club_id
  join order_bills b on b.order_id = o.id join order_finance f on f.order_id = o.id
  join customers cu on cu.id = o.customer_id left join payment_methods pm on pm.id = b.pay_method_id
  where o.club_id = p_club and (o.created_at at time zone c.timezone)::date between p_from and p_to
  order by o.created_at, o.order_no;
end $$;

create function public.revenue_summary(p_club uuid, p_month text) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r jsonb; v_exp int; v_from date; v_to date; v_fixed int;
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
  select coalesce(sum(fixed_pay),0) into v_fixed from public.payroll(p_club, p_month);
  return r || jsonb_build_object('fixed_pay', v_fixed, 'net_after_pay', (r->>'net')::int - v_fixed);
end $$;

-- 一位打手某月的訂單明細（依結單月份）。內部用，不檢查身分
create function app.order_rows(p_club uuid, p_month text, p_player uuid) returns table (
  order_id uuid, order_no text, closed_at timestamptz, plan_name text, received int, cut int, tip int, share int)
language sql stable security definer set search_path = public, pg_temp as $$
  select o.id, o.order_no, o.closed_at, o.plan_name, f.got, f.club_cut, s.bonus + f.extra + f.tip_share, f.player_share
  from orders o join clubs c on c.id = o.club_id join order_slots s on s.order_id = o.id join slot_finance f on f.order_id = s.order_id and f.idx = s.idx
  where o.club_id = p_club and s.player_id = p_player and o.status = '已結單' and to_char(o.closed_at at time zone c.timezone, 'YYYY-MM') = p_month
  order by o.closed_at
$$;
create function public.payroll_detail(p_club uuid, p_month text, p_player uuid) returns table (
  order_id uuid, order_no text, closed_at timestamptz, plan_name text, received int, cut int, tip int, share int)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not (app.has_role(p_club, 'accountant', 'owner') or coalesce(app.my_player_id(p_club) = p_player, false)) then perform app.deny(); end if;
  return query select * from app.order_rows(p_club, p_month, p_player);
end $$;

/* 薪資表：一人一列。share = 訂單分潤（已含加給 tip）；fixed_pay = 固定薪資；total = 兩者相加
   會計／老闆看全部；其他員工只看得到自己那一列 */
create function public.payroll(p_club uuid, p_month text) returns table (
  user_id uuid, player_id uuid, name text, order_count int, received int, cut int, tip int, share int,
  pay_type text, unit_amount int, units numeric, fixed_pay int, total int, paid int, remain int)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_all boolean := app.has_role(p_club, 'accountant', 'owner'); me uuid := app.my_player_id(p_club);
begin
  if auth.uid() is null or not app.has_role(p_club, 'player', 'cs', 'accountant', 'owner') then perform app.deny(); end if;
  return query
  with people as (
    select pp.user_id uid, p.id pid, p.name pname, p.active shown from players p join player_private pp on pp.player_id = p.id where p.club_id = p_club
    union all
    select mp.user_id, null::uuid, coalesce((select nullif(cu.nick,'') from customers cu where cu.club_id = p_club and cu.user_id = mp.user_id), '（未命名）'), true
    from member_pay mp where mp.club_id = p_club
      and not exists (select 1 from player_private pp where pp.club_id = p_club and pp.user_id = mp.user_id)
  )
  select x.uid, x.pid, x.pname, d.n, d.received, d.cut, d.tip, d.share, mp.pay_type, mp.amount, e.units, fx.v,
         d.share + fx.v, pd.v, d.share + fx.v - pd.v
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
  cross join lateral (select coalesce(sum(po.amount),0)::int v from payouts po
      where po.club_id = p_club and po.month = p_month and (po.player_id = x.pid or po.user_id = x.uid)) pd
  where (v_all or x.uid = auth.uid() or x.pid = me)
    and (d.n > 0 or x.shown or mp.pay_type is not null or pd.v <> 0 or x.uid = auth.uid())
  order by x.pname;
end $$;

-- 打手帶 p_player；非打手員工帶 p_user
create function public.mark_paid(p_club uuid, p_month text, p_player uuid default null, p_user uuid default null)
returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare r record;
begin
  perform app.require_role(p_club, 'accountant', 'owner');
  select * into r from public.payroll(p_club, p_month) x where x.player_id = p_player or x.user_id = p_user limit 1;
  if not found then perform app.fail('找不到這位員工的薪資'); end if;
  delete from payouts po where po.club_id = p_club and po.month = p_month and (po.player_id = r.player_id or po.user_id = r.user_id);
  insert into payouts (club_id, player_id, user_id, month, amount) values (p_club, r.player_id, r.user_id, p_month, r.total);
  return r.total;
end $$;

-- 訂單的顧客聯絡資料。打手：暱稱；排定後才給遊戲 ID 與 LINE；永遠不給電話
create function public.order_contact(p_order uuid) returns table (nick text, game_id text, line_id text, phone text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare o orders; v_staff boolean; v_mine boolean; v_player boolean;
begin
  select * into o from orders where id = p_order;
  if not found or auth.uid() is null then perform app.deny(); end if;
  v_staff := app.is_staff(o.club_id); v_mine := app.is_order_customer(p_order);
  v_player := exists (select 1 from order_slots s where s.order_id = p_order and s.player_id = app.my_player_id(o.club_id));
  if not (v_staff or v_mine or v_player or app.is_order_player(p_order)) then perform app.deny(); end if;
  return query select c.nick,
    case when v_staff or v_mine or (v_player and o.status not in ('待確認','已取消')) then c.game_id end,
    case when v_staff or v_mine or (v_player and o.status not in ('待確認','已取消')) then c.line_id end,
    case when v_staff or v_mine then c.phone end
  from customers c where c.id = o.customer_id;
end $$;
