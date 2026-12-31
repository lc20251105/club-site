-- 24 中途換打手（接力）：一個位置可以有 2～4 位打手，結單時位置金額依「打了多少」的比例分。
--
-- 資料怎麼放：
--   order_slots.player_id 永遠是「目前拿著這個位置的人」（最後接手者）：開始／回報／評分照舊只看他。
--   只有接力過的位置才有 slot_members（seq 0 = 原本的打手，之後依序是接手的人）。沒接力的單完全不變。
--   slot_members       誰打過（顧客看得到名字）
--   slot_member_contribs  打了多少（員工與單上打手看得到，顧客看不到）
--   slot_member_finance   每人的分攤金額、抽成、分潤（會計、老闆、本人）
--   slot_finance 在接力位置上存的是各人加總，帳務表與營收不用改算法。

create table public.slot_members (
  order_id uuid not null,
  idx int not null,
  seq int not null check (seq >= 0),
  club_id uuid not null,
  player_id uuid not null,
  source text not null default '',     -- 原打手：原本的來源（顧客指定…）；接手的人：'接手'
  added_at timestamptz not null default now(),
  primary key (order_id, idx, seq),
  unique (order_id, player_id),
  foreign key (order_id, idx) references public.order_slots (order_id, idx) on delete cascade,
  foreign key (player_id, club_id) references public.players (id, club_id)
);
create index on public.slot_members (player_id);
create table public.slot_member_contribs (
  order_id uuid not null,
  idx int not null,
  seq int not null,
  club_id uuid not null,
  contribution numeric(12,2) check (contribution >= 0),   -- null = 還沒填
  note text not null default '',                          -- 客服加入接手時的備註
  primary key (order_id, idx, seq),
  foreign key (order_id, idx, seq) references public.slot_members (order_id, idx, seq) on delete cascade
);
create table public.slot_member_finance (
  order_id uuid not null,
  idx int not null,
  seq int not null,
  club_id uuid not null,
  commission_pct numeric(5,2) not null,   -- 加入時凍結的各人抽成
  got int not null default 0,
  club_cut int not null default 0,
  player_share int not null default 0,
  bonus int not null default 0,
  extra int not null default 0,
  tip_share int not null default 0,
  fee_exempt int not null default 0,
  fee_commissioned boolean not null default true,   -- 同位置的指定費抽成旗標（打手端預估用）
  primary key (order_id, idx, seq),
  foreign key (order_id, idx, seq) references public.slot_members (order_id, idx, seq) on delete cascade
);
create table public.contribution_log (    -- 「打了多少」每次變動：誰、何時、哪個位置、誰的值、舊→新
  id bigint generated always as identity primary key,
  order_id uuid not null,
  club_id uuid not null,
  idx int not null,
  player_id uuid not null,
  old_value numeric(12,2),
  new_value numeric(12,2),
  actor_id uuid,
  actor text not null,
  at timestamptz not null default now(),
  foreign key (order_id, club_id) references public.orders (id, club_id) on delete cascade
);
create index on public.contribution_log (order_id);
alter table public.tips add column player_ids uuid[];   -- 與 parts 一一對應的打手（null = 舊資料，parts 依位置）

/* ── 權限 ── */
create function app.is_my_member(p_order uuid, p_idx int, p_seq int) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select exists (select 1 from slot_members m where m.order_id = p_order and m.idx = p_idx and m.seq = p_seq and m.player_id = app.my_player_id(m.club_id)) $$;

do $$
declare t text;
begin
  foreach t in array array['slot_members','slot_member_contribs','slot_member_finance','contribution_log'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('create constraint trigger %I after insert or update or delete on public.%I deferrable initially deferred for each row execute function app.bump_version()', 'ver_' || t, t);
  end loop;
end $$;
create policy slot_members_read on public.slot_members for select to authenticated using (
  app.is_staff(club_id) or app.is_order_customer(order_id) or app.is_order_player(order_id));
create policy slot_member_contribs_read on public.slot_member_contribs for select to authenticated using (
  app.is_staff(club_id) or app.is_order_player(order_id));
create policy slot_member_finance_read on public.slot_member_finance for select to authenticated using (
  app.has_role(club_id,'owner','accountant') or app.is_my_member(order_id, idx, seq));
create policy contribution_log_read on public.contribution_log for select to authenticated using (app.has_role(club_id,'owner'));

/* 單上的打手包含接力過的人 */
create or replace function app.is_order_player(p_order uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select exists (select 1 from order_slots s where s.order_id = p_order and app.my_player_id(s.club_id) in (s.player_id, s.invite_player_id))
     or exists (select 1 from slot_members m where m.order_id = p_order and m.player_id = app.my_player_id(m.club_id)) $$;
/* 接力位置的 slot_finance 是各人加總，打手只看自己的 slot_member_finance */
create or replace function app.is_my_slot(p_order uuid, p_idx int) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select exists (select 1 from order_slots s where s.order_id = p_order and s.idx = p_idx and s.player_id = app.my_player_id(s.club_id))
     and not exists (select 1 from slot_members m where m.order_id = p_order and m.idx = p_idx) $$;
create or replace function app.holds_slot(p_order uuid) returns boolean language sql volatile security definer set search_path = public, pg_temp as
$$ select exists (select 1 from order_slots s join player_private pp on pp.player_id = s.player_id where s.order_id = p_order and pp.user_id = auth.uid())
     or exists (select 1 from slot_members m join player_private pp on pp.player_id = m.player_id where m.order_id = p_order and pp.user_id = auth.uid()) $$;

/* Storage（80_storage.sql）已經套過的正式環境：讓接力過的打手也看得到這張單的截圖 */
do $$
begin
  if to_regprocedure('app.can_access_shot(text)') is not null then
    execute $f$
      create or replace function app.can_access_shot(p_name text) returns boolean language sql stable security definer set search_path = public, pg_temp as
      $b$ select (split_part(p_name,'/',2) = 'topups'
               and (app.has_role(app.try_uuid(split_part(p_name,'/',1)), 'accountant', 'owner')
                    or exists (select 1 from customers c where c.id = app.try_uuid(split_part(p_name,'/',3))
                               and c.club_id = app.try_uuid(split_part(p_name,'/',1)) and app.is_my_customer(c.id))))
      or exists (select 1 from orders o where o.id = app.try_uuid(split_part(p_name,'/',2)) and o.club_id = app.try_uuid(split_part(p_name,'/',1))
         and (app.is_staff(o.club_id) or app.is_order_customer(o.id)
              or exists (select 1 from order_slots s where s.order_id = o.id and s.player_id = app.my_player_id(o.club_id))
              or exists (select 1 from slot_members m where m.order_id = o.id and m.player_id = app.my_player_id(o.club_id)))) $b$
    $f$;
  end if;
end $$;

/* ── 內部 ── */
-- 每個位置的所有參與者（沒接力的位置就是目前那一位，空位 player_id = null）
create function app.participants(p_order uuid) returns table (idx int, seq int, player_id uuid)
language sql stable security definer set search_path = public, pg_temp as $$
  select s.idx, coalesce(m.seq, 0), coalesce(m.player_id, s.player_id)
  from order_slots s left join slot_members m on m.order_id = s.order_id and m.idx = s.idx
  where s.order_id = p_order
  order by 1, 2
$$;
-- 依比例分成整數，除不盡的尾差全給第一位；全部沒填或合計 0 → 平分。未填的以 0 計
create function app.weighted_split(total int, weights numeric[]) returns int[] language sql immutable as $$
  with w as (select i, coalesce(v, 0) v from unnest(weights) with ordinality u(v, i)),
       x as (select i, case when (select sum(v) from w) > 0 then v else 1 end v from w),
       q as (select i, div(total::numeric * v, (select sum(v) from x))::int q from x)
  select array(select q + case when i = 1 then total - (select sum(q)::int from q) else 0 end from q order by i)
$$;

create or replace function app.notify_players(p_order uuid, p_text text, p_except uuid default null) returns void language sql security definer set search_path = public, pg_temp as
$$ select app.notify_player(p_order, x.player_id, p_text) from app.participants(p_order) x
   where x.player_id is not null and x.player_id is distinct from p_except $$;

/* 與 17 相同，加上接力位置的分攤。指定費整筆留給原本（被指定）的打手，不參與比例 */
create or replace function app.recalc(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders; fin order_finance; r record; m record; base int; n int; i int := 0; used int := 0; g int; ex int; c int; dead boolean;
  w numeric[]; parts int[]; bparts int[]; xparts int[]; k int; fee int; mex int; mc int; ms int; sc int; ss int;
begin
  select * into o from orders where id = p_order;
  select * into fin from order_finance where order_id = p_order;
  dead := o.status = '已取消';
  select coalesce(sum(amount),0), count(*) into base, n from order_slots where order_id = p_order;
  for r in select s.idx, s.amount, s.player_id, s.bonus, s.designate_fee, f.commission_pct, f.fee_commissioned, f.extra, f.tip_share
           from order_slots s join slot_finance f using (order_id, idx) where s.order_id = p_order order by s.idx loop
    i := i + 1;
    g := case when i = n then fin.received - used
              else app.jsround(fin.received::float8 * (case when base <> 0 then r.amount::float8 / base::float8 else 1::float8 / n end)) end;
    used := used + g;
    select array_agg(x.contribution order by x.seq) into w from slot_member_contribs x where x.order_id = p_order and x.idx = r.idx;
    if w is null then
      /* 不抽指定費時：指定費整筆給打手，其餘照抽。實收不足時按比例 */
      ex := case when dead or r.fee_commissioned or r.player_id is null or r.designate_fee = 0 or r.amount = 0 then 0
                 else app.jsround(r.designate_fee::float8 * least(1::float8, g::float8 / r.amount::float8)) end;
      c := case when dead then 0 else app.jsround((g - ex)::float8 * r.commission_pct::float8 / 100) end;
      update slot_finance f set got = g, fee_exempt = ex,
        club_cut = c,
        player_share = case when dead or r.player_id is null then 0
                       else g - c + r.bonus + r.extra + r.tip_share end
      where f.order_id = p_order and f.idx = r.idx;
    else
      fee := case when r.designate_fee = 0 or r.amount = 0 then 0
                  else least(g, app.jsround(r.designate_fee::float8 * least(1::float8, g::float8 / r.amount::float8))) end;
      parts := app.weighted_split(g - fee, w);
      parts[1] := parts[1] + fee;
      bparts := app.weighted_split(r.bonus, w);
      xparts := app.weighted_split(r.extra, w);
      k := 0; sc := 0; ss := 0; ex := 0;
      for m in select x.seq, x.commission_pct, x.tip_share from slot_member_finance x where x.order_id = p_order and x.idx = r.idx order by x.seq loop
        k := k + 1;
        mex := case when dead or r.fee_commissioned or k > 1 then 0 else fee end;
        mc := case when dead then 0 else app.jsround((parts[k] - mex)::float8 * m.commission_pct::float8 / 100) end;
        ms := case when dead then 0 else parts[k] - mc + bparts[k] + xparts[k] + m.tip_share end;
        update slot_member_finance x set got = parts[k], fee_exempt = mex, club_cut = mc, player_share = ms, bonus = bparts[k], extra = xparts[k]
          where x.order_id = p_order and x.idx = r.idx and x.seq = m.seq;
        sc := sc + mc; ss := ss + ms; ex := ex + mex;
      end loop;
      update slot_finance f set got = g, fee_exempt = ex, club_cut = sc, player_share = ss where f.order_id = p_order and f.idx = r.idx;
    end if;
  end loop;
  update order_finance set
    cut = x.cut, share = x.share,
    bonus = case when dead then 0 else x.bonus end,
    cust_tip = case when dead then 0 else x.tips end,
    tip = case when dead then 0 else x.bonus + x.extra + x.tips end
  from (select sum(f.club_cut) cut, sum(f.player_share) share, coalesce(sum(s.bonus) filter (where s.player_id is not null), 0) bonus,
               sum(f.extra) extra, sum(f.tip_share) tips
        from order_slots s join slot_finance f using (order_id, idx) where s.order_id = p_order) x
  where order_finance.order_id = p_order;
  update orders set updated_at = now() where id = p_order;   -- 讓即時訂閱收得到
end $$;

/* 結單時（任何路徑）有人沒填比例 → 通知客服與老闆 */
create function app.relay_on_close() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare r record;
begin
  for r in select c.idx, coalesce(sum(c.contribution), 0) total, bool_or(c.contribution is null) missing
           from slot_member_contribs c where c.order_id = new.id group by c.idx order by c.idx loop
    if r.total = 0 then
      perform app.notify_roles(new.id, '{cs,owner}', '訂單 ' || new.order_no || ' 接力單尚未填比例，將平分（位置 ' || (r.idx + 1) || '）');
    elsif r.missing then
      perform app.notify_roles(new.id, '{cs,owner}', '訂單 ' || new.order_no || ' 接力單有人還沒填比例，未填的以 0 計算（位置 ' || (r.idx + 1) || '）');
    end if;
  end loop;
  return null;
end $$;
create trigger relay_close after update of status on public.orders for each row
  when (new.status = '已結單' and old.status is distinct from '已結單') execute function app.relay_on_close();

/* ── 加入／移除接手打手（客服、老闆） ── */
create function public.add_relay(p_order uuid, p_slot int, p_player uuid, p_note text default '')
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); s order_slots; f slot_finance; v_actor text; v_pct numeric; v_seq int; v_old uuid;
begin
  perform app.require_role(o.club_id, 'cs', 'owner');
  if o.status not in ('已排定','進行中','待顧客確認','有爭議') then perform app.fail('只有已排定或進行中（尚未結單）的訂單可以加接手打手'); end if;
  if o.status in ('待顧客確認','有爭議') then perform app.guard_own_order(p_order, o.club_id); end if;
  select * into s from order_slots where order_id = p_order and idx = p_slot;
  if not found or s.player_id is null then perform app.fail('這個位置還沒有打手'); end if;
  if not exists (select 1 from players where id = p_player and club_id = o.club_id and active) then perform app.fail('找不到打手'); end if;
  if exists (select 1 from app.participants(p_order) x where x.player_id = p_player)
     or exists (select 1 from order_slots where order_id = p_order and invite_player_id = p_player) then perform app.fail('這位打手已經在這張單上'); end if;
  if (select count(*) from slot_members where order_id = p_order and idx = p_slot) >= 4 then perform app.fail('一個位置最多 4 位打手接力'); end if;
  perform app.lock_players(array[p_player]);
  -- 只看剩下的時段有沒有撞單
  if app.is_booked(p_player, greatest(now(), o.starts_at), greatest(o.ends_at, now() + interval '30 minutes'), p_order) then perform app.fail('這位打手該時段有單'); end if;
  v_actor := app.actor(o.club_id); v_old := s.player_id;
  select * into f from slot_finance where order_id = p_order and idx = p_slot;
  if not exists (select 1 from slot_members where order_id = p_order and idx = p_slot) then
    insert into slot_members (order_id, idx, seq, club_id, player_id, source) values (p_order, p_slot, 0, o.club_id, s.player_id, s.source);
    insert into slot_member_contribs (order_id, idx, seq, club_id) values (p_order, p_slot, 0, o.club_id);
    insert into slot_member_finance (order_id, idx, seq, club_id, commission_pct, tip_share, fee_commissioned) values (p_order, p_slot, 0, o.club_id, f.commission_pct, f.tip_share, f.fee_commissioned);
  end if;
  select max(seq) + 1 into v_seq from slot_members where order_id = p_order and idx = p_slot;
  select coalesce((select commission_pct from player_private where player_id = p_player), base_rate) into v_pct from order_finance where order_id = p_order;
  insert into slot_members (order_id, idx, seq, club_id, player_id, source) values (p_order, p_slot, v_seq, o.club_id, p_player, '接手');
  insert into slot_member_contribs (order_id, idx, seq, club_id, note) values (p_order, p_slot, v_seq, o.club_id, left(btrim(coalesce(p_note,'')), 100));
  insert into slot_member_finance (order_id, idx, seq, club_id, commission_pct, fee_commissioned) values (p_order, p_slot, v_seq, o.club_id, v_pct, f.fee_commissioned);
  update order_slots set player_id = p_player, source = '客服指派' where order_id = p_order and idx = p_slot;
  update slot_finance set commission_pct = v_pct where order_id = p_order and idx = p_slot;
  perform app.log(p_order, v_actor, '接手打手 ' || app.pname(p_player) || ' 加入（接 ' || app.pname(v_old) || '）');
  perform app.log_self(p_order, p_player, 'assign');
  perform app.notify_player(p_order, p_player, '你被加入接手訂單 ' || o.order_no || '，打完記得回報，並填「打了多少」');
  perform app.notify_players(p_order, '訂單 ' || o.order_no || ' 由 ' || app.pname(p_player) || ' 接手，請填「打了多少」', p_player);
  perform app.notify_customer(p_order, '訂單 ' || o.order_no || ' 已安排打手 ' || app.pname(p_player) || ' 接手');
  update order_finance set handler = v_actor where order_id = p_order;
  perform app.recalc(p_order);
end $$;

-- 加錯人時移除最後一位接手者，位置還給前一位
create function public.remove_relay(p_order uuid, p_slot int) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); v_actor text; last slot_members; prev slot_members; v_old numeric;
begin
  perform app.require_role(o.club_id, 'cs', 'owner');
  if o.status in ('已結單','已取消') then perform app.fail('已結單或已取消的訂單不能移除接手打手'); end if;
  if o.status in ('待顧客確認','有爭議') then perform app.guard_own_order(p_order, o.club_id); end if;
  select * into last from slot_members where order_id = p_order and idx = p_slot order by seq desc limit 1;
  if not found or last.seq = 0 then perform app.fail('這個位置沒有接手打手'); end if;
  select * into prev from slot_members where order_id = p_order and idx = p_slot and seq < last.seq order by seq desc limit 1;
  v_actor := app.actor(o.club_id);
  select contribution into v_old from slot_member_contribs where order_id = p_order and idx = p_slot and seq = last.seq;
  if v_old is not null then
    insert into contribution_log (order_id, club_id, idx, player_id, old_value, new_value, actor_id, actor)
    values (p_order, o.club_id, p_slot, last.player_id, v_old, null, auth.uid(), v_actor);
  end if;
  update slot_finance set commission_pct = (select commission_pct from slot_member_finance where order_id = p_order and idx = p_slot and seq = prev.seq)
    where order_id = p_order and idx = p_slot;
  delete from slot_members where order_id = p_order and idx = p_slot and seq = last.seq;
  update order_slots set player_id = prev.player_id, source = case when prev.seq = 0 then prev.source else '客服指派' end
    where order_id = p_order and idx = p_slot;
  if prev.seq = 0 then delete from slot_members where order_id = p_order and idx = p_slot; end if;
  perform app.log(p_order, v_actor, '移除接手打手 ' || app.pname(last.player_id));
  perform app.notify_player(p_order, last.player_id, '訂單 ' || o.order_no || ' 的接手安排已取消');
  update order_finance set handler = v_actor where order_id = p_order;
  perform app.recalc(p_order);
end $$;

/* 填「打了多少」。打手只能填自己的（結單前）；客服結單前可填任何人的；老闆隨時可改。
   回傳 {"paid": [名稱…]}：分潤有變、而且那個月已經標記發薪的打手（發薪紀錄不會被改） */
create function public.set_contribution(p_order uuid, p_slot int, p_player uuid, p_value numeric)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id); v_player uuid; m slot_members; v_old numeric;
  v_owner boolean := app.has_role(o.club_id, 'owner'); v_before jsonb; v_paid jsonb := '[]';
begin
  v_player := coalesce(p_player, me);
  if not v_owner then
    if me is not null and v_player = me then null;          -- 自己的
    elsif app.has_role(o.club_id, 'cs') then perform app.guard_own_order(p_order, o.club_id);
    else perform app.deny(); end if;
  end if;
  select * into m from slot_members where order_id = p_order and idx = p_slot and player_id = v_player;
  if not found then
    if v_owner or app.has_role(o.club_id, 'cs') then perform app.fail('這位打手不在這個接力位置上'); else perform app.deny(); end if;
  end if;
  if o.status = '已取消' then perform app.fail('訂單已取消'); end if;
  if o.status = '已結單' and not v_owner then perform app.fail('訂單已結單，要修改請找老闆'); end if;
  if p_value is not null and (p_value < 0 or p_value > 99999999 or p_value <> round(p_value, 2)) then
    perform app.fail('請填 0 以上的數字，最多 2 位小數'); end if;
  select contribution into v_old from slot_member_contribs where order_id = p_order and idx = p_slot and seq = m.seq;
  if v_old is not distinct from p_value then return jsonb_build_object('paid', v_paid); end if;
  select jsonb_object_agg(seq, player_share) into v_before from slot_member_finance where order_id = p_order and idx = p_slot;
  update slot_member_contribs set contribution = p_value where order_id = p_order and idx = p_slot and seq = m.seq;
  insert into contribution_log (order_id, club_id, idx, player_id, old_value, new_value, actor_id, actor)
  values (p_order, o.club_id, p_slot, v_player, v_old, p_value, auth.uid(), app.actor(o.club_id));
  perform app.recalc(p_order);
  if o.status = '已結單' then
    select coalesce(jsonb_agg(p.name order by f.seq), '[]') into v_paid
    from slot_member_finance f join slot_members x using (order_id, idx, seq) join players p on p.id = x.player_id
    join clubs c on c.id = o.club_id
    where f.order_id = p_order and f.idx = p_slot and f.player_share is distinct from (v_before->>f.seq::text)::int
      and exists (select 1 from payouts po where po.club_id = o.club_id and po.player_id = x.player_id
                  and po.month = to_char(o.closed_at at time zone c.timezone, 'YYYY-MM'));
  end if;
  return jsonb_build_object('paid', v_paid);
end $$;

/* ── 原有函式配合接力 ── */
create or replace function public.start_order(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id);
begin
  if me is null or not exists (select 1 from app.participants(p_order) x where x.player_id = me) then perform app.deny(); end if;
  if o.status <> '已排定' then perform app.fail('這張單目前不能開始'); end if;
  update orders set status = '進行中' where id = p_order;
  perform app.log(p_order, app.pname(me), '開始服務');
end $$;

/* 與 05 相同，加上接力位置不能直接換人 */
create or replace function public.assign_slot(p_order uuid, p_slot int, p_player uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); s order_slots; v_actor text; v_before text; old uuid;
begin
  perform app.require_role(o.club_id, 'cs', 'accountant', 'owner');
  if o.status = '已取消' then perform app.fail('訂單已取消'); end if;
  if o.status = '已結單' then perform app.require_role(o.club_id, 'owner'); end if;
  if o.status in ('待顧客確認','有爭議') then perform app.guard_own_order(p_order, o.club_id); end if;
  select * into s from order_slots where order_id = p_order and idx = p_slot;
  if not found then perform app.fail('沒有這個位置'); end if;
  if s.player_id is not distinct from p_player then return; end if;
  if exists (select 1 from slot_members where order_id = p_order and idx = p_slot) then perform app.fail('這個位置有接手紀錄，請先「移除接手」再改指派'); end if;
  v_actor := app.actor(o.club_id); v_before := o.status; old := s.player_id;
  if p_player is not null then
    if not exists (select 1 from players where id = p_player and club_id = o.club_id and active) then perform app.fail('找不到打手'); end if;
    if exists (select 1 from order_slots where order_id = p_order and idx <> p_slot and player_id = p_player) then perform app.fail('兩個位置不能是同一人'); end if;
    if exists (select 1 from slot_members where order_id = p_order and player_id = p_player) then perform app.fail('這位打手已經在這張單上'); end if;
    perform app.lock_players(array[p_player]);
    if app.clash(p_order, p_player) then perform app.fail('這位打手該時段有單'); end if;
  end if;
  perform app.drop_fee(p_order, p_slot, v_actor);
  if p_player is not null then
    update order_slots set invite_player_id = null, invite_from_player_id = null, invite_at = null where order_id = p_order and invite_player_id = p_player;
    perform app.fill(p_order, p_slot, p_player, '客服指派');
    update order_slots set bonus = 0 where order_id = p_order and idx = p_slot;
    perform app.log(p_order, v_actor, '指派 ' || app.pname(p_player));
    perform app.notify_player(p_order, p_player, '你被指派了訂單 ' || o.order_no);
    perform app.notify_customer(p_order, '訂單 ' || o.order_no || ' 已安排打手 ' || app.pname(p_player));
    perform app.log_self(p_order, p_player, 'assign');
  else
    perform app.empty_slot(p_order, p_slot);
    perform app.log(p_order, v_actor, '移除打手 ' || app.pname(old));
  end if;
  if v_before = '已排定' and exists (select 1 from order_slots where order_id = p_order and player_id is null) then
    update orders set status = '待確認' where id = p_order;
  else
    perform app.settle_full(p_order, v_actor);
  end if;
  update order_finance set handler = v_actor where order_id = p_order;
  perform app.recalc(p_order);
end $$;

/* 與 06 相同，加上接力中的位置不能退單 */
create or replace function public.withdraw_slot(p_order uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); me uuid := app.my_player_id(o.club_id); s order_slots; v_name text;
begin
  if me is null then perform app.deny(); end if;
  select * into s from order_slots where order_id = p_order and player_id = me;
  if not found or o.status not in ('待確認','已排定') then perform app.fail('開始後不能退單'); end if;
  if exists (select 1 from slot_members where order_id = p_order and idx = s.idx) then perform app.fail('接力中的單不能退單，請聯絡客服'); end if;
  v_name := app.pname(me);
  perform app.drop_fee(p_order, s.idx, v_name);
  perform app.empty_slot(p_order, s.idx);
  update order_slots set invite_player_id = null, invite_from_player_id = null, invite_at = null where order_id = p_order and invite_from_player_id = me;
  update orders set status = '待確認' where id = p_order;
  insert into bounties (order_id, club_id, amount, note, posted_by) values (p_order, o.club_id, s.bonus, '有人退單，徵人補位', v_name)
    on conflict (order_id) do update set solo = false;
  perform app.log(p_order, v_name, '退單，退回搶單大廳');
  perform app.notify_roles(p_order, '{cs,owner}', v_name || ' 退出訂單 ' || o.order_no || '，已回到搶單大廳');
  perform app.recalc(p_order);
end $$;

/* 小費：p_parts 依「位置、接手順序」列出每一位參與者（沒接力時就是依位置，和以前一樣） */
create or replace function public.add_tip(p_order uuid, p_parts int[], p_method uuid, p_report text) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); v_total int; v_id uuid; v_ids uuid[];
begin
  if not app.is_order_customer(p_order) then perform app.deny(); end if;
  p_parts := array(select unnest(p_parts));   -- 索引一律從 1 起算
  if o.status <> '已結單' then perform app.fail('訂單完成後才能給小費'); end if;
  v_ids := array(select x.player_id from app.participants(p_order) x order by x.idx, x.seq);
  if coalesce(cardinality(p_parts),0) <> cardinality(v_ids)
     or exists (select 1 from unnest(p_parts) x where x is null or x < 0 or x > 1000000)
     or exists (select 1 from unnest(v_ids, p_parts) u(pid, amt) where u.pid is null and u.amt <> 0) then perform app.fail('小費金額不正確'); end if;
  v_total := (select sum(x) from unnest(p_parts) x);
  if v_total <= 0 then perform app.fail('請選擇小費金額'); end if;
  if btrim(coalesce(p_report,'')) = '' then perform app.fail('請填小費的付款末五碼或說明'); end if;
  if not exists (select 1 from payment_methods where id = p_method and club_id = o.club_id and active) then perform app.fail('付款方式不存在'); end if;
  insert into tips (order_id, club_id, amount, parts, player_ids, method_id, report) values (p_order, o.club_id, v_total, p_parts, v_ids, p_method, left(btrim(p_report),60)) returning id into v_id;
  perform app.log(p_order, app.cust_actor(o.club_id), '回報小費付款');
  perform app.notify_roles(p_order, '{accountant,owner}', '訂單 ' || o.order_no || ' 有一筆小費待確認');
  update orders set updated_at = now() where id = p_order;
  return v_id;
end $$;

create or replace function public.confirm_tip(p_tip uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare t tips; o orders; r record; v_idx int;
begin
  select * into t from tips where id = p_tip;
  if not found then perform app.deny(); end if;
  o := app.lock_order(t.order_id);
  perform app.require_role(o.club_id, 'accountant', 'owner');
  update tips set status = '已收款' where id = p_tip and status = '待確認';
  if not found then perform app.fail('這筆小費已經處理過了'); end if;
  if t.player_ids is null then
    update slot_finance set tip_share = tip_share + coalesce(t.parts[idx+1], 0) where order_id = o.id;
  else
    for r in select u.pid, u.amt from unnest(t.player_ids, t.parts) u(pid, amt) where u.pid is not null and u.amt > 0 loop
      select x.idx into v_idx from app.participants(o.id) x where x.player_id = r.pid;
      -- 回報之後、入帳之前老闆改派過人：記在那個位置上
      if v_idx is null then v_idx := array_position(t.player_ids, r.pid) - 1; end if;
      update slot_finance set tip_share = tip_share + r.amt where order_id = o.id and idx = v_idx;
      update slot_member_finance f set tip_share = f.tip_share + r.amt from slot_members m
        where m.order_id = o.id and m.player_id = r.pid and f.order_id = m.order_id and f.idx = m.idx and f.seq = m.seq;
    end loop;
  end if;
  perform app.log(o.id, app.actor(o.club_id), '確認小費入帳');
  perform app.notify_players(o.id, '你收到訂單 ' || o.order_no || ' 的顧客小費');
  perform app.notify_customer(o.id, '訂單 ' || o.order_no || ' 的小費已確認');
  perform app.recalc(o.id);
end $$;

/* 薪資與明細：接力位置每人一列、用各自的分攤（單數每位參與者都算 1 單） */
create or replace function app.order_rows(p_club uuid, p_month text, p_player uuid) returns table (
  order_id uuid, order_no text, closed_at timestamptz, plan_name text, received int, cut int, tip int, share int)
language sql stable security definer set search_path = public, pg_temp as $$
  select o.id, o.order_no, o.closed_at, o.plan_name, x.got, x.club_cut, x.tip, x.player_share
  from orders o join clubs c on c.id = o.club_id
  join (
    select s.order_id, f.got, f.club_cut, s.bonus + f.extra + f.tip_share as tip, f.player_share
      from order_slots s join slot_finance f on f.order_id = s.order_id and f.idx = s.idx
      where s.player_id = p_player and not exists (select 1 from slot_members m where m.order_id = s.order_id and m.idx = s.idx)
    union all
    select m.order_id, f.got, f.club_cut, f.bonus + f.extra + f.tip_share, f.player_share
      from slot_members m join slot_member_finance f on f.order_id = m.order_id and f.idx = m.idx and f.seq = m.seq
      where m.player_id = p_player
  ) x on x.order_id = o.id
  where o.club_id = p_club and o.status = '已結單' and to_char(o.closed_at at time zone c.timezone, 'YYYY-MM') = p_month
  order by o.closed_at
$$;

/* 帳務表：打手欄列出接力的每一位（用 → 串起來），抽成欄列出各人的 % */
create or replace function public.ledger(p_club uuid, p_from date, p_to date) returns table (
  order_id uuid, order_no text, date date, customer text, plan_name text, sub_name text, team_size int, players text,
  due int, received int, pay_method text, pay_status text, rate text, cut int, share int, tip int, note text, status text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform app.require_role(p_club, 'accountant', 'owner');
  return query
  select o.id, o.order_no, (o.created_at at time zone c.timezone)::date, coalesce(nullif(cu.nick,''), cu.phone), o.plan_name, o.sub_name, o.team_size,
    (select string_agg(x.names, '、' order by x.idx) from (
       select a.idx, string_agg(coalesce(p.name, '待指派'), '→' order by a.seq) names
       from app.participants(o.id) a left join players p on p.id = a.player_id group by a.idx) x),
    b.due, f.received, case when b.wallet then '儲值（本金 ' || b.wallet_principal || '／贈 ' || b.wallet_bonus || '）' else pm.name end, b.pay_status,
    (select string_agg(r, '／' order by first) from (
       select trim_scale(coalesce(mf.commission_pct, sf.commission_pct))::text r, min(sf.idx * 10 + coalesce(mf.seq, 0)) first
       from slot_finance sf left join slot_member_finance mf on mf.order_id = sf.order_id and mf.idx = sf.idx
       where sf.order_id = o.id group by 1) x),
    f.cut, f.share, f.tip, b.note, o.status
  from orders o join clubs c on c.id = o.club_id
  join order_bills b on b.order_id = o.id join order_finance f on f.order_id = o.id
  join customers cu on cu.id = o.customer_id left join payment_methods pm on pm.id = b.pay_method_id
  where o.club_id = p_club and (o.created_at at time zone c.timezone)::date between p_from and p_to
  order by o.created_at, o.order_no;
end $$;

/* 與 20 相同，發薪檢查也算接力過的打手 */
create or replace function public.delete_order(p_order uuid, p_reason text default '')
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
         and exists (select 1 from app.participants(p_order) s join payouts p on p.player_id = s.player_id where p.paid_at >= o.created_at)) then
    perform app.fail('只有未付款且已取消的訂單可以刪除');
  end if;
  insert into order_deletions (club_id, order_no, order_created_at, amount, customer_id, deleted_by, reason)
    values (o.club_id, o.order_no, o.created_at, b.due, o.customer_id, auth.uid(), v_reason);
  delete from orders where id = p_order;   -- 子表靠 on delete cascade
end $$;

revoke execute on function app.is_my_member(uuid, int, int), app.participants(uuid), app.weighted_split(int, numeric[]), app.relay_on_close()
  from public, anon, authenticated;
grant execute on function app.is_my_member(uuid, int, int) to anon, authenticated;
revoke execute on function public.add_relay(uuid, int, uuid, text), public.remove_relay(uuid, int), public.set_contribution(uuid, int, uuid, numeric)
  from public, anon, authenticated;
grant execute on function public.add_relay(uuid, int, uuid, text), public.remove_relay(uuid, int), public.set_contribution(uuid, int, uuid, numeric) to authenticated;
