-- 每 10 分鐘把「待顧客確認超過各店設定時數（預設 24 小時）」的單自動結單，並檢查逾時沒回報的單。只在真的 Supabase 跑（需要 pg_cron）。
create extension if not exists pg_cron;
select cron.schedule('auto-complete-due', '*/10 * * * *', $$select public.auto_complete_due()$$);
