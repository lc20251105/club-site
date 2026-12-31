-- 兩家俱樂部與初始菜單。可重複執行：已存在的列不會被覆蓋（老闆在後台改過的內容保留）。
-- 打手、收款帳號、LINE 連結留空，由俱樂部在後台填。時數（hours）是預估值，用來卡打手時段：半小時約打 700W，依保底／上限無條件進位到半小時。
-- 沒有可換算數字的項目（#1、#17、#19）沿用暫估值。
begin;
insert into public.clubs (slug, name) values ('lc', 'LC工作室'), ('mami', '媽咪純女電競') on conflict (slug) do nothing;

create temporary table seed_plans (key text, name text, icon text, intro text, sort int) on commit drop;
insert into seed_plans values
  ('value', '性價比體驗單', 'gift', '第一次來或想小試身手的入門單。', 1),
  ('secret', '絕密護航單', 'shield', '絕密地圖保底護航。注意：有女陪陪炸單不加保底。', 2),
  ('gamble', '賭大紅單', 'dice', '出大紅即結單；若沒出大紅則打到上限。', 3),
  ('sure', '必出大紅單', 'box', '有保底且無上限，不出大紅一直打。', 4),
  ('fun', '趣味娛樂單', 'rocket', '換個玩法的趣味單。', 5);

create temporary table seed_items (key text, plan text, name text, price int, hours numeric, description text, rules text,
  limit_kind text, limit_group text, free_designate boolean, sort int) on commit drop;
insert into seed_items values
  ('01', 'value', '保1大紅 不出不結', 800, 1, '首單體驗，限一人一單。', '保底 1 個大紅，沒出不結單。', 'once_per_customer', '', false, 1),
  ('02', 'value', '保底700W', 300, 0.5, '與「保底2000W」二擇一，每月限每人一單。', '撤離帶出累計達 700W。', 'monthly_group', 'trial', false, 2),
  ('03', 'value', '保底2000W', 900, 1.5, '與「保底700W」二擇一，每月限每人一單。', '撤離帶出累計達 2000W。', 'monthly_group', 'trial', false, 3),
  ('04', 'secret', '絕密保底700W', 400, 0.5, '可免費指定女陪陪。', '保底 700W；有女陪陪炸單不加保底。', 'none', '', true, 4),
  ('05', 'secret', '絕密保底1000W', 600, 1, '可免費指定女陪陪。', '保底 1000W；有女陪陪炸單不加保底。', 'none', '', true, 5),
  ('06', 'secret', '絕密保底1500W', 800, 1.5, '', '保底 1500W；有女陪陪炸單不加保底。', 'none', '', false, 6),
  ('07', 'secret', '絕密保底4000W', 2000, 3, '', '保底 4000W；有女陪陪炸單不加保底。', 'none', '', false, 7),
  ('08', 'secret', '絕密保底8888W', 3800, 6.5, '', '保底 8888W；有女陪陪炸單不加保底。', 'none', '', false, 8),
  ('09', 'gamble', '1大紅 上限2200萬', 1000, 2, '', '出 1 個大紅即結單；沒出則打到 2200萬。百萬以上收藏品、紅房卡算1大紅；限定絢彩公仔、賽季限定紅算1大紅；複雜呼吸機、裝甲車電池、ECMO、微型反應爐、巴克什三幻神算3大紅；非洲之心算6大紅；海洋之淚算9大紅。', 'none', '', false, 9),
  ('10', 'gamble', '3大紅 上限6000萬', 2500, 4.5, '', '出 3 個大紅即結單；沒出則打到 6000萬。百萬以上收藏品、紅房卡算1大紅；限定絢彩公仔、賽季限定紅算1大紅；複雜呼吸機、裝甲車電池、ECMO、微型反應爐、巴克什三幻神算3大紅；非洲之心算6大紅；海洋之淚算9大紅。', 'none', '', false, 10),
  ('11', 'gamble', '10大紅 上限200M', 8000, 14.5, '', '出 10 個大紅即結單；沒出則打到 200M。百萬以上收藏品、紅房卡算1大紅；限定絢彩公仔、賽季限定紅算1大紅；複雜呼吸機、裝甲車電池、ECMO、微型反應爐、巴克什三幻神算3大紅；非洲之心算6大紅；海洋之淚算9大紅。', 'none', '', false, 11),
  ('12', 'sure', '保1大紅 保底1500萬', 1300, 1.5, '', '保 1 個大紅且保底 1500萬，無上限。百萬以上收藏品、紅房卡算1大紅；限定絢彩公仔、賽季限定紅算1大紅；複雜呼吸機、裝甲車電池、ECMO、微型反應爐、巴克什三幻神算3大紅；非洲之心算6大紅；海洋之淚算9大紅。', 'none', '', false, 12),
  ('13', 'sure', '保3大紅 保底3400萬', 3200, 2.5, '', '保 3 個大紅且保底 3400萬，無上限。百萬以上收藏品、紅房卡算1大紅；限定絢彩公仔、賽季限定紅算1大紅；複雜呼吸機、裝甲車電池、ECMO、微型反應爐、巴克什三幻神算3大紅；非洲之心算6大紅；海洋之淚算9大紅。', 'none', '', false, 13),
  ('14', 'sure', '保10大紅 保底110M', 10000, 8, '', '保 10 個大紅且保底 110M，無上限。百萬以上收藏品、紅房卡算1大紅；限定絢彩公仔、賽季限定紅算1大紅；複雜呼吸機、裝甲車電池、ECMO、微型反應爐、巴克什三幻神算3大紅；非洲之心算6大紅；海洋之淚算9大紅。', 'none', '', false, 14),
  ('15', 'fun', '成功越獄 保底2200W', 1600, 2, '開局指定 1、2 或 3 號閘口。', '保底 2200W；打手必須帶老闆從指定閘口撤離才算成功。', 'none', '', false, 15),
  ('16', 'fun', '絕密打工人搬水泥', 1000, 1, '摸到一個水泥 +70W。', '保底 1200W，摸到一個水泥 +70W。', 'none', '', false, 16),
  ('17', 'fun', '小金績杯', 1788, 2, '第一場撤離有多少個小金杯，後面就需撤離幾把。', '保底總撤 3 把，上限總撤 6 把。', 'none', '', false, 17),
  ('18', 'fun', '牛魔王', 1888, 1.5, '摸一個牛角 +60W。', '保底 1888萬，摸一個牛角 +60W。', 'none', '', false, 18),
  ('19a', 'fun', '消耗浮木單 1把', 500, 1, '無保底，開局上橋。', '開局上橋，吃飽撤離即算成功結單，共 1 把。', 'none', '', false, 19),
  ('19b', 'fun', '消耗浮木單 4把', 1788, 3, '無保底，開局上橋。', '開局上橋，吃飽撤離即算成功結單，共 4 把。', 'none', '', false, 20);

-- id 由「俱樂部代號＋項目」算出，重跑時才認得是同一列
insert into public.plans (id, club_id, name, icon, intro, billing, sort)
select md5(c.slug || ':plan:' || p.key)::uuid, c.id, p.name, p.icon, p.intro, 'flat', p.sort
from public.clubs c cross join seed_plans p where c.slug in ('lc','mami')
on conflict (id) do nothing;

insert into public.sub_plans (id, club_id, plan_id, name, price, price_duo, allow_duo, description, unit, hours, sort, limit_kind, limit_group, free_designate, rules, hours_is_minimum)
select md5(c.slug || ':item:' || i.key)::uuid, c.id, md5(c.slug || ':plan:' || i.plan)::uuid, i.name, i.price, i.price, true, i.description, '單', i.hours, i.sort,
       i.limit_kind, i.limit_group, i.free_designate, i.rules, i.key in ('12','13','14')
from public.clubs c cross join seed_items i where c.slug in ('lc','mami')
on conflict (id) do nothing;
commit;

-- 兩家預設背景色：粉紅（老闆可在外觀設定改）
update public.club_settings s set look = s.look || '{"bg":"#fde6ee"}'::jsonb from public.clubs c where c.id = s.club_id and c.slug in ('lc','mami') and coalesce(s.look->>'bg','') = '';
