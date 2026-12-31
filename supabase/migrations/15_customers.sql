-- 15 後台「顧客」頁：老闆、會計、客服看單一顧客的消費。打手與顧客不能呼叫。
-- 消費＝款項已確認（現金或儲值）且沒取消／退款的訂單實收；小費另列。
create function public.customer_list(p_club uuid) returns table (
  customer_id uuid, user_id uuid, nick text, phone text, game_id text, spent int, order_count int, last_date date, principal int, bonus int, tips int)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform app.require_role(p_club, 'cs', 'accountant', 'owner');
  return query
  select c.id, c.user_id, c.nick, c.phone, c.game_id, coalesce(s.spent,0), coalesce(s.n,0), s.last,
         coalesce(w.principal,0), coalesce(w.bonus,0), coalesce(t.tips,0)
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
end $$;

create function public.customer_orders(p_club uuid, p_customer uuid) returns table (
  order_id uuid, order_no text, date date, plan_name text, sub_name text, players text, due int, spent int, pay_method text, pay_status text, status text, tips int)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform app.require_role(p_club, 'cs', 'accountant', 'owner');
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
end $$;

revoke execute on function public.customer_list(uuid), public.customer_orders(uuid, uuid) from public, anon, authenticated;
grant execute on function public.customer_list(uuid), public.customer_orders(uuid, uuid) to authenticated;
