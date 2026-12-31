-- 12 前端需要的三件事：「資料有沒有變」的版本號、帳號清單（依身分過濾）。不放寬任何既有規則。

/* ── 版本號：前端每幾秒問一次，有變才重新載入 ── */
create table public.club_versions (
  club_id uuid primary key references public.clubs on delete cascade,
  v bigint not null default 1
);
alter table public.club_versions enable row level security;      -- 沒有任何 policy：只能經由下面的函式讀
revoke all on public.club_versions from public, anon, authenticated;

-- 在交易「提交時」才累加：鎖只握到提交為止，不會和訂單鎖互卡
create function app.bump_version() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare cid uuid; r jsonb;
begin
  r := to_jsonb(case when tg_op = 'DELETE' then old else new end);
  cid := coalesce(r->>'club_id', case when tg_table_name = 'clubs' then r->>'id' end)::uuid;
  if cid is not null and exists (select 1 from clubs where id = cid) then
    insert into club_versions (club_id) values (cid) on conflict (club_id) do update set v = club_versions.v + 1;
  end if;
  return null;
end $$;
revoke execute on function app.bump_version() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['clubs','club_settings','club_private','memberships','customers','players','player_private','payment_methods','plans','sub_plans','addons',
    'orders','order_bills','order_finance','order_slots','slot_finance','bounties','tips','reviews','payouts','expenses','notifications',
    'staff_applications','member_pay','pay_entries']
  loop
    execute format('create constraint trigger %I after insert or update or delete on public.%I deferrable initially deferred for each row execute function app.bump_version()', 'ver_' || t, t);
  end loop;
end $$;

-- 只回傳一個數字。不是這家的啟用中成員一律 -1（前端據此發現自己被停用）
create function public.club_version(p_club uuid) returns bigint language sql stable security definer set search_path = public, pg_temp as
$$ select case when app.is_member(p_club) then coalesce((select v from club_versions where club_id = p_club), 0) else -1 end $$;

/* ── 帳號清單 ──
   老闆：全部成員。客服：只看得到「純顧客」（他能重設密碼／停用的對象）。
   會計：只看得到員工（設定薪資用），不給電話。其他人拒絕。 */
create function public.account_list(p_club uuid) returns table (
  user_id uuid, customer_id uuid, nick text, phone text, roles text[], active boolean, player_id uuid, player_name text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_owner boolean := app.has_role(p_club, 'owner'); v_cs boolean := app.has_role(p_club, 'cs'); v_acc boolean := app.has_role(p_club, 'accountant');
begin
  if auth.uid() is null or not (v_owner or v_cs or v_acc) then perform app.deny(); end if;
  return query
  select m.user_id, c.id, coalesce(c.nick, ''),
         case when v_owner or (v_cs and app.is_customer_only(m.user_id)) then coalesce(nullif(c.phone, ''), app.account_phone(m.user_id), '') end,
         m.roles, m.active, pp.player_id, p.name
  from memberships m
  left join customers c on c.club_id = m.club_id and c.user_id = m.user_id
  left join player_private pp on pp.club_id = m.club_id and pp.user_id = m.user_id
  left join players p on p.id = pp.player_id
  where m.club_id = p_club
    and (v_owner
      or (v_cs and app.is_customer_only(m.user_id))
      or (v_acc and m.roles && array['player','cs','accountant','owner']))
  order by m.created_at, m.user_id;
end $$;
revoke execute on function public.club_version(uuid), public.account_list(uuid) from public, anon, authenticated;
grant execute on function public.club_version(uuid), public.account_list(uuid) to authenticated;
