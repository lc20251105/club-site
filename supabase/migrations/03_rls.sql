-- 03 RLS。Supabase 預設把 public 的表全開給 anon/authenticated，所以先全部收回再逐一開放。
revoke all on all tables in schema public from public, anon, authenticated;
revoke all on all sequences in schema public from public, anon, authenticated;
revoke all on all tables in schema app from public, anon, authenticated;

do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' and tablename in (
    'clubs','club_settings','club_private','memberships','customers','players','player_private','payment_methods','plans','sub_plans','addons',
    'orders','order_bills','order_finance','order_slots','slot_finance','bounties','order_events','tips','reviews','payouts','expenses','notifications',
    'staff_applications','member_pay','pay_entries','self_assign_log','account_audit')
  loop execute format('alter table public.%I enable row level security', t); end loop;
end $$;
alter table app.order_counters enable row level security;

-- ── 公開資料 ──
grant select on public.clubs, public.club_settings, public.players, public.plans, public.sub_plans, public.addons, public.payment_methods to anon, authenticated;
create policy clubs_read on public.clubs for select using (true);
create policy club_settings_read on public.club_settings for select using (true);
create policy players_read on public.players for select using (active or app.is_staff(club_id) or app.my_player_id(club_id) = id);
create policy plans_read on public.plans for select using (active or app.is_staff(club_id));
create policy sub_plans_read on public.sub_plans for select using (exists (select 1 from public.plans p where p.id = plan_id));
create policy addons_read on public.addons for select using (exists (select 1 from public.plans p where p.id = plan_id));
create policy pay_methods_read on public.payment_methods for select using (active or app.is_staff(club_id));

grant select (id, club_id, nickname, player_id, plan_id, stars, text, created_at, published) on public.reviews to anon;
grant select on public.reviews to authenticated;
create policy reviews_public on public.reviews for select to anon using (published);
create policy reviews_auth on public.reviews for select to authenticated using (published or app.is_staff(club_id) or app.is_order_customer(order_id));

-- ── 老闆管理目錄與設定 ──
grant update (name) on public.clubs to authenticated;
create policy clubs_owner on public.clubs for update to authenticated using (app.has_role(id,'owner')) with check (app.has_role(id,'owner'));
grant update (tagline, line_id, look, open_time, close_time) on public.club_settings to authenticated;
create policy club_settings_owner on public.club_settings for update to authenticated using (app.has_role(club_id,'owner')) with check (app.has_role(club_id,'owner'));
grant select on public.club_private to authenticated;
grant update (commission_pct, rate_note) on public.club_private to authenticated;
create policy club_private_read on public.club_private for select to authenticated using (app.has_role(club_id,'owner','accountant'));
create policy club_private_owner on public.club_private for update to authenticated using (app.has_role(club_id,'owner')) with check (app.has_role(club_id,'owner'));

grant insert, update, delete on public.players, public.plans, public.sub_plans, public.addons, public.payment_methods to authenticated;
create policy players_owner on public.players for all to authenticated using (app.has_role(club_id,'owner')) with check (app.has_role(club_id,'owner'));
create policy plans_owner on public.plans for all to authenticated using (app.has_role(club_id,'owner')) with check (app.has_role(club_id,'owner'));
create policy sub_plans_owner on public.sub_plans for all to authenticated using (app.has_role(club_id,'owner')) with check (app.has_role(club_id,'owner'));
create policy addons_owner on public.addons for all to authenticated using (app.has_role(club_id,'owner')) with check (app.has_role(club_id,'owner'));
create policy pay_methods_owner on public.payment_methods for all to authenticated using (app.has_role(club_id,'owner')) with check (app.has_role(club_id,'owner'));
grant delete on public.reviews to authenticated;
grant update (published) on public.reviews to authenticated;
create policy reviews_owner_upd on public.reviews for update to authenticated using (app.has_role(club_id,'owner')) with check (app.has_role(club_id,'owner'));
create policy reviews_owner_del on public.reviews for delete to authenticated using (app.has_role(club_id,'owner'));

-- user_id 只能由 set_member_role 寫入；老闆這裡只能改個人抽成
grant select on public.player_private to authenticated;
grant update (commission_pct) on public.player_private to authenticated;
create policy player_private_read on public.player_private for select to authenticated using (app.has_role(club_id,'owner','accountant') or (user_id = auth.uid() and app.is_member(club_id)));
create policy player_private_owner on public.player_private for update to authenticated using (app.has_role(club_id,'owner')) with check (app.has_role(club_id,'owner'));

-- ── 人 ──
grant select on public.memberships, public.customers to authenticated;
create policy memberships_read on public.memberships for select to authenticated using ((user_id = auth.uid() and active) or app.has_role(club_id,'owner'));
create policy customers_read on public.customers for select to authenticated using ((user_id = auth.uid() and app.is_member(club_id)) or app.is_staff(club_id));

-- ── 訂單與帳：一律只有 SELECT，寫入全走 RPC ──
grant select on public.orders, public.order_bills, public.order_finance, public.order_slots, public.slot_finance,
  public.bounties, public.order_events, public.tips, public.payouts, public.notifications to authenticated;
create policy orders_read on public.orders for select to authenticated using (
  app.is_staff(club_id) or app.is_my_customer(customer_id) or app.is_order_player(id) or app.is_hall_order(id));
create policy bills_read on public.order_bills for select to authenticated using (app.is_staff(club_id) or app.is_order_customer(order_id));
create policy finance_read on public.order_finance for select to authenticated using (app.has_role(club_id,'owner','accountant'));
create policy slots_read on public.order_slots for select to authenticated using (
  app.is_staff(club_id) or app.is_order_customer(order_id) or app.is_order_player(order_id) or app.is_hall_order(order_id));
create policy slot_finance_read on public.slot_finance for select to authenticated using (app.has_role(club_id,'owner','accountant') or app.is_my_slot(order_id, idx));
create policy bounties_read on public.bounties for select to authenticated using (app.is_staff(club_id) or app.my_player_id(club_id) is not null);
create policy events_read on public.order_events for select to authenticated using (
  app.is_staff(club_id) or app.is_order_customer(order_id) or app.is_order_player(order_id));
create policy tips_read on public.tips for select to authenticated using (app.has_role(club_id,'owner','accountant') or app.is_order_customer(order_id));
create policy payouts_read on public.payouts for select to authenticated using (
  app.has_role(club_id,'owner','accountant') or player_id = app.my_player_id(club_id) or (user_id = auth.uid() and app.is_member(club_id)));
create policy notifications_read on public.notifications for select to authenticated using (
  user_id = auth.uid() and app.is_member(club_id) and (audience = 'customer' or app.has_role(club_id, audience)));

grant insert, update, delete on public.expenses to authenticated;
grant select on public.expenses to authenticated;
create policy expenses_all on public.expenses for all to authenticated using (app.has_role(club_id,'owner','accountant')) with check (app.has_role(club_id,'owner','accountant'));

-- ── 員工、薪資、稽核 ──
grant select on public.staff_applications, public.self_assign_log, public.account_audit to authenticated;
create policy applications_read on public.staff_applications for select to authenticated using (
  app.has_role(club_id,'owner') or (user_id = auth.uid() and app.is_member(club_id)));
create policy self_assign_read on public.self_assign_log for select to authenticated using (app.has_role(club_id,'owner'));
create policy account_audit_read on public.account_audit for select to authenticated using (app.has_role(club_id,'owner'));

-- 薪資：老闆與會計讀寫全部，其他人只能讀自己的
grant select, insert, update, delete on public.member_pay, public.pay_entries to authenticated;
create policy member_pay_read on public.member_pay for select to authenticated using (
  app.has_role(club_id,'owner','accountant') or (user_id = auth.uid() and app.is_member(club_id)));
create policy member_pay_write on public.member_pay for all to authenticated using (app.has_role(club_id,'owner','accountant')) with check (app.has_role(club_id,'owner','accountant'));
create policy pay_entries_read on public.pay_entries for select to authenticated using (
  app.has_role(club_id,'owner','accountant') or (user_id = auth.uid() and app.is_member(club_id)));
create policy pay_entries_write on public.pay_entries for all to authenticated using (app.has_role(club_id,'owner','accountant')) with check (app.has_role(club_id,'owner','accountant'));
