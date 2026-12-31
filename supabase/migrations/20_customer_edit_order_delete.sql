-- 20 員工修改顧客資料、暱稱不得等於密碼、老闆刪除沒收過錢的已取消訂單。
-- 隱私規則：任何紀錄都不存暱稱文字（舊暱稱可能是誤填的密碼）。

/* ── 暱稱＝密碼？只給伺服器內部用。比對失敗（任何錯誤）一律當作「不是」，不擋人。
      crypt 和 reset_password 一樣靠 search_path 找（Supabase 在 extensions schema） ── */
create function app.nick_is_password(p_user uuid, p_text text) returns boolean
language plpgsql stable security definer set search_path = public, extensions, pg_temp as $$
declare h text;
begin
  if p_user is null or coalesce(p_text, '') = '' then return false; end if;
  select encrypted_password into h from auth.users where id = p_user;
  if coalesce(h, '') = '' then return false; end if;
  h := regexp_replace(h, '^\$2[by]\$', '$2a$');   -- pgcrypto 只認 2a／2x；2b、2y 算法相同
  return crypt(p_text, h) = h;
exception when others then
  return false;
end $$;
revoke execute on function app.nick_is_password(uuid, text) from public, anon, authenticated;

/* 與 09 相同，多了「三個欄位都不能和自己的密碼一樣」（原樣與去頭尾空白都比） */
create or replace function public.join_club(p_slug text, p_nick text default null, p_game_id text default null, p_line_id text default null)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_club uuid; v_phone text;
begin
  if auth.uid() is null then perform app.deny(); end if;
  select id into v_club from clubs where slug = p_slug;
  if v_club is null then perform app.fail('找不到俱樂部'); end if;
  if exists (select 1 from memberships where club_id = v_club and user_id = auth.uid() and not active) then
    raise exception '帳號已停用，請聯絡客服' using errcode = '42501'; end if;
  if exists (select 1 from unnest(array[p_nick, p_game_id, p_line_id]) v
             where app.nick_is_password(auth.uid(), v) or app.nick_is_password(auth.uid(), btrim(v))) then
    perform app.fail('暱稱、遊戲 ID、LINE ID 不能和密碼一樣'); end if;
  insert into memberships (club_id, user_id) values (v_club, auth.uid()) on conflict (club_id, user_id) do nothing;
  v_phone := coalesce(app.account_phone(auth.uid()), '');
  -- 電話沒有驗證，所以不自動接手同號碼的來客資料（客服用 link_walkin）
  insert into customers (club_id, user_id, phone) values (v_club, auth.uid(), v_phone) on conflict (club_id, user_id) do nothing;
  update customers set phone = v_phone,
    nick = left(coalesce(nullif(btrim(p_nick),''), nick), 30),
    game_id = left(coalesce(nullif(btrim(p_game_id),''), game_id), 40),
    line_id = left(coalesce(btrim(p_line_id), line_id), 40)
  where club_id = v_club and user_id = auth.uid();
  return v_club;
end $$;

/* ── 老闆、客服修改顧客的暱稱／遊戲 ID／LINE ID（null＝不改） ──
   訂單本身沒有暱稱或遊戲 ID 的副本（畫面即時讀 customers）；抄過暱稱的欄位：
   reviews.nickname、order_events.actor、wallet_txns.actor，以及由暱稱建立的打手名稱。 */
create function public.update_customer(p_customer uuid, p_nick text default null, p_game_id text default null, p_line_id text default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c customers; v_nick text; v_game text; v_line text; v_fields text[] := '{}';
  v_reserved constant text[] := array['系統','老闆','客服','會計','顧客'];
  v_texts constant text[] := array['建立訂單','回報付款','回報有問題，交給客服','回報小費付款','以儲值餘額付款','確認完成，訂單結單','訂單狀態改為「已取消」'];
  v_nicks text[]; v_others text[]; v_player uuid; v_pname text;
begin
  if auth.uid() is null then perform app.deny(); end if;
  select * into c from customers where id = p_customer for update;
  if not found or not app.has_role(c.club_id, 'owner', 'cs') then perform app.deny(); end if;
  v_nick := regexp_replace(p_nick, '^\s+|\s+$', '', 'g');
  v_game := regexp_replace(p_game_id, '^\s+|\s+$', '', 'g');
  v_line := regexp_replace(p_line_id, '^\s+|\s+$', '', 'g');
  if v_nick = '' then perform app.fail('請填暱稱'); end if;
  if char_length(v_nick) > 30 then perform app.fail('暱稱最多 30 個字'); end if;
  if char_length(v_game) > 40 then perform app.fail('遊戲 ID 最多 40 個字'); end if;
  if char_length(v_line) > 40 then perform app.fail('LINE ID 最多 40 個字'); end if;
  if v_nick is distinct from c.nick and v_nick is not null then v_fields := v_fields || '暱稱'::text; end if;
  if v_game is distinct from c.game_id and v_game is not null then v_fields := v_fields || '遊戲 ID'::text; end if;
  if v_line is distinct from c.line_id and v_line is not null then v_fields := v_fields || 'LINE ID'::text; end if;

  /* 比對密碼會讓呼叫者知道「猜對了沒」，所以只在他本來就能重設這個帳號密碼（或就是本人）時比對，
     範圍與 reset_password 相同。其他情況（例如客服改員工的資料）照改、不比對。 */
  if c.user_id is not null and (c.user_id = auth.uid()
      or (app.has_role(c.club_id, 'owner') and not exists (select 1 from memberships t where t.user_id = c.user_id and t.club_id <> c.club_id
            and t.roles && array['player','cs','accountant','owner'] and not app.has_role(t.club_id, 'owner')))
      or (not app.has_role(c.club_id, 'owner') and app.is_customer_only(c.user_id))) then
    if ('暱稱' = any(v_fields) and (app.nick_is_password(c.user_id, p_nick) or app.nick_is_password(c.user_id, v_nick)))
       or ('遊戲 ID' = any(v_fields) and (app.nick_is_password(c.user_id, p_game_id) or app.nick_is_password(c.user_id, v_game)))
       or ('LINE ID' = any(v_fields) and (app.nick_is_password(c.user_id, p_line_id) or app.nick_is_password(c.user_id, v_line))) then
      perform app.fail('暱稱、遊戲 ID、LINE ID 不能和密碼一樣');
    end if;
  end if;

  update customers set nick = coalesce(v_nick, nick), game_id = coalesce(v_game, game_id), line_id = coalesce(v_line, line_id) where id = c.id;

  if v_nick is not null then
    select p.id, p.name into v_player, v_pname from player_private pp join players p on p.id = pp.player_id
      where pp.club_id = c.club_id and pp.user_id = c.user_id;
    update reviews set nickname = v_nick where club_id = c.club_id and customer_id = c.id and nickname not in ('匿名老闆', v_nick);

    /* 時間軸署名沒有帳號欄位：這位顧客自己的動作上出現過的署名，就是他用過的暱稱（含改過的舊暱稱） */
    select coalesce(array_agg(distinct x.actor), '{}') into v_nicks from (
      select e.actor from order_events e join orders o on o.id = e.order_id
        where o.club_id = c.club_id and o.customer_id = c.id and e.text = any(v_texts)
      union all select c.nick) x
      where x.actor <> '' and x.actor <> all(v_reserved);
    select coalesce(array_agg(name), '{}') into v_others from players where club_id = c.club_id and id is distinct from v_player;
    update order_events e set actor = v_nick from orders o
      where o.id = e.order_id and o.club_id = c.club_id and o.customer_id = c.id and e.actor = any(v_nicks) and e.actor <> v_nick
        and (e.text = any(v_texts) or e.actor <> all(v_others));

    /* 儲值流水帳有經手帳號，認得出哪幾列是顧客本人（打手身分時署名是打手名稱，不動） */
    update wallet_txns set actor = v_nick
      where club_id = c.club_id and customer_id = c.id and actor_id = c.user_id and actor <> all(v_reserved)
        and actor <> v_nick and actor is distinct from v_pname;

    /* 打手名稱是從暱稱帶過去的（公開看得到）：和舊暱稱一字不差才一起改 */
    if v_pname = c.nick and c.nick <> '' and c.nick <> v_nick then
      update players set name = v_nick where id = v_player;
      update order_events set actor = v_nick where club_id = c.club_id and actor = c.nick and c.nick <> all(v_reserved);
      update bounties set posted_by = v_nick where club_id = c.club_id and posted_by = c.nick and c.nick <> all(v_reserved);
    end if;
  end if;

  /* 讓開著的畫面重新抓顧客資料 */
  update orders set updated_at = now() where club_id = c.club_id and customer_id = c.id;
  if cardinality(v_fields) > 0 then
    -- target：有帳號記帳號，LINE 來客記顧客資料 id；內容只寫改了哪些欄位
    perform app.audit(c.club_id, coalesce(c.user_id, c.id), 'update_customer', array_to_string(v_fields, '、'));
  end if;
end $$;

/* ── 刪除訂單：只有老闆、只有「已取消」且從來沒有金流的單 ── */
create table public.order_deletions (
  id bigint generated always as identity primary key,
  club_id uuid not null references public.clubs on delete cascade,
  order_no text not null,
  order_created_at timestamptz not null,
  amount int not null,
  customer_id uuid,                     -- 不設外鍵：來客資料之後可能被合併刪除
  deleted_by uuid not null,
  deleted_at timestamptz not null default now(),
  reason text not null default '' check (char_length(reason) <= 100)
);
create index on public.order_deletions (club_id, deleted_at);
alter table public.order_deletions enable row level security;
revoke all on public.order_deletions from public, anon, authenticated;
grant select on public.order_deletions to authenticated;
create policy order_deletions_read on public.order_deletions for select to authenticated using (app.has_role(club_id,'owner','accountant'));
create constraint trigger ver_order_deletions after insert or update or delete on public.order_deletions
  deferrable initially deferred for each row execute function app.bump_version();

create function public.delete_order(p_order uuid, p_reason text default '')
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); b order_bills; v_reason text := regexp_replace(coalesce(p_reason, ''), '^\s+|\s+$', '', 'g');
begin
  perform app.require_role(o.club_id, 'owner');
  if char_length(v_reason) > 100 then perform app.fail('原因最多 100 個字'); end if;
  select * into b from order_bills where order_id = p_order;
  if o.status <> '已取消'
     or b.pay_status <> '未付款' or b.pay_report <> '' or cardinality(b.pay_images) > 0 or b.wallet
     or exists (select 1 from order_finance where order_id = p_order and received <> 0)
     -- 付款狀態可以被改回「未付款」，時間軸上的紀錄不會消失
     or exists (select 1 from order_events where order_id = p_order and text in ('回報付款','確認收款','標記已退款','以儲值餘額付款','回報小費付款','確認小費入帳'))
     or exists (select 1 from wallet_txns where order_id = p_order)
     or exists (select 1 from tips where order_id = p_order)
     or exists (select 1 from slot_finance where order_id = p_order and (got <> 0 or player_share <> 0 or tip_share <> 0 or extra <> 0))
     -- 結過單、而且單上打手之後領過薪水：發薪金額可能含這張單
     or (exists (select 1 from order_events where order_id = p_order and text in ('確認完成，訂單結單','訂單狀態改為「已結單」','裁定：完成'))
         and exists (select 1 from order_slots s join payouts p on p.player_id = s.player_id where s.order_id = p_order and p.paid_at >= o.created_at)) then
    perform app.fail('只有未付款且已取消的訂單可以刪除');
  end if;
  insert into order_deletions (club_id, order_no, order_created_at, amount, customer_id, deleted_by, reason)
    values (o.club_id, o.order_no, o.created_at, b.due, o.customer_id, auth.uid(), v_reason);
  delete from orders where id = p_order;   -- 子表靠 on delete cascade
end $$;

revoke execute on function public.update_customer(uuid, text, text, text), public.delete_order(uuid, text) from public, anon, authenticated;
grant execute on function public.update_customer(uuid, text, text, text), public.delete_order(uuid, text) to authenticated;
