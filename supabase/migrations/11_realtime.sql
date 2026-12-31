-- 11 即時更新（Supabase 有 supabase_realtime publication；RLS 會過濾每位訂閱者收到的列）
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.orders, public.order_slots, public.notifications, public.bounties;
  end if;
end $$;
