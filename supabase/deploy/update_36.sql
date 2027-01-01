begin;
/* 36 單護／雙護分開：
   sub_plans.solo_only＝只能單護（1 位打手）。這時 price 就是單護價（計時單＝基本時薪），不出現雙護；限時特價也適用。
   指定打手一律照打手自己的時薪（原規則不變）。既有資料 solo_only 全是 false，行為不變。 */
alter table public.sub_plans add column solo_only boolean not null default false;

create or replace function app.quote(p_club uuid, p_plan uuid, p_sub uuid, p_qty int, p_team int, p_players uuid[], p_addons uuid[], p_designate boolean[], p_customer uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare pl plans; sb sub_plans; pr players; n int; i int; amounts int[] := '{}'; fees int[] := '{}'; base int[]; v_addons jsonb; v_addon_total int; f int; v_h double precision; v_long double precision;
  fs flash_sales; v_list int; v_unit int; v_flash jsonb; v_def boolean := app.duo_default(p_club); v_used_up boolean := false;
begin
  select * into pl from plans where id = p_plan and club_id = p_club;
  if not found then perform app.fail('找不到方案'); end if;
  select * into sb from sub_plans where id = p_sub and plan_id = p_plan;
  if not found then perform app.fail('找不到子方案'); end if;
  if p_qty is null or p_qty < 1 then perform app.fail('數量不正確'); end if;
  if v_def then
    /* 預設雙護：沒指定人數就是 2 位；只有勾了「可單護」（一口價還要有單護價）的子方案能下 1 位。
       員工、老闆代客下單也一樣 */
    n := case when sb.solo_only then 1 when p_team = 1 then 1 else 2 end;
    if sb.solo_only and p_team = 2 then perform app.fail('這個項目只開放單護（1 位打手）'); end if;
    if n = 1 and not sb.solo_only and not (sb.allow_solo and (pl.billing = 'hourly' or sb.price_solo is not null)) then
      perform app.fail('這個項目只開放雙護（2 位打手），不能單護下單');
    end if;
  else
    n := case when sb.solo_only then 1 when p_team = 2 and sb.allow_duo and (pl.billing = 'hourly' or sb.price_duo is not null) then 2 else 1 end;
  end if;
  if pl.billing <> 'hourly' then
    /* 預設雙護：price＝雙護價（兩位合計），price_solo＝單護價。原本模式：price＝單人價，price_duo＝雙護總價 */
    v_list := case when sb.solo_only then sb.price when v_def then (case when n = 2 then sb.price else sb.price_solo end)
                   else (case when n = 2 then sb.price_duo else sb.price end) end;
    v_unit := v_list;
    /* 預設雙護的店，限時特價只換雙護價；單護一律收單護價 */
    if not (v_def and n = 1 and not sb.solo_only) then fs := app.flash_for(sb.id); end if;
    /* 這個帳號的特價次數用完：照原價算（仍可下單） */
    if fs.id is not null and p_customer is not null and fs.per_account_count is not null
       and app.flash_account_used(fs.id, p_customer, fs.per_account_period) >= fs.per_account_count then
      v_used_up := true; fs := null;
    end if;
    if fs.id is not null then
      /* 單人：特價就是新單價。雙護：雙護總價折掉同樣的金額（雙護＝單人價時，結果就是特價） */
      v_unit := case when n = 2 and not v_def then least(v_list, greatest(fs.price, v_list - (sb.price - fs.price))) else fs.price end;
      if v_unit < v_list then
        v_flash := jsonb_build_object('id', fs.id, 'label', fs.label, 'unit_price', v_unit, 'list_unit_price', v_list,
          'list_total', v_list * p_qty, 'total', v_unit * p_qty, 'ends_at', fs.ends_at,
          'remaining', case when fs.quota is not null then fs.quota - app.flash_used(fs.id) end);
      end if;
    end if;
    base := app.split(v_unit * p_qty, n);
  end if;
  for i in 1..n loop
    pr := null;
    if p_players[i] is not null then
      select * into pr from players where id = p_players[i] and club_id = p_club;
      if not found then perform app.fail('找不到打手'); end if;
    end if;
    f := case when pr.id is not null and coalesce(p_designate[i], false) and pl.billing <> 'hourly' and not sb.free_designate then pr.designate_fee else 0 end;
    fees := fees || f;
    amounts := amounts || (f + case when pl.billing = 'hourly' then coalesce(pr.hourly_rate, sb.price) * p_qty else base[i] end);
  end loop;
  select coalesce(jsonb_agg(jsonb_build_object('name', name, 'price', price) order by sort, name), '[]'), coalesce(sum(price), 0)
    into v_addons, v_addon_total from addons where plan_id = p_plan and id = any(coalesce(p_addons, '{}'));
  v_h := greatest(0.5, ceil(sb.hours * p_qty * 2) / 2);
  select long_order_hours into v_long from club_settings where club_id = p_club;
  return jsonb_build_object('team_size', n, 'amounts', to_jsonb(amounts), 'fees', to_jsonb(fees), 'addons', v_addons, 'addon_total', v_addon_total,
    'due', (select sum(x) from unnest(amounts) x) + v_addon_total, 'rules', sb.rules, 'free_designate', sb.free_designate, 'hours', v_h,
    'hours_min', sb.hours_is_minimum, 'flash', v_flash, 'flash_used_up', v_used_up, 'long', v_h > v_long, 'reserved_hours', least(v_h, v_long));
end $$;

commit;
