# 俱樂部網站資料庫（階段 A）

一個 Supabase 專案服務兩家俱樂部，資料以 `club_id` 分開。前端只能讀表（依 RLS），訂單與錢的寫入一律呼叫 RPC。

## 檔案
- `migrations/01～17`：依檔名順序套用（建表、權限判斷、RLS、內部函式、RPC、授權、Realtime、前端用的版本號與帳號清單）
- `12_frontend.sql`：`club_version(p_club)`（每俱樂部一個資料版本號，前端每幾秒問一次「有沒有變」，非成員回 -1）、`account_list(p_club)`（老闆看全部、客服只看純顧客、會計只看員工且不含電話；帳號管理與薪資設定用）
- `13_ratings.sql`：陪陪評分表（取代單一星數與 `add_review`）。`reviews` 改存 `skill`（技術）、`voice`（聲音）、`emotion`（情緒價值）、`overall`（總滿意度）各 1～5 與 `comment`（意見）。RPC `add_ratings(p_order, p_ratings)`（顧客本人、已結單、該打手在單上、每單每人一份）、`rating_summary(p_club)`（公開，只有每位打手的平均與份數）。逐筆與意見只有該店老闆、客服、填寫的顧客讀得到
- `14_wallet.sql`：儲值（辦卡）。`wallet_plans`（老闆直接增刪改）、`wallets`（本金、贈送金分開）、`wallet_topups`（儲值申請）、`wallet_txns`（只增不改的流水帳）；後三張前端只能讀（本人、客服、會計、老闆），變動一律經函式並鎖列，不會變負數。RPC：`request_topup`（顧客）、`confirm_topup`／`reject_topup`／`staff_topup`／`wallet_cash_refund`／`wallet_adjust`（會計、老闆）、`money_summary`／`cash_rows`（現金收入與營業額分開算）。`create_order` 多了 `pay_with_wallet`（整筆付清，先扣本金）。儲值單取消／退款時自動原路退回一次；實收與付款方式不能手改，指定費取消時差額自動退回餘額。儲值付款截圖路徑 `<club_id>/topups/<customer_id>/檔名`
- `15_customers.sql`：`customer_list(p_club)`、`customer_orders(p_club, p_customer)`（老闆、會計、客服）
- `16_half_hours.sql`：時數與開始時間以半小時為單位（`13.5` = 13:30）；`club_settings.long_order_hours`（長單門檻，預設 8）、`sub_plans.hours_is_minimum`（「預估至少」）、`orders.reserved_hours`／`is_long`／`hours_min`
- `17_expiry_and_fee.sql`：儲值期限（`wallet_plans.valid_days`、`wallet_topups.valid_days`、`wallets.expires_at`、RPC `wallet_set_expiry`）與「指定費是否抽成」（`club_private.fee_commissioned`），規則見下面兩節
- `seeds/clubs.sql`：兩家俱樂部（`lc`、`mami`）與初始菜單（各 20 個子方案），可重複執行、不覆蓋已改過的資料
- `80_storage.sql`、`90_cron.sql`：只在真的 Supabase 跑
- `local/`：本機模擬（`00_local_shim.sql` **不可**套到 Supabase）與測試

## 資料表
| 表 | 內容 | 誰讀得到 |
|---|---|---|
| clubs / club_settings | 名稱、標語、LINE、外觀、營業時段 | 所有人 |
| club_private | 抽成 %、抽成說明 | 老闆、會計 |
| plans / sub_plans / addons / payment_methods | 方案與收款方式 | 所有人（下架的只有員工） |
| players | 打手公開檔案、時薪、指定費、班表 | 所有人（未上架：員工與本人） |
| player_private | 打手綁定帳號、個人抽成 | 老闆、會計、本人 |
| memberships | 每人在每家的身分（`roles` 陣列，一定含 customer）與啟用狀態 | 本人（啟用中）、老闆 |
| staff_applications | 員工申請 | 本人、老闆 |
| member_pay / pay_entries | 固定薪資設定／每月時數或單數 | 本人、會計、老闆（會計與老闆可直接寫） |
| self_assign_log | 把單派給自己的紀錄 | 老闆 |
| account_audit | 身分、停用、重設密碼、來客合併紀錄 | 老闆 |
| customers | 暱稱、遊戲 ID、LINE、電話 | 本人、客服、會計、老闆 |
| orders | 訂單主體、回報、爭議（不含金額） | 顧客本人、該單打手、員工、大廳開放中的單（打手） |
| order_bills | 應收、加購、付款狀態與回報、備註 | 顧客本人、員工 |
| order_finance | 實收、抽成、分潤、加給、經手人 | 會計、老闆 |
| order_slots | 打手位置、位置金額、指定費、懸賞、邀請 | 同 orders |
| slot_finance | 該位置抽成 %、抽成、分潤、小費 | 會計、老闆、該位置打手 |
| bounties | 搶單中的單 | 員工、打手 |
| order_events | 時間軸 | 顧客本人、該單打手、員工 |
| tips | 小費 | 顧客本人、會計、老闆 |
| reviews | 陪陪評分表（每單每打手一份：四項分數＋意見） | 該店老闆、客服、填寫的顧客；公開只有 `rating_summary` 的平均 |
| payouts / expenses | 發薪紀錄／支出 | 會計、老闆（打手看得到自己的發薪） |
| notifications | 通知（每位收件人一列） | 本人 |

## 雙人平分與時數
- **雙人金額**：`雙護總價 × 數量` 平分給兩個位置；除不盡時多出的 1 元給位置 1（例：$1,001 → 501＋500），兩個位置加起來一定等於總價。抽成之後各位置照常計算；指定費加在被指定的那個位置。種子菜單的雙護總價＝單人價。計時單不受影響（各打手時薪 × 時數）。
- **預估時數**：`每單位時數 × 數量`，無條件進位到半小時，最少 0.5。種子值的算法是每 700W 半小時（依保底／上限），#1、#17、#19 沒有可換算的數字，用暫估值 1、2、1（1 把）／3（4 把）小時。
- **長單**：預估時數超過俱樂部的門檻時，只卡住開始後「門檻」那麼長的時段（撞單、班表、營業時間都只看這一段）；後續場次由客服另外跟顧客約，系統不排。
- 營業時間、班表、預約開始時間都只能是 :00 或 :30。

## 儲值期限
- 老闆在方案上填「有效天數」（1～3650，留空＝無期限）；員工自訂金額儲值也可填。顧客的方案卡會寫「儲值後 N 天內有效」或「無使用期限」。
- 每個錢包只有一個到期時間 `wallets.expires_at`（null＝無期限），每次**入帳**時更新：
  - 這次儲值沒有天數 → 整個錢包變成無期限。
  - 有天數、錢包目前無期限且還有餘額 → 維持無期限。
  - 其他情況 → 到期日＝「今天＋N 天」的當天結束（俱樂部時區）；錢包還有餘額時取與原到期日較晚者（只會延長、不會縮短）。
  - 已過期但還有餘額的錢包再儲值有期限的方案，舊餘額會跟著新期限恢復可用。
- 過期後餘額**不會被刪除**（沒有排程清除），但不能用來付款（「儲值已過期，請聯絡客服」）。退款回到過期錢包照常入帳，仍是過期狀態，要延長才能用。
- 會計／老闆可用 `wallet_set_expiry(p_club, p_customer, p_date, p_note)` 改期限（今天起 10 年內，null＝清除），寫入流水帳（金額 0）與稽核紀錄並通知顧客；現金退款、調整照舊。
- `money_summary` 的未使用本金／贈送金**包含**過期部分，另以 `owed_expired` 列出其中已過期的金額。

## 指定費抽成
- 老闆在「設定」選「指定費是否抽成」，預設「是」（指定費和時薪一起按抽成 % 計算）。
- 選「否」：指定費全給被指定的打手，該位置其餘金額照常抽成；部分收款時免抽的指定費按收款比例計算。俱樂部抽成＋打手分潤永遠等於實收。
- 旗標在**訂單成立時**凍結（`order_finance`／`slot_finance.fee_commissioned`），之後改設定不影響舊單；免抽金額記在 `slot_finance.fee_exempt`，訂單明細會標示。

## 身分
一個帳號在同一家可同時有多個身分（例：打手＋客服）。**停用**（`active=false`）後，這家俱樂部的 RPC 與非公開資料全部拒絕，資料與舊帳保留。
公開資料（方案、打手、評價、`busy_hours`）任何人都讀得到，包含停用者。

| 能做的事 | 顧客 | 打手 | 客服 | 會計 | 老闆 |
|---|---|---|---|---|---|
| 下單、回報付款、確認、爭議、小費、評價 | ✓ | | | | |
| 代客下單、改狀態、取消任何單、裁定爭議、合併來客 | | | ✓ | | ✓ |
| 指派、發／收懸賞、取消邀請 | | | ✓ | ✓ | ✓ |
| 搶單、邀請隊友、退單、開始、回報、改自介班表照片 | | ✓ | | | |
| 改帳、確認收款與小費、帳務表、營收、薪資設定、支出 | | | | ✓ | ✓ |
| 看自己的薪資 | | ✓ | ✓ | ✓ | ✓ |
| 重設密碼、停用帳號 | | | 只限純顧客 | | ✓ |
| 方案、打手、設定、抽成、審核員工、改身分 | | | | | ✓ |

- 改動「已結單」的訂單（指派、改狀態、取消）只有老闆可以。
- 防弊：自己有接的單，非老闆不能裁定爭議；在「待顧客確認／有爭議」時也不能改狀態、取消、改派；不能自己把它改成已結單。
- 員工把單派給自己、代客下單指定自己、搶自己發的懸賞，都寫入 `self_assign_log` 與時間軸。

## 帳號與登入
- 登入用 Email＋密碼，Email 是 `<手機號碼>@phone.invalid`（例 `0912345678@phone.invalid`），不寄任何驗證。帳號的電話由伺服器從這裡取得，前端傳的不算。
- 電話沒驗證，所以註冊**不會**自動接手同號碼的「LINE 來客」資料；客服確認本人後用 `link_walkin` 合併。
- 員工：自己註冊 → `join_club` → `apply_staff` → 老闆 `review_application`。

## 方案規則
- `sub_plans.limit_kind`：`none`／`once_per_customer`／`monthly_group`（同 `limit_group` 共用，每人每月一單，依台北時間的下單月份）。取消的單不算。
- `free_designate`：指定打手不收指定費。`rules`：完成條件（下單時抄到 `orders.rules`）。
- 顧客自己下的單，最多同時 3 筆「未付款或已回報未確認」且未取消、未結單。客服／老闆代建的不受限、也不佔額度。

## RPC（`supabase.rpc(名稱, {參數})`）
| 名稱與參數 | 回傳／說明 |
|---|---|
| `join_club(p_slug, p_nick, p_game_id, p_line_id)` | 俱樂部 id。註冊後、下單前先呼叫；也用來改自己的暱稱等。停用帳號會被拒 |
| `apply_staff(p_club, p_roles, p_note)` | 申請 id；p_roles ⊆ player, cs, accountant |
| `review_application(p_id, p_approve, p_roles, p_player_id)` | 老闆；p_roles null = 照申請的 |
| `set_member_roles(p_club, p_user, p_roles, p_player_id)` | 老闆；整組取代。回傳打手 id 或 null |
| `set_member_active(p_club, p_user, p_active)` | 老闆；客服限純顧客 |
| `reset_password(p_club, p_user, p_new_password)` | 至少 8 字；客服限純顧客 |
| `link_walkin(p_club, p_walkin_customer_id, p_user_id)` | 客服／老闆；回傳合併後的顧客 id |
| `update_my_profile(p_club, p_bio, p_tags, p_shifts, p_photo_path)` | 打手本人 |
| `mark_notifications_read(p_club, p_ids)` | p_ids = null 為全部 |
| `quote_order(p_club, p_input)`（免登入） | `{team_size, amounts, fees, addons, addon_total, due, hours, rules, free_designate, limit:{kind, available, reason}}` |
| `busy_hours(p_club, p_date)`（免登入） | `player_id, from_hour, to_hour` |
| `create_order(p_club, p_input)` | `{id, order_no, due}` |
| `report_payment(p_order, p_text, p_images)` | |
| `confirm_payment(p_order)` | 實收金額 |
| `update_order_finance(p_order, p_patch)` | p_patch：`received, extra_total, pay_status, pay_method_id, note` |
| `assign_slot(p_order, p_slot, p_player)` | p_slot 0/1；p_player null = 移除 |
| `cancel_order(p_order)`、`set_order_status(p_order, p_status)` | |
| `post_to_hall(p_order, p_amount, p_note, p_solo)`、`recall_from_hall(p_order)` | |
| `hall_list(p_club)` | 打手的大廳卡片（含扣抽成後可拿、不能接的原因） |
| `claim_slot` / `claim_and_wait` / `fill_slot` / `claim_solo` / `withdraw_slot`（`p_order`） | |
| `invite_teammate(p_order, p_mate)`、`respond_invite(p_order, p_accept)`、`cancel_invite(p_order, p_slot)` | |
| `start_order(p_order)`、`report_done(p_order, p_actual, p_note, p_images, p_result)` | 截圖 1～3 張；p_result 選填 JSON 物件，例 `{"actual_value":"750W","big_red":1}` |
| `confirm_done(p_order)`、`raise_dispute(p_order, p_reason, p_images)`、`resolve_dispute(p_order, p_result, p_note)` | p_result：`完成`／`取消／退款` |
| `add_tip(p_order, p_parts, p_method, p_report)`、`confirm_tip(p_tip)` | p_parts 依位置順序，例 `[70,30]` |
| `add_ratings(p_order, p_ratings)` | `[{"player_id","skill","voice","emotion","overall","comment"}]`，只放有填的打手 |
| `rating_summary(p_club)` | 公開：每位打手的 rating_count、四項平均、average（四項平均） |
| `ledger(p_club, p_from, p_to)`、`revenue_summary(p_club, p_month)` | 月份 `YYYY-MM` |
| `payroll(p_club, p_month)`、`payroll_detail(p_club, p_month, p_player)`、`mark_paid(p_club, p_month, p_player, p_user)` | 薪資表：`share`（訂單分潤，含加給）、`fixed_pay`、`total`。非會計／老闆只拿得到自己的 |
| `order_contact(p_order)` | `nick, game_id, line_id, phone`（依身分給） |
| `auto_complete_due()` | 只給排程 |

`p_input`：`{plan_id, sub_plan_id, qty, team_size, player_ids:[id|null], addon_ids:[], date:"YYYY-MM-DD", start:"HH:00", note, pay_method_id}`。
`date` 是營業日，凌晨時段算前一天（`01:00` = 該營業日的 25 點）。客服／老闆代客下單多帶 `customer_id` 或 `customer_nick`＋`customer_phone`，可帶 `designate:[bool]`、`due_override`。

截圖路徑固定為 `<club_id>/<order_id>/檔名`（bucket `order-shots`）；打手照片 `<club_id>/players/<player_id>/檔名`（bucket `public-images`）。

## 跑測試
```bash
./local/run_tests.sh      # 需要 Postgres 16 與 Node；PGBIN、PGTEST_PORT、DEMO_SRC 可覆寫
```
金額的預期值取自展示版 `test.js`（750、1380、850、1410、抽成 104＋144）。另外測試會直接載入展示版 `orders.js`，用同樣輸入比對報價（72 組）、分攤與抽成進位（400 組隨機）、整條結單＋小費流程。找不到展示版原始碼時，這些比對會顯示 SKIP 或略過。

## 之後套到真的 Supabase
1. Authentication：開啟 Email 登入、**關閉 Confirm email**，最短密碼設 8。
2. SQL Editor 依序執行 `migrations/*.sql`，再跑 `80_storage.sql`、`90_cron.sql`。
3. 執行 `seeds/clubs.sql`（抽成預設 18%）。收款方式要老闆在後台新增，否則顧客無法下單。
4. 老闆先在網站註冊，再手動設定：
   ```sql
   insert into memberships (club_id, user_id, roles)
   select c.id, u.id, '{customer,owner}' from clubs c, auth.users u
   where c.slug in ('lc', 'mami') and u.email = '09XXXXXXXX@phone.invalid'
   on conflict (club_id, user_id) do update set roles = excluded.roles, active = true;
   ```
   之後老闆登入時一樣呼叫 `join_club`（建立自己的顧客資料，身分不變）。
5. API 設定只公開 `public` schema（預設值），不要把 `app` 加進去。
6. **上線前要在真環境驗證**：(a) Supabase 接受 `@phone.invalid` 這種信箱註冊；(b) `reset_password` 能寫入 `auth.users`，重設後新密碼可登入（`crypt`／`gen_salt` 在 `extensions` schema）。重設密碼不會登出對方已開著的連線。
7. 以後新增 migration 時，新表要自己 `revoke` 再 `grant` 並開 RLS，新函式要 `revoke execute ... from public, anon, authenticated`（Supabase 預設全開）。
