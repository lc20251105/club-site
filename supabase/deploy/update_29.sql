begin;
-- 29 已付款的訂單顧客不能自行取消；老闆「退款並取消」。要在換上新版前端之前跑。

/* ── 有沒有收過實收 ──
   顧客讀不到 order_finance，部分收款（付款狀態仍是「未付款」）時畫面要靠這個旗標收起取消鈕。 */
alter table public.order_bills add column money_received boolean not null default false;
update public.order_bills b set money_received = true from public.order_finance f where f.order_id = b.order_id and f.received > 0;

create function app.mark_money_received() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update order_bills set money_received = new.received > 0 where order_id = new.order_id and money_received <> (new.received > 0);
  return null;
end $$;
create trigger money_received after insert or update of received on public.order_finance
  for each row execute function app.mark_money_received();

/* ── 取消：只有完全沒付款、也沒回報的單，顧客能自己取消。客服、老闆照舊（其餘與 28 相同） ── */
create or replace function public.cancel_order(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order);
begin
  if app.has_role(o.club_id, 'cs', 'owner') then
    if o.status = '已取消' then perform app.fail('訂單已經取消'); end if;
    if o.status = '已結單' then perform app.require_role(o.club_id, 'owner'); end if;
    if o.status in ('待顧客確認','有爭議') then perform app.guard_own_order(p_order, o.club_id); end if;
  elsif app.is_order_customer(p_order) then
    if o.status <> '已取消' and exists (select 1 from order_bills where order_id = p_order and (pay_status <> '未付款' or wallet or money_received)) then
      perform app.fail('已付款的訂單不能自行取消，請聯絡客服'); end if;
    if not app.feature_on(o.club_id, 'self_cancel') then perform app.fail('本店不開放自行取消訂單，請聯絡客服'); end if;
    if o.status <> '待確認' then perform app.fail('這張單已經不能取消，請聯絡客服'); end if;
  else
    perform app.deny();
  end if;
  perform app.log(p_order, case when app.has_role(o.club_id, 'cs', 'owner') then app.actor(o.club_id) else app.cust_actor(o.club_id) end, '訂單狀態改為「已取消」');
  perform app.do_cancel(p_order);
  perform app.recalc(p_order);
end $$;

/* ── 退款並取消（只有老闆） ── */

/* 已結單的單：分潤算在結單月份，那個月已標記發薪的打手（取消後薪資頁會顯示「多發」） */
create function app.refund_paid_players(p_order uuid) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(p.name order by x.idx, x.seq), '[]')
  from orders o join clubs c on c.id = o.club_id
  cross join lateral (select to_char(o.closed_at at time zone c.timezone, 'YYYY-MM') m) mon
  cross join lateral app.participants(o.id) x
  join players p on p.id = x.player_id
  where o.id = p_order and o.status = '已結單'
    and exists (select 1 from app.order_rows(o.club_id, mon.m, x.player_id) r where r.order_id = o.id and r.share <> 0)
    and exists (select 1 from payouts po where po.club_id = o.club_id and po.player_id = x.player_id and po.month = mon.m) $$;
revoke execute on function app.mark_money_received(), app.refund_paid_players(uuid) from public, anon, authenticated;

/* 確認視窗用：{ paid: [名字] } */
create function public.refund_preview(p_order uuid) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order);
begin
  perform app.require_role(o.club_id, 'owner');
  return jsonb_build_object('paid', app.refund_paid_players(p_order));
end $$;

/* 沒有另一套金流：取消走 cancel_order（儲值單由它的 trigger 退回餘額），
   匯款單再用 update_order_finance 標記已退款（實收歸零、備註留原收金額）。整個在同一個交易。 */
create function public.refund_and_cancel(p_order uuid, p_reason text default '') returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); b order_bills; v_received int; v_paid jsonb; t text;
  v_reason text := regexp_replace(coalesce(p_reason, ''), '^\s+|\s+$', '', 'g');
begin
  perform app.require_role(o.club_id, 'owner');
  if o.status = '已取消' then perform app.fail('訂單已經取消'); end if;
  if char_length(v_reason) > 100 then perform app.fail('原因最多 100 個字'); end if;
  select * into b from order_bills where order_id = p_order for update;
  select received into v_received from order_finance where order_id = p_order;
  if not (b.pay_status in ('已回報','已收款') or v_received > 0 or (b.wallet and b.wallet_refunded_at is null)) then
    perform app.fail('這張單沒有收款紀錄，不需要退款，直接取消訂單即可'); end if;
  v_paid := app.refund_paid_players(p_order);   -- 取消後 closed_at 會清掉，要先查
  perform app.log(p_order, app.actor(o.club_id), '退款並取消' || case when v_reason <> '' then '（原因：' || v_reason || '）' else '' end);
  perform public.cancel_order(p_order);
  if not b.wallet then
    perform public.update_order_finance(p_order, case when b.pay_status = '已退款' then '{"received":0}'::jsonb else '{"pay_status":"已退款"}'::jsonb end);
  end if;
  t := '訂單 ' || o.order_no || ' 已退款並取消'
    || case when b.wallet then '，款項已退回儲值餘額' else '，退款事宜請洽客服' end
    || case when v_reason <> '' then '（原因：' || v_reason || '）' else '' end;
  perform app.notify_customer(p_order, t);
  return jsonb_build_object('paid', v_paid);
end $$;

revoke execute on function public.refund_preview(uuid), public.refund_and_cancel(uuid, text) from public, anon, authenticated;
grant execute on function public.refund_preview(uuid), public.refund_and_cancel(uuid, text) to authenticated;

commit;
