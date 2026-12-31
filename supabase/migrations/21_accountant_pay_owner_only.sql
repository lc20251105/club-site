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
