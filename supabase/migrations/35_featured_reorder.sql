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
