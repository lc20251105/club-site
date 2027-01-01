begin;
-- 34 打手年齡下限改成各店自己的規則（可不限）、年齡可不公開；首頁「現在推薦」。要在換上新版前端之前跑。
-- 套用後行為：年齡下限預設 0（不限，原本固定 18）、年齡照舊公開；既有打手資料不改。

/* ══ 一、打手年齡 ══ */
alter table public.players drop constraint players_age_check;

/* 規則：player_min_age（0＝不限）、show_player_age（預設公開） */
create or replace function app.rule_defaults() returns jsonb language sql immutable as $$
  select '{"qty_max_customer":8,"qty_max_staff":12,"unpaid_max":3,"booking_days":0,"min_lead_minutes":0,"order_prefix":"A",
    "notify_new_order":["cs","owner"],"notify_payment":["accountant","owner"],"issue_hours":72,"issue_max":3,
    "self_cancel_hours":0,"cs_cancel_closed":false,"cs_refund":false,
    "relay_max":4,"extend_choices":[30,60,120],"locked_pickable":false,"player_can_quit":true,"player_sees_contact":true,"report_shot_required":true,
    "player_min_age":0,"show_player_age":true,
    "tip_min":1,"tip_max":0,"tip_choices":[50,100,200]}'::jsonb $$;

/* 與 31 相同，多 player_min_age（整數）與 show_player_age（布林） */
create or replace function app.check_rules() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare k text; v jsonb; e jsonb; lo int; hi int; ok boolean;
  ints constant jsonb := '{"qty_max_customer":[1,50],"qty_max_staff":[1,99],"unpaid_max":[0,50],"booking_days":[0,60],"min_lead_minutes":[0,10080],
    "issue_hours":[1,720],"issue_max":[1,20],"self_cancel_hours":[0,168],"relay_max":[2,4],"tip_min":[1,1000000],"tip_max":[0,2000000],"player_min_age":[0,99]}';
begin
  if new.rules is null or jsonb_typeof(new.rules) <> 'object' then perform app.fail('規則設定格式不正確'); end if;
  for k, v in select * from jsonb_each(new.rules) loop
    ok := false;
    if ints ? k then
      lo := (ints->k->>0)::int; hi := (ints->k->>1)::int;
      ok := jsonb_typeof(v) = 'number' and (v #>> '{}') ~ '^[0-9]{1,7}$';
      if ok then ok := (v #>> '{}')::int between lo and hi; end if;
      if not ok then perform app.fail('規則「' || k || '」要是 ' || lo || ' 到 ' || hi || ' 的整數'); end if;
    elsif k in ('cs_cancel_closed','cs_refund','locked_pickable','player_can_quit','player_sees_contact','report_shot_required','show_player_age') then
      ok := jsonb_typeof(v) = 'boolean';
    elsif k = 'order_prefix' then
      ok := jsonb_typeof(v) = 'string' and (v #>> '{}') ~ '^[A-Za-z0-9]{0,4}$';
    elsif k in ('extend_choices','tip_choices') then
      if jsonb_typeof(v) = 'array' and jsonb_array_length(v) between 1 and 6 then
        ok := true; hi := case when k = 'extend_choices' then 480 else 1000000 end;
        for e in select * from jsonb_array_elements(v) loop
          if jsonb_typeof(e) <> 'number' or (e #>> '{}') !~ '^[0-9]{1,7}$' then ok := false;
          elsif (e #>> '{}')::int not between 1 and hi then ok := false;
          end if;
        end loop;
      end if;
    elsif k in ('notify_new_order','notify_payment') then
      if jsonb_typeof(v) = 'array' and jsonb_array_length(v) between 1 and 3 then
        ok := not exists (select 1 from jsonb_array_elements(v) x where jsonb_typeof(x) <> 'string' or (x #>> '{}') not in ('cs','accountant','owner'));
      end if;
    else
      perform app.fail('不認得的規則：' || k);
    end if;
    if not ok then perform app.fail('規則「' || k || '」的值不正確'); end if;
  end loop;
  if coalesce((new.rules->>'tip_max')::int, 0) > 0 and (new.rules->>'tip_max')::int < coalesce((new.rules->>'tip_min')::int, 1) then
    perform app.fail('規則「小費」：上限不能比下限低'); end if;
  return new;
end $$;

/* 實際年齡另外存一份，只有員工和本人讀得到。players.age 是「公開的年齡」：不公開時是空的。
   寫入照舊寫 players.age（舊網頁的 select * 也不會壞） */
create table public.player_ages (
  player_id uuid primary key references public.players on delete cascade deferrable initially deferred,
  club_id uuid not null,
  age int not null
);
alter table public.player_ages enable row level security;
revoke all on public.player_ages from public, anon, authenticated;
grant select on public.player_ages to authenticated;
create policy player_ages_read on public.player_ages for select to authenticated
  using (app.is_staff(club_id) or app.my_player_id(club_id) = player_id);
insert into public.player_ages (player_id, club_id, age) select id, club_id, age from public.players where age is not null;

create function app.player_age() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_min int;
begin
  if pg_trigger_depth() > 1 then return new; end if;   -- 切換公開／不公開時的同步，不是有人改年齡
  /* insert ... on conflict 撞到既有打手時，這列不會寫進去，也不能動到那位打手的年齡 */
  if tg_op = 'INSERT' and exists (select 1 from players where id = new.id) then return new; end if;
  if new.age is null then
    delete from player_ages where player_id = new.id and club_id = new.club_id;
    return new;
  end if;
  if new.age < 0 or new.age > 99 then perform app.fail('年齡請填 0–99'); end if;
  v_min := app.rule_int(new.club_id, 'player_min_age');
  if new.age < v_min then perform app.fail('打手需年滿 ' || v_min || ' 歲'); end if;
  insert into player_ages (player_id, club_id, age) values (new.id, new.club_id, new.age)
    on conflict (player_id) do update set age = excluded.age where player_ages.club_id = excluded.club_id;
  if not app.rule_bool(new.club_id, 'show_player_age') then new.age := null; end if;
  return new;
end $$;
create trigger player_age before insert or update of age on public.players for each row execute function app.player_age();

create function app.sync_player_age() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_show boolean := app.rule_bool(new.club_id, 'show_player_age');
begin
  if v_show is distinct from coalesce((old.rules->>'show_player_age')::boolean, true) then
    update players p set age = case when v_show then (select a.age from player_ages a where a.player_id = p.id) end where p.club_id = new.club_id;
  end if;
  return null;
end $$;
create trigger sync_player_age after update of rules on public.club_settings for each row execute function app.sync_player_age();

/* ══ 二、首頁「現在推薦」（老闆挑、老闆排） ══ */
alter table public.club_settings add column feat_featured boolean not null default true;
grant update (feat_featured) on public.club_settings to authenticated;   -- 更新 policy 本來就限老闆

create table public.featured_items (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs on delete cascade,
  plan_id uuid not null references public.plans on delete cascade,
  sub_plan_id uuid references public.sub_plans on delete cascade,   -- 空＝推整個方案
  note text not null default '' check (char_length(note) <= 30),
  ends_at timestamptz,                                              -- 空＝不會自動下架
  sort int not null default 0,
  created_at timestamptz not null default now()
);
create unique index featured_sub_once on public.featured_items (sub_plan_id) where sub_plan_id is not null;
create unique index featured_plan_once on public.featured_items (plan_id) where sub_plan_id is null;
create index featured_club on public.featured_items (club_id, sort);

/* 和方案一樣：直接寫表、由 policy 限老闆。顧客只讀得到還沒到期、方案上架中、功能開啟的項目 */
alter table public.featured_items enable row level security;
revoke all on public.featured_items from public, anon, authenticated;
grant select on public.featured_items to anon, authenticated;
grant insert, update, delete on public.featured_items to authenticated;
create policy featured_read on public.featured_items for select using (
  (ends_at is null or ends_at > now())
  and exists (select 1 from public.plans p where p.id = plan_id and p.active)
  and exists (select 1 from public.club_settings s where s.club_id = featured_items.club_id and s.feat_featured));
create policy featured_owner on public.featured_items for all to authenticated
  using (app.has_role(club_id, 'owner')) with check (app.has_role(club_id, 'owner'));

create function app.check_featured() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  /* 方案、子方案要是這家的（外鍵只管存在） */
  if not exists (select 1 from plans where id = new.plan_id and club_id = new.club_id)
     or (new.sub_plan_id is not null and not exists (select 1 from sub_plans where id = new.sub_plan_id and plan_id = new.plan_id)) then
    perform app.fail('找不到這個方案');
  end if;
  new.note := btrim(new.note);
  if char_length(new.note) > 30 then perform app.fail('推薦備註最多 30 個字'); end if;
  if tg_op = 'INSERT' then
    if not app.feature_on(new.club_id, 'featured') then perform app.fail('本店目前未開放「現在推薦」'); end if;
    perform pg_advisory_xact_lock(hashtextextended('featured:' || new.club_id::text, 0));
    if (select count(*) from featured_items where club_id = new.club_id) >= 12 then
      perform app.fail('「現在推薦」最多 12 項，請先移除不需要的');
    end if;
  elsif new.club_id <> old.club_id then perform app.deny();
  end if;
  return new;
end $$;
create trigger check_featured before insert or update on public.featured_items for each row execute function app.check_featured();

create constraint trigger ver_featured_items after insert or update or delete on public.featured_items
  deferrable initially deferred for each row execute function app.bump_version();

revoke execute on function app.player_age(), app.sync_player_age(), app.check_featured() from public, anon, authenticated;

-- 35 「現在推薦」拖拉排序：一次寫好全部順序（全部成功或全部不動）。要在換上新版前端之前跑。
-- 只有該店老闆能呼叫；清單要剛好是本店目前的全部項目（別的裝置剛加或刪過就擋下，畫面重新載入）。
create function public.reorder_featured(p_club uuid, p_ids uuid[]) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform app.require_role(p_club, 'owner');
  /* 和新增項目用同一把鎖，排序途中不會多出一項 */
  perform pg_advisory_xact_lock(hashtextextended('featured:' || p_club::text, 0));
  if p_ids is null
     or cardinality(p_ids) <> (select count(*) from featured_items where club_id = p_club)
     or cardinality(p_ids) <> (select count(distinct f.id) from featured_items f where f.club_id = p_club and f.id = any(p_ids)) then
    perform app.fail('推薦清單剛剛有變動，請再排一次');
  end if;
  update featured_items f set sort = x.n::int
    from unnest(p_ids) with ordinality as x(id, n)
   where f.id = x.id and f.club_id = p_club and f.sort <> x.n;
end $$;
revoke execute on function public.reorder_featured(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.reorder_featured(uuid, uuid[]) to authenticated;

commit;
