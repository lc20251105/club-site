-- 02 權限判斷（RLS 與 RPC 共用）。security definer：避免 policy 互相遞迴。
-- 所有身分判斷都要求 active；停用的成員什麼角色都沒有
create function app.is_member(p_club uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select exists (select 1 from memberships where club_id = p_club and user_id = auth.uid() and active) $$;

create function app.has_role(p_club uuid, variadic p_roles text[]) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select exists (select 1 from memberships where club_id = p_club and user_id = auth.uid() and active and roles && p_roles) $$;

create function app.is_staff(p_club uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select app.has_role(p_club, 'cs', 'accountant', 'owner') $$;

-- 目前登入者在這家俱樂部的打手 id（要有 player 身分且未停用）
create function app.my_player_id(p_club uuid) returns uuid language sql stable security definer set search_path = public, pg_temp as
$$ select pp.player_id from player_private pp
   join memberships m on m.club_id = pp.club_id and m.user_id = pp.user_id and m.active and 'player' = any(m.roles)
   where pp.club_id = p_club and pp.user_id = auth.uid() $$;

create function app.is_my_customer(p_customer uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select exists (select 1 from customers c join memberships m on m.club_id = c.club_id and m.user_id = c.user_id and m.active
                  where c.id = p_customer and c.user_id = auth.uid()) $$;

create function app.is_order_customer(p_order uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select exists (select 1 from orders o where o.id = p_order and app.is_my_customer(o.customer_id)) $$;

-- 打手在這張單上（含受邀中）
create function app.is_order_player(p_order uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select exists (select 1 from order_slots s where s.order_id = p_order
                  and app.my_player_id(s.club_id) in (s.player_id, s.invite_player_id)) $$;

create function app.is_hall_order(p_order uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select exists (select 1 from bounties b join orders o on o.id = b.order_id
                  where b.order_id = p_order and o.status = '待確認' and app.my_player_id(o.club_id) is not null) $$;

create function app.is_my_slot(p_order uuid, p_idx int) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select exists (select 1 from order_slots s where s.order_id = p_order and s.idx = p_idx and s.player_id = app.my_player_id(s.club_id)) $$;
