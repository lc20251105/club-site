# 俱樂部網站資料庫（階段 A）

一個 Supabase 專案服務兩家俱樂部，資料以 `club_id` 分開。前端只能讀表（依 RLS），訂單與錢的寫入一律呼叫 RPC。

## 檔案
- `migrations/01～39`：依檔名順序套用（建表、權限判斷、RLS、內部函式、RPC、授權、Realtime、前端用的版本號與帳號清單）
- `12_frontend.sql`：`club_version(p_club)`（每俱樂部一個資料版本號，前端每幾秒問一次「有沒有變」，非成員回 -1）、`account_list(p_club)`（老闆看全部、客服只看純顧客、會計只看員工且不含電話；帳號管理與薪資設定用）
- `13_ratings.sql`：陪陪評分表（取代單一星數與 `add_review`）。`reviews` 改存 `skill`（技術）、`voice`（聲音）、`emotion`（情緒價值）、`overall`（總滿意度）各 1～5 與 `comment`（意見）。RPC `add_ratings(p_order, p_ratings)`（顧客本人、已結單、該打手在單上、每單每人一份）、`rating_summary(p_club)`（公開，只有每位打手的平均與份數）。逐筆與意見只有該店老闆、客服、填寫的顧客讀得到
- `14_wallet.sql`：儲值（辦卡）。`wallet_plans`（老闆直接增刪改）、`wallets`（本金、贈送金分開）、`wallet_topups`（儲值申請）、`wallet_txns`（只增不改的流水帳）；後三張前端只能讀（本人、客服、會計、老闆），變動一律經函式並鎖列，不會變負數。RPC：`request_topup`（顧客）、`confirm_topup`／`reject_topup`／`staff_topup`／`wallet_cash_refund`／`wallet_adjust`（會計、老闆）、`money_summary`／`cash_rows`（現金收入與營業額分開算）。`create_order` 多了 `pay_with_wallet`（整筆付清，先扣本金）。儲值單取消／退款時自動原路退回一次；實收與付款方式不能手改，指定費取消時差額自動退回餘額。儲值付款截圖路徑 `<club_id>/topups/<customer_id>/檔名`
- `15_customers.sql`：`customer_list(p_club)`、`customer_orders(p_club, p_customer)`（老闆、會計、客服）
- `16_half_hours.sql`：時數與開始時間以半小時為單位（`13.5` = 13:30）；`club_settings.long_order_hours`（長單門檻，預設 8）、`sub_plans.hours_is_minimum`（「預估至少」）、`orders.reserved_hours`／`is_long`／`hours_min`
- `17_expiry_and_fee.sql`：儲值期限（`wallet_plans.valid_days`、`wallet_topups.valid_days`、`wallets.expires_at`、RPC `wallet_set_expiry`）與「指定費是否抽成」（`club_private.fee_commissioned`），規則見下面兩節
- `18_player_categories.sql`：打手分類由老闆自訂（`set_player_categories`）
- `19_pay_adjustments.sql`：手動加薪／扣薪（`pay_adjustments`）；`payroll` 多一欄 `adjust`，`revenue_summary` 一併扣掉
- `20_customer_edit_order_delete.sql`：員工修改顧客資料（`update_customer`）、暱稱等不得等於密碼、老闆刪除訂單（`delete_order`、`order_deletions`），規則見「修改顧客資料與刪除訂單」
- `21_accountant_pay_owner_only.sql`：會計的薪水只有老闆能調整
- `22_flash_sale.sql`：限時特價（`flash_sales`），規則見「限時特價」
- `23_auto_complete_hours.sql`：自動完成時數由老闆設定（`club_settings.auto_complete_hours`，1～168，預設 24）；`auto_complete_due` 依各店的值
- `24_relay.sql`：接力（中途換打手），規則見「接力」
- `25_overdue.sql`：逾時沒回報結單，規則見「逾時沒回報」
- `26_payment_report_switch.sql`：「客人匯款回報」開關（`club_settings.payment_report_enabled`），規則見「客人匯款回報開關」
- `27_confirm_switch.sql`：「結單要顧客確認」開關（`club_settings.customer_confirm_required`），規則見「結單要顧客確認」
- `28_feature_switches.sql`：官方 LINE 連結（`club_settings.line_url`）與功能開關（`club_settings.feat_*`），規則見「功能開關」
- `29_cancel_refund.sql`：已付款的單顧客不能自行取消（`order_bills.money_received`）、老闆「退款並取消」，規則見「取消與退款」。要在換上新版前端之前跑
- `30_duo_default.sql`：預設雙護（`club_settings.default_duo`、`sub_plans.allow_solo`／`price_solo`），規則見「預設雙護與單護」。**要和新版前端一起上**
- `31_open_rules.sql`：可調規則（`club_settings.rules`），規則見「可調規則」。要在換上新版前端之前跑
- `32_profile_phone.sql`：顧客改自己的資料（`update_my_customer`）、老闆更換顧客手機號碼（`change_account_phone`），見「帳號與登入」。要在換上新版前端之前跑
- `33_purchase_limits_music.sql`：每個帳號限購（`sub_plans.limit_count`／`limit_period`／`new_only`）、限時特價每帳號次數、背景音樂的 `public-media` 空間，見「限購」「限時特價」「背景音樂」。要在換上新版前端之前跑
- `34_age_featured.sql`：打手年齡下限改成可調規則（拿掉固定 18）、年齡可不公開（`player_ages`）、首頁「現在推薦」（`featured_items`、`feat_featured`），見「打手年齡」「現在推薦」。要在換上新版前端之前跑
- `35_featured_reorder.sql`：「現在推薦」拖拉排序用的 `reorder_featured(p_club, p_ids)`（老闆限定，一次寫好全部順序）。**要在換上新版前端之前跑**，沒跑的話推薦排序會存不進去（畫面跳錯誤並還原）
- `36_solo_only.sql`：子方案「只能單護」（`sub_plans.solo_only`）
- `37_commission_tiers.sql`：抽成級距（`club_private.tier_on`／`tiers`、`sub_plans.tier_count`、RPC `retier`／`tier_status`），規則見「抽成級距」。預設關閉。**要在換上新版前端之前跑**（沒跑的話後台「設定」會存不進去）
- `39_permissions.sql`：權限表（老闆勾選客服、會計能用哪些後台頁），見「權限表」。
- `38_accountant_manage.sql`：老闆可讓會計管理打手／方案（39 起改由權限表決定）。**要在換上新版前端之前跑**（沒跑的話後台「設定」打開這兩項會存不進去）。會自己更新已套用的 `app.can_write_public_image`，不用重跑 `80_storage.sql`
- `seeds/clubs.sql`：兩家俱樂部（`lc`、`mami`）與初始菜單（各 20 個子方案），可重複執行、不覆蓋已改過的資料
- `80_storage.sql`、`90_cron.sql`：只在真的 Supabase 跑
- `local/`：本機模擬（`00_local_shim.sql` **不可**套到 Supabase）與測試

## 資料表
| 表 | 內容 | 誰讀得到 |
|---|---|---|
| clubs / club_settings | 名稱、標語、LINE、外觀、營業時段 | 所有人 |
| club_private | 抽成 %、抽成說明 | 老闆、會計 |
| plans / sub_plans / addons / payment_methods | 方案與收款方式 | 所有人（下架的只有員工） |
| featured_items | 首頁「現在推薦」 | 顧客只讀得到未到期、方案上架中、功能開啟的；老闆看全部並直接增刪改 |
| player_ages | 打手實際年齡（由 `players.age` 的觸發器寫入） | 員工、本人 |
| flash_sales | 限時特價 | 進行中與即將開始的所有人可讀；老闆看全部；寫入只走 RPC |
| players | 打手公開檔案、時薪、指定費、班表 | 所有人（未上架：員工與本人） |
| player_private | 打手綁定帳號、個人抽成 | 老闆、會計、本人 |
| memberships | 每人在每家的身分（`roles` 陣列，一定含 customer）與啟用狀態 | 本人（啟用中）、老闆 |
| staff_applications | 員工申請 | 本人、老闆 |
| member_pay / pay_entries | 固定薪資設定／每月時數或單數 | 本人、會計、老闆（會計與老闆可直接寫） |
| self_assign_log | 把單派給自己的紀錄 | 老闆 |
| account_audit | 身分、停用、重設密碼、來客合併、修改顧客資料紀錄 | 老闆 |
| order_deletions | 已刪除訂單：單號、下單時間、金額、顧客 id、刪除者、時間、原因（不含暱稱） | 老闆、會計 |
| customers | 暱稱、遊戲 ID、LINE、電話 | 本人、客服、會計、老闆 |
| orders | 訂單主體、回報、爭議（不含金額） | 顧客本人、該單打手、員工、大廳開放中的單（打手） |
| order_bills | 應收、加購、付款狀態與回報、備註 | 顧客本人、員工 |
| order_finance | 實收、抽成、分潤、加給、經手人 | 會計、老闆 |
| order_slots | 打手位置、位置金額、指定費、懸賞、邀請 | 同 orders |
| slot_finance | 該位置抽成 %、抽成、分潤、小費 | 會計、老闆、該位置打手 |
| bounties | 搶單中的單 | 員工、打手 |
| order_events | 時間軸（`internal=true`：延長、逾時、解除鎖定） | 顧客本人、該單打手、員工；internal 的顧客看不到 |
| tips | 小費 | 顧客本人、會計、老闆 |
| slot_members | 接力位置的參與者（`seq` 0＝原打手）；沒接力的位置沒有列。`order_slots.player_id`＝目前拿著位置、負責回報的人 | 同 order_slots |
| slot_member_contribs | 各參與者「打了多少（萬）」`contribution`（null＝沒填）、交接備註 | 員工、該單打手（顧客看不到） |
| slot_member_finance | 各參與者的抽成 %（加入時凍結）、分到的實收、抽成、分潤、懸賞加給、手動加給、小費、免抽指定費；`slot_finance` 存整個位置的合計 | 老闆、會計、本人 |
| contribution_log | 「打了多少」每次變動：誰、何時、位置、誰的值、舊→新 | 老闆 |
| slot_overdue | 位置的延長期限 `extended_until`、已通知的期限、手動解除的人與時間 | 老闆、客服、拿著位置的打手 |
| reviews | 陪陪評分表（每單每打手一份：四項分數＋意見） | 該店老闆、客服、填寫的顧客；公開只有 `rating_summary` 的平均 |
| pay_adjustments | 手動加薪（正）／扣薪（負）：月份、金額、原因、建立與作廢的人和時間；只能新增與作廢 | 會計、老闆（員工經 `my_pay_adjustments` 看自己未作廢的） |
| payouts / expenses | 發薪紀錄／支出 | 會計、老闆（打手看得到自己的發薪） |
| notifications | 通知（每位收件人一列） | 本人 |

## 可調規則（`club_settings.rules`）
- jsonb，只放和預設不同的鍵；沒放的鍵由 `app.rule_defaults()` 補（前端 `store.js:RULE_DEFAULTS` 要一起改）。預設值＝套用 31 之前的行為，套用本檔不改任何資料。
- 只有該店老闆能改（`club_settings` 的更新 policy）。觸發器 `app.check_rules` 擋不認得的鍵、型別與範圍；函式裡用 `app.rule_int`／`rule_bool`／`rule_text`／`rule_list` 讀。
- 鍵、預設值、改掉後的行為：`../web/功能開關清單.md`。
- 31 重新定義了 `create_order`、`cancel_order`、`refund_preview`、`refund_and_cancel`、`report_payment`、`report_done`、`report_issue`、`request_topup`、`add_tip`、`add_relay`、`withdraw_slot`、`order_contact`、`app.guard_locked`；之後要改這些函式，請從 31 的版本改起。
- `cs_refund` 開啟時，客服走 `refund_and_cancel` 只會做「標記已退款、實收歸零」；`update_order_finance` 仍限會計與老闆。
- 加新規則：`app.rule_defaults()`、`app.check_rules()`、要執行它的函式、`store.js:RULE_DEFAULTS`、`manage.js:RULE_FIELDS`，再加一條測試。

## 打手年齡
- `rules.player_min_age`（0～99，預設 0＝不限）：觸發器 `app.player_age` 在新增或改 `players.age` 時檢查（0～99、不得低於下限），年齡可不填。既有資料不檢查，下次改年齡才會擋。
- `rules.show_player_age`（預設 true）：false 時 `players.age` 一律是空的（訪客、顧客拿不到），實際值在 `player_ages`（員工與本人可讀）。切回 true 由 `app.sync_player_age` 抄回去。寫入一律寫 `players.age`。
- 直接用 SQL 改資料也會經過這兩個觸發器；不要直接寫 `player_ages`。

## 現在推薦（`featured_items`）
- 寫入方式和方案相同：直接寫表，policy 限該店老闆。`sub_plan_id` 空＝整個方案。每店最多 12 項（含已到期），備註最多 30 字。
- 排序：`reorder_featured(p_club, p_ids)`（`35`）只有該店老闆能呼叫；`p_ids` 要剛好是本店全部項目（含已到期），缺、多、重複或混到別家就整批不動。
- 刪掉方案或子方案會一起刪（外鍵 cascade）；下架方案、超過 `ends_at`、`feat_featured` 關閉時，顧客讀不到。關閉時不能新增。

## 雙人平分與時數
- 以下「雙護總價」指 `default_duo` 關閉時的 `price_duo`；預設雙護的店看下一節。
- **雙人金額**：`雙護總價 × 數量` 平分給兩個位置；除不盡時多出的 1 元給位置 1（例：$1,001 → 501＋500），兩個位置加起來一定等於總價。抽成之後各位置照常計算；指定費加在被指定的那個位置。種子菜單的雙護總價＝單人價。計時單不受影響（各打手時薪 × 時數）。
- **預估時數**：`每單位時數 × 數量`，無條件進位到半小時，最少 0.5。種子值的算法是每 700W 半小時（依保底／上限），#1、#17、#19 沒有可換算的數字，用暫估值 1、2、1（1 把）／3（4 把）小時。
- **長單**：預估時數超過俱樂部的門檻時，只卡住開始後「門檻」那麼長的時段（撞單、班表、營業時間都只看這一段）；後續場次由客服另外跟顧客約，系統不排。
- 營業時間、班表、預約開始時間都只能是 :00 或 :30。

## 預設雙護與單護
- `club_settings.default_duo`（預設 `true`，含套用 30 時既有的兩家與新開的店；只有老闆能改）。實際生效還要 `feat_duo` 開著（`app.duo_default`）。
- **生效時**：`sub_plans.price`＝雙護價（兩位合計，原本的菜單價原封不動），平分給兩個位置（奇數 1 元給位置 1），指定費加在被指定的位置。`price_duo`／`allow_duo` 不使用（值保留）。下單／試算沒帶 `team_size` 就是 2。
- **單護**：`allow_solo`（預設 `false`）＋`price_solo`（整數 > 0，另訂的價錢）。沒勾的子方案 `team_size = 1` 一律回「這個項目只開放雙護（2 位打手），不能單護下單」，顧客、客服、老闆相同。一口價勾了卻沒填單護價，資料庫 trigger 擋下。
- **計時單**：雙護＝兩位打手時薪（未指定用基本時薪）相加 × 數量，不看 `allow_duo`；勾 `allow_solo` 才能 1 位，不需要 `price_solo`。
- **限時特價**：只換雙護價（特價要低於 `price`）。單護收 `price_solo`，不記特價、不占名額。
- **不生效時**（`default_duo=false` 或 `feat_duo=false`）：與套用 30 之前完全相同（`price`＝單人價；`feat_duo` 關閉時只能單人，收 `price`）。
- 例外（原本就有）：客服發懸賞時勾「可單獨接整單」的雙護單，打手可一個人接下整張（`claim_solo`），不受 `allow_solo` 限制。
- 套用 30 不改任何子方案價錢與訂單。若有一口價子方案的 `price_duo` 和 `price` 不同，套用時會出警告列出來：上線後雙護收 `price`。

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

## 抽成級距（`37`，預設關閉）
- 設定：`club_private.tier_on`、`tiers`（jsonb `[{"min":體驗單數,"pct":抽成}]`，最多 8 列、`min` 不重複、`pct` 0～100 最多兩位小數，觸發器 `app.check_tiers` 檢查；只有老闆能改）。`sub_plans.tier_count`＝算體驗單；`orders.tier_count` 在訂單成立時由觸發器依 `quota_sub` 凍結。
- `app.apply_tier(俱樂部, 打手, 月份)` 改該打手該月已結單的 `slot_finance`／`slot_member_finance.commission_pct`（級距，沒符合就用 `order_finance.base_rate`）並 `recalc`。有個人抽成、功能關閉、或該月已有 `payouts` 就不動。
- 觸發時機：訂單進出「已結單」或 `closed_at` 改變、已結單的單改派（兩個都是延後到交易結束的 constraint trigger）。同一打手同月用 advisory lock 排隊。
- RPC：`retier(p_club, p_month)`（老闆；回傳重算的筆數）、`tier_status(p_club, p_month)`（會計、老闆看全部，打手只看自己；關閉時回空）。
- 畫面規則與注意事項見 `../web/功能開關清單.md`「抽成級距」。

## 權限表（`39`）
- `club_settings.perms`（jsonb，形如 `{"cs":{"ledger":true},"accountant":{"dispatch":false}}`）只放和預設不同的格子；只有該店老闆能改，觸發器 `app.check_perms` 擋不認得的身分、頁面與非布林值。和 `rules` 一樣大家讀得到。
- 判斷：`app.can(俱樂部,'頁')`、`app.can_any`、`app.require_page`；訂單相關另有 `app.can_orders`、`app.reads_orders`。預設值在 `app.page_default`，前端 `store.js:PERM_DEFAULTS` 要一起改。
- 預設值＝套用 39 之前的行為。逐條對照與「仍看身分」的地方見 `權限盤點.md`。
- 39 把原本的 `rules.acct_players`／`acct_plans`（38）搬進 `perms.accountant.players`／`plans`，兩條規則移除。
- 會計拿到 `plans`：`plans`／`sub_plans`／`addons`／`featured_items`、限時特價、方案圖；拿到 `players`：打手資料、分類、打手照片。抽成欄位、`sub_plans.tier_count`（觸發器 `app.guard_tier_count`）、有綁定帳號／個人抽成／發薪紀錄的打手刪除（`app.guard_player_delete`）仍只有老闆。客服拿到這兩頁也一樣。
- 永遠只有老闆：身分審核與調整、更換手機號碼、設定、規則、權限表、外觀、網站文字、抽成、刪除訂單、已結單的修改。
- 加新頁面：`app.perm_pages`、`app.page_default`、`store.js:PERM_PAGES`／`PERM_DEFAULTS`、`admin.js:ROLE_TABS`，再加測試。

## 身分
一個帳號在同一家可同時有多個身分（例：打手＋客服）。**停用**（`active=false`）後，這家俱樂部的 RPC 與非公開資料全部拒絕，資料與舊帳保留。
公開資料（方案、打手、評價、`busy_hours`）任何人都讀得到，包含停用者。

下表的客服、會計兩欄是**預設值**；老闆可以在權限表逐頁調整（見「權限表」）。

| 能做的事 | 顧客 | 打手 | 客服 | 會計 | 老闆 |
|---|---|---|---|---|---|
| 下單、回報付款、確認、爭議、小費、評價 | ✓ | | | | |
| 代客下單、改狀態、取消任何單、裁定爭議、合併來客 | | | ✓ | | ✓ |
| 退款並取消 | | | | | ✓ |
| 指派、發／收懸賞、取消邀請 | | | ✓ | ✓ | ✓ |
| 搶單、邀請隊友、退單、開始、回報、改自介班表照片 | | ✓ | | | |
| 改帳、確認收款與小費、帳務表、營收、薪資設定、支出 | | | | ✓ | ✓ |
| 看自己的薪資 | | ✓ | ✓ | ✓ | ✓ |
| 重設密碼、停用帳號 | | | 只限純顧客 | | ✓ |
| 方案、打手（老闆可在權限表開給客服或會計） | | | 預設否 | 預設否 | ✓ |
| 設定、抽成、審核員工、改身分 | | | | | ✓ |
| 修改顧客暱稱／遊戲 ID／LINE ID | | | ✓ | | ✓ |
| 改自己的暱稱／遊戲 ID／LINE ID（右上角選單「修改資料」，只改這家俱樂部） | ✓ | ✓ | ✓ | ✓ | ✓ |
| 更換顧客手機號碼（＝登入帳號；顧客頁）。員工帳號不能這樣改 | | | | | ✓ |
| 刪除已取消且沒收過錢的訂單 | | | | | ✓ |

- 改動「已結單」的訂單（指派、改狀態、取消）只有老闆可以。
- 防弊：自己有接的單，非老闆不能裁定爭議；在「待顧客確認／有爭議」時也不能改狀態、取消、改派；不能自己把它改成已結單。
- 員工把單派給自己、代客下單指定自己、搶自己發的懸賞，都寫入 `self_assign_log` 與時間軸。

## 修改顧客資料與刪除訂單
- `update_customer` 的參數傳 null 代表不改。訂單本身沒有暱稱、遊戲 ID 的副本（畫面即時讀 `customers`）。改暱稱時一併換掉抄過舊暱稱的欄位：`reviews.nickname`、`order_events.actor`、`wallet_txns.actor`；打手名稱若和舊暱稱完全相同（由暱稱帶出來的）也一起改。
- **不會改到**的自由文字：`notifications.text`（儲值申請通知含暱稱）、`account_audit.detail`（合併來客紀錄含來客暱稱與電話）、各種備註。要清除得由管理者在 SQL Editor 處理。
- **隱私**：稽核紀錄與刪除紀錄都不存暱稱內容（舊暱稱可能是誤填的密碼），只記誰、何時、哪位顧客、改了哪些欄位。
- **暱稱≠密碼**：`join_club` 與 `update_customer` 由 `app.nick_is_password` 比對（比對出錯一律放行）。`update_customer` 只在呼叫者本來就能重設該帳號密碼（或就是本人）時比對，避免拿它猜員工密碼；因此客服改員工資料時不比對。改密碼（`updateUser`、`reset_password`）不檢查新密碼是否等於暱稱。
- **刪除訂單**：只有「已取消」且沒有任何金流（付款回報或確認、實收、儲值流水、小費、加給、結單後已發薪）的單。會連同時間軸、通知、派給自己的紀錄、評分一起刪除，無法復原。
- 刪單**不會刪 Storage 截圖**：`order-shots/<club_id>/<order_id>/` 底下的檔案（打手回報、爭議截圖）會留著，網站上沒有人再讀得到，需要時在 Supabase Storage 手動刪。

## 帳號與登入
- 登入用 Email＋密碼，Email 是 `<手機號碼>@phone.invalid`（例 `0912345678@phone.invalid`），不寄任何驗證。帳號的電話由伺服器從這裡取得，前端傳的不算。
- 電話沒驗證，所以註冊**不會**自動接手同號碼的「LINE 來客」資料；客服確認本人後用 `link_walkin` 合併。
- 員工：自己註冊 → `join_club` → `apply_staff` → 老闆 `review_application`。
- **改自己的資料**：`update_my_customer(p_club, p_nick, p_game_id, p_line_id)`，只改自己在該俱樂部的 `customers`；暱稱必填，遊戲 ID、LINE ID 傳空字串會清掉。和員工版 `update_customer` 共用 `app.update_customer_core`（暱稱≠密碼、舊暱稱副本一起換、稽核不記暱稱）。打手改自己的暱稱時，若打手名稱和舊暱稱相同也會跟著改，但不能改成別的打手的名字。
- **換手機號碼**：`change_account_phone(p_club, p_user, p_new_phone)`，只有該店老闆；對方在任何俱樂部有員工身分就拒絕（請由管理者在 SQL Editor 處理）。會改 `auth.users.email`、`auth.identities`、每家俱樂部的 `customers.phone`；密碼、訂單、儲值不變，LINE 來客資料不自動合併。已登入的裝置**不會被登出**。稽核（`change_phone`）只記號碼末三碼。

## 方案規則
- 限購見下一節「限購」。
- `free_designate`：指定打手不收指定費。`rules`：完成條件（下單時抄到 `orders.rules`）。
- 顧客自己下的單，最多同時 3 筆「未付款或已回報未確認」且未取消、未結單。客服／老闆代建的不受限、也不佔額度。

## 限購（每個帳號限購）
- 子方案欄位：`limit_count`（null＝不限購，否則 ≥1）、`limit_period`（`forever`／`day`／`week`／`month`）、`limit_group`（選填，同名的子方案共用已買次數；各自用自己的次數與期間判斷）、`new_only`（限首次下單的新客：這位顧客沒有任何未取消的訂單）。只有老闆能改。
- 期間看**下單時間**（台北）：天、週（週一起算）、月（1 號起算）。每期重新有 `limit_count` 次，沒用完不累積。
- 算次數：該顧客（`customers` 一列，各俱樂部分開）未取消的訂單，**數量 N 算 N 次**（計時單 1 小時算 1 次）。取消就還回來。記在訂單的 `quota_sub`（子方案）與 `quota_group`。已取消的單被員工改回其他狀態時，可能超過上限。
- `create_order` 先鎖住顧客（advisory lock）再數，同一帳號同時下單不會超過。
- 代客下單一樣受限；只有老闆能帶 `override_limit: true` 略過（寫一筆顧客看不到的時間軸紀錄）。新來客沒填手機時每次都是新的顧客資料，限購認不出來。
- RPC：`quote_order` 回傳 `limit`（`available`、`reason`、`remaining`、`next`…）；`my_purchase_limits(p_club)`（顧客自己各限購項目的狀態）。
- `limit_kind` 欄位已停用：寫入 `once_per_customer`／`monthly_group`（種子菜單、舊網頁）會由 trigger 翻成新欄位，欄位本身一律是 `none`。33 把舊資料轉換：`once_per_customer`＝永久 1 次、`monthly_group`＝每月 1 次（保留組名）；同一家把同一組名混用兩種時，永久那組改名加「（永久）」。「首單體驗」原本就是「這個項目每帳號一次」，不要求是新客。

## 背景音樂
- `club_settings.look`：`music_mode`（`builtin` 預設／`upload`／`off`）、`music_path`、`music_volume`（0～100，預設 50）。
- 音檔放 `public-media/<club_id>/music/`（公開讀、只有該店老闆能寫；8 MB；mp3／m4a／ogg／wav）。換檔案不會刪舊檔，需要時在 Supabase Storage 手動刪。
- 正式環境：bucket 與四個 policy 寫在 `migrations/33`（偵測到 `storage` schema 才執行，可重複執行），不在 `80_storage.sql`。專案的全域檔案大小上限要 ≥ 8 MB（Supabase 預設 50 MB）。

## 限時特價
- 一個特價掛在一個子方案上：`price`（低於原價）、`starts_at`／`ends_at`（可跨日）、`quota`（前 N 張單，null＝不限）、`label`（20 字內，預設「限時特價」）、`active`。同一子方案同時只能有一個「啟用中且還沒結束」的特價（已額滿也算，要先停用才能開新的）。計時單不能設（價錢來自打手時薪）。
- 用不用特價看**下單當下**的伺服器時間，和預約哪一天無關。條件：啟用、`starts_at ≤ now() < ends_at`、已用 < quota、特價仍低於目前原價。不符合就用原價，不會擋下單。
- 一張單占一個名額（不論數量）。`used`＝用了這個特價且未取消的訂單數，每次現算（沒有計數器）；取消的單自動還名額。`create_order` 先 `for update` 鎖住特價列再算價，同時搶最後一個名額只有一張拿到。已取消的單被員工改回其他狀態時保留原價錢，已用數可能超過 quota。
- 只換掉子方案的單價；指定費、加購照舊。雙護總價折掉和單人一樣的金額（雙護總價＝單人價時，結果就是特價）。預設雙護的店見「預設雙護與單護」。
- 訂單把 `flash_sale_id`、`flash_label`、`flash_price`、`flash_list_price` 記在 `order_bills`，金額照舊存在位置與帳單上，之後改特價或原價不影響舊單。
- `create_order` 的 `p_input.expected_total`（選填）＝畫面上的應付金額；和伺服器算的不同就整筆不成立（「特價已結束或名額已滿，價格已更新，請再確認一次」）。不帶就照伺服器算的收。
- 員工代客下單一樣套用；員工自己改了應收金額（`due_override`）的單不算用特價、不占名額。
- 有訂單用過（含已取消的單）的特價不能刪，只能停用。
- 每個帳號可用次數：`per_account_count`（null＝不限）與 `per_account_period`（同限購的四種期間）。數的是**訂單張數**（不論數量）：該顧客用了這個特價、未取消、在本期內下的單。用完仍可下單、收原價（`quote_order` 回 `flash_used_up`）；畫面金額過期時 `create_order` 回「你已用過本次特價…請再確認一次」。要連數量一起限，另外設子方案限購。
- RPC：`flash_sale_list(p_club)`（公開；含剩餘單數）、`save_flash_sale(p_club, p_id, p_sub, p_price, p_starts, p_ends, p_quota, p_label, p_active, p_per_account, p_period)`、`set_flash_sale_active(p_id, p_active)`、`delete_flash_sale(p_id)`（後三個限老闆）。`quote_order` 多回傳 `flash`。

## 客人匯款回報開關
- `club_settings.payment_report_enabled`（預設 `true`＝原本的行為；每家各自設定，只有老闆能改，在後台「設定」）。
- 關閉時：`report_payment`、`request_topup` 一律回「本店不需在網站回報匯款，請將明細傳至官方 LINE」。`add_tip` 仍可用來登記各打手的小費金額（不算匯款回報），但帶了回報內容（`p_report` 非空，舊網頁一定會帶）同樣被擋。
- 顧客畫面沒有回報按鈕與欄位，只顯示傳明細到官方 LINE 的說明（沿用網站文字 `pay.intro`、`topup.intro`、`tip.intro`；`report.intro`／`report.button` 不會出現），「已收款」對顧客顯示為「已付款」。
- 員工端：`confirm_payment` 本來就能從「未付款」直接確認（開或關都可以）。關閉時「待確認收款」列出所有沒取消的未付款訂單，分頁上顯示筆數。儲值用「顧客」頁的代客儲值（`staff_topup`）；小費照舊用 `confirm_tip` 確認。
- 切換不會改任何訂單：已回報的維持「已回報」、已申請的儲值仍可確認或退回。

## 結單要顧客確認
- `club_settings.customer_confirm_required`（預設 **`false`＝關閉**，套用 27 時既有的兩家也是關閉；每家各自設定，只有老闆能改，在後台「設定」）。
- **關閉**：`report_done` 在同一個交易裡直接結單（`app.complete`＋`app.recalc`，和 `confirm_done`／自動完成同一條路），時間軸記「打手回報完成，訂單直接結單」，操作者是打手。回報條件不變：單上任一位目前拿著位置的打手回報就算數，**雙人單也是第一位回報就整張結單**。結算截圖照樣必填。顧客的評分、小費照舊，只是回饋。接力單的打手結單後不能再填「打了多少」（只剩老闆能改）。
- **付款**：結單不檢查付款狀態（和原本的確認完成相同）。還沒收款就結單的單，實收與分潤是 0，會計之後 `confirm_payment` 才算出分潤；薪資月份看結單時間。
- **回報問題**：開關關閉時，顧客在結單後 72 小時內可用 `report_issue(p_order, p_text)`（每單最多 3 次），通知客服與老闆並記在時間軸；不改訂單狀態與金額，要取消由老闆照舊處理。
- **開啟**：原本流程（待顧客確認 → 確認／爭議／`auto_complete_hours` 到期自動完成）。
- 切換不改任何訂單：已在「待顧客確認／有爭議」的單照原流程走完。`auto_complete_hours` 在關閉時只影響這些舊單。

## 功能開關與官方 LINE 連結
- `club_settings` 的 `feat_hall`、`feat_wallet`、`feat_tips`、`feat_ratings`、`feat_flash`、`feat_relay`、`feat_overdue`、`feat_designate`、`feat_self_cancel`、`feat_duo`，預設全部 `true`；每家各自設定，只有老闆能改。伺服器用 `app.feature_on(p_club, 名稱)` 判斷。各開關停掉什麼、保留什麼見 `../web/功能開關清單.md`。
- 函式行為：關閉時寫入類 RPC 回「本店目前未開放…」；`rating_summary` 只給員工、`flash_sale_list` 只給老闆、`app.flash_for`（計價）與 `app.due_slots`（逾時）回空。
- `line_url`：選填，只接受 `https://line.me/`、`https://lin.ee/` 開頭、最多 200 字（資料庫 check 與前端都驗）。空白時前端用 `line_id` 組連結。

## 取消與退款
- **顧客自行取消**：只限完全沒付款、也沒回報的單（`pay_status='未付款'`、沒用儲值、實收 0），且「顧客自行取消」開著、單子還是「待確認」。否則回「已付款的訂單不能自行取消，請聯絡客服」。顧客讀不到實收，畫面靠 `order_bills.money_received`（`order_finance.received` 的 trigger 維護）。
- **客服／老闆取消**（`cancel_order`）照舊：客服可取消未結單的單，已結單限老闆。儲值單自動退回餘額；**匯款單只取消、不動款項**（實收仍算在營收），要另外退款。
- **退款並取消**（`refund_and_cancel(p_order, p_reason)`，限老闆）：有回報、實收或未退的儲值扣款，且未取消的單。同一交易內先 `cancel_order`，匯款單再 `update_order_finance` 標記已退款（實收歸零、備註留原收）。營收、抽成、分潤歸零，特價名額退回；匯款要自己轉回給顧客。已結單的單分潤（含小費、加給）從薪資移除，發薪紀錄不改（薪資表會顯示「多發」）；`refund_preview` 回傳該月已標記發薪的打手供畫面提醒。原因（≤100 字）記在時間軸並通知顧客，**顧客看得到**。
- 會計／老闆仍可在帳務表只把付款狀態改成「已退款」（不取消訂單）。匯款的已結單只改付款狀態時，懸賞、加給、小費仍會留在分潤；要整張移除請用「退款並取消」。

## 接力（中途換打手）
- 客服／老闆對「已排定、進行中、待顧客確認、有爭議」的單，在某個位置 `add_relay` 加接手打手；原打手留在單上，位置改由接手者持有（只有他能回報）。每個位置最多 4 人、同一人在一張單只能出現一次。接力過的位置不能改派或退單，只能 `remove_relay` 撤掉最後一位。交棒的人之後的時段視為有空。
- `set_contribution`：打手只能填自己的、且結單前；客服、老闆可改任何人的；結單後只有老闆能改（重算分帳並記 `contribution_log`）。數字 ≥ 0、最多兩位小數。
- **分帳**：位置金額按「打了多少」比例分成整數，尾差給原打手；每人用自己的抽成 %。全部沒填或合計 0 → 平分；只有部分人沒填 → 沒填的以 0 計。指定費整筆給原指定的打手；搶單加給與手動加給按比例分。結單時有人沒填會通知客服、老闆。
- 小費逐人填（`add_tip` 的 `p_parts` 依位置、再依接手順序展開）。評分只給目前持有位置的打手。薪資與業績的單數：每位參與者各算 1 單。
- 結單後改比例若該月已發薪：照樣重算，`set_contribution` 回傳 `{"paid":[名字]}`、畫面提醒；**不會改已有的發薪紀錄**，差額自行用手動加扣處理。

## 逾時沒回報
- 預計結束＝`orders.ends_at`（開始＋預估時數）。長單（`is_long`）沒有固定結束時間，不列入。
- 過了預計結束，打手可選「回報結單」（忘了按開始的「已排定」單也能回報）或「還沒打完，繼續打」（`extend_slot`，1～480 分鐘，次數不限），期限到會再問。
- 超過 `max(預計結束, extended_until)`＋`overdue_grace_minutes`（老闆設定，0～600，預設 30）仍沒動作＝逾時：派單台警示（只有老闆、客服），該打手在這家俱樂部**不能接任何新單**（搶單、邀請、懸賞、指派、顧客指定預約）；老闆可強制指派，客服不行。回報、繼續打、或員工「解除鎖定」（`unlock_overdue`，預設再給 60 分鐘）後立刻解鎖。鎖定是呼叫當下由資料算的，不等排程。
- 逾時的「已排定」單打手不能自己退單。
- 通知由 `flag_overdue()` 發（老闆、客服、打手；每次逾時一次），`auto_complete_due()` 會順便呼叫它，所以**不需要新的排程**。
- 套用 25 時，已經過預計結束的舊單（已排定／進行中、非長單）會先給 24 小時，不會一上線就鎖人。

## RPC（`supabase.rpc(名稱, {參數})`）
| 名稱與參數 | 回傳／說明 |
|---|---|
| `join_club(p_slug, p_nick, p_game_id, p_line_id)` | 俱樂部 id。註冊後、下單前先呼叫；也用來改自己的暱稱等。停用帳號會被拒；三個欄位不能和密碼一樣 |
| `update_customer(p_customer, p_nick, p_game_id, p_line_id)` | 老闆、客服；null = 不改；暱稱 1～30 字，其餘最多 40 字 |
| `delete_order(p_order, p_reason)` | 老闆；只限已取消且沒收過錢的單；p_reason 選填、最多 100 字 |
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
| `report_payment(p_order, p_text, p_images)` | 「客人匯款回報」關閉時一律拒絕（`request_topup` 同） |
| `confirm_payment(p_order)` | 實收金額 |
| `update_order_finance(p_order, p_patch)` | p_patch：`received, extra_total, pay_status, pay_method_id, note` |
| `assign_slot(p_order, p_slot, p_player)` | p_slot 0/1；p_player null = 移除 |
| `cancel_order(p_order)`、`set_order_status(p_order, p_status)` | 顧客只能取消沒付款的單 |
| `refund_and_cancel(p_order, p_reason)`、`refund_preview(p_order)` | 老闆；回傳 `{paid:[已發薪打手名]}` |
| `post_to_hall(p_order, p_amount, p_note, p_solo)`、`recall_from_hall(p_order)` | |
| `hall_list(p_club)` | 打手的大廳卡片（含扣抽成後可拿、不能接的原因） |
| `claim_slot` / `claim_and_wait` / `fill_slot` / `claim_solo` / `withdraw_slot`（`p_order`） | |
| `invite_teammate(p_order, p_mate)`、`respond_invite(p_order, p_accept)`、`cancel_invite(p_order, p_slot)` | |
| `start_order(p_order)`、`report_done(p_order, p_actual, p_note, p_images, p_result)` | 截圖 1～3 張；p_result 選填 JSON 物件，例 `{"actual_value":"750W","big_red":1}` |
| `report_issue(p_order, p_text)` | 顧客本人；只在「結單要顧客確認」關閉時、結單 72 小時內 |
| `confirm_done(p_order)`、`raise_dispute(p_order, p_reason, p_images)`、`resolve_dispute(p_order, p_result, p_note)` | p_result：`完成`／`取消／退款` |
| `add_tip(p_order, p_parts, p_method, p_report)`、`confirm_tip(p_tip)` | p_parts 依位置順序，例 `[70,30]` |
| `add_ratings(p_order, p_ratings)` | `[{"player_id","skill","voice","emotion","overall","comment"}]`，只放有填的打手 |
| `rating_summary(p_club)` | 公開：每位打手的 rating_count、四項平均、average（四項平均） |
| `ledger(p_club, p_from, p_to)`、`revenue_summary(p_club, p_month)` | 月份 `YYYY-MM` |
| `payroll(p_club, p_month)`、`payroll_detail(p_club, p_month, p_player)`、`mark_paid(p_club, p_month, p_player, p_user)` | 薪資表：`share`（訂單分潤，含加給）、`fixed_pay`、`adjust`（手動加扣）、`total`＝三者相加（可能為負）。非會計／老闆只拿得到自己的 |
| `add_pay_adjustment(p_club, p_player, p_user, p_month, p_amount, p_reason)`、`void_pay_adjustment(p_id)` | 會計、老闆；打手帶 p_player、其他員工帶 p_user。金額非 0、絕對值 ≤ 1,000,000，原因 1～100 字；會計不能加扣或作廢自己的 |
| `pay_adjustments_list(p_club, p_month)` | 會計、老闆；含作廢紀錄、建立與作廢者名稱 |
| `my_pay_adjustments(p_club, p_month)` | 員工本人、不含作廢；p_month 省略＝最近 50 筆 |
| `order_contact(p_order)` | `nick, game_id, line_id, phone`（依身分給） |
| `add_relay(p_order, p_slot, p_player, p_note)`、`remove_relay(p_order, p_slot)` | 客服、老闆 |
| `set_contribution(p_order, p_slot, p_player, p_value)` | 打手（自己）、客服、老闆；p_value null＝清空；回傳 `{paid:[名字]}` |
| `extend_slot(p_order, p_slot, p_minutes)` | 拿著位置的打手，過了預計結束才能用；回傳新期限 |
| `unlock_overdue(p_order, p_slot, p_minutes)` | 客服、老闆；p_minutes 預設 60 |
| `overdue_list(p_club)`、`my_due_slots(p_club)` | 老闆客服的警示清單／打手自己過了預計結束的位置 |
| `auto_complete_due()` | 只給排程；依各店時數自動結單，並呼叫 `flag_overdue()` |
| `flag_overdue()` | service_role；記錄逾時並發通知 |

`p_input`：`{plan_id, sub_plan_id, qty, team_size, player_ids:[id|null], addon_ids:[], date:"YYYY-MM-DD", start:"HH:00", note, pay_method_id}`。
`date` 是營業日，凌晨時段算前一天（`01:00` = 該營業日的 25 點）。客服／老闆代客下單多帶 `customer_id` 或 `customer_nick`＋`customer_phone`，可帶 `designate:[bool]`、`due_override`。

截圖路徑固定為 `<club_id>/<order_id>/檔名`（bucket `order-shots`）；打手照片 `<club_id>/players/<player_id>/檔名`（bucket `public-images`）。

## 跑測試
```bash
./local/run_tests.sh      # 需要 Postgres 16 與 Node；PGBIN、PGTEST_PORT、DEMO_SRC 可覆寫
```
金額的預期值取自展示版 `test.js`（750、1380、850、1410、抽成 104＋144）。另外測試會直接載入展示版 `orders.js`，用同樣輸入比對報價（72 組）、分攤與抽成進位（400 組隨機）、整條結單＋小費流程。找不到展示版原始碼時，這些比對會顯示 SKIP 或略過。

## 之後套到真的 Supabase
1. Authentication：開啟 Email 登入、**關閉 Confirm email**，最短密碼設 8。使用者自己「修改密碼」走 Supabase Auth 的 `updateUser`，若開了 Secure password change，登入超過一段時間會要求重新登入。
2. SQL Editor 依序執行 `migrations/*.sql`（01～39；`39_permissions.sql` 要在換上新版前端**之前**跑（沒跑的話後台「設定」會存不進去；已套用過 `80_storage.sql` 的專案，39 會自己更新 `app.can_access_shot`）；`38` 要在換上新版前端之前跑；`36`、`37` 同樣要在換上新版前端之前跑；`33`～`35` 依序在換上新版前端之前跑；`29`～`32` 同樣要在換上新版前端之前跑；`28_feature_switches.sql` 一定要在換上新版前端**之前**跑，否則「設定」會存不進去；`27_confirm_switch.sql` 要在換上新版前端之前跑，跑完兩家都是「不需顧客確認」；`26_payment_report_switch.sql` 要在換上新版前端之前跑；`23_auto_complete_hours.sql`、`24_relay.sql`、`25_overdue.sql` 依序在換上新版前端**之前**跑；`24` 會自己更新已套用的 `app.can_access_shot`，不用重跑 `80_storage.sql`；`22_flash_sale.sql` 要在換上新版前端之前跑；已上線的專案只要補跑還沒跑過的，`19_pay_adjustments.sql`、`20_customer_edit_order_delete.sql` 要在換上新版前端之前跑），再跑 `80_storage.sql`、`90_cron.sql`（已上線的專案不用重跑；原本的 `auto-complete-due` 排程要確認還在：`select * from cron.job;`，沒有就跑 `90_cron.sql`）。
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
   (c) 換手機號碼（`32`）：本機的 Auth 是假的，上線前要用測試帳號在真環境跑一次——函式能寫 `auth.users` 與 `auth.identities`；新號碼＋原密碼可登入、舊號碼不行；`auth.identities` 的 `identity_data->>'email'` 與 `email` 已換；舊號碼可以重新註冊成另一個新帳號。
7. 以後新增 migration 時，新表要自己 `revoke` 再 `grant` 並開 RLS，新函式要 `revoke execute ... from public, anon, authenticated`（Supabase 預設全開）。
