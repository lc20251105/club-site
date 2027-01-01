-- Supabase Storage（只在真的 Supabase 跑；本機測不到）。migrations 之後執行。
-- public-images/<club_id>/...                     Logo、封面、背景圖：老闆
-- public-images/<club_id>/plans/...               方案圖：老闆；rules.acct_plans 打開時會計也行
-- public-images/<club_id>/players/<player_id>/... 打手照片：老闆或本人；rules.acct_players 打開時會計也行
-- order-shots/<club_id>/<order_id>/...            結算與付款截圖：該單顧客、該單打手、俱樂部員工
-- order-shots/<club_id>/topups/<customer_id>/...  儲值付款截圖：本人、會計、老闆
-- public-media/<club_id>/music/...                背景音樂：老闆。bucket 與 policy 寫在 migrations/33，不要在這裡重複建
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('public-images', 'public-images', true,  2097152, array['image/jpeg','image/png','image/webp']),
  ('order-shots',   'order-shots',   false, 2097152, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

create function app.try_uuid(t text) returns uuid language plpgsql immutable as
$$ begin return t::uuid; exception when others then return null; end $$;

create function app.can_write_public_image(p_name text) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select app.has_role(app.try_uuid(split_part(p_name,'/',1)), 'owner')
       or (split_part(p_name,'/',2) = 'plans' and split_part(p_name,'/',3) <> ''
           and app.can_manage(app.try_uuid(split_part(p_name,'/',1)), 'plans'))
       or (split_part(p_name,'/',2) = 'players'
           and (app.can_manage(app.try_uuid(split_part(p_name,'/',1)), 'players')
                or app.my_player_id(app.try_uuid(split_part(p_name,'/',1))) = app.try_uuid(split_part(p_name,'/',3)))) $$;

create function app.can_access_shot(p_name text) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select (split_part(p_name,'/',2) = 'topups'   -- <club_id>/topups/<customer_id>/檔名：儲值付款截圖
           and (app.has_role(app.try_uuid(split_part(p_name,'/',1)), 'accountant', 'owner')
                or exists (select 1 from customers c where c.id = app.try_uuid(split_part(p_name,'/',3))
                           and c.club_id = app.try_uuid(split_part(p_name,'/',1)) and app.is_my_customer(c.id))))
  or exists (select 1 from orders o where o.id = app.try_uuid(split_part(p_name,'/',2)) and o.club_id = app.try_uuid(split_part(p_name,'/',1))
     and (app.is_staff(o.club_id) or app.is_order_customer(o.id)
          or exists (select 1 from order_slots s where s.order_id = o.id and s.player_id = app.my_player_id(o.club_id))
          or exists (select 1 from slot_members m where m.order_id = o.id and m.player_id = app.my_player_id(o.club_id)))) $$;

revoke execute on function app.try_uuid(text), app.can_write_public_image(text), app.can_access_shot(text) from public;
grant execute on function app.try_uuid(text), app.can_write_public_image(text), app.can_access_shot(text) to authenticated;

create policy public_images_read on storage.objects for select using (bucket_id = 'public-images');
create policy public_images_insert on storage.objects for insert to authenticated with check (bucket_id = 'public-images' and app.can_write_public_image(name));
create policy public_images_update on storage.objects for update to authenticated using (bucket_id = 'public-images' and app.can_write_public_image(name))
  with check (bucket_id = 'public-images' and app.can_write_public_image(name));
create policy public_images_delete on storage.objects for delete to authenticated using (bucket_id = 'public-images' and app.can_write_public_image(name));

-- 截圖只能新增與讀取，不能改、不能刪（爭議時的證據）
create policy order_shots_read on storage.objects for select to authenticated using (bucket_id = 'order-shots' and app.can_access_shot(name));
create policy order_shots_insert on storage.objects for insert to authenticated with check (bucket_id = 'order-shots' and app.can_access_shot(name));
