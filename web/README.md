# 俱樂部網站（正式版前端，階段 B）

顧客站 `index.html` 與員工後台 `admin/index.html`，資料全部在 Supabase。兩家俱樂部（`lc`、`mami`）程式完全相同，只差 `config.js`。

## 檔案
- `src/`：原始碼（沒有框架，`build.py` 把它們併進單一 HTML）
- `config/<slug>.js`：各俱樂部設定（`clubSlug`、`supabaseUrl`、`supabaseAnonKey`、`authEmailDomain`：帳號信箱的網域，預設 `phone.invalid`，上線後不要再改）
- `vendor/supabase.js`：supabase-js v2（本地打包，不用 CDN）
- `dist/<slug>/`：建置結果，整個資料夾就是一個網站
- `harness/`：本機模擬 Supabase（開發與測試用）；`tests/`：端對端測試；`shots/`：測試時的截圖；`assets/`：初始 Logo

## 建置
```bash
python3 build.py
```
會用 `config/` 覆蓋 `dist/<slug>/config.js`，所以設定請改 `config/`。

## 退款怎麼做（給老闆）
1. 後台右上角身分切到「老闆」。
2. 「訂單管理」→ 該單按「管理」，最上面的「退款並取消」（派單台、待確認收款的卡片和訂單詳情下方也有）。
3. 看完說明、填原因（選填，顧客看得到）→ 確定。
- 儲值付款：錢自動回到顧客的儲值餘額。
- 匯款：網站只做紀錄，**錢要自己轉回給顧客**。
- 已結單的單：打手這張單的分潤會從薪資移除；那個月若已按過發放，薪資頁會顯示「多發」。

顧客付款後（含已回報）不能自己取消，只能找客服或老闆。

## 本機試用與測試（需要 Postgres 16、Node 22、Playwright、Chromium）
```bash
npm install
node harness/dev.js     # 印出網址與測試帳號
./run_e2e.sh            # 全部端對端測試；./run_e2e.sh B4 只跑名稱含 B4 的
```
第一次會從 GitHub 下載 PostgREST 到 `harness/.bin/`（可用環境變數 `POSTGREST` 指定現成的執行檔）。資料庫位置固定是 `../supabase`。

模擬環境的簡化：Auth 與 Storage 是自己寫的小伺服器（Storage 用 `80_storage.sql` 的同一組權限函式，但沒有 `storage.objects` 表與 RLS，檔案放記憶體）；**沒有 Realtime**；沒有 pg_cron。

## 部署
1. 建 Supabase 專案（地區選離台灣近的）。照 `../supabase/README.md`「之後套到真的 Supabase」做：關閉 Confirm email、最短密碼 8、依序跑 `migrations/01～28`（新的 migration 一定要在換上新版前端之前跑）（`80_storage.sql` 也要用最新版）、`80_storage.sql`、`90_cron.sql`、`seeds/clubs.sql`。
2. 把專案網址與 anon key（不是 service_role）填進 `config/lc.js`、`config/mami.js`，執行 `python3 build.py`。
3. `dist/lc`、`dist/mami` 各建一個靜態網站（Cloudflare Pages 直接上傳資料夾；不需要建置指令）。
4. 老闆在網站註冊後，用 SQL 設成兩家的老闆（語法見資料庫 README）。
5. 老闆進後台：外觀設定上傳 Logo（`assets/` 有初始檔）、設定填 LINE ID 與付款方式、打手管理、帳號管理。要開儲值就在「設定」新增儲值方案（沒有啟用中的方案時顧客看不到儲值）。「設定」的「功能開關」可依店家需要開關功能（見 `功能開關清單.md`）。

## 上線前一定要在真環境確認
- 用手機號碼能註冊（Supabase 是否接受 `@phone.invalid` 信箱）、同一 IP 多人註冊是否碰到速率限制。
- 客服重設密碼後新密碼可登入、舊密碼不行。
- 打手照片、Logo 上傳與付款／結算截圖（簽名網址）正常；另一位顧客拿不到別人的截圖。
- Realtime：派單台即時更新（連不上時仍有約 3.5 秒一次的輪詢）；瀏覽器主控台沒有持續的 websocket 錯誤。
- `90_cron.sql` 的 24 小時自動完成有在跑。
- 用真的 iPhone（Safari 與 LINE 內建瀏覽器）按綠色匯款按鈕，確認會開官方 LINE、文字有帶入，且回到網頁後回報有記到。
- Pro 方案確認每日備份；免費方案請定期按「匯出備份」（不含密碼與圖片檔）。
