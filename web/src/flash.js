/* 限時特價：前台顯示的小工具、老闆後台的設定與清單。
   畫面只是顯示；實際收多少一律由資料庫在下單當下決定。 */
/* off 停用／ended 已結束／invalid 原價不高於特價（不套用）／full 已額滿／soon 尚未開始／on 進行中 */
const flashState = (f, now = Date.now()) => (!feat('flash') ? 'paused' : !f.active ? 'off' : now >= Date.parse(f.endsAt) ? 'ended' : f.listPrice == null || f.price >= f.listPrice ? 'invalid'
  : f.remaining === 0 ? 'full' : now < Date.parse(f.startsAt) ? 'soon' : 'on');
/* 顧客要看到的特價（進行中或即將開始）；沒有就 null */
const flashOf = (plan, sub) => (plan.billing === 'hourly' ? null : Store.list('flashSales').find(f => f.subId === sub.id && ['on', 'soon'].includes(flashState(f))) || null);
const flashOn = (plan, sub) => { const f = flashOf(plan, sub); return f && flashState(f) === 'on' ? f : null; };
const priceNow = (plan, sub) => { const f = flashOn(plan, sub); return f ? f.price : sub.price; };
/* 雙護總價折掉和單人一樣的金額（和資料庫 app.quote 同一個算法）；預設雙護的店，特價本身就是雙護價 */
const duoNow = (plan, sub) => { if (Orders.duoDefault()) return priceNow(plan, sub); const f = flashOn(plan, sub); return f ? Math.min(sub.priceDuo, Math.max(f.price, sub.priceDuo - (sub.price - f.price))) : sub.priceDuo; };
const flashTime = iso => { const s = tpeStamp(iso); return `${fmtDate(s)} ${s.slice(11, 16)}`; };
const flashTag = label => `<span class="tag flash">${esc(label)}</span>`;
const flashPerText = f => (f.perCount ? `每個帳號${periodWord(f.perPeriod)}限用特價 ${f.perCount} 次` : '');
const flashInfo = f => (flashState(f) === 'on'
  ? `${f.remaining != null ? `<b class="flash-left">剩 ${esc(f.remaining)} 單</b>・` : ''}<span class="flash-end">到 ${esc(flashTime(f.endsAt))} 截止</span>`
  : `<span class="flash-end">${esc(flashTime(f.startsAt))} 開始特價</span>`);
/* 預設雙護又開放單護的子方案：講清楚特價不含單護 */
const flashDuoOnly = (plan, sub) => (Orders.duoDefault() && Orders.soloOk(plan, sub) && !Orders.soloOnly(sub) ? '<span class="small flash-duo-only">（特價僅限雙護）</span>' : '');
/* 子方案列裡的一行 */
const flashLine = (plan, sub) => { const f = flashOf(plan, sub); return f ? `<br><span class="flash-line">${flashTag(f.label)} <span class="small">${flashInfo(f)}${f.perCount ? `・${flashPerText(f)}` : ''}</span></span>${flashDuoOnly(plan, sub)}` : ''; };
const priceHTML = (plan, sub) => (flashOn(plan, sub) ? `<s class="was">${money(sub.price)}</s> <span class="now">${money(priceNow(plan, sub))}</span>` : money(sub.price));
/* 方案卡片：挑一個最該讓顧客看到的（進行中裡最便宜的，沒有就最早開始的） */
const flashCard = plan => {
  const all = plan.subs.map(sub => ({ sub, f: flashOf(plan, sub) })).filter(x => x.f);
  if (!all.length) return '';
  const on = all.filter(x => flashState(x.f) === 'on').sort((a, b) => a.f.price - b.f.price);
  const { sub, f } = on[0] || all.sort((a, b) => Date.parse(a.f.startsAt) - Date.parse(b.f.startsAt))[0];
  return `<div class="flash-box"><div>${flashTag(f.label)} <span class="small">${esc(sub.name)}</span></div>${on[0] ? `<div class="flash-price">${priceHTML(plan, sub)}<span class="small muted">／${esc(sub.unit)}</span></div>` : ''}<div class="small">${flashInfo(f)}${flashDuoOnly(plan, sub)}</div></div>`;
};

/* 訂單上記的特價（單價；雙護是兩位合計） */
const flashPaid = o => `${flashTag(o.flash.label)} <s class="was">${money(o.flash.list)}</s> ${money(o.flash.price)}／${esc(o.unit)}`;

/* ---------- 後台（老闆） ---------- */
const FLASH_STATE = { on: ['進行中', 'ok'], soon: ['尚未開始', 'info'], full: ['已額滿', 'warn'], invalid: ['原價不高於特價，未套用', 'bad'], ended: ['已結束', 'dim'], off: ['已停用', 'dim'], paused: ['暫停中（功能已關閉）', 'warn'] };
const flashBadge = f => { const [t, c] = FLASH_STATE[flashState(f)]; return `<span class="badge ${c}">${t}</span>`; };
const flashOpen = f => f.active && Date.parse(f.endsAt) > Date.now();
const findSub = subId => { for (const p of Store.list('plans')) { const s = p.subs.find(x => x.id === subId); if (s) return { plan: p, sub: s }; } return null; };
/* 方案管理卡片裡的子方案清單 */
const flashSubRows = p => `<div class="fs-subs">${p.subs.map(s => {
  const f = Store.list('flashSales').find(x => x.subId === s.id && flashOpen(x));
  return `<div class="fs-sub" data-fssub="${esc(s.id)}"><span class="small">${esc(s.name)} ${Orders.duoDefault() && p.billing !== 'hourly' ? '雙護 ' : ''}${money(s.price)}${f ? ` ${flashTag(f.label)} ${money(f.price)} ${flashBadge(f)}` : ''}</span><div class="fs-acts">${p.billing === 'hourly' || !feat('flash') ? '' : `<button class="btn sm soft" data-act="flash-edit" data-sub="${esc(s.id)}">限時特價</button>`}${featuredButton(p.id, s.id)}</div></div>`;
}).join('')}${p.billing === 'hourly' ? '<p class="small muted" style="margin:4px 0 0">計時單的價錢依打手時薪計算，不支援限時特價。</p>' : ''}</div>`;
const flashUsage = f => `${f.used} 單${f.quota == null ? '（不限量）' : `／${f.quota} 單，剩 ${f.remaining}`}`;
function flashList() {
  const rank = f => (flashOpen(f) ? 0 : 1);
  const all = [...Store.list('flashSales')].sort((a, b) => rank(a) - rank(b) || Date.parse(b.startsAt) - Date.parse(a.startsAt));
  return `<h3 style="margin-top:24px">限時特價清單</h3>${feat('flash') ? '' : `<p class="small muted" id="fs-paused">「限時特價」功能已關閉：下單一律照原價，下面的特價暫停中。${role() === 'boss' ? '' : '請老闆'}到「設定」打開就恢復。</p>`}<div id="fs-list">${table(['子方案', '特價／原價', '期間', '已用', '狀態', ''], all.map(f => `<tr data-fs="${esc(f.id)}"><td>${esc(f.name)}<div>${flashTag(f.label)}</div>${f.perCount ? `<div class="small muted">${flashPerText(f)}</div>` : ''}</td><td class="nowrap">${money(f.price)}${f.listPrice == null ? '' : `／${money(f.listPrice)}`}</td><td class="nowrap">${esc(flashTime(f.startsAt))}<br>～${esc(flashTime(f.endsAt))}</td><td class="nowrap">${esc(flashUsage(f))}</td><td>${flashBadge(f)}</td>
    <td class="nowrap">${f.subId && feat('flash') ? `<button class="btn sm soft" data-act="flash-edit" data-id="${esc(f.id)}">編輯</button> ` : ''}${f.subId && (feat('flash') || f.active) ? `<button class="btn sm soft" data-act="flash-toggle" data-id="${esc(f.id)}">${f.active ? '停用' : '啟用'}</button> ` : ''}${f.used ? '' : `<button class="btn sm danger" data-act="flash-del" data-id="${esc(f.id)}">刪除</button>`}</td></tr>`), '還沒有設定過限時特價')}</div>`;
}
/* datetime-local 的值一律當台灣時間 */
const tpeIso = v => new Date(`${v.slice(0, 16)}:00+08:00`).toISOString();
UI.actions['flash-toggle'] = b => {
  if (!can('plans')) return;
  const f = Store.get('flashSales', b.dataset.id);
  if (f) act(() => rpc('set_flash_sale_active', { p_id: f.id, p_active: !f.active }), f.active ? '特價已停用' : '特價已啟用');
};
const flashDelete = async f => {
  if (!await UI.ask({ title: '刪除限時特價', text: `確定刪除「${f.name}」的這個特價？`, ok: '刪除', danger: true })) return false;
  return act(() => rpc('delete_flash_sale', { p_id: f.id }), '特價已刪除');
};
UI.actions['flash-del'] = b => { const f = Store.get('flashSales', b.dataset.id); if (can('plans') && f) flashDelete(f); };
UI.actions['flash-edit'] = b => {
  if (!can('plans')) return;
  const old = b.dataset.id ? Store.get('flashSales', b.dataset.id) : Store.list('flashSales').find(f => f.subId === b.dataset.sub && flashOpen(f));
  const found = findSub(old ? old.subId : b.dataset.sub);
  if (!found) return;
  const { plan, sub } = found;
  const f = old || { price: '', startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 86400000).toISOString(), quota: null, label: '限時特價', active: true, perCount: null, perPeriod: 'forever' };
  UI.modal({
    title: `限時特價：${plan.name}・${sub.name}`,
    body: `<p class="small muted" style="margin-top:0">${Orders.duoDefault() ? '雙護原價' : '原價'} <b>${money(sub.price)}</b>／${esc(sub.unit)}。${Orders.duoDefault() ? '特價只換雙護價，單護一律收單護價。' : ''}下單時間落在期間內、而且名額還有，就用特價；其他時候自動用原價。一張訂單算一個名額（不論數量），取消的單會把名額還回來。指定費與加購照原價。${sub.allowDuo && sub.priceDuo != null && sub.priceDuo !== sub.price ? '雙護總價會折掉和單人一樣的金額。' : ''}</p>
      ${old ? `<p id="fs-usage">${flashBadge(old)} 已用 ${esc(flashUsage(old))}</p>` : ''}
      <div class="form-grid"><label class="f">特價 *<input id="fs-price" type="number" min="1" step="1" value="${esc(f.price)}"></label>
      <label class="f">限量單數（空白＝不限）<input id="fs-quota" type="number" min="1" step="1" value="${f.quota == null ? '' : esc(f.quota)}"></label>
      <label class="f">開始（台灣時間）*<input id="fs-start" type="datetime-local" value="${esc(tpeStamp(f.startsAt))}"></label>
      <label class="f">結束（台灣時間）*<input id="fs-end" type="datetime-local" value="${esc(tpeStamp(f.endsAt))}"></label>
      <label class="f">標籤<input id="fs-label" maxlength="20" placeholder="限時特價" value="${esc(f.label)}"></label>
      <label class="f">每個帳號可用特價次數（空白＝不限）<input id="fs-per" type="number" min="1" step="1" value="${f.perCount == null ? '' : esc(f.perCount)}"></label>
      <label class="f">次數的計算期間<select id="fs-period">${options(PERIODS, f.perPeriod || 'forever')}</select></label>
      <label class="check"><input type="checkbox" id="fs-on"${f.active ? ' checked' : ''}>啟用</label></div><p class="small muted">用完次數的顧客仍可下單，改收原價。每天／每週（週一起）／每月 1 號重新計算，沒用完不累積；一張訂單算一次。</p><p class="err" id="fs-err" role="alert"></p>`,
    foot: `${old && !old.used ? '<button class="btn danger" id="fs-del">刪除</button>' : ''}<button class="btn soft" data-close>取消</button><button class="btn" id="fs-save">儲存特價</button>`,
    onMount: (m, close) => {
      if ($('#fs-del', m)) $('#fs-del', m).addEventListener('click', async () => { if (await flashDelete(old)) close(); });
      $('#fs-save', m).addEventListener('click', async () => {
        const err = t => { $('#fs-err', m).textContent = t; };
        const price = Number($('#fs-price', m).value), quota = $('#fs-quota', m).value === '' ? null : Number($('#fs-quota', m).value);
        const start = $('#fs-start', m).value, end = $('#fs-end', m).value, on = $('#fs-on', m).checked;
        if (!Number.isInteger(price) || price < 1) return err('請填特價（大於 0 的整數）');
        if (on && price >= sub.price) return err(`特價要比原價 ${money(sub.price)} 低`);
        if (!start || !end) return err('請填開始與結束時間');
        if (tpeIso(end) <= tpeIso(start)) return err('結束時間要晚於開始時間');
        if (quota != null && (!Number.isInteger(quota) || quota < 1)) return err('限量單數至少 1，不限量請留空');
        const per = $('#fs-per', m).value === '' ? null : Number($('#fs-per', m).value);
        if (per != null && (!Number.isInteger(per) || per < 1)) return err('每個帳號可用次數至少 1，不限請留空');
        err('');
        const args = { p_club: clubId(), p_id: old ? old.id : null, p_sub: sub.id, p_price: price, p_starts: tpeIso(start), p_ends: tpeIso(end), p_quota: quota, p_label: $('#fs-label', m).value.trim(), p_active: on, p_per_account: per, p_period: $('#fs-period', m).value };
        if (await act(() => rpc('save_flash_sale', args), '限時特價已儲存', $('#fs-err', m))) close();
      });
    }
  });
};
