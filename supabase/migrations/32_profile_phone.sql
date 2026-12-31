-- 32 顧客自己改資料（update_my_customer）、老闆更換顧客的手機號碼（change_account_phone）。
-- update_customer 的本體搬到 app.update_customer_core，員工版與本人版共用同一套檢查與副本更新。

/* 不做權限檢查，只能由下面兩個函式呼叫。p_self＝本人自己改 */
create function app.update_customer_core(p_customer uuid, p_nick text, p_game_id text, p_line_id text, p_self boolean)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c customers; v_nick text; v_game text; v_line text; v_fields text[] := '{}';
  v_reserved constant text[] := array['系統','老闆','客服','會計','顧客'];
  v_texts constant text[] := array['建立訂單','回報付款','回報有問題，交給客服','回報小費付款','以儲值餘額付款','確認完成，訂單結單','訂單狀態改為「已取消」'];
  v_nicks text[]; v_others text[]; v_player uuid; v_pname text; v_shared boolean;
begin
  select * into c from customers where id = p_customer for update;
  if not found then perform app.deny(); end if;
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
      /* 本人自己改時：不能改成別的打手的名字；舊名字別人也在用時，不做全俱樂部的署名替換（分不出是誰的） */
      if p_self and v_nick = any(v_others) then perform app.fail('這個暱稱和其他打手的名稱重複，請換一個'); end if;
      v_shared := p_self and (c.nick = any(v_others)
        or exists (select 1 from customers x where x.club_id = c.club_id and x.id <> c.id and x.nick = c.nick));
      update players set name = v_nick where id = v_player;
      if not v_shared then
        update order_events set actor = v_nick where club_id = c.club_id and actor = c.nick and c.nick <> all(v_reserved);
        update bounties set posted_by = v_nick where club_id = c.club_id and posted_by = c.nick and c.nick <> all(v_reserved);
      end if;
    end if;
  end if;

  /* 讓開著的畫面重新抓顧客資料 */
  update orders set updated_at = now() where club_id = c.club_id and customer_id = c.id;
  if cardinality(v_fields) > 0 then
    -- target：有帳號記帳號，LINE 來客記顧客資料 id；內容只寫改了哪些欄位
    perform app.audit(c.club_id, coalesce(c.user_id, c.id), 'update_customer', array_to_string(v_fields, '、'));
  end if;
end $$;
revoke execute on function app.update_customer_core(uuid, text, text, text, boolean) from public, anon, authenticated;

create or replace function public.update_customer(p_customer uuid, p_nick text default null, p_game_id text default null, p_line_id text default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_club uuid;
begin
  if auth.uid() is null then perform app.deny(); end if;
  select club_id into v_club from customers where id = p_customer;
  if v_club is null or not app.has_role(v_club, 'owner', 'cs') then perform app.deny(); end if;
  perform app.update_customer_core(p_customer, p_nick, p_game_id, p_line_id, false);
end $$;

/* 本人改自己在這家俱樂部的資料。null＝不改；遊戲 ID、LINE ID 傳空字串＝清掉 */
create function public.update_my_customer(p_club uuid, p_nick text, p_game_id text default null, p_line_id text default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  if auth.uid() is null or not app.is_member(p_club) then perform app.deny(); end if;
  select id into v_id from customers where club_id = p_club and user_id = auth.uid();
  if v_id is null then perform app.deny(); end if;
  if p_nick is null then perform app.fail('請填暱稱'); end if;
  perform app.update_customer_core(v_id, p_nick, p_game_id, p_line_id, true);
end $$;

/* ── 更換手機號碼（＝登入帳號）。只有老闆，且對方在任何俱樂部都沒有員工身分。
      帳號是跨俱樂部共用的：改了之後每一家都用新號碼登入，密碼、訂單、儲值都不動。
      正式版的 auth.identities／email_change* 欄位用動態 SQL，欄位不存在就跳過 ── */
create function public.change_account_phone(p_club uuid, p_user uuid, p_new_phone text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_new text := app.phone(p_new_phone); v_old text; v_email text; v_new_email text; v_col text;
begin
  perform app.require_role(p_club, 'owner');
  if not exists (select 1 from memberships where club_id = p_club and user_id = p_user) then perform app.deny(); end if;
  if exists (select 1 from memberships where user_id = p_user and roles && array['player','cs','accountant','owner']) then
    perform app.fail('員工帳號的號碼請聯絡系統管理者處理'); end if;
  -- 和註冊同一個規則：09 開頭的 10 碼（886 開頭會轉成 0）
  if v_new !~ '^09[0-9]{8}$' then perform app.fail('請輸入 09 開頭的 10 碼手機號碼'); end if;
  select email into v_email from auth.users where id = p_user for update;
  -- 只處理「<手機>@<網域>」這種帳號；網域沿用原本的
  if coalesce(v_email, '') !~ '^09[0-9]{8}@.+$' then perform app.fail('這個帳號不是用手機號碼登入的，請聯絡系統管理者處理'); end if;
  v_old := split_part(v_email, '@', 1);
  if v_new = v_old then perform app.fail('新號碼和目前的號碼一樣'); end if;
  if exists (select 1 from auth.users where id <> p_user and (split_part(email, '@', 1) = v_new or app.phone(phone) = v_new)) then
    perform app.fail('這個號碼已經有人註冊'); end if;
  v_new_email := v_new || '@' || split_part(v_email, '@', 2);

  begin
    update auth.users set email = v_new_email where id = p_user;
  exception when unique_violation then
    perform app.fail('這個號碼已經有人註冊');
  end;
  for v_col in select column_name from information_schema.columns where table_schema = 'auth' and table_name = 'users'
      and column_name in ('email_change', 'email_change_token_new', 'email_change_token_current') loop
    execute format('update auth.users set %I = %L where id = $1', v_col, '') using p_user;
  end loop;
  if exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'updated_at') then
    execute 'update auth.users set updated_at = now() where id = $1' using p_user;
  end if;
  if exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'raw_user_meta_data') then
    execute $q$update auth.users set raw_user_meta_data = raw_user_meta_data
      || case when raw_user_meta_data ? 'email' then jsonb_build_object('email', $2) else '{}'::jsonb end
      || case when raw_user_meta_data ? 'phone' then jsonb_build_object('phone', $3) else '{}'::jsonb end
      where id = $1 and raw_user_meta_data ?| array['email','phone']$q$ using p_user, v_new_email, v_new;
  end if;
  if to_regclass('auth.identities') is not null then
    -- email 欄位是由 identity_data 產生的，不能直接寫；provider_id 一般是使用者 id，只有存舊信箱的才換
    execute $q$update auth.identities set identity_data = identity_data || jsonb_build_object('email', $2),
        provider_id = case when lower(provider_id) = lower($3) then $2 else provider_id end, updated_at = now()
      where user_id = $1 and provider = 'email'$q$ using p_user, v_new_email, v_email;
  end if;

  -- 每家俱樂部的顧客資料一起換；LINE 來客（user_id 空）不動、不自動合併
  update customers set phone = v_new where user_id = p_user;
  perform app.audit(p_club, p_user, 'change_phone', '末三碼 ' || right(v_old, 3) || ' → ' || right(v_new, 3));
end $$;

revoke execute on function public.update_my_customer(uuid, text, text, text), public.change_account_phone(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.update_my_customer(uuid, text, text, text), public.change_account_phone(uuid, uuid, text) to authenticated;
