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
