-- 10 函式執行權限：全部收回後逐一開放
revoke execute on all functions in schema public from public, anon, authenticated;
revoke execute on all functions in schema app from public, anon, authenticated;
grant usage on schema app to anon, authenticated, service_role;

-- RLS policy 會用到的判斷函式
grant execute on function app.is_member(uuid), app.has_role(uuid, text[]), app.is_staff(uuid), app.my_player_id(uuid), app.is_my_customer(uuid),
  app.is_order_customer(uuid), app.is_order_player(uuid), app.is_hall_order(uuid), app.is_my_slot(uuid, int) to anon, authenticated;

grant execute on function public.quote_order(uuid, jsonb), public.busy_hours(uuid, date) to anon, authenticated;

grant execute on function
  public.join_club(text, text, text, text), public.apply_staff(uuid, text[], text), public.review_application(uuid, boolean, text[], uuid),
  public.set_member_roles(uuid, uuid, text[], uuid), public.set_member_active(uuid, uuid, boolean), public.reset_password(uuid, uuid, text), public.link_walkin(uuid, uuid, uuid), public.update_my_profile(uuid, text, text[], jsonb, text),
  public.mark_notifications_read(uuid, bigint[]),
  public.create_order(uuid, jsonb), public.report_payment(uuid, text, text[]), public.update_order_finance(uuid, jsonb), public.confirm_payment(uuid),
  public.assign_slot(uuid, int, uuid), public.cancel_order(uuid), public.set_order_status(uuid, text),
  public.post_to_hall(uuid, int, text, boolean), public.recall_from_hall(uuid), public.claim_slot(uuid), public.claim_and_wait(uuid), public.fill_slot(uuid),
  public.invite_teammate(uuid, uuid), public.respond_invite(uuid, boolean), public.cancel_invite(uuid, int), public.claim_solo(uuid), public.withdraw_slot(uuid), public.hall_list(uuid),
  public.start_order(uuid), public.report_done(uuid, text, text, text[], jsonb), public.confirm_done(uuid), public.raise_dispute(uuid, text, text[]),
  public.resolve_dispute(uuid, text, text), public.add_tip(uuid, int[], uuid, text), public.confirm_tip(uuid), public.add_review(uuid, jsonb, text),
  public.ledger(uuid, date, date), public.revenue_summary(uuid, text), public.payroll(uuid, text), public.payroll_detail(uuid, text, uuid), public.mark_paid(uuid, text, uuid, uuid),
  public.order_contact(uuid)
  to authenticated;

grant execute on function public.auto_complete_due() to service_role;
