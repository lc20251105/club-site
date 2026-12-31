-- 18 打手分類由老闆自訂（每家各自一份）。打手的 category 仍是文字：
--    改名時連同打手一起改；刪除分類時打手保留原文字（只是不再出現在篩選鈕），資料不會壞。
alter table public.club_settings add column player_categories text[] not null default '{男打手,女打手,女陪}';

create function public.set_player_categories(p_club uuid, p_list text[], p_renames jsonb default '{}')
returns text[] language plpgsql security definer set search_path = public, pg_temp as $$
declare v_list text[] := '{}'; v_name text; r record;
begin
  perform app.require_role(p_club, 'owner');
  foreach v_name in array coalesce(p_list, '{}') loop
    v_name := btrim(v_name);
    if v_name = '' then continue; end if;
    if char_length(v_name) > 12 then perform app.fail('分類名稱最多 12 個字'); end if;
    if v_name = '全部' then perform app.fail('「全部」是保留字，請換一個名稱'); end if;
    if v_name = any(v_list) then perform app.fail('分類名稱重複：' || v_name); end if;
    v_list := v_list || v_name;
  end loop;
  if cardinality(v_list) < 1 then perform app.fail('至少要留一個分類'); end if;
  if cardinality(v_list) > 12 then perform app.fail('分類最多 12 個'); end if;
  for r in select key as old, btrim(value) as new from jsonb_each_text(coalesce(p_renames, '{}')) loop
    if r.new <> '' and r.new <> r.old and r.new = any(v_list) then
      update players set category = r.new where club_id = p_club and category = r.old;
    end if;
  end loop;
  update club_settings set player_categories = v_list where club_id = p_club;
  return v_list;
end $$;
revoke execute on function public.set_player_categories(uuid, text[], jsonb) from public, anon, authenticated;
grant execute on function public.set_player_categories(uuid, text[], jsonb) to authenticated;

-- 老闆可編輯的網站文字：key → 文字（純文字，前端一律跳脫後才顯示）。沒填的 key 用前端內建的預設。
alter table public.club_settings add column texts jsonb not null default '{}' check (jsonb_typeof(texts) = 'object' and pg_column_size(texts) < 20000);
grant update (texts) on public.club_settings to authenticated;
