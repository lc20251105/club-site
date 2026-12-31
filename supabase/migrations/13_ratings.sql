-- 13 陪陪評分表：取代單一星數。每張單每位打手一份，四項 1～5 分＋意見（可不填）。
-- 公開與一般人只拿得到每位打手的平均（rating_summary）；逐筆與意見只有該店老闆、客服、填寫的顧客本人讀得到。

alter table public.reviews
  add column skill int check (skill between 1 and 5),      -- 技術評價
  add column voice int check (voice between 1 and 5),      -- 聲音評價
  add column emotion int check (emotion between 1 and 5),  -- 情緒價值
  add column overall int check (overall between 1 and 5),  -- 總滿意度
  add column comment text not null default '';             -- 意見給予
update public.reviews set skill = stars, voice = stars, emotion = stars, overall = stars, comment = text;
alter table public.reviews
  alter column skill set not null, alter column voice set not null, alter column emotion set not null, alter column overall set not null;

drop policy reviews_public on public.reviews;
drop policy reviews_auth on public.reviews;
revoke all on public.reviews from anon;  -- 連同原本的欄位授權一起收回
alter table public.reviews drop column stars, drop column text;
create policy reviews_read on public.reviews for select to authenticated
  using (app.has_role(club_id, 'cs', 'owner') or app.is_order_customer(order_id));

drop function public.add_review(uuid, jsonb, text);

-- p_ratings：[{"player_id":"…","skill":5,"voice":4,"emotion":5,"overall":5,"comment":""}, …]
-- 只放有填的打手；沒放的之後仍可再填
create function public.add_ratings(p_order uuid, p_ratings jsonb) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o orders := app.lock_order(p_order); c customers; e jsonb; k text; pid uuid;
begin
  if not app.is_order_customer(p_order) then perform app.deny(); end if;
  if o.status <> '已結單' then perform app.fail('訂單完成後才能評分'); end if;
  if p_ratings is null or jsonb_typeof(p_ratings) <> 'array' or jsonb_array_length(p_ratings) = 0 then perform app.fail('請填寫評分'); end if;
  select * into c from customers where id = o.customer_id;
  for e in select * from jsonb_array_elements(p_ratings) loop
    foreach k in array array['skill','voice','emotion','overall'] loop
      if jsonb_typeof(e->k) is distinct from 'number' or (e->>k) !~ '^[1-5]$' then perform app.fail('每一項請填 1 到 5 的整數'); end if;
    end loop;
    if coalesce(e->>'player_id','') !~ '^[0-9a-fA-F-]{36}$' then perform app.fail('這位打手不在這張單上'); end if;
    pid := (e->>'player_id')::uuid;
    if not exists (select 1 from order_slots where order_id = p_order and player_id = pid) then perform app.fail('這位打手不在這張單上'); end if;
    if exists (select 1 from reviews where order_id = p_order and player_id = pid) then perform app.fail('這位打手已經評過分了'); end if;
    insert into reviews (club_id, order_id, customer_id, nickname, player_id, plan_id, skill, voice, emotion, overall, comment)
    values (o.club_id, p_order, c.id, coalesce(nullif(c.nick,''),'匿名老闆'), pid, o.plan_id,
            (e->>'skill')::int, (e->>'voice')::int, (e->>'emotion')::int, (e->>'overall')::int, left(btrim(coalesce(e->>'comment','')), 500));
  end loop;
end $$;

-- 每位打手的平均（不含任何逐筆內容）。下架的打手只有員工與本人看得到
create function public.rating_summary(p_club uuid) returns table (
  player_id uuid, rating_count int, skill numeric, voice numeric, emotion numeric, overall numeric, average numeric)
language sql stable security definer set search_path = public, pg_temp as $$
  select r.player_id, count(*)::int, round(avg(r.skill), 2), round(avg(r.voice), 2), round(avg(r.emotion), 2), round(avg(r.overall), 2),
         round(avg((r.skill + r.voice + r.emotion + r.overall) / 4.0), 2)
  from reviews r join players p on p.id = r.player_id and p.club_id = r.club_id
  where r.club_id = p_club and r.published
    and (p.active or app.is_staff(p_club) or p.id = app.my_player_id(p_club))
  group by r.player_id
$$;

revoke execute on function public.add_ratings(uuid, jsonb), public.rating_summary(uuid) from public, anon, authenticated;
grant execute on function public.add_ratings(uuid, jsonb) to authenticated;
grant execute on function public.rating_summary(uuid) to anon, authenticated;
