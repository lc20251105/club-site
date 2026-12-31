# LC工作室・媽咪純女電競 預約與記帳網站

兩家俱樂部共用一套程式：顧客站（預約、付款回報、儲值、評分）與員工後台（派單、搶單、帳務、薪資、顧客、帳號管理）。資料放在 Supabase，網頁用 GitHub Pages。

| 資料夾 | 內容 |
|---|---|
| `web/` | 網站原始碼、每家的設定檔 `web/config/`、本機測試 |
| `supabase/` | 資料庫的表格、權限與規則（`migrations/` 依編號執行）、兩家的初始菜單 `seeds/clubs.sql` |
| `docs/` | GitHub Pages 對外的內容（`docs/lc/`、`docs/mami/`） |
| `assets/` | 兩家的初始 Logo |

## 上線步驟

1. 建立 Supabase 專案。Authentication 開啟 Email 登入、**關閉 Confirm email**、密碼最短 8。
2. 在 SQL Editor 依序執行 `supabase/migrations/01`～`17`，再執行 `80_storage.sql`、`90_cron.sql`、`seeds/clubs.sql`。
3. 把專案網址與 **anon** key 填進 `web/config/lc.js`、`web/config/mami.js`（anon key 本來就是公開的；絕對不要放 service_role key）。
4. 執行 `./publish.sh`，提交並推送。
5. GitHub 的 Settings → Pages：Source 選 `Deploy from a branch`，Branch 選 `main`、資料夾 `/docs`。
6. 老闆在網站用手機號碼註冊後，照 `supabase/README.md` 的 SQL 把他設為兩家的老闆。
7. 老闆登入後台：上傳 Logo、填 LINE、收款方式、打手、儲值方案。收款方式填好之前顧客無法下單。

細節見 `web/README.md` 與 `supabase/README.md`。

## 測試

```bash
cd supabase && ./local/run_tests.sh   # 資料庫規則（需要 Postgres 16、Node）
cd web && ./run_e2e.sh                # 瀏覽器整套流程（另需 Playwright）
```
