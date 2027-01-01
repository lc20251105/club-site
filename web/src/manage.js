/* 方案／打手管理、打手本人頁面、設定 */
/* ---------- 方案管理 ---------- */
PANELS.plans = el => {
  const ps = [...Store.list('plans')].sort((a, b) => a.sort - b.sort);
  el.innerHTML = `<div class="row between" style="margin-bottom:12px"><h2 style="margin:0">方案管理</h2><button class="btn" data-act="edit-plan" data-id="">＋ 新增方案</button></div>
  ${Featured.html()}<p class="small muted" style="margin:0 0 8px">按住 ⠿ 拖拉可以調整方案順序，放開就儲存。</p><div class="stack" id="plan-list">${ps.map(p => `<div class="card stripe row between" data-plan="${esc(p.id)}" data-sort-item style="--stripe:${p.on ? '#7ba68a' : '#b9b1a0'}"><div class="sort-head" style="flex:1 1 220px">${sortHandle(p.name)}<div class="grow"><b>${esc(p.name)}</b> ${p.on ? '' : '<span class="tag">已下架</span>'}</div></div>
  <div class="row"><button class="iconbtn" data-sort-move="-1" aria-label="上移">↑</button><button class="iconbtn" data-sort-move="1" aria-label="下移">↓</button>
  <button class="btn sm soft" data-act="toggle-plan" data-id="${esc(p.id)}">${p.on ? '下架' : '上架'}</button><button class="btn sm" data-act="edit-plan" data-id="${esc(p.id)}">編輯</button>${featuredButton(p.id)}</div>${flashSubRows(p)}</div>`).join('')}</div>${flashList()}`;
  Featured.bind();
  Sortable.bind($('#plan-list'), items => savePlanOrder(items.map(i => i.dataset.plan)), { collapse: true });
};
/* RLS 擋掉的更新不會報錯，只是 0 列：要當成失敗 */
const mustChange = async query => { const rows = await q(query.select('id')); if (!rows.length) throw new Error('沒有權限'); return rows; };
function savePlanOrder(ids) {
  if (!can('plans')) return;
  act(async () => { for (const [k, id] of ids.entries()) if ((Store.get('plans', id) || {}).sort !== k + 1) await mustChange(sb.from('plans').update({ sort: k + 1 }).eq('id', id)); }, '順序已儲存');
}
UI.actions['toggle-plan'] = b => {
  if (!can('plans')) return;
  const p = Store.get('plans', b.dataset.id);
  act(() => mustChange(sb.from('plans').update({ active: !p.on }).eq('id', p.id)));
};
const inp = (f, label, val, cls = '', type = 'text') => `<label class="f ${cls}">${label}<input data-f="${f}" type="${type}"${type === 'number' ? ' min="0"' : ''} value="${esc(val)}"></label>`;
/* 限購：次數、期間、同組共用、限新客。規則由資料庫在下單時執行 */
const limitFields = s => `<div class="full row limit-box"><label class="check"><input type="checkbox" data-f="limitOn"${s.limitCount ? ' checked' : ''}>每個帳號限購</label><label class="f limit-more"${s.limitCount ? '' : ' hidden'}>次數<input data-f="limitCount" type="number" min="1" step="1" value="${esc(s.limitCount || 1)}"></label><label class="f limit-more"${s.limitCount ? '' : ' hidden'}>期間<select data-f="limitPeriod">${options(PERIODS, s.limitPeriod || 'forever')}</select></label><label class="f limit-more"${s.limitCount ? '' : ' hidden'}>共用額度組名（選填，要一起算的項目填一模一樣的名字）<input data-f="limitGroup" type="text" value="${esc(s.limitGroup)}"></label><label class="check"><input type="checkbox" data-f="newOnly"${s.newOnly ? ' checked' : ''}>限首次下單的新客</label></div>`;
const BLANK_SUB = { name: '', price: 300, priceDuo: null, allowDuo: false, allowSolo: false, soloOnly: false, priceSolo: null, unit: '單', hours: 1, desc: '', limitCount: null, limitPeriod: 'forever', newOnly: false, limitGroup: '', freeDesignate: false, tierCount: false, rules: '', hoursMin: false };
/* duo＝本店預設雙護：price 是雙護價，另有可單護／單護價；原本的雙護總價欄位收起來 */
const teamMode = s => (s.soloOnly ? 'solo' : s.allowSolo ? 'both' : 'duo');
const priceLabel = (duo, hourly, mode) => (mode === 'solo' ? (hourly ? '基本時薪（單護）' : '單護價') : !duo ? '單護價（計時＝基本時薪）' : hourly ? '基本時薪（每位打手）' : feat('duo') ? '雙護價（預設）' : '價格');
const subRow = (s, duo, hourly) => `<div class="rowbox" data-row="sub" data-id="${esc(s.id || '')}" data-sort-item>${rowHead(s.name)}${inp('name', '子方案名稱', s.name, 'wide')}${duo ? `<label class="f"><span class="price-label">${priceLabel(duo, hourly, teamMode(s))}</span><input data-f="price" type="number" min="0" value="${esc(s.price)}"></label><label class="check"><input type="checkbox" data-f="duoOk"${s.soloOnly ? '' : ' checked'}>可雙護</label><label class="check"><input type="checkbox" data-f="allowSolo"${s.allowSolo || s.soloOnly ? ' checked' : ''}>可單護</label><label class="f solo-price-field"${hourly || teamMode(s) !== 'both' ? ' hidden' : ''}>單護價<input data-f="priceSolo" type="number" min="1" step="1" value="${esc(s.priceSolo == null ? '' : s.priceSolo)}"></label>`
  : `${inp('price', '單護價（計時＝基本時薪）', s.price, '', 'number')}${inp('priceDuo', '雙護總價（同單護價＝兩位平分）', s.priceDuo == null ? '' : s.priceDuo, '', 'number')}<label class="check"><input type="checkbox" data-f="allowDuo"${s.allowDuo ? ' checked' : ''}>可雙護</label>`}<label class="f">單位<select data-f="unit">${options(['單', '局', '小時', '次'], s.unit)}</select></label><label class="f">每單位預估時數<input data-f="hours" type="number" min="0.5" step="0.5" value="${esc(s.hours)}"></label><label class="check"><input type="checkbox" data-f="hoursMin"${s.hoursMin ? ' checked' : ''}>至少（無上限單）</label>${inp('desc', '說明', s.desc, 'wide')}
  ${limitFields(s)}<label class="check"><input type="checkbox" data-f="freeDesignate"${s.freeDesignate ? ' checked' : ''}>可免費指定</label>${Store.settings().tierOn && role() === 'boss' ? `<label class="check"><input type="checkbox" data-f="tierCount"${s.tierCount ? ' checked' : ''}>算體驗單（抽成級距用）</label>` : ''}<label class="f full">完成條件（顧客與打手看得到）<textarea data-f="rules" maxlength="1000">${esc(s.rules)}</textarea></label><button class="btn sm danger" data-del>刪除</button></div>`;
/* 可拖拉的表單列：拖的時候只剩這一行 */
const rowHead = name => `<div class="sort-head full">${sortHandle(name)}<b class="sort-title"></b><span class="grow"></span><button type="button" class="btn sm soft" data-sort-move="-1" aria-label="上移">↑</button><button type="button" class="btn sm soft" data-sort-move="1" aria-label="下移">↓</button></div>`;
const rowTitle = row => ($('[data-f="name"]', row).value.trim() || '（未命名）');
const addonRow = a => `<div class="rowbox" data-row="addon" data-id="${esc(a.id || '')}">${inp('name', '加購名稱', a.name, 'wide')}${inp('price', '價格', a.price, '', 'number')}<button class="btn sm danger" data-del>刪除</button></div>`;
const splitList = v => v.split(/[,，、]/).map(x => x.trim()).filter(Boolean);
UI.actions['edit-plan'] = b => {
  if (!can('plans')) return;
  const p = Store.get('plans', b.dataset.id) || { id: '', name: '', icon: 'gift', intro: '', tags: [], billing: 'flat', subs: [BLANK_SUB], addons: [], on: true };
  const duo = !!Store.settings().defaultDuo, hourlyNow = p.billing === 'hourly';
  const duoHelp = !duo ? '雙護總價和單護價相同時，顧客付的錢不變，由兩位打手平分（除不盡的 1 元給位置 1）；比單護價高就照雙護總價收再平分；留空表示不開放雙人。'
    : !feat('duo') ? '「雙人單」功能目前關閉：每張單都是 1 位打手、收這裡的「價格」，可單護與單護價用不到。重新打開後恢復預設雙護，「價格」就是雙護價。'
      : '本店預設雙護：「雙護價」是兩位打手合計（平分，除不盡的 1 元給位置 1）。只有勾「可單護」的子方案能只找 1 位，收「單護價」（另外訂的價錢，不是自動對半）。限時特價只換雙護價。只勾「可單護」、不勾「可雙護」就是只能單護：上面的價格就是單護價（計時單＝一位的時薪），顧客不會看到雙護。';
  const hourlyHelp = duo && feat('duo') ? '計時單依打手時薪計價：雙護＝兩位時薪相加 × 時數；勾「可單護」就能只找 1 位，不用另外填單護價。' : '';
  UI.modal({
    title: p.id ? '編輯方案' : '新增方案', wide: true,
    body: `<div class="form-grid"><label class="f">方案名稱 *<input id="ep-name" maxlength="40" value="${esc(p.name)}"></label>
      <label class="f">標籤（用逗號分隔）<input id="ep-tags" value="${esc(p.tags.join('，'))}"></label>
      <label class="f full">簡介<textarea id="ep-intro" maxlength="200">${esc(p.intro)}</textarea></label>
      <label class="f">圖示<select id="ep-icon">${options([['gift', '禮物'], ['shield', '盾牌'], ['clock', '時鐘'], ['bed', '床'], ['box', '箱子'], ['dice', '骰子'], ['mic', '麥克風'], ['moon', '月亮'], ['rocket', '火箭'], ['paw', '腳印']], p.icon)}</select></label>
      <label class="f">計價方式<select id="ep-billing">${options([['flat', '一口價'], ['hourly', '計時（依打手時薪）']], p.billing || 'flat')}</select></label>
      <label class="check"><input type="checkbox" id="ep-on"${p.on ? ' checked' : ''}>上架中</label>
      <div class="full row"><div class="lk-mini" id="ep-imgprev"></div><label class="f">方案圖片（卡片上方橫幅）<input type="file" accept="image/*" id="ep-image"></label><button class="btn sm soft" type="button" id="ep-imgdel">移除圖片</button></div></div>
      <h4 style="margin-top:16px">子方案</h4><p class="small muted" id="ep-limit-help">「每個帳號限購」：依下單時間（台灣時間）計算，每天／每週（週一起）／每月 1 號重新算，沒用完不累積。買幾個就算幾次（計時單 1 小時算 1 次），取消的訂單會還回來。</p><p class="small muted" id="ep-duo-help">${duoHelp}</p><p class="small muted" id="ep-hourly-help"${hourlyNow && hourlyHelp ? '' : ' hidden'}>${hourlyHelp}</p><div class="rows-edit" id="ep-subs">${p.subs.map(s => subRow(s, duo, hourlyNow)).join('')}</div><button class="btn sm ghost" id="ep-addsub" style="margin-top:8px">＋ 子方案</button>
      <h4 style="margin-top:16px">加購</h4><div class="rows-edit" id="ep-addons">${p.addons.map(addonRow).join('')}</div><button class="btn sm ghost" id="ep-addaddon" style="margin-top:8px">＋ 加購</button><p class="err" id="ep-err" role="alert"></p>`,
    foot: '<button class="btn soft" data-close>取消</button><button class="btn" id="ep-save">儲存方案</button>',
    onMount: (m, close) => {
      m.addEventListener('click', e => { if (e.target.closest('[data-del]')) e.target.closest('.rowbox').remove(); });
      Sortable.bind($('#ep-subs', m), () => {}, { collapse: true, title: rowTitle });   // 順序在按「儲存方案」時照畫面寫入
      let image = p.image || '', picked = '';
      const showImage = () => { $('#ep-imgprev', m).innerHTML = safeImage(image) ? `<img src="${image}" alt="">` : icon($('#ep-icon', m).value); };
      showImage();
      $('#ep-icon', m).addEventListener('change', showImage);
      $('#ep-image', m).addEventListener('change', async e => { if (!e.target.files[0]) return; const d = await readPicture(e.target.files[0], 'plan'); if (d) { image = picked = d; showImage(); } });
      $('#ep-imgdel', m).addEventListener('click', () => { image = picked = ''; $('#ep-image', m).value = ''; showImage(); });
      $('#ep-addsub', m).addEventListener('click', () => $('#ep-subs', m).insertAdjacentHTML('beforeend', subRow(BLANK_SUB, duo, $('#ep-billing', m).value === 'hourly')));
      /* 護航人數或計價方式一變，價格欄的名稱和單護價欄位跟著換 */
      const syncRows = () => { const hourly = $('#ep-billing', m).value === 'hourly'; $$('[data-row="sub"]', m).forEach(r => { const d = $('[data-f="duoOk"]', r); if (!d) return; const so = $('[data-f="allowSolo"]', r).checked, md = so && !d.checked ? 'solo' : so ? 'both' : 'duo'; $('.price-label', r).textContent = priceLabel(duo, hourly, md); $('.solo-price-field', r).hidden = hourly || md !== 'both'; }); };
      $('#ep-subs', m).addEventListener('change', e => { if (e.target.matches('[data-f="duoOk"],[data-f="allowSolo"]')) syncRows(); });
      /* 沒勾「每個帳號限購」就把次數、期間、組名收起來：看得到這些欄位＝限購有開 */
      $('#ep-subs', m).addEventListener('change', e => { if (e.target.matches('[data-f="limitOn"]')) $$('.limit-more', e.target.closest('.limit-box')).forEach(x => { x.hidden = !e.target.checked; }); });
      $('#ep-billing', m).addEventListener('change', e => {
        const hourly = e.target.value === 'hourly';
        syncRows();
        $('#ep-hourly-help', m).hidden = !(hourly && hourlyHelp);
      });
      $('#ep-addaddon', m).addEventListener('click', () => $('#ep-addons', m).insertAdjacentHTML('beforeend', addonRow({ name: '', price: 100 })));
      $('#ep-save', m).addEventListener('click', async () => {
        const read = sel => $$(sel, m).map(r => ({ id: r.dataset.id, ...Object.fromEntries($$('[data-f]', r).map(i => [i.dataset.f, i.type === 'checkbox' ? i.checked : i.value.trim()])) }));
        const name = $('#ep-name', m).value.trim();
        const badLimit = read('[data-row="sub"]').find(s => s.name && s.limitOn && !(Number.isInteger(Number(s.limitCount)) && Number(s.limitCount) >= 1));
        if (badLimit) { $('#ep-err', m).textContent = `「${badLimit.name}」的限購次數要是 1 以上的整數`; return; }
        const billing = $('#ep-billing', m).value;
        const subs = read('[data-row="sub"]').filter(s => s.name).map(s => (duo ? { ...s, noTeam: !s.duoOk && !s.allowSolo, allowSolo: s.allowSolo && s.duoOk, soloOnly: s.allowSolo && !s.duoOk } : s));
        const noTeam = subs.find(s => s.noTeam);
        if (noTeam) { $('#ep-err', m).textContent = `「${noTeam.name}」的「可雙護」「可單護」至少要勾一個`; return; }
        const addons = read('[data-row="addon"]').filter(a => a.name);
        if (!name || !subs.length) { $('#ep-err', m).textContent = '請填方案名稱，並至少一個子方案'; return; }
        const soloValue = s => { const v = Number(s.priceSolo); return Number.isInteger(v) && v > 0 ? v : null; };
        const noSolo = duo && billing !== 'hourly' && subs.find(s => s.allowSolo && soloValue(s) == null);
        if (noSolo) { $('#ep-err', m).textContent = `「${noSolo.name}」兩種都勾了，請填單護價（大於 0 的整數）`; return; }
        /* 預設雙護的店只改雙護價與單護欄位；雙護總價原本就跟價格相同（或新子方案）才一起跟著改，之後切回原本模式才不會對不上 */
        const priceFields = s => {
          const price = toMoney(s.price);
          if (!duo) return { price, price_duo: s.priceDuo === '' ? null : toMoney(s.priceDuo), allow_duo: s.allowDuo };
          const old = p.subs.find(x => x.id && x.id === s.id);
          return { price, allow_solo: s.allowSolo, solo_only: s.soloOnly, price_solo: soloValue(s), ...(!old ? { price_duo: price, allow_duo: true } : old.priceDuo === old.price ? { price_duo: price } : {}) };
        };
        const data = { club_id: clubId(), name, icon: $('#ep-icon', m).value, intro: $('#ep-intro', m).value.trim(), tags: splitList($('#ep-tags', m).value), billing, active: $('#ep-on', m).checked };
        const ok = await act(async () => {
          let id = p.id;
          if (picked) data.image_path = await Look.uploadPublic(picked, 'plans');
          else if (!image) data.image_path = '';
          if (id) await mustChange(sb.from('plans').update(data).eq('id', id));
          else id = (await q(sb.from('plans').insert({ ...data, sort: Math.max(0, ...Store.list('plans').map(x => x.sort)) + 1 }).select('id').single())).id;
          /* 子方案一定要就地更新：限購紀錄是用子方案的 id 認的 */
          const sync = async (tableName, old, rows, toRow) => {
            const keep = rows.map(r => r.id).filter(Boolean);
            const gone = old.filter(x => x.id && !keep.includes(x.id)).map(x => x.id);
            for (const [k, r] of rows.entries()) {
              const row = { ...toRow(r), club_id: clubId(), plan_id: id, sort: k + 1 };
              if (r.id) await mustChange(sb.from(tableName).update(row).eq('id', r.id));
              else await q(sb.from(tableName).insert(row));
            }
            if (gone.length) await q(sb.from(tableName).delete().in('id', gone));
          };
          await sync('sub_plans', p.subs, subs, s => ({ name: s.name, ...priceFields(s), description: s.desc,
            unit: billing === 'hourly' ? '小時' : s.unit, hours: billing === 'hourly' ? 1 : Math.max(0.5, Math.ceil((Number(s.hours) || 1) * 2) / 2), hours_is_minimum: billing !== 'hourly' && s.hoursMin, limit_count: s.limitOn ? Number(s.limitCount) : null, limit_period: s.limitPeriod, new_only: s.newOnly, limit_group: s.limitGroup, free_designate: s.freeDesignate, rules: s.rules, ...('tierCount' in s ? { tier_count: s.tierCount } : {}) }));
          await sync('addons', p.addons, addons, a => ({ name: a.name, price: toMoney(a.price) }));
        }, '方案已儲存', $('#ep-err', m));
        if (ok) close();
      });
    }
  });
};

/* ---------- 打手管理與個人資料 ---------- */
const playerCats = () => Store.settings().playerCats || [];
const catRow = (name, orig) => `<div class="row cat-row" data-sort-item data-orig="${esc(orig)}" style="flex-wrap:nowrap;gap:6px">${sortHandle(name)}<input class="cat-name" maxlength="12" value="${esc(name)}" aria-label="分類名稱" style="flex:1;min-width:0"><button class="btn sm soft" type="button" data-cat="up" aria-label="往前移">↑</button><button class="btn sm soft" type="button" data-cat="down" aria-label="往後移">↓</button><button class="btn sm soft" type="button" data-cat="del" aria-label="刪除這個分類">刪除</button></div>`;
UI.actions['edit-cats'] = () => {
  if (!can('players')) return;
  UI.modal({
    title: '編輯打手分類',
    body: `<p class="muted small" style="margin-top:0">改名會連同已經在這個分類的打手一起改。刪除分類不會刪掉打手，他們仍在「全部」裡，之後可以到打手資料改到別的分類。</p><div class="stack" id="cat-list">${playerCats().map(c => catRow(c, c)).join('')}</div><button class="btn sm soft" type="button" id="cat-add" style="margin-top:10px">＋ 新增分類</button><p class="err" id="cat-err" role="alert"></p>`,
    foot: '<button class="btn soft" data-close>取消</button><button class="btn" id="cat-save">儲存分類</button>',
    onMount: m => {
      const list = $('#cat-list', m);
      Sortable.bind(list, () => {});
      $('#cat-add', m).addEventListener('click', () => { list.insertAdjacentHTML('beforeend', catRow('', '')); const all = $$('.cat-name', list); all[all.length - 1].focus(); });
      list.addEventListener('click', e => {
        const b = e.target.closest('[data-cat]'); if (!b) return;
        const row = b.closest('.cat-row');
        if (b.dataset.cat === 'del') list.removeChild(row);
        else if (b.dataset.cat === 'up' && row.previousElementSibling) list.insertBefore(row, row.previousElementSibling);
        else if (b.dataset.cat === 'down' && row.nextElementSibling) list.insertBefore(row.nextElementSibling, row);
      });
      $('#cat-save', m).addEventListener('click', async () => {
        const names = [], renames = {};
        $$('.cat-row', list).forEach(r => { const n = $('.cat-name', r).value.trim(); if (!n) return; names.push(n); if (r.dataset.orig && r.dataset.orig !== n) renames[r.dataset.orig] = n; });
        if (await act(() => rpc('set_player_categories', { p_club: Store.settings().clubId, p_list: names, p_renames: renames }), '分類已更新', $('#cat-err', m))) UI.closeAll();
      });
    }
  });
};
PANELS.players = el => {
  el.innerHTML = `<div class="row between" style="margin-bottom:12px"><h2 style="margin:0">打手管理</h2><button class="btn" data-act="edit-player" data-id="">＋ 新增打手</button></div>
  <div class="card" id="pcats" style="margin-bottom:14px"><div class="row between"><div style="min-width:0"><h3 style="margin:0">打手分類</h3><div class="row" style="margin-top:8px">${playerCats().map(c => `<span class="tag">${esc(c)}</span>`).join('')}</div></div><button class="btn sm soft" data-act="edit-cats">編輯分類</button></div><p class="muted small" style="margin:8px 0 0">前台「打手名冊」的篩選鈕會照這裡的名稱和順序顯示。</p></div>
  <div class="grid players">${Store.list('players').map(p => `<div class="card" data-player="${esc(p.id)}"><div class="phead"><div class="ava">${avatarSVG(p)}</div><div style="min-width:0"><b>${esc(p.name)}</b> ${p.on ? '' : '<span class="tag">已下架</span>'}<div class="small muted">${esc(p.cat)}・${esc(p.cls)}${role() === 'boss' ? `・抽成 ${p.rate == null ? `預設 ${esc(Store.settings().rate)}` : esc(p.rate)}%` : ''}</div><div class="small muted">${seesBinding() ? `${p.userId ? '已綁定帳號' : '尚未綁定帳號'}・` : ''}時薪 ${money(p.hourlyRate)}・指定費 +${money(p.designateFee)}</div></div></div>
  <div class="row" style="margin-top:12px"><button class="btn sm" data-act="edit-player" data-id="${esc(p.id)}">編輯</button><button class="btn sm soft" data-act="toggle-player" data-id="${esc(p.id)}">${p.on ? '下架' : '上架'}</button></div></div>`).join('')}</div>`;
};
/* 帳號綁定的資料只有老闆和會計身分讀得到，其他人不顯示（免得誤寫成「尚未綁定」） */
const seesBinding = () => ['owner', 'accountant'].some(r => (Store.me || { roles: [] }).roles.includes(r));
UI.actions['toggle-player'] = b => {
  if (!can('players')) return;
  const p = Store.get('players', b.dataset.id);
  act(() => mustChange(sb.from('players').update({ active: !p.on }).eq('id', p.id)));
};
const HOURS = Array.from({ length: 48 }, (_, i) => hourLabel(i / 2));
const shiftEditor = p => [1, 2, 3, 4, 5, 6, 0].map(d => {
  const sh = p.shifts[d];
  return `<div class="shift" data-day="${d}"><label class="check"><input type="checkbox"${sh ? ' checked' : ''}>週${WEEK[d]}</label><select aria-label="週${WEEK[d]}上班">${options(HOURS, sh ? sh.s : '18:00')}</select><select aria-label="週${WEEK[d]}下班">${options(HOURS, sh ? sh.e : '00:00')}</select></div>`;
}).join('');
const readShifts = root => Object.fromEntries($$('.shift', root).filter(r => $('input', r).checked).map(r => { const [a, b] = $$('select', r); return [r.dataset.day, { s: a.value, e: b.value }]; }));

const photoBlock = p => `<div class="row"><div class="ava lg" id="ph-prev">${avatarSVG(p)}</div><div class="stack" style="flex:1;min-width:180px"><label class="f">上傳照片<input type="file" accept="image/*" id="ph-file"></label><button class="btn sm soft" id="ph-del">刪除照片，恢復預設頭像</button></div></div>`;
function bindPhoto(root, draft, after) {
  $('#ph-file', root).addEventListener('change', async e => {
    const f = e.target.files[0];
    if (!f) return;
    try { draft.photo = draft.picked = await resizeImage(f, 480, 0.8); } catch (err) { UI.toast('這個檔案讀不出圖片', 'bad'); return; }
    $('#ph-prev', root).innerHTML = avatarSVG(draft);
    if (after) after();
  });
  $('#ph-del', root).addEventListener('click', () => {
    draft.photo = draft.picked = draft.photoPath = '';
    $('#ph-file', root).value = '';
    $('#ph-prev', root).innerHTML = avatarSVG(draft);
    if (after) after();
  });
}
/* 有新照片就上傳，回傳要存的路徑 */
const photoPathFor = async (draft, pid) => (draft.picked ? Files.upload('public-images', `${clubId()}/players/${pid}`, draft.picked) : draft.photoPath || '');

UI.actions['edit-player'] = b => {
  if (!can('players')) return;
  const boss = role() === 'boss';   // 個人抽成只有老闆能改
  const old = Store.get('players', b.dataset.id);
  const p = old ? { ...old, look: { ...old.look } } : { id: '', name: '', cat: playerCats()[0], cls: '突擊', rating: null, score: null, age: null, tags: [], bio: '', roles: [], hourlyRate: 300, designateFee: 100, shifts: {}, look: { bg: '#bfdccf', gear: '#2f4a3a', hair: '#3b2a22', style: Store.list('players').length }, rate: null, photo: '', photoPath: '', on: true };
  UI.modal({
    title: old ? `編輯打手：${p.name}` : '新增打手', wide: true,
    body: `${photoBlock(p)}<div class="form-grid" style="margin-top:14px">
      <label class="f">名字 *<input id="pp-name" maxlength="20" value="${esc(p.name)}"></label>
      <label class="f">分類<select id="pp-cat">${options(playerCats().includes(p.cat) || !p.cat ? playerCats() : [...playerCats(), [p.cat, `${p.cat}（已刪除的分類）`]], p.cat)}</select></label>
      <label class="f">兵種<select id="pp-cls">${options(['突擊', '支援', '工程', '偵察'], p.cls)}</select></label>
      <label class="f">年齡（選填）<input type="number" id="pp-age" min="${rule('player_min_age')}" max="99" step="1" value="${p.age == null ? '' : esc(p.age)}">${rule('show_player_age') ? '' : '<span class="small muted">目前設定為不公開年齡，顧客看不到。</span>'}</label>
      <label class="f">時薪（計時單）<input type="number" id="pp-hourly" min="0" step="10" value="${esc(p.hourlyRate)}"></label>
      <label class="f">指定費（一般方案被指定時加收）<input type="number" id="pp-fee" min="0" step="10" value="${esc(p.designateFee)}"></label>
      ${boss ? `<label class="f">個人抽成 %（空白 = 預設）<input type="number" id="pp-rate" min="0" max="100" value="${p.rate == null ? '' : esc(p.rate)}"></label>` : ''}
      <label class="f">標籤（逗號分隔）<input id="pp-tags" value="${esc(p.tags.join('，'))}"></label>
      <label class="f">擅長角色（逗號分隔）<input id="pp-roles" value="${esc(p.roles.join('，'))}"></label>
      <label class="f full">自介<textarea id="pp-bio" maxlength="300">${esc(p.bio)}</textarea></label>
      <div class="row full"><label class="f">頭像底色<input type="color" id="pp-bg" value="${safeColor(p.look.bg)}"></label><label class="f">裝備色<input type="color" id="pp-gear" value="${safeColor(p.look.gear)}"></label><label class="f">髮色<input type="color" id="pp-hair" value="${safeColor(p.look.hair)}"></label><label class="check"><input type="checkbox" id="pp-on"${p.on ? ' checked' : ''}>上架中</label></div></div>
      <h4>上班時段</h4><div class="stack" style="gap:6px" id="pp-shifts">${shiftEditor(p)}</div><p class="err" id="pp-err" role="alert"></p>`,
    foot: '<button class="btn soft" data-close>取消</button><button class="btn" id="pp-save">儲存打手</button>',
    onMount: (m, close) => {
      const v = id => $('#pp-' + id, m).value.trim();
      const sync = () => { p.name = v('name') || '新打手'; p.cat = v('cat'); p.cls = v('cls'); p.look = { ...p.look, bg: v('bg'), gear: v('gear'), hair: v('hair') }; $('#ph-prev', m).innerHTML = avatarSVG(p); };
      ['cat', 'cls', 'bg', 'gear', 'hair'].forEach(k => $('#pp-' + k, m).addEventListener('change', sync));
      bindPhoto(m, p);
      $('#pp-save', m).addEventListener('click', async () => {
        const name = v('name');
        if (!name) { $('#pp-err', m).textContent = '請填名字'; return; }
        /* 看不懂的輸入（瀏覽器會給空字串）不能當成「沒填」把年齡清掉 */
        const age = v('age') === '' && !$('#pp-age', m).validity.badInput ? null : Number(v('age') || NaN), minAge = rule('player_min_age');
        if (age != null && !(Number.isInteger(age) && age >= 0 && age <= 99)) { $('#pp-err', m).textContent = '年齡請填 0–99 的整數'; return; }
        if (age != null && age < minAge) { $('#pp-err', m).textContent = `打手需年滿 ${minAge} 歲`; return; }
        const rate = !boss || v('rate') === '' ? null : Math.min(100, Math.max(0, +v('rate') || 0));
        const data = { name, hourly_rate: toMoney(v('hourly')), designate_fee: toMoney(v('fee')), category: v('cat'), class: v('cls'), age, tags: splitList(v('tags')), roles: splitList(v('roles')), bio: v('bio'), shifts: readShifts(m), active: $('#pp-on', m).checked, look: { ...p.look, bg: v('bg'), gear: v('gear'), hair: v('hair') } };
        const ok = await act(async () => {
          const id = old ? old.id : (await q(sb.from('players').insert({ ...data, club_id: clubId() }).select('id').single())).id;
          await mustChange(sb.from('players').update({ ...data, photo_path: await photoPathFor(p, id) }).eq('id', id));
          if (!boss) return;
          await q(sb.from('player_private').update({ commission_pct: rate }).eq('player_id', id));
          /* 抽成級距開著、個人抽成有改：本月重新套用（拿掉個人抽成的人改照級距） */
          if (old && Store.settings().tierOn && old.rate !== rate) await rpc('retier', { p_club: clubId(), p_month: curMonth() });
        }, '打手資料已儲存', $('#pp-err', m));
        if (ok) close();
      });
    }
  });
};

/* ---------- 打手本人 ---------- */
const myId = () => (Store.me || {}).playerId;
const myOrders = () => Store.list('orders').filter(o => Orders.members(o).includes(myId()));
PANELS.board = el => {
  const list = payrollQuery(curMonth());
  const p = Store.get('players', myId());
  const tier = tierLine(tierQuery(curMonth()), myId(), curMonth());
  const r = (list || []).find(x => x.player_id === myId()) || { remain: 0, cut: 0, tip: 0, order_count: 0, total: 0, paid: 0, fixed_pay: 0, share: 0, adjust: 0 };
  el.innerHTML = `<div class="phead" style="margin-bottom:16px"><div class="ava">${avatarSVG(p)}</div><div><h2 style="margin:0">嗨，${esc(p.name)}</h2><div class="muted">${monthLabel(curMonth())}・今天也平安撤離</div></div></div>
  ${Overdue.playerHTML()}
  ${p.on ? '' : '<p class="small" id="unlisted"><span class="badge warn">尚未上架</span> 老闆上架後才能接單。</p>'}
  ${!list ? loading : `<div class="stats">${stat('月底尚可領', money(Math.max(0, r.remain)), 'wallet', '#ffe7a3', 'pb-remain')}${stat('已扣抽成', money(r.cut), 'tag', '#f6b7a8', 'pb-cut')}${stat('加給（不抽成）', money(r.tip), 'gift', '#bfdccf', 'pb-tip')}${stat('已結單訂單數', r.order_count, 'check', '#cfe0f5', 'pb-count')}</div>
  <div class="card"><p style="margin:0">分潤 <b id="pb-share">${money(r.share)}</b>＋固定薪資 <b id="pb-fixed">${money(r.fixed_pay)}</b>＋加扣 <b id="pb-adjust">${signedMoney(r.adjust)}</b>＝本月應發合計 <b id="pb-total">${money(r.total)}</b>，已發放 <b>${money(r.paid)}</b>。</p></div>`}
  ${tier ? `<div class="card" id="pb-tier" style="margin-top:18px"><h3>抽成級距</h3>${tier}</div>` : ''}
  ${myAdjustments(null)}
  ${feat('ratings') ? `<div class="card" id="pb-score" style="margin-top:18px"><h3>我的評分</h3>${p.score ? `<p class="small muted">${p.score.count} 份評分的平均</p>${scoreRows(p.score)}` : '<p class="muted">還沒有人評分。</p>'}</div>` : ''}`;
};
PANELS.mine = el => {
  const today = ymd(nowTpe());
  const byStart = (a, b) => Orders.startsAt(a) - Orders.startsAt(b);
  const up = myOrders().filter(o => o.status === '進行中' || (o.date >= today && ['待確認', '已排定'].includes(o.status))).sort(byStart);
  const wait = myOrders().filter(o => ['待顧客確認', '有爭議'].includes(o.status)).sort(byStart);
  const month = myOrders().filter(o => o.createdAt.startsWith(curMonth()) || o.closedAt.startsWith(curMonth())).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const btn = (op, id, label, cls = '') => `<button class="btn sm ${cls}" data-act="op" data-op="${op}" data-id="${esc(id)}">${label}</button>`;
  const card = o => {
    const c = Store.get('customers', o.customerId) || {};
    const s = Relay.myPart(o, myId());
    const show = !['待確認', '已取消'].includes(o.status);
    const relay = o.slots[s.idx].relay;
    const mates = [...relay.filter(x => x.playerId !== myId()).map(x => `${Orders.pname(x.playerId)}（接力）`),
      ...o.slots.filter((x, i) => i !== s.idx).map(x => (x.playerId ? Orders.slotMembers(x).map(Orders.pname).join('→') : x.invite ? `邀請中（${Orders.pname(x.invite.playerId)}）` : '等隊友'))];
    return `<article class="card stripe" data-order="${esc(o.id)}"><div class="row between"><b>${esc(startText(o))}</b>${statusBadge(o)}</div>
    <div class="kv"><span>訂單</span><b>${esc(o.no)}</b></div><div class="kv"><span>顧客</span><b>${esc(c.nick)}</b></div>
    <div class="kv"><span>遊戲 ID</span><b>${show ? esc(c.gameId) : '排定後顯示'}</b></div><div class="kv"><span>LINE ID</span><b>${show ? esc(c.line || '—') : '排定後顯示'}</b></div>
    <div class="kv"><span>內容</span><b>${esc(o.planName)}・${esc(o.subName)} × ${esc(o.qty)}</b></div><div class="kv"><span>時數</span><b>${longBadge(o.isLong)} ${durText(o.hours, o.hoursMin)}</b></div>${mates.length ? `<div class="kv"><span>隊友</span><b>${esc(mates.join('、'))}</b></div>` : ''}
    <div class="kv"><span>我的金額／分潤</span><b>${money(s.amount)}／${s.got ? money(s.playerShare) : '待收款'}</b></div>${ruleBox(o.rules)}
    ${o.status === '待顧客確認' && o.report ? `<p class="small" style="margin:8px 0 0"><b>${esc(Orders.pname(o.report.by))} 已回報打完了</b>，等顧客確認。</p>` : ''}
    <div class="row" style="margin-top:12px">${o.status === '已排定' ? btn('start', o.id, '開始') : ''}${o.status === '進行中' && s.holder ? btn('done', o.id, '回報打完了', 'cream') : ''}${['待確認', '已排定'].includes(o.status) && s.holder && !s.relayed ? btn('quit', o.id, '退單', 'danger') : ''}${s.relayed ? `<button class="btn sm cream" data-act="detail" data-id="${esc(o.id)}">填打了多少</button>` : ''}<button class="btn sm soft" data-act="detail" data-id="${esc(o.id)}">詳情</button></div></article>`;
  };
  el.innerHTML = `${Overdue.playerHTML()}<h2>今天與之後的排程</h2><div class="grid">${up.map(card).join('') || `<div class="card empty">目前沒有排程${feat('hall') ? '，去搶單大廳看看' : ''}</div>`}</div>
  ${wait.length ? `<h2 style="margin-top:26px">等待確認</h2><div class="grid">${wait.map(card).join('')}</div>` : ''}
  <h2 style="margin-top:26px">本月明細</h2>${table(['預約', '訂單編號', '方案', '狀態', '#我的金額', '#抽成', '#加給', '#分潤'], month.map(o => { const s = Relay.myPart(o, myId()); return `<tr data-order="${esc(o.id)}"><td>${esc(fmtDate(o.date))} ${esc(o.start)}<div class="small muted">${durText(o.hours, o.hoursMin)}</div></td><td>${esc(o.no)}</td><td>${esc(o.planName)}</td><td>${statusBadge(o)}</td><td class="n">${money(s.got)}</td><td class="n">${money(s.clubCut)}</td><td class="n">${money(s.bonus + s.extra + s.tipShare)}</td><td class="n">${money(s.playerShare)}</td></tr>`; }))}`;
};
PANELS.profile = el => {
  const p = Store.get('players', myId());
  const draft = { ...p };
  el.innerHTML = `<h2>我的資料</h2><div class="card">${photoBlock(p)}<div class="form-grid" style="margin-top:14px">
    <label class="f full">自介<textarea id="me-bio" maxlength="300">${esc(p.bio)}</textarea></label><label class="f full">標籤（逗號分隔）<input id="me-tags" value="${esc(p.tags.join('，'))}"></label></div>
    <h4 style="margin-top:14px">上班時段</h4><div class="stack" style="gap:6px" id="me-shifts">${shiftEditor(p)}</div><button class="btn" style="margin-top:16px" id="me-save">儲存</button></div>`;
  bindPhoto(el, draft, () => UI.toast('照片已預覽，記得按儲存'));
  $('#me-save', el).addEventListener('click', () => {
    const bio = $('#me-bio').value.trim(), tags = splitList($('#me-tags').value), shifts = readShifts($('#me-shifts'));
    UI.dirty = false;
    act(async () => rpc('update_my_profile', { p_club: clubId(), p_bio: bio, p_tags: tags, p_shifts: shifts, p_photo_path: await photoPathFor(draft, p.id) }), '資料已更新');
  });
};

/* ---------- 設定 ---------- */
const FEATURES = [
  ['hall', '搶單大廳', '關閉：打手不能自己搶單、帶隊友或接受邀請，只由客服／老闆指派；大廳分頁收起來。'],
  ['wallet', '儲值', '關閉：不能申請儲值或代客儲值；顧客已有的餘額仍可付款，已送出的儲值申請仍可確認。'],
  ['tips', '小費', '關閉：顧客不能給小費；已送出的小費仍可由會計確認。'],
  ['ratings', '評分', '關閉：不邀請評分、不能填評分表、前台不顯示分數；舊紀錄員工仍看得到。'],
  ['flash', '限時特價', '關閉：下單一律原價，前台不顯示特價；已設定的特價顯示為暫停中。'],
  ['relay', '中途換打手', '關閉：不能再加接手打手；已經接力的單照常填比例、結單。'],
  ['overdue', '逾時警示與鎖定', '關閉：不警示、不鎖接單、沒有相關按鈕。重新開啟時，超過時間仍沒回報的單會立刻列入逾時。'],
  ['designate', '顧客指定打手', '關閉：顧客預約時不能挑人（不收指定費，計時單用子方案基本時薪），由客服安排；客服代客下單仍可指定。'],
  ['self_cancel', '顧客自行取消', '關閉：顧客不能在網站取消訂單，只能請客服或老闆取消。'],
  ['duo', '雙人單', '關閉：不能開 2 位打手的新單（含代客下單），「預設雙護」也不作用；已成立的雙人單照常完成。'],
  ['featured', '現在推薦', '關閉：首頁不顯示推薦區，方案管理不能加入推薦；清單保留，重新打開就恢復。']
];
const TIER_MAX = 8;
const tierRow = t => `<div class="rowbox" data-row="tier"><label class="f">體驗單達（單）<input data-f="min" type="number" min="0" step="1" inputmode="numeric" value="${esc(t.min)}"></label><label class="f">→ 抽成 %<input data-f="pct" type="number" min="0" max="100" step="0.01" inputmode="decimal" value="${esc(t.pct)}"></label><button type="button" class="btn sm danger" data-act="del-tier">刪除</button></div>`;
const payRow = m =>`<div class="rowbox" data-row="pay" data-id="${esc(m.id || '')}" data-sort-item>${rowHead(m.name)}${inp('name', '名稱', m.name, 'wide')}<label class="check"><input type="checkbox" data-f="on"${m.on ? ' checked' : ''}>啟用</label><button class="btn sm danger" data-act="del-pay">刪除</button>${inp('desc', '說明', m.desc, 'full')}${inp('account', '帳號資訊', m.account, 'full')}</div>`;
/* ---------- 可調規則（club_settings.rules）：範圍由資料庫再檢查一次 ---------- */
const NOTIFY_ROLES = [['cs', '客服'], ['accountant', '會計'], ['owner', '老闆']];
/* [鍵, 標題, 型別, 說明, 最小, 最大] */
const RULE_FIELDS = [
  ['訂單規則', [
    ['qty_max_customer', '顧客一張單最多幾單／小時', 'int', '', 1, 50],
    ['qty_max_staff', '員工代客下單最多幾單／小時', 'int', '', 1, 99],
    ['unpaid_max', '每位顧客最多幾張未付款單', 'int', '0＝不限。', 0, 50],
    ['booking_days', '顧客可預約幾天內', 'int', '含今天。0＝不限（網站列出 7 天）。', 0, 60],
    ['min_lead_minutes', '最少要提前幾分鐘預約', 'int', '只限顧客自己下單。0＝不限。', 0, 10080],
    ['notify_new_order', '新訂單通知誰', 'roles', ''],
    ['notify_payment', '付款回報、儲值、小費通知誰', 'roles', ''],
    ['issue_hours', '結單後幾小時內可回報問題', 'int', '「結單要顧客確認」關閉時用。', 1, 720],
    ['issue_max', '每張單最多回報幾次問題', 'int', '', 1, 20]]],
  ['取消與退款', [
    ['self_cancel_hours', '開始前幾小時內顧客不能自己取消', 'int', '0＝不限。需開啟「顧客自行取消」。', 0, 168],
    ['cs_cancel_closed', '客服可以取消已結單的訂單', 'bool', '會把打手在這張單的分潤移除。客服自己接的單仍不能處理。'],
    ['cs_refund', '客服可以「退款並取消」', 'bool', '客服自己接的單仍不能處理。']]],
  ['打手', [
    ['player_min_age', '打手年齡下限', 'int', '0＝不限。只檢查之後新增或編輯的打手資料。', 0, 99],
    ['show_player_age', '公開打手年齡', 'bool', '否：網站不顯示年齡，顧客端也拿不到資料。'],
    ['relay_max', '一個位置最多幾位打手接力', 'int', '含原打手。', 2, 4],
    ['extend_choices', '「繼續打」的時間選項（分鐘）', 'list', '用逗號分開，最多 6 個，每個 1–480。', 1, 480],
    ['locked_pickable', '逾時中的打手顧客仍可指定', 'bool', '員工指派與打手接單照舊擋住。'],
    ['player_can_quit', '打手可以自己退單', 'bool', ''],
    ['player_sees_contact', '打手看得到顧客的遊戲 ID 與 LINE ID', 'bool', '手機號碼打手一律看不到。'],
    ['report_shot_required', '回報打完一定要附截圖', 'bool', '']]],
  ['評分與小費', [
    ['tip_min', '小費下限（整筆）', 'int', '', 1, 1000000],
    ['tip_max', '小費上限（整筆）', 'int', '0＝不限。', 0, 2000000],
    ['tip_choices', '小費快選金額', 'list', '用逗號分開，最多 6 個。', 1, 1000000]]],
  ['名稱與用語', [['order_prefix', '訂單編號開頭', 'text', '最多 4 個英文或數字，只影響之後的新訂單。']]]
];
const RULE_NOTES = {
  '評分與小費': '<p class="small muted">評分表的四個題目與邀請文字在「網站文字」改。</p>',
  '名稱與用語': '<p class="small muted">打手／客服等稱呼、訂單狀態名稱、選單與按鈕的字，在「網站文字」改。</p><button type="button" class="btn sm ghost" data-act="tab" data-tab="texts">前往網站文字</button>'
};
const ruleInput = ([k, label, type, help, min, max]) => {
  const v = rule(k), note = help ? `<span class="small muted">${help}</span>` : '';
  if (type === 'roles') return `<div class="f" id="st-r-${k}" role="group" aria-label="${label}">${label}${NOTIFY_ROLES.map(([r, t]) => `<label class="check"><input type="checkbox" value="${r}"${v.includes(r) ? ' checked' : ''}><span>${t}</span></label>`).join('')}${note}</div>`;
  const field = type === 'bool' ? `<select id="st-r-${k}">${options([['yes', '是'], ['no', '否']], v ? 'yes' : 'no')}</select>`
    : type === 'int' ? `<input type="number" id="st-r-${k}" min="${min}" max="${max}" step="1" value="${esc(v)}">`
      : `<input id="st-r-${k}" maxlength="${type === 'text' ? 4 : 60}" value="${esc(type === 'list' ? v.join(', ') : v)}">`;
  return `<label class="f">${label}${field}${note}</label>`;
};
const ruleSections = () => RULE_FIELDS.map(([title, fields]) => `<h3 style="margin-top:20px">${title}</h3><div class="form-grid" data-rules="${title}">${fields.map(ruleInput).join('')}</div>${RULE_NOTES[title] || ''}`).join('');
/* 只回傳和預設不同的值；填錯就提示並回傳 null */
function readRules() {
  const out = {};
  for (const [, fields] of RULE_FIELDS) for (const [k, label, type, , min, max] of fields) {
    const el = $(`#st-r-${k}`), bad = why => { UI.toast(`「${label}」${why}`, 'bad'); return null; };
    let v;
    if (type === 'bool') v = el.value === 'yes';
    else if (type === 'roles') { v = $$('input:checked', el).map(x => x.value); if (!v.length) return bad('至少要選一個'); }
    else if (type === 'text') { v = el.value.trim(); if (!/^[A-Za-z0-9]{0,4}$/.test(v)) return bad('只能用英文或數字，最多 4 個'); }
    else {
      const list = (type === 'list' ? el.value.split(/[,，、\s]+/).filter(Boolean) : [el.value]).map(x => (x === '' ? NaN : Number(x)));
      if (!list.length || list.length > 6 || !list.every(n => Number.isInteger(n) && n >= min && n <= max)) return bad(`請填 ${min}–${max} 的整數`);
      v = type === 'list' ? list : list[0];
    }
    if (JSON.stringify(v) !== JSON.stringify(RULE_DEFAULTS[k])) out[k] = v;
  }
  if (out.tip_max && out.tip_max < (out.tip_min || 1)) { UI.toast('小費上限不能比下限低', 'bad'); return null; }
  return out;
}

/* 權限表：列＝頁面，欄＝客服／會計。跟其他設定一起按「儲存設定」 */
const PERM_ROLES = [['cs', '客服'], ['accountant', '會計']];
const PERM_HINTS = {
  dispatch: '指派打手、發到大廳；客服另含裁定爭議與逾時', orders: '代客下單、改訂單、取消、裁定爭議、接力', customers: '顧客名單與消費紀錄',
  pending: '含「顧客」頁的代客儲值、退現金、調整餘額（兩頁都要勾）', export: '匯出的檔案含全部人的薪資與帳務', payroll: '看全部人的薪資、發薪、加扣',
  ledger: '帳務表、改實收與加給、營收數字', ratings: '客服看得到逐份評分內容，會計只看平均'
};
function permTable() {
  const perms = Store.settings().perms;
  return `<h3 style="margin-top:20px">權限表</h3><p class="small muted">勾起來的頁面，那個身分才看得到、用得到。老闆永遠有全部權限；帳號管理、設定、外觀、網站文字、抽成只有老闆能動；改了之後對方重新整理就生效。</p>
    <div class="table-wrap" id="st-perms"><table class="t perm"><thead><tr><th>頁面</th>${PERM_ROLES.map(([, t]) => `<th class="tick">${t}</th>`).join('')}</tr></thead><tbody>${PERM_PAGES.map(p => `<tr data-page="${p}"><td><b>${TABS[p][0]}</b>${PERM_HINTS[p] ? `<div class="small muted">${PERM_HINTS[p]}</div>` : ''}</td>${PERM_ROLES.map(([r, t]) => `<td class="tick"><label><input type="checkbox" data-perm="${r}" aria-label="${t}：${TABS[p][0]}"${permOn(perms, r, p) ? ' checked' : ''}></label></td>`).join('')}</tr>`).join('')}</tbody></table></div>
    <button type="button" class="btn sm ghost" data-act="perm-reset" style="margin-top:8px">恢復預設</button>`;
}
UI.actions['perm-reset'] = () => {
  $$('#st-perms [data-perm]').forEach(x => { x.checked = PERM_DEFAULTS[x.dataset.perm].includes(x.closest('tr').dataset.page); });
  UI.dirty = true;
  UI.toast('已勾回預設值，按「儲存設定」才會生效');
};
/* 只回傳和預設不同的格子 */
function readPerms() {
  const out = {};
  $$('#st-perms [data-perm]').forEach(x => {
    const r = x.dataset.perm, page = x.closest('tr').dataset.page;
    if (x.checked !== PERM_DEFAULTS[r].includes(page)) (out[r] = out[r] || {})[page] = x.checked;
  });
  return out;
}

PANELS.settings = el => {
  const s = Store.settings();
  el.innerHTML = `<h2>設定</h2><div class="card"><div class="form-grid">
    <label class="f">俱樂部名稱<input id="st-name" maxlength="20" value="${esc(s.name)}"></label>
    <label class="f">LINE 客服 ID<input id="st-line" maxlength="30" value="${esc(s.lineId)}"><span class="small muted">官方帳號請含開頭的 @，顧客點「開啟官方 LINE」就會進到對話並帶好訂單文字。</span></label>
    <label class="f">官方 LINE 連結（選填）<input id="st-lineurl" type="url" inputmode="url" maxlength="200" autocapitalize="off" placeholder="https://lin.ee/…" value="${esc(s.lineUrl)}"><span class="small muted">只接受 https://line.me/ 或 https://lin.ee/ 開頭。填了就直接開這個連結（不會帶文字）。</span><span class="small" id="st-linetest" style="overflow-wrap:anywhere"></span></label>
    <label class="f full">標語<input id="st-tag" maxlength="80" value="${esc(s.tagline)}"></label>
    <label class="f">預設抽成 %<input type="number" id="st-rate" min="0" max="100" step="1" value="${esc(s.rate)}"><span class="small muted">${esc(s.rateNote)}。只影響之後成立的新訂單。</span></label>
    <label class="f">指定費是否抽成<select id="st-feecut">${options([['yes', '是（指定費一起抽成）'], ['no', '否（指定費全給打手）']], s.feeCommissioned ? 'yes' : 'no')}</select><span class="small muted">只影響之後成立的新訂單。</span></label>
    <label class="f">抽成範圍說明<input id="st-note" maxlength="40" value="${esc(s.rateNote)}"></label>
    <label class="f">長單門檻（小時）<input type="number" id="st-long" min="0.5" max="24" step="0.5" value="${esc(s.longHours)}"><span class="small muted">預估超過這個時數的單，只先保留前面這一段時段。</span></label>
    <label class="f">自動完成時數<input type="number" id="st-auto" min="1" max="168" step="1" value="${esc(s.autoHours)}"><span class="small muted">打手回報打完後，顧客超過這麼多小時沒動作就自動結單（1–168）。</span><span class="small muted" id="st-auto-off" hidden>「結單要顧客確認」關閉時用不到這個時數（關閉前就在待顧客確認的單仍照原本時數）。</span></label>
    <label class="f">逾時寬限（分鐘）<input type="number" id="st-grace" min="0" max="600" step="1" value="${esc(s.graceMin)}"><span class="small muted">超過預計結束時間這麼久還沒回報，打手會列入逾時並暫停接單（0–600）。</span></label>
    <label class="f">營業開始<select id="st-open">${options(HOURS, s.open)}</select></label><label class="f">營業結束（可跨日）<select id="st-close">${options(HOURS, s.close)}</select></label></div>
    <h3 style="margin-top:20px">抽成級距</h3><p class="small muted">看每位打手自己當月已結單的體驗單數；達到門檻後當月所有單都用那個 %；沒達到任何門檻用原本的抽成；打手有個人抽成設定時以個人設定為準；已發薪的月份不重算。</p>
    <div class="form-grid"><label class="f">抽成級距（依體驗單量）<select id="st-tier">${options([['no', '關閉'], ['yes', '開啟']], s.tierOn ? 'yes' : 'no')}</select><span class="small muted">「體驗單」是方案編輯裡勾了「算體驗單」的子方案（開啟並儲存後才看得到勾選框）；只算勾選之後成立的訂單。關掉開關不會把已經套用的抽成改回去。</span></label></div>
    <div id="st-tierbox"><div class="rows-edit" id="st-tiers">${s.tiers.map(tierRow).join('')}</div><button type="button" class="btn sm ghost" data-act="add-tier" style="margin-top:8px">＋ 級距</button></div>
    <h3 style="margin-top:20px">功能開關</h3><p class="small muted">每家俱樂部各自設定，改完按最下面的「儲存設定」。關掉的功能，顧客和員工都看不到也不能用；已經成立的訂單與帳不會變。</p>
    <div class="form-grid" id="st-features">
    <label class="f">客人匯款回報<select id="st-report">${options([['yes', '開啟（客人可在網站按「我已匯款」）'], ['no', '關閉（客人只把明細傳官方 LINE）']], s.reportOn ? 'yes' : 'no')}</select><span class="small muted">關閉後，訂單、儲值、小費都不再讓客人回報匯款，由會計收到明細後直接確認收款（儲值用代客儲值）。</span></label>
    <label class="f">結單要顧客確認<select id="st-confirm">${options([['no', '關閉（打手回報就結單）'], ['yes', '開啟（顧客確認才結單）']], s.confirmRequired ? 'yes' : 'no')}</select><span class="small muted">關閉：打手回報完成就結單，顧客的評分、小費只是回饋。開啟：回報後要等顧客確認，逾時才自動結單。</span></label>
    ${FEATURES.map(([k, label, help]) => `<label class="f">${label}<select id="st-f-${k}">${options([['yes', '開啟'], ['no', '關閉']], feat(k) ? 'yes' : 'no')}</select><span class="small muted">${help}</span></label>`).join('')}
    <label class="f">預設雙護<select id="st-duodef">${options([['yes', '開啟（預設 2 位，勾「可單護」的項目才能 1 位）'], ['no', '關閉（預設 1 位，開放雙護的項目才能選 2 位）']], s.defaultDuo ? 'yes' : 'no')}</select><span class="small muted">開啟時，子方案的價格是兩位合計的雙護價。切換會改變價格的意思，切換後請檢查方案價錢。</span><span class="small muted" id="st-duodef-off" hidden>「雙人單」關閉時用不到：每張單都是 1 位打手。</span></label></div>
    ${ruleSections()}
    ${permTable()}
    <h3 style="margin-top:20px">付款方式</h3><p class="small muted">銀行轉帳、LINE Pay 等，填「怎麼付」的說明與帳號。沒有任何啟用中的付款方式時，顧客無法下單。</p><div class="rows-edit" id="st-pays">${s.payments.map(payRow).join('')}</div><button class="btn sm ghost" data-act="add-pay" style="margin-top:8px">＋ 付款方式</button>
    <p class="err" id="st-err" role="alert"></p><div style="margin-top:18px"><button class="btn" data-act="save-settings">儲存設定</button></div></div>
    ${Wallet.settingsCard()}`;
  const autoState = () => {
    const off = $('#st-confirm', el).value === 'no';
    $('#st-auto', el).disabled = off;
    $('#st-auto-off', el).hidden = !off;
  };
  Sortable.bind($('#st-pays', el), () => { UI.dirty = true; }, { collapse: true, title: rowTitle });   // 順序在按「儲存設定」時寫入
  $('#st-confirm', el).addEventListener('change', autoState);
  autoState();
  const duoState = () => {
    const off = $('#st-f-duo', el).value === 'no';
    $('#st-duodef', el).disabled = off;
    $('#st-duodef-off', el).hidden = !off;
  };
  $('#st-f-duo', el).addEventListener('change', duoState);
  duoState();
  const tierState = () => { $('#st-tierbox', el).hidden = $('#st-tier', el).value !== 'yes'; };
  $('#st-tier', el).addEventListener('change', tierState);
  tierState();
  /* 邊打邊顯示實際會開的連結，讓老闆點開確認 */
  const lineTest = () => {
    const href = buildLineHref($('#st-line', el).value, $('#st-lineurl', el).value.trim(), '測試訊息');
    $('#st-linetest', el).innerHTML = href ? `目前顧客會開：<span class="muted">${esc(href)}</span><br><a href="${esc(href)}" target="_blank" rel="noopener">測試開啟</a>` : $('#st-lineurl', el).value.trim() ? '<span class="err">連結格式不對</span>' : '<span class="muted">目前沒有可開的連結，顧客只會看到 ID 和複製按鈕。</span>';
  };
  ['#st-line', '#st-lineurl'].forEach(x => $(x, el).addEventListener('input', lineTest));
  lineTest();
};
UI.actions['add-tier'] = () => {
  if ($$('#st-tiers .rowbox').length >= TIER_MAX) return UI.toast(`抽成級距最多 ${TIER_MAX} 列`, 'bad');
  $('#st-tiers').insertAdjacentHTML('beforeend', tierRow({ min: '', pct: '' }));
  UI.dirty = true;
};
UI.actions['del-tier'] = b => { b.closest('.rowbox').remove(); UI.dirty = true; };
/* 讀畫面上的級距；有錯就提示並回 null */
function readTiers() {
  const bad = text => { UI.toast(text, 'bad'); return null; };
  const out = [];
  for (const r of $$('#st-tiers .rowbox')) {
    const a = $('[data-f="min"]', r).value, b = $('[data-f="pct"]', r).value, min = Number(a), pct = Number(b);
    if (a === '' || !(Number.isInteger(min) && min >= 0 && min <= 100000)) return bad('抽成級距的體驗單數請填 0 以上的整數');
    if (b === '' || !(pct >= 0 && pct <= 100) || Number(pct.toFixed(2)) !== pct) return bad('抽成級距的抽成請填 0–100（最多 2 位小數）');
    if (out.some(x => x.min === min)) return bad('抽成級距的體驗單數不能重複');
    out.push({ min, pct });
  }
  if (out.length > TIER_MAX) return bad(`抽成級距最多 ${TIER_MAX} 列`);
  return out.sort((x, y) => x.min - y.min);
}
UI.actions['add-pay'] =() => { $('#st-pays').insertAdjacentHTML('beforeend', payRow({ name: '', desc: '', account: '', on: true })); UI.dirty = true; };
UI.actions['del-pay'] = b => { b.closest('.rowbox').remove(); UI.dirty = true; };
UI.actions['save-settings'] = () => {
  if (!can('settings')) return;
  const rate = Number($('#st-rate').value);
  if ($('#st-rate').value === '' || !(rate >= 0 && rate <= 100)) return UI.toast('抽成請填 0–100', 'bad');
  if ($('#st-open').value === $('#st-close').value) return UI.toast('營業開始和結束不能相同', 'bad');
  const long = Number($('#st-long').value);
  if (!(long >= 0.5 && long <= 24 && Number.isInteger(long * 2))) return UI.toast('長單門檻請填 0.5–24，以半小時為單位', 'bad');
  const auto = Number($('#st-auto').value);
  if (!(Number.isInteger(auto) && auto >= 1 && auto <= 168)) return UI.toast('自動完成時數請填 1–168 的整數', 'bad');
  const grace = $('#st-grace').value === '' ? -1 : Number($('#st-grace').value);
  if (!(Number.isInteger(grace) && grace >= 0 && grace <= 600)) return UI.toast('逾時寬限請填 0–600 的整數', 'bad');
  const pays = $$('#st-pays .rowbox').map(r => ({ id: r.dataset.id, name: $('[data-f="name"]', r).value.trim(), description: $('[data-f="desc"]', r).value.trim(), account: $('[data-f="account"]', r).value.trim(), active: $('[data-f="on"]', r).checked })).filter(m => m.name);
  const name = $('#st-name').value.trim() || Store.settings().name;
  const lineUrl = $('#st-lineurl').value.trim();
  if (lineUrl && !buildLineHref('', lineUrl)) return UI.toast('官方 LINE 連結請填 https://line.me/ 或 https://lin.ee/ 開頭，最多 200 字', 'bad');
  const rules = readRules();
  if (!rules) return;
  const settings = { rules, perms: readPerms(), line_id: $('#st-line').value.trim(), line_url: lineUrl, tagline: $('#st-tag').value.trim(), open_time: $('#st-open').value, close_time: $('#st-close').value, long_order_hours: long, auto_complete_hours: auto, overdue_grace_minutes: grace, payment_report_enabled: $('#st-report').value === 'yes', customer_confirm_required: $('#st-confirm').value === 'yes', default_duo: $('#st-duodef').value === 'yes' };
  FEATURES.forEach(([k]) => { settings['feat_' + k] = $(`#st-f-${k}`).value === 'yes'; });
  const priv = { commission_pct: Math.round(rate), rate_note: $('#st-note').value.trim(), fee_commissioned: $('#st-feecut').value === 'yes', tier_on: $('#st-tier').value === 'yes' };
  /* 關閉時不送級距：原本存的保留著 */
  if (priv.tier_on) { priv.tiers = readTiers(); if (!priv.tiers) return; }
  const old = Store.settings().payments, cid = clubId();
  UI.dirty = false;
  act(async () => {
    await mustChange(sb.from('clubs').update({ name }).eq('id', cid));
    await q(sb.from('club_settings').update(settings).eq('club_id', cid));
    await q(sb.from('club_private').update(priv).eq('club_id', cid));
    const gone = old.filter(o => !pays.some(x => x.id === o.id)).map(o => o.id);
    for (const [k, { id, ...row }] of pays.entries()) {
      if (id) await mustChange(sb.from('payment_methods').update({ ...row, sort: k + 1 }).eq('id', id));
      else await q(sb.from('payment_methods').insert({ ...row, club_id: cid, sort: k + 1 }));
    }
    if (gone.length) await q(sb.from('payment_methods').delete().in('id', gone));
    if (priv.tier_on) await rpc('retier', { p_club: cid, p_month: curMonth() });
  }, '設定已儲存', $('#st-err'));
};
