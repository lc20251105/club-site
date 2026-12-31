-- 09 帳號：加入、員工申請、身分、停用、重設密碼、來客合併、打手自己的資料
-- 帳號自己的電話一律由伺服器從 auth.users 取得（登入用的假信箱 <電話>@<任何網域>，預設 phone.invalid；或 phone 欄位）
create function app.account_phone(p_user uuid) returns text language sql stable security definer set search_path = public, pg_temp as
$$ select coalesce(case when split_part(email, '@', 1) ~ '^09[0-9]{8}$' then nullif(app.phone(split_part(email, '@', 1)), '') end, app.phone(phone))
   from auth.users where id = p_user $$;

create function app.audit(p_club uuid, p_target uuid, p_action text, p_detail text default '') returns void language sql security definer set search_path = public, pg_temp as
$$ insert into account_audit (club_id, actor_id, target_id, action, detail) values (p_club, auth.uid(), p_target, p_action, p_detail) $$;

-- 在任何俱樂部都沒有員工身分、也沒有待審申請（客服能處理的帳號）
create function app.is_customer_only(p_user uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select not exists (select 1 from memberships where user_id = p_user and roles && array['player','cs','accountant','owner'])
      and not exists (select 1 from staff_applications where user_id = p_user and status = 'pending') $$;

create function app.keep_an_owner(p_club uuid, p_user uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from memberships where club_id = p_club and user_id = p_user and active and 'owner' = any(roles))
     and not exists (select 1 from memberships where club_id = p_club and user_id <> p_user and active and 'owner' = any(roles)) then
    perform app.fail('至少要保留一位啟用中的老闆'); end if;
end $$;

-- 打手離開：下架、取消尚未回覆的邀請（舊訂單與帳務不動）
create function app.retire_player(p_club uuid, p_user uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v uuid;
begin
  select player_id into v from player_private where club_id = p_club and user_id = p_user;
  if v is null then return; end if;
  update players set active = false where id = v;
  update order_slots set invite_player_id = null, invite_from_player_id = null, invite_at = null where invite_player_id = v;
end $$;

/* 寫入身分。新增 player 身分時：給 p_player_id 就綁既有打手資料；沒給且還沒綁過就新建一筆（未上架） */
create function app.apply_roles(p_club uuid, p_user uuid, p_roles text[], p_player_id uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old memberships; v_roles text[]; v_player uuid; v_name text;
begin
  perform 1 from clubs where id = p_club for update;
  select * into v_old from memberships where club_id = p_club and user_id = p_user;
  if not found then perform app.fail('這個帳號還沒加入俱樂部'); end if;
  if p_roles is null or not (p_roles <@ array['customer','player','cs','accountant','owner']) then perform app.fail('身分不正確'); end if;
  v_roles := array(select distinct r from unnest(p_roles || array['customer']) r order by 1);
  if not ('owner' = any(v_roles)) then perform app.keep_an_owner(p_club, p_user); end if;
  update memberships set roles = v_roles where club_id = p_club and user_id = p_user;
  perform app.audit(p_club, p_user, 'set_roles', array_to_string(v_roles, ','));
  if not ('player' = any(v_roles)) then
    if 'player' = any(v_old.roles) then perform app.retire_player(p_club, p_user); end if;
    return null;
  end if;
  select player_id into v_player from player_private where club_id = p_club and user_id = p_user;
  if p_player_id is not null and p_player_id is distinct from v_player then
    if not exists (select 1 from player_private where player_id = p_player_id and club_id = p_club and user_id is null) then
      perform app.fail('這筆打手資料不存在或已綁定其他帳號'); end if;
    update player_private set user_id = null where club_id = p_club and user_id = p_user;
    update player_private set user_id = p_user where player_id = p_player_id;
    v_player := p_player_id;
  elsif v_player is null then
    select coalesce(nullif(nick,''), '新打手') into v_name from customers where club_id = p_club and user_id = p_user;
    insert into players (club_id, name, active) values (p_club, coalesce(v_name,'新打手'), false) returning id into v_player;
    update player_private set user_id = p_user where player_id = v_player;
  end if;
  return v_player;
end $$;

create function public.join_club(p_slug text, p_nick text default null, p_game_id text default null, p_line_id text default null)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_club uuid; v_phone text;
begin
  if auth.uid() is null then perform app.deny(); end if;
  select id into v_club from clubs where slug = p_slug;
  if v_club is null then perform app.fail('找不到俱樂部'); end if;
  if exists (select 1 from memberships where club_id = v_club and user_id = auth.uid() and not active) then
    raise exception '帳號已停用，請聯絡客服' using errcode = '42501'; end if;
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

create function public.apply_staff(p_club uuid, p_roles text[], p_note text default '') returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  if not app.is_member(p_club) then perform app.deny(); end if;
  if coalesce(cardinality(p_roles),0) = 0 or not (p_roles <@ array['player','cs','accountant']) then perform app.fail('請選擇要申請的身分'); end if;
  if exists (select 1 from staff_applications where club_id = p_club and user_id = auth.uid() and status = 'pending') then
    perform app.fail('你已經有一筆申請在審核中'); end if;
  insert into staff_applications (club_id, user_id, wanted_roles, note) values (p_club, auth.uid(), p_roles, left(coalesce(p_note,''),200)) returning id into v_id;
  insert into notifications (club_id, user_id, audience, text)
    select club_id, user_id, 'owner', '有新的員工申請' from memberships where club_id = p_club and active and 'owner' = any(roles);
  return v_id;
end $$;

create function public.review_application(p_id uuid, p_approve boolean, p_roles text[] default null, p_player_id uuid default null)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare a staff_applications; m memberships; v_roles text[]; v_player uuid;
begin
  select * into a from staff_applications where id = p_id for update;
  if not found then perform app.deny(); end if;
  perform app.require_role(a.club_id, 'owner');
  if a.status <> 'pending' then perform app.fail('這筆申請已經處理過了'); end if;
  if p_approve is null then perform app.fail('請選擇核准或退回'); end if;
  if p_approve then
    select * into m from memberships where club_id = a.club_id and user_id = a.user_id;
    if not m.active then perform app.fail('這個帳號已停用'); end if;
    v_roles := coalesce(p_roles, a.wanted_roles);
    if cardinality(v_roles) = 0 then perform app.fail('請勾選身分'); end if;
    v_player := app.apply_roles(a.club_id, a.user_id, m.roles || v_roles, p_player_id);
  end if;
  update staff_applications set status = case when p_approve then 'approved' else 'rejected' end,
    granted_roles = case when p_approve then v_roles end, reviewed_by = auth.uid(), reviewed_at = now() where id = p_id;
  return v_player;
end $$;

create function public.set_member_roles(p_club uuid, p_user uuid, p_roles text[], p_player_id uuid default null)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform app.require_role(p_club, 'owner');
  return app.apply_roles(p_club, p_user, p_roles, p_player_id);
end $$;

-- 老闆：任何成員。客服：只能停用／啟用純顧客帳號（擋亂下單）
create function public.set_member_active(p_club uuid, p_user uuid, p_active boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform app.require_role(p_club, 'owner', 'cs');
  if not app.has_role(p_club, 'owner') and not app.is_customer_only(p_user) then perform app.deny(); end if;
  if p_active is null then perform app.fail('請指定啟用或停用'); end if;
  perform 1 from clubs where id = p_club for update;
  if not exists (select 1 from memberships where club_id = p_club and user_id = p_user) then perform app.fail('這個帳號還沒加入俱樂部'); end if;
  if not p_active then perform app.keep_an_owner(p_club, p_user); end if;
  update memberships set active = p_active, deactivated_at = case when p_active then null else coalesce(deactivated_at, now()) end
    where club_id = p_club and user_id = p_user;
  if not p_active then perform app.retire_player(p_club, p_user); end if;
  perform app.audit(p_club, p_user, case when p_active then 'activate' else 'deactivate' end);
end $$;

-- crypt / gen_salt 在 Supabase 位於 extensions schema（上線前要在真環境驗證）
create function public.reset_password(p_club uuid, p_user uuid, p_new_password text) returns void
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  perform app.require_role(p_club, 'owner', 'cs');
  if not exists (select 1 from memberships where club_id = p_club and user_id = p_user) then perform app.deny(); end if;
  if app.has_role(p_club, 'owner') then
    -- 對方在別家俱樂部是員工、而你不是那家的老闆時，不能動他的帳號
    if exists (select 1 from memberships t where t.user_id = p_user and t.club_id <> p_club
               and t.roles && array['player','cs','accountant','owner'] and not app.has_role(t.club_id, 'owner')) then perform app.deny(); end if;
  elsif not app.is_customer_only(p_user) then
    perform app.deny();
  end if;
  if length(coalesce(p_new_password,'')) < 8 then perform app.fail('密碼至少 8 個字'); end if;
  if octet_length(p_new_password) > 72 then perform app.fail('密碼太長'); end if;
  update auth.users set encrypted_password = crypt(p_new_password, gen_salt('bf', 10)) where id = p_user;
  perform app.audit(p_club, p_user, 'reset_password');
end $$;

-- 把「LINE 來客」資料併到註冊帳號上（客服確認本人後）
create function public.link_walkin(p_club uuid, p_walkin_customer_id uuid, p_user_id uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare w customers; v_target uuid;
begin
  perform app.require_role(p_club, 'cs', 'owner');
  select * into w from customers where id = p_walkin_customer_id and club_id = p_club and user_id is null for update;
  if not found then perform app.fail('找不到這筆來客資料'); end if;
  if not exists (select 1 from memberships where club_id = p_club and user_id = p_user_id and active) then perform app.fail('這個帳號還沒加入俱樂部或已停用'); end if;
  select id into v_target from customers where club_id = p_club and user_id = p_user_id;
  if v_target is null then
    update customers set user_id = p_user_id, phone = coalesce(app.account_phone(p_user_id), phone) where id = w.id;
    v_target := w.id;
  else
    update orders set customer_id = v_target where customer_id = w.id;
    update reviews set customer_id = v_target where customer_id = w.id;
    delete from customers where id = w.id;
  end if;
  perform app.audit(p_club, p_user_id, 'link_walkin', w.nick || ' ' || w.phone);
  return v_target;
end $$;

-- 打手只能改自介、標籤、班表、照片
create function public.update_my_profile(p_club uuid, p_bio text default null, p_tags text[] default null, p_shifts jsonb default null, p_photo_path text default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare me uuid := app.my_player_id(p_club); k text; v jsonb;
begin
  if me is null then perform app.deny(); end if;
  if p_shifts is not null then
    if jsonb_typeof(p_shifts) <> 'object' then perform app.fail('班表格式不正確'); end if;
    for k, v in select * from jsonb_each(p_shifts) loop
      if k !~ '^[0-6]$' or coalesce(v->>'s','') !~ '^([01][0-9]|2[0-3]):00$' or coalesce(v->>'e','') !~ '^([01][0-9]|2[0-3]):00$' then
        perform app.fail('班表格式不正確'); end if;
    end loop;
  end if;
  if p_photo_path is not null and p_photo_path <> '' and (not starts_with(p_photo_path, p_club || '/players/' || me || '/') or p_photo_path like '%..%') then
    perform app.fail('照片路徑不正確'); end if;
  update players set bio = left(coalesce(p_bio, bio), 300), tags = coalesce(p_tags, tags), shifts = coalesce(p_shifts, shifts),
    photo_path = coalesce(p_photo_path, photo_path) where id = me;
end $$;

create function public.mark_notifications_read(p_club uuid, p_ids bigint[] default null) returns void language sql security definer set search_path = public, pg_temp as
$$ select case when not app.is_member(p_club) then app.deny() end;
   update notifications set read_at = now() where club_id = p_club and user_id = auth.uid() and read_at is null and (p_ids is null or id = any(p_ids)) $$;
