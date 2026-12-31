-- 每 10 分鐘把「待顧客確認超過 24 小時」的單自動結單。只在真的 Supabase 跑（需要 pg_cron）。
create extension if not exists pg_cron;
select cron.schedule('auto-complete-due', '*/10 * * * *', $$select public.auto_complete_due()$$);
