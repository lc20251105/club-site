/* 後台：老闆／客服／會計／打手 */
const TABS = {
  overview: ['總覽', 'chart'], accounts: ['帳號管理', 'users'], mypay: ['我的薪資', 'coin'], orders: ['訂單管理', 'list'], ledger: ['帳務表', 'sheet'], pending: ['待確認收款', 'check'], expenses: ['支出', 'wallet'], payroll: ['薪資', 'coin'], export: ['匯出', 'down'],
  ratings: ['評分', 'star'], customers: ['顧客', 'users'], dispatch: ['派單台', 'head'], hall: ['搶單大廳', 'grab'],
  plans: ['方案管理', 'tag'], look: ['外觀設定', 'paw'], texts: ['網站文字', 'chat'], players: ['打手管理', 'users'], settings: ['設定', 'gear'], board: ['我的看板', 'chart'], mine: ['我的訂單', 'cal'], profile: ['我的資料', 'paw']
};
const ROLE_TABS = {
  boss: ['overview', 'dispatch', 'orders', 'customers', 'hall', 'ledger', 'pending', 'expenses', 'payroll', 'export', 'ratings', 'accounts', 'plans', 'players', 'look', 'texts', 'settings'],
  /* 客服、會計：列出所有可能出現的頁，實際看得到哪些由權限表決定（PERM_PAGES 以外的固定） */
  cs: ['dispatch', 'orders', 'customers', 'hall', 'ledger', 'pending', 'expenses', 'payroll', 'export', 'ratings', 'plans', 'players', 'accounts', 'mypay'],
  accountant: ['dispatch', 'orders', 'customers', 'hall', 'ledger', 'pending', 'expenses', 'payroll', 'export', 'ratings', 'plans', 'players'],
  player: ['board', 'hall', 'mine', 'profile']
};
const Admin = { tab: '', month: curMonth(), sortKey: 'date', sortDir: 1, payFilter: '全部', filt: { status: '全部', date: '', player: '全部', q: '' } };

const role = () => (UI.session() || {}).role;
/* 關掉的功能，分頁跟著收起來 */
/* 老闆在「設定→權限表」決定客服、會計看得到哪些分頁（資料庫另外再檢查） */
const permTab = (r, t) => (r !== 'cs' && r !== 'accountant') || !PERM_PAGES.includes(t) || permOn(Store.settings().perms, r, t);
const roleTabs = r => (ROLE_TABS[r] || []).filter(t => permTab(r, t) && (t !== 'hall' || feat('hall')));
const can = tab => roleTabs(role()).includes(tab);
const sumBy = (arr, k) => sumOf(arr, k);
const options = (arr, sel) => arr.map(x => { const [v, t] = Array.isArray(x) ? x : [x, x]; return `<option value="${esc(v)}"${v === sel ? ' selected' : ''}>${esc(t)}</option>`; }).join('');
/* 讀不到訂單的身分（例如只剩薪資頁）沒辦法從訂單推出有哪些月份，改列最近 12 個月 */
const recentMonths = () => {
  const r = (UI.session() || {}).role;
  if ((r !== 'cs' && r !== 'accountant') || allow('dispatch', 'orders', 'customers', 'hall', 'ledger', 'pending', 'export') || (r === 'cs' && allow('ratings'))) return [];
  const [y, m] = curMonth().split('-').map(Number);
  return Array.from({ length: 12 }, (_, i) => { const n = y * 12 + m - 1 - i; return `${Math.floor(n / 12)}-${String(n % 12 + 1).padStart(2, '0')}`; });
};
const monthList = () => [...new Set([curMonth(), ...recentMonths(), ...Store.list('orders').map(o => o.createdAt.slice(0, 7)), ...Store.list('expenses').map(e => e.date.slice(0, 7))])].sort().reverse();
const monthLabel = m => `${m.slice(0, 4)} 年 ${+m.slice(5)} 月`;
const monthPicker = () => `<label class="f">月份<select data-change="month" id="month">${options(monthList().map(m => [m, monthLabel(m)]), Admin.month)}</select></label>`;
const stat = (lab, val, ic, tint, id = '') => `<div class="card stat"><span class="ic" style="--tint:${tint};color:#2b2a24">${icon(ic)}</span><span class="lab">${lab}</span><span class="num"${id ? ` id="${id}"` : ''}>${val}</span></div>`;
const table = (heads, rows, empty = '目前沒有資料') => `<div class="table-wrap"><table class="t"><thead><tr>${heads.map(h => `<th${h.startsWith('#') ? ' class="n"' : ''}>${h.replace('#', '')}</th>`).join('')}</tr></thead><tbody>${rows.join('') || `<tr><td colspan="${heads.length}" class="empty">${empty}</td></tr>`}</tbody></table></div>`;
const monthOrders = m => Store.list('orders').filter(o => o.createdAt.startsWith(m));
const clubId = () => Store.settings().clubId;
const payrollQuery = month => Store.query(`payroll:${month}`, () => rpc('payroll', { p_club: clubId(), p_month: month }));
const loading = '<p class="muted loading">載入中……</p>';
/* 抽成級距：功能關閉時 tier_status 回空，畫面就什麼都不顯示 */
const tierQuery = month => Store.query(`tier:${month}`, () => rpc('tier_status', { p_club: clubId(), p_month: month }));
const tierText = (t, month) => `體驗單 ${t.trial_count} 單・${t.pct == null ? '本月抽成依各單' : `本月抽成 ${Number(t.pct)}%`}${t.source === 'personal' ? '（個人設定）' : ''}${month === curMonth() && t.next_min != null ? `・再 ${t.next_min - t.trial_count} 單降到 ${Number(t.next_pct)}%` : ''}${t.locked ? '・已發薪，不再重算' : ''}`;
const tierLine = (list, playerId, month) => { const t = playerId && (list || []).find(x => x.player_id === playerId); return t ? `<div class="small muted tier-line">${esc(tierText(t, month))}</div>` : ''; };
const unpaidOf = o => (o.status === '已取消' || o.payStatus === '已退款' ? 0 : Math.max(0, o.due - o.received));

UI.pages.admin = el => {
  const me = Store.me, box = (title, text, more = '') => { el.innerHTML = `<div class="card center" id="gate"><div class="success-badge">${brandMark()}</div><h2>${title}</h2><p class="muted">${text}</p>${more}</div>`; };
  const back = '<a class="btn soft" href="../">回前台網站</a>';
  if (!me) return box('員工後台', Store.notice ? esc(Store.notice) : TH('admin.gate'), `<div class="row" style="justify-content:center"><button class="btn" data-act="login">登入</button>${back}</div>`);
  const s = UI.session();
  if (!s) return box('沒有後台權限', UI.staffRoles().includes('player') ? '你的打手資料還沒設定好，請找老闆。' : '這個帳號沒有員工身分。要當員工請到前台右上角「申請成為員工」，老闆核准後才能進來。', `<div class="row" style="justify-content:center">${back}<button class="btn danger" data-act="logout">登出</button></div>`);
  const tabs = roleTabs(s.role);
  if (!tabs.length) return box('目前沒有可用的頁面', `老闆沒有開放任何後台頁面給「${esc(UI.roleName[s.role])}」。需要的話請找老闆到「設定→權限表」打勾。`, `<div class="row" style="justify-content:center">${back}<button class="btn danger" data-act="logout">登出</button></div>`);
  if (!tabs.includes(Admin.tab)) Admin.tab = tabs[0];
  const pending = s.role === 'boss' ? Store.list('applications').filter(a => a.status === 'pending').length : 0;
  /* 關閉「客人匯款回報」後沒有回報通知，在分頁上標出待確認筆數 */
  const toConfirm = !reportOn() && tabs.includes('pending') ? pendingItems().total : 0;
  el.innerHTML = `<div class="admin"><nav class="side" aria-label="後台分頁"><div class="who">${esc(UI.roleName[s.role])}後台</div>
    ${tabs.map(t => { const n = t === 'hall' && s.role === 'player' && Admin.tab !== 'hall' ? Hall.unread(s.id) : t === 'accounts' ? pending : t === 'dispatch' ? Overdue.list().length : t === 'pending' ? toConfirm : 0; return `<button data-act="tab" data-tab="${t}" class="${t === Admin.tab ? 'on' : ''}">${icon(TABS[t][1])}${TABS[t][0]}${n ? `<span class="count">${n}</span>` : ''}</button>`; }).join('')}</nav>
    <section id="panel" data-panel="${Admin.tab}"></section></div>`;
  PANELS[Admin.tab]($('#panel'));
};
UI.actions.logout = () => UI.logout();
UI.actions.tab = b => {
  Admin.tab = b.dataset.tab;
  const x = $('.side').scrollLeft;
  UI.render();
  $('.side').scrollLeft = x;
};
UI.changes.month = b => { Admin.month = b.value; UI.refresh(); };

const PANELS = {};

/* ---------- 總覽 ---------- */
PANELS.overview = el => {
  const m = Admin.month;
  const sum = Store.query(`revenue:${m}`, () => rpc('revenue_summary', { p_club: clubId(), p_month: m }));
  const pay = payrollQuery(m);
  if (!sum || !pay) { el.innerHTML = `<div class="filters">${monthPicker()}</div>${loading}`; return; }
  const os = monthOrders(m);
  const unassigned = sumOf(os.filter(o => o.status !== '已取消'), o => sumOf(o.slots.filter(s => !s.playerId), s => s.got - s.clubCut));
  const days = new Date(+m.slice(0, 4), +m.slice(5), 0).getDate();
  const daily = Array.from({ length: days }, (_, i) => sumBy(os.filter(o => +o.createdAt.slice(8, 10) === i + 1), 'received'));
  const max = Math.max(500, ...daily);
  const step = Math.pow(10, Math.floor(Math.log10(max)));
  const topv = Math.ceil(max / step) * step;
  const W = window.innerWidth < 760 ? 360 : 760, H = 220, L = 52, B = 22, bw = (W - L) / days;
  const chart = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="每日營收長條圖">
    ${[0, 0.5, 1].map(f => { const y = 10 + (H - B - 10) * (1 - f); return `<line class="gl" x1="${L}" x2="${W}" y1="${y}" y2="${y}"/><text x="${L - 6}" y="${y + 4}" text-anchor="end">${money(topv * f)}</text>`; }).join('')}
    ${daily.map((v, i) => { const h = v / topv * (H - B - 10); return `<rect class="bar" x="${(L + i * bw + 2).toFixed(1)}" y="${(H - B - h).toFixed(1)}" width="${(bw * 0.72).toFixed(1)}" height="${h.toFixed(1)}" rx="3"><title>${+m.slice(5)}/${i + 1}：${money(v)}</title></rect>${i % 5 === 0 ? `<text x="${(L + i * bw + bw / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle">${i + 1}</text>` : ''}`; }).join('')}</svg>`;
  const rank = pay.filter(x => x.player_id && x.order_count).sort((a, b) => b.received - a.received);
  el.innerHTML = `<div class="filters">${monthPicker()}</div>
  <div class="stats">${stat('營收（實收，含儲值扣款）', money(sum.revenue), 'wallet', '#ffe7a3', 'ov-revenue')}${stat('俱樂部抽成收入', money(sum.cut), 'star', '#bfdccf', 'ov-cut')}${stat('打手分潤（含加給）', money(sum.share), 'users', '#cfe0f5', 'ov-share')}${stat('加給總額', money(sum.tip), 'gift', '#fbc8d8', 'ov-tip')}
  ${stat('支出', money(sum.expenses), 'down', '#f4c7a1', 'ov-exp')}${stat('淨利（抽成−支出−懸賞）', money(sum.net), 'coin', '#d9e8a8', 'ov-net')}${stat('固定薪資', money(sum.fixed_pay), 'wallet', '#e2d3f3', 'ov-fixed')}${stat('手動加扣', money(sum.adjust), 'coin', '#e2d3f3', 'ov-adjust')}${stat('扣薪資與加扣後', money(sum.net_after_pay), 'coin', '#d9e8a8', 'ov-net2')}${stat('訂單數', sum.orders, 'list', '#e2d3f3', 'ov-count')}${stat('未收款金額', money(sum.unpaid), 'clock', '#f6b7a8', 'ov-unpaid')}</div>
  ${unassigned ? `<p class="small muted">另有 ${money(unassigned)} 已收款的訂單尚未指派打手，指派後才會計入分潤。</p>` : ''}
  ${sum.bonus ? `<p class="small muted">加給總額含顧客小費與俱樂部出的懸賞加給（本月 ${money(sum.bonus)}，已從淨利扣除）。</p>` : ''}
  ${Wallet.moneyCard(m)}
  <div class="card"><h3>每日營收</h3>${chart}</div>
  <div class="card" style="margin-top:18px"><h3>打手排行（本月結單）</h3>${table(['名次', '打手', '#結單數', '#實收', '#分潤', ''], rank.map((x, i) => `<tr><td>${['🥇', '🥈', '🥉'][i] || i + 1}</td><td><b>${esc(x.name)}</b></td><td class="n">${x.order_count}</td><td class="n">${money(x.received)}</td><td class="n">${money(x.share)}</td><td><button class="btn sm soft" data-act="pdetail" data-id="${esc(x.player_id)}">明細</button></td></tr>`), '這個月還沒有結單')}</div>`;
};
UI.actions.pdetail = async b => {
  const p = Store.get('players', b.dataset.id);
  let rows;
  try { rows = await rpc('payroll_detail', { p_club: clubId(), p_month: Admin.month, p_player: p.id }); } catch (e) { return UI.toast(errText(e), 'bad'); }
  UI.modal({
    title: `${p.name}・${monthLabel(Admin.month)}明細`, wide: true,
    body: table(['結單日', '訂單編號', '方案', '#實收', '#抽成', '#加給', '#分潤'], rows.map(x => `<tr><td>${esc(fmtDate(tpeStamp(x.closed_at)))}</td><td>${esc(x.order_no)}</td><td>${esc(x.plan_name)}</td><td class="n">${money(x.received)}</td><td class="n">${money(x.cut)}</td><td class="n">${money(x.tip)}</td><td class="n">${money(x.share)}</td></tr>`)) +
      `<p style="margin-top:12px">合計：實收 <b>${money(sumBy(rows, 'received'))}</b>・分潤 <b>${money(sumBy(rows, 'share'))}</b></p>`
  });
};

/* ---------- 評分：老闆與客服看得到逐份內容，會計只看平均 ---------- */
PANELS.ratings = el => {
  const full = role() === 'boss' || role() === 'cs';
  const forms = full ? Store.list('reviews') : [];
  const rows = [...Store.list('players')].sort((a, b) => (b.rating || 0) - (a.rating || 0));
  const num = (p, k) => `<td class="n" data-col="${k}">${p.score ? p.score[k].toFixed(1) : '—'}</td>`;
  el.innerHTML = `<h2>評分</h2><p class="small muted">顧客填的陪陪評分表。前台只公開每位打手的平均；意見只有老闆、客服和填寫的顧客看得到。</p>
  <h3>每位打手的平均</h3><div id="rt-summary">${table(['打手', ...scoreItems().map(x => `#${esc(x[1])}`), '#四項平均', '#份數'], rows.map(p => `<tr data-player="${esc(p.id)}"><td><b>${esc(p.name)}</b></td>${[...scoreItems().map(x => x[0]), 'average'].map(k => num(p, k)).join('')}<td class="n" data-col="count">${p.score ? p.score.count : 0}</td></tr>`), '還沒有打手')}</div>
  ${full ? `<h3 style="margin-top:22px">逐份評分表（${forms.length}）</h3><div class="grid" id="rt-forms">${forms.map(r => {
    const o = Orders.get(r.orderId);
    return `<article class="card stripe rating-form" style="--stripe:#e2a93f" data-rating="${esc(r.id)}"><div class="row between"><b>${esc(r.playerId ? Orders.pname(r.playerId) : '（已移除）')}</b><span class="small muted">${esc(fmtStamp(r.at))}</span></div>
      <div class="kv"><span>訂單</span><b>${esc(o ? o.no : '')}</b></div><div class="kv"><span>顧客</span><b>${esc(r.nickname)}</b></div>
      ${scoreItems().map(([k, label]) => `<div class="kv"><span>${esc(label)}</span><b>${esc(r[k])}</b></div>`).join('')}
      <p class="small comment" style="margin:8px 0 0">${r.comment ? esc(r.comment) : '<span class="muted">（沒有填意見）</span>'}</p></article>`;
  }).join('') || '<p class="muted">還沒有人填。</p>'}</div>` : ''}`;
};

/* ---------- 訂單管理 ---------- */
function orderRows() {
  const f = Admin.filt, q = f.q.trim().toLowerCase();
  return Store.list('orders').filter(o =>
    (f.status === '全部' || o.status === f.status) && (!f.date || o.date === f.date) &&
    (f.player === '全部' || (f.player === '未指派' ? o.slots.some(s => !s.playerId) : Orders.members(o).includes(f.player))) &&
    (!q || `${o.no} ${custName(o.customerId)} ${o.planName} ${o.subName} ${teamNames(o)} ${o.note}`.toLowerCase().includes(q)))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
function ordersTable() {
  const rows = orderRows();
  return `<p class="small muted">共 ${rows.length} 筆</p>` + table(['', '訂單編號', '預約時間', '顧客', '方案', '打手', '#應收', '#實收', '付款', '狀態'], rows.map(o => `<tr data-order="${esc(o.id)}"><td class="nowrap"><button class="btn sm soft" data-act="edit-order" data-id="${esc(o.id)}">管理</button> <button class="btn sm soft" data-act="detail" data-id="${esc(o.id)}">詳情</button></td><td>${esc(o.no)}</td><td>${esc(startText(o))}</td><td>${esc(custName(o.customerId))}</td><td>${esc(o.planName)}${o.flash ? `<div>${flashTag(o.flash.label)}</div>` : ''}</td><td>${o.slots.map(s => (s.playerId ? esc(Orders.slotMembers(s).map(Orders.pname).join('→')) : '<span class="badge warn">待指派</span>')).join(' ')}${Relay.missing(o) ? '<div><span class="badge bad">接力未填比例</span></div>' : ''}</td><td class="n">${money(o.due)}</td><td class="n">${seesMoney() ? money(o.received) : '—'}</td><td>${badge(o.payStatus, PAY_BADGE)}</td><td>${statusBadge(o)}</td></tr>`), '沒有符合條件的訂單');
}
/* 老闆才看得到；刪掉的單只剩這幾欄 */
function deletionLog() {
  if (role() !== 'boss') return '';
  const list = Store.query('order-deletions', () => fetchAll(() => sb.from('order_deletions').select('*').eq('club_id', clubId()).order('id', { ascending: false })));
  if (!list || !list.length) return '';
  const who = uid => { const a = Store.list('accounts').find(x => x.user_id === uid); return a ? a.nick || fmtPhone(a.phone) || '（未命名）' : '（其他帳號）'; };
  return `<section id="deleted-orders" style="margin-top:22px"><h3>已刪除訂單紀錄（${list.length}）</h3>${table(['訂單編號', '下單時間', '#金額', '顧客', '刪除者', '刪除時間', '原因'],
    list.map(x => `<tr data-deleted="${esc(x.order_no)}"><td>${esc(x.order_no)}</td><td class="nowrap">${esc(fmtStamp(tpeStamp(x.order_created_at)))}</td><td class="n">${money(x.amount)}</td><td>${esc(custName(x.customer_id))}</td><td>${esc(who(x.deleted_by))}</td><td class="nowrap">${esc(fmtStamp(tpeStamp(x.deleted_at)))}</td><td>${esc(x.reason)}</td></tr>`))}</section>`;
}
PANELS.orders = el => {
  const f = Admin.filt;
  el.innerHTML = `<div class="row between" style="margin-bottom:12px"><h2 style="margin:0">訂單管理</h2><button class="btn" data-act="new-order">＋ 手動新增訂單</button></div>
  <div class="filters" data-nodirty><label class="f">狀態<select data-change="ofilt" name="status">${options(['全部', ...STATUSES.map(x => [x, statusName(x)])], f.status)}</select></label>
  <label class="f">預約日期<input type="date" data-change="ofilt" name="date" value="${esc(f.date)}"></label>
  <label class="f">打手<select data-change="ofilt" name="player">${options([['全部', '全部'], ['未指派', '有空位'], ...Store.list('players').map(p => [p.id, p.name])], f.player)}</select></label>
  <label class="f">搜尋<input type="search" id="osearch" name="q" value="${esc(f.q)}" placeholder="編號、顧客、方案"></label></div><div id="olist">${ordersTable()}</div>${deletionLog()}`;
  $('#osearch').addEventListener('input', e => { Admin.filt.q = e.target.value; $('#olist').innerHTML = ordersTable(); });
};
UI.changes.ofilt = b => { Admin.filt[b.name] = b.value; $('#olist').innerHTML = ordersTable(); };

function playerOptions(o, i) {
  const cur = o.slots[i].playerId;
  return `<option value=""${cur ? '' : ' selected'}>未指派（客服安排中）</option>${Store.list('players').filter(p => p.on || p.id === cur).map(p =>
    `<option value="${esc(p.id)}"${p.id === cur ? ' selected' : Overdue.optionAttr(p.id)}>${esc(`${p.name}${Orders.clash(o, p.id) ? '（撞期）' : Orders.onShift(o, p.id) ? '' : '（非班表時段）'}${Overdue.optionText(p.id)}`)}</option>`).join('')}`;
}
/* 老闆可改全部；其他能處理訂單的員工只能改打手與狀態（金額與備註在帳務表改，或找老闆） */
Admin.edit = id => {
  if (!canHandle()) return;
  const o = Orders.get(id), boss = role() === 'boss', lock = boss ? '' : ' disabled';
  UI.closeAll();
  UI.modal({
    title: `編輯訂單 ${o.no}`, wide: true,
    body: `${OrderUI.canRefund(o) ? '<button class="btn danger block" data-q="refund" id="eo-refund" style="margin-bottom:12px">退款並取消</button>' : ''}<div class="kv"><span>顧客</span><b>${esc(custName(o.customerId))}</b></div>
      <div class="kv"><span>內容</span><b>${esc(o.planName)}・${esc(o.subName)} × ${esc(o.qty)}${o.addons.length ? `＋${o.addons.map(a => esc(a.name)).join('、')}` : ''}</b></div>
      <div class="kv"><span>預約</span><b>${longBadge(o.isLong)} ${esc(startText(o))}・${staffDur(o)}</b></div>
      ${feeLines(o, '（含在應收內）')}<div class="kv"><span>應收</span><b>${money(o.due)}</b></div>
      ${o.slots.some(s => s.designateFee) ? '<p class="small muted">更換或移除顧客指定的打手，會一併取消指定費。</p>' : ''}
      <div class="form-grid" style="margin-top:14px">
      ${o.slots.map((s, i) => `<label class="f">打手（位置 ${i + 1}）<select id="eo-player-${i}" data-player-slot${s.relay.length ? ' disabled' : ''}>${playerOptions(o, i)}</select>${s.relay.length ? `<span class="small muted">接力中（${esc(Orders.slotMembers(s).map(Orders.pname).join('→'))}），要改人請到訂單詳情移除接手。</span>` : ''}</label>`).join('')}
      <label class="f">訂單狀態<select id="eo-status">${options(STATUSES.map(x => [x, statusName(x)]), o.status)}</select></label>
      ${boss ? `<label class="f">實收金額<input type="number" min="0" step="1" id="eo-received" value="${o.received}"${o.wallet ? ' disabled' : ''}></label>
      <label class="f">加給合計（不抽成）<input type="number" min="0" step="1" id="eo-tip" value="${o.tip}"></label>` : ''}
      ${boss || OrderUI.canRefund(o) ? '' : `<div class="full" id="eo-refund-hint">${UI.staffRoles().includes('boss') ? '<button type="button" class="linkbtn" data-q="asboss">退款請切換到老闆身分，或請老闆處理（點這裡切換）</button>' : '<p class="small muted" style="margin:0">退款請切換到老闆身分，或請老闆處理</p>'}</div>`}
      <label class="f">付款狀態<select id="eo-pay"${lock}>${options(payChoices(o), o.payStatus)}</select></label>
      <label class="f">付款方式<select id="eo-method"${o.wallet ? ' disabled' : lock}>${options(o.wallet ? [['', '儲值餘額']] : Store.settings().payments.map(m => [m.id, m.name]), o.payMethod)}</select></label>
      <label class="f full">備註<input id="eo-note" value="${esc(o.note)}" maxlength="200"${lock}></label></div><p class="err" id="eo-err" role="alert"></p>
      <div class="row">${boss && o.payStatus !== '已收款' && o.status !== '已取消' ? '<button class="btn sm cream" data-q="paid">標記已收款</button>' : ''}
      ${o.status !== '已結單' && o.status !== '已取消' ? '<button class="btn sm" data-q="close">直接結單</button>' : ''}
      ${o.status !== '已取消' ? '<button class="btn sm danger" data-q="cancel">取消訂單</button>' : ''}
      ${boss && OrderUI.deletable(o) ? '<button class="btn sm danger" data-q="delete">刪除訂單</button>' : ''}</div>`,
    foot: '<button class="btn soft" data-close>關閉</button><button class="btn" id="eo-save">儲存</button>',
    onMount: m => {
      const players = () => $$('[data-player-slot]', m).map(x => x.value);
      const save = async (extra, msg) => {
        const list = players(), chosen = list.filter(Boolean);
        if (new Set(chosen).size !== chosen.length) { $('#eo-err', m).textContent = '兩個位置不能是同一人'; return; }
        const status = extra.status || $('#eo-status', m).value;
        const patch = {};
        if (boss) {
          const received = toMoney($('#eo-received', m).value), pay = extra.payStatus || $('#eo-pay', m).value, method = $('#eo-method', m).value, note = $('#eo-note', m).value.trim(), tip = toMoney($('#eo-tip', m).value);
          if (received !== o.received) patch.received = received;
          if (pay !== o.payStatus) patch.pay_status = pay;
          if (method && method !== o.payMethod) patch.pay_method_id = method;
          if (note !== o.note) patch.note = note;
          if (tip !== o.tip) patch.extra_total = tip;
        }
        const changed = o.slots.map((slot, i) => ({ i, from: slot.playerId, to: list[i] })).filter(x => x.from !== x.to);
        const ok = await act(async () => {
          /* 先把要換掉的位置清空，兩位互換才不會卡「同一人」 */
          if (changed.some(x => x.to && changed.some(y => y.from === x.to))) for (const x of changed) if (x.from) await rpc('assign_slot', { p_order: o.id, p_slot: x.i, p_player: null });
          for (const x of changed) await rpc('assign_slot', { p_order: o.id, p_slot: x.i, p_player: x.to || null });
          if (Object.keys(patch).length) await rpc('update_order_finance', { p_order: o.id, p_patch: patch });
          if (status !== o.status) await rpc('set_order_status', { p_order: o.id, p_status: status });
        }, msg, $('#eo-err', m));
        if (ok) after();
      };
      $('#eo-save', m).addEventListener('click', () => save({}, '訂單已更新'));
      $$('[data-q]', m).forEach(btn => btn.addEventListener('click', async () => {
        const k = btn.dataset.q;
        if (k === 'delete') OrderUI.remove(o.id);
        if (k === 'refund') OrderUI.refund(o.id);
        if (k === 'asboss') { UI.switchRole('boss'); Admin.edit(o.id); }
        if (k === 'paid') save({ payStatus: '已收款' }, '已標記收款');
        if (k === 'close') {
          if (players().some(p => !p)) { UI.toast('請先指派打手再結單', 'bad'); return; }
          save({ status: '已結單' }, '已結單');
        }
        if (k === 'cancel' && await UI.ask({ title: '取消訂單', text: `確定取消 ${o.no}？${o.wallet ? '款項會自動退回顧客的儲值餘額。' : OrderUI.canRefund(o) ? '要退款請改用「退款並取消」；直接取消不會把款項標記為已退款。' : '已收款的訂單退款請老闆處理。'}`, ok: '取消訂單', danger: true })) save({ status: '已取消' }, '訂單已取消');
      }));
    }
  });
};
UI.actions['edit-order'] = b => Admin.edit(b.dataset.id);
const refundBtn = o => (OrderUI.canRefund(o) ? `<button class="btn sm danger" data-act="op" data-op="refund" data-id="${esc(o.id)}">退款並取消</button>` : '');
const toMoney = v => Math.max(0, Math.round(Number(v) || 0));

UI.actions['new-order'] = () => {
  if (!allow('orders')) return;
  const plans = activePlans();
  if (!plans.length) return UI.toast('請先上架至少一個方案', 'bad');
  const subs = [];
  plans.forEach(p => p.subs.forEach((s, i) => subs.push([`${p.id}|${i}`, `${p.name}・${s.name} ${Orders.duoDefault() && p.billing !== 'hourly' ? '雙護 ' : ''}${money(priceNow(p, s))}${flashOn(p, s) ? '（特價中）' : ''}`])));
  const methods = Store.settings().payments.filter(m => m.on);
  const people = `<option value="" selected>未指派</option>${activePlayers().map(p => `<option value="${esc(p.id)}"${Overdue.optionAttr(p.id)}>${esc(p.name + Overdue.optionText(p.id))}</option>`).join('')}`;
  const today = ymd(nowTpe());
  const duoDef = Orders.duoDefault();
  const teamOptions = duoDef ? options([['2', '雙護（2 位，預設）'], ['1', '單護（1 位）']], '2') : options([['1', '1 位'], ['2', '2 位（雙護）']], '1');
  UI.modal({
    title: '手動新增訂單', wide: true,
    body: `<div class="form-grid">
      <label class="f">顧客<select id="no-cust">${options([['', '＋ 新顧客（LINE 來客）'], ...Store.list('customers').map(c => [c.id, `${c.nick || '（未命名）'}（${fmtPhone(c.phone)}）`])], '')}</select></label>
      <label class="f">新顧客暱稱<input id="no-nick" maxlength="30"></label>
      <label class="f">新顧客手機<input id="no-phone" type="tel" maxlength="16" placeholder="09xx-xxx-xxx"></label>
      <label class="f">方案<select id="no-sub">${options(subs, subs[0][0])}</select></label>
      <label class="f">數量<input type="number" id="no-qty" min="1" max="${esc(rule('qty_max_staff'))}" value="1"></label>
      <label class="f">人數<select id="no-team">${teamOptions}</select></label>
      <label class="f">打手（位置 1）<select id="no-player-0">${people}</select></label>
      <label class="f" id="no-p1">打手（位置 2）<select id="no-player-1">${people}</select></label>
      ${[0, 1].map(k => `<label class="check" id="no-dg-wrap-${k}"><input type="checkbox" id="no-dg-${k}"><span>位置 ${k + 1}：顧客指定（收指定費）<span class="small muted" id="no-fee-${k}"></span></span></label>`).join('')}
      <p class="small muted full" id="no-hourly" hidden>${HOURLY_NOTE}</p>
      <label class="f">應收金額<input type="number" id="no-due" min="0"></label>
      <label class="f">預約日期<input type="date" id="no-date" value="${today}"></label>
      <label class="f">開始時間<select id="no-start">${options(Orders.hoursList().map(h => hourLabel(h)), hourLabel(Orders.hoursList()[16] || Orders.hoursList()[0]))}</select></label>
      <label class="f">付款方式<select id="no-method">${options(methods.map(m => [m.id, m.name]), methods[0] && methods[0].id)}</select></label>
      <label class="f full">備註<input id="no-note" value="LINE 客服接單" maxlength="200"></label></div><p class="small" id="no-flash"></p><p class="err" id="no-limit"></p><label class="check" id="no-override-wrap" hidden><input type="checkbox" id="no-override">不受限購限制（老闆）</label><p class="err" id="no-err" role="alert"></p>`,
    foot: '<button class="btn soft" data-close>取消</button><button class="btn" id="no-ok">建立訂單</button>',
    onMount: m => {
      let auto = null, seq = 0;
      const form = () => {
        const [pid, i] = $('#no-sub', m).value.split('|');
        const plan = Store.get('plans', pid), sub = plan.subs[+i];
        const sizes = Orders.sizes(plan, sub), picked = +$('#no-team', m).value;
        const team = sizes.includes(picked) ? picked : sizes[0];
        const ids = [0, 1].slice(0, team).map(k => $(`#no-player-${k}`, m).value);
        return { plan, sub, team, qty: Math.max(1, Math.round(+$('#no-qty', m).value || 1)), ids, designate: ids.map((id, k) => !!id && $(`#no-dg-${k}`, m).checked) };
      };
      const price = async () => {
        const f = form(), hourly = f.plan.billing === 'hourly', mine = ++seq, cid = $('#no-cust', m).value;
        $('#no-team', m).disabled = Orders.sizes(f.plan, f.sub).length < 2;
        $('#no-team', m).value = String(f.team);
        $('#no-p1', m).hidden = f.team === 1;
        [0, 1].forEach(k => { $(`#no-dg-wrap-${k}`, m).hidden = hourly || f.sub.freeDesignate || k >= f.team; $(`#no-dg-${k}`, m).disabled = !f.ids[k]; });
        $('#no-hourly', m).hidden = !hourly;
        try {
          /* 一口價：只有「顧客指定」的位置才帶打手進去算指定費 */
          const quote = await quoteRpc({ plan_id: f.plan.id, sub_plan_id: f.sub.id, qty: f.qty, team_size: f.team, player_ids: f.ids.map((id, k) => (id && (hourly || f.designate[k]) ? id : null)), addon_ids: [], customer_id: cid || null, customer_phone: cid ? '' : $('#no-phone', m).value });
          if (mine !== seq) return;
          [0, 1].forEach(k => { $(`#no-fee-${k}`, m).textContent = quote.fees[k] ? `　+${money(quote.fees[k])}` : ''; });
          $('#no-due', m).value = auto = quote.due;
          const over = !!(quote.limit && !quote.limit.available);
          $('#no-override-wrap', m).hidden = !(over && role() === 'boss');
          if (!over) $('#no-override', m).checked = false;
          $('#no-flash', m).innerHTML = quote.flash_used_up ? '這位顧客已用過本次特價，這次以原價計算。' : quote.flash ? `${flashTag(quote.flash.label)} 目前用特價（原價合計 ${money(quote.flash.list_total)}）。自己改應收金額的話，這張單就不算用特價、不占名額。` : '';
          $('#no-limit', m).textContent = over ? quote.limit.reason : '';
        } catch (e) { if (mine === seq) $('#no-err', m).textContent = errText(e); }
      };
      if (duoDef) $('#no-sub', m).addEventListener('change', () => { $('#no-team', m).value = '2'; });   // 換項目回到預設雙護
      ['#no-cust', '#no-sub', '#no-team', '#no-player-0', '#no-player-1', '#no-dg-0', '#no-dg-1'].forEach(x => $(x, m).addEventListener('change', price));
      $('#no-qty', m).addEventListener('change', price);
      $('#no-phone', m).addEventListener('change', price);
      price();
      $('#no-ok', m).addEventListener('click', async () => {
        const err = t => { $('#no-err', m).textContent = t; };
        const cid = $('#no-cust', m).value;
        const nick = $('#no-nick', m).value.trim(), phone = $('#no-phone', m).value;
        const date = $('#no-date', m).value, start = $('#no-start', m).value;
        const f = form(), chosen = f.ids.filter(Boolean);
        if (!cid && !nick) return err('請選擇顧客或輸入新顧客暱稱');
        if (!cid && phone && !validPhone(phone)) return err('手機號碼格式不對');
        if (!date) return err('請選擇預約日期');
        if (new Set(chosen).size !== chosen.length) return err('兩個位置不能是同一人');
        const due = toMoney($('#no-due', m).value);
        const input = { plan_id: f.plan.id, sub_plan_id: f.sub.id, qty: f.qty, team_size: f.team, player_ids: f.ids.map(x => x || null), designate: f.designate, addon_ids: [], date, start,
          pay_method_id: $('#no-method', m).value, note: $('#no-note', m).value.trim(),
          ...(cid ? { customer_id: cid } : { customer_nick: nick, customer_phone: phone }), ...(auto != null ? { expected_total: auto } : {}), ...(auto != null && due !== auto ? { due_override: due } : {}),
          ...(!$('#no-override-wrap', m).hidden && $('#no-override', m).checked ? { override_limit: true } : {}) };
        let made;
        if (await act(async () => { made = await rpc('create_order', { p_club: clubId(), p_input: input }); }, '', $('#no-err', m))) { after(); UI.toast(`已建立 ${made.order_no}`); }
        else if ($('#no-err', m).textContent.includes('價格已更新')) price();   // 換上新價格讓員工再確認
      });
    }
  });
};

/* ---------- 帳務表 ---------- */
const LEDGER = [
  { k: 'date', t: '日期', v: o => o.createdAt.slice(0, 10) },
  { k: 'no', t: '訂單編號', v: o => o.no },
  { k: 'customer', t: '顧客', v: o => custName(o.customerId) },
  { k: 'plan', t: '方案', v: o => o.planName },
  { k: 'team', t: '人數', n: 1, v: o => o.teamSize },
  { k: 'player', t: '打手', v: o => teamNames(o) },
  { k: 'due', t: '應收', n: 1, m: 1, v: o => o.due },
  { k: 'received', t: '實收', n: 1, m: 1, v: o => o.received, edit: 'number' },
  { k: 'method', t: '付款方式', v: o => payText(o) },
  { k: 'payStatus', t: '付款狀態', v: o => o.payStatus, edit: 'select' },
  { k: 'rate', t: '抽成 %', n: 1, v: o => [...new Set(o.slots.map(s => s.commissionPct))].join('／') },
  { k: 'cut', t: '俱樂部抽成', n: 1, m: 1, v: o => o.cut },
  { k: 'share', t: '打手分潤', n: 1, m: 1, v: o => o.share },
  { k: 'tip', t: '加給', n: 1, m: 1, v: o => o.tip, edit: 'number' },
  { k: 'note', t: '備註', v: o => o.note, edit: 'text' }
];
const TOTAL_KEYS = ['due', 'received', 'cut', 'share', 'tip'];
function ledgerRows() {
  const col = LEDGER.find(c => c.k === Admin.sortKey);
  return monthOrders(Admin.month).filter(o => Admin.payFilter === '全部' || o.payStatus === Admin.payFilter).sort((a, b) => {
    const x = col.v(a), y = col.v(b);
    const r = typeof x === 'number' ? x - y : String(x).localeCompare(String(y), 'zh-Hant', { numeric: true });
    return (r || a.createdAt.localeCompare(b.createdAt)) * Admin.sortDir;
  });
}
const noPlayer = o => o.slots.every(s => !s.playerId);
/* 儲值付款的單只能標記退款（金額退回餘額） */
const payChoices = o => (o.wallet ? [...new Set([o.payStatus, '已退款'])] : PAY_STATES);
const ledgerText = (c, o) => (c.k === 'share' && noPlayer(o) ? '待指派' : c.m ? money(c.v(o)) : String(c.v(o)));
function ledgerCell(c, o) {
  const cls = `${c.n ? 'n' : ''}${c.edit ? ' edit' : ''}${c.k === 'date' ? ' stick' : ''}`;
  const label = `${o.no} ${c.t}`;
  let inner = esc(ledgerText(c, o));
  if (o.wallet && c.k === 'received') return `<td class="${cls.replace(' edit', '').trim()}" data-col="${c.k}" data-v="${esc(c.v(o))}" title="儲值付款的訂單不能改實收">${inner}</td>`;
  if (c.edit === 'number') inner = `<input type="number" min="0" step="1" value="${c.v(o)}" data-change="cell" aria-label="${esc(label)}">`;
  if (c.edit === 'text') inner = `<input type="text" maxlength="200" value="${esc(c.v(o))}" data-change="cell" aria-label="${esc(label)}">`;
  if (c.edit === 'select') inner = `<select data-change="cell" aria-label="${esc(label)}">${options(payChoices(o), o.payStatus)}</select>`;
  return `<td class="${cls.trim()}" data-col="${c.k}" data-v="${esc(c.v(o))}">${inner}</td>`;
}
PANELS.ledger = el => {
  const rows = ledgerRows();
  el.innerHTML = `<div class="row between" style="margin-bottom:12px"><h2 style="margin:0">帳務表</h2><div class="row"><button class="btn sm soft" data-act="csv-copy" data-kind="ledger">複製 CSV</button><button class="btn sm" data-act="csv" data-kind="ledger">匯出 CSV（Excel 可開）</button></div></div>
  ${Wallet.moneyCard(Admin.month)}
  <div class="filters" data-nodirty>${monthPicker()}<label class="f">付款狀態<select data-change="payfilter" id="payfilter">${options(['全部', ...PAY_STATES], Admin.payFilter)}</select></label></div>
  <p class="small muted">點表頭排序；實收、付款狀態、加給、備註可直接改，改完由伺服器重算並存檔。共 ${rows.length} 筆。</p>
  <div class="sheet-wrap" id="sheet"><table class="sheet"><thead><tr><th class="rn">#</th>${LEDGER.map(c => `<th class="${c.n ? 'n' : ''}${c.k === 'date' ? ' stick' : ''}" aria-sort="${Admin.sortKey === c.k ? (Admin.sortDir > 0 ? 'ascending' : 'descending') : 'none'}"><button data-act="sort" data-k="${c.k}">${c.t}<span aria-hidden="true">${Admin.sortKey === c.k ? (Admin.sortDir > 0 ? '▲' : '▼') : '↕'}</span></button></th>`).join('')}</tr></thead>
  <tbody>${rows.map((o, i) => `<tr data-order="${esc(o.id)}"><td class="rn">${i + 1}</td>${LEDGER.map(c => ledgerCell(c, o)).join('')}</tr>`).join('') || `<tr><td colspan="${LEDGER.length + 1}" class="empty">這個月沒有資料</td></tr>`}</tbody>
  <tfoot><tr><td class="rn">Σ</td>${LEDGER.map(c => c.k === 'date' ? '<td class="stick">合計</td>' : TOTAL_KEYS.includes(c.k) ? `<td class="n" data-total="${c.k}">${money(sumBy(rows, c.k))}</td>` : '<td></td>').join('')}</tr></tfoot></table></div>`;
};
UI.actions.sort = b => {
  const k = b.dataset.k;
  Admin.sortDir = Admin.sortKey === k ? -Admin.sortDir : 1;
  Admin.sortKey = k;
  const sh = $('#sheet'), x = sh.scrollLeft, y = sh.scrollTop;
  UI.refresh();
  $('#sheet').scrollLeft = x;
  $('#sheet').scrollTop = y;
};
UI.changes.payfilter = b => { Admin.payFilter = b.value; UI.refresh(); };
UI.changes.cell = input => {
  if (!can('ledger')) return;
  const tr = input.closest('tr'), key = input.closest('td').dataset.col;
  const val = key === 'received' || key === 'tip' ? toMoney(input.value) : input.value;
  const field = { tip: 'extra_total', payStatus: 'pay_status' }[key] || key;
  act(() => rpc('update_order_finance', { p_order: tr.dataset.order, p_patch: { [field]: val } }), '已儲存');
};

/* ---------- 待確認收款 ---------- */
/* 要對帳的項目。關閉「客人匯款回報」時顧客無法回報，所以沒取消的未付款訂單全部列入 */
const pendingItems = () => {
  const os = Store.list('orders').filter(o => o.payStatus === '已回報' || (!reportOn() && owes(o))).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const tips = [];
  Store.list('orders').forEach(o => o.tips.forEach(t => { if (t.status === '待確認') tips.push({ o, t }); }));
  const ups = Store.list('topups');
  return { os, tips, ups, total: os.length + tips.length + ups.length };
};
PANELS.pending = el => {
  const { os, tips, ups, total } = pendingItems();
  el.innerHTML = `<h2>待確認收款（${total}）</h2><p class="small muted">${reportOn() ? '顧客回報後會出現在這裡，對完帳按確認。' : '本店已關閉「客人匯款回報」：未付款的訂單都列在這裡，收到官方 LINE 的匯款明細、對完帳按確認。儲值請到「顧客」頁用代客儲值入帳。'}</p>
  <div class="grid">${os.map(o => `<article class="card stripe" style="--stripe:#e2a93f" data-order="${esc(o.id)}"><div class="row between"><b>${esc(o.no)}</b>${o.status === '已取消' ? badge(o.status, ORDER_BADGE) : badge(o.payStatus, PAY_BADGE)}</div>
  <div class="kv"><span>顧客</span><b>${esc(custName(o.customerId))}</b></div><div class="kv"><span>方案</span><b>${esc(o.planName)}</b></div><div class="kv"><span>付款方式</span><b>${esc(methodName(o.payMethod))}</b></div>
  ${o.payStatus === '已回報' ? `<div class="kv"><span>回報內容</span><b>${esc(o.payReport)}</b></div>` : ''}${shots(o.payImages, '付款截圖')}<div class="kv"><span>應收</span><b class="price">${money(o.due)}</b></div>
  <button class="btn block" style="margin-top:12px" data-act="confirm-pay" data-id="${esc(o.id)}">確認已收款</button>${OrderUI.canRefund(o) ? `<div class="row" style="margin-top:8px">${refundBtn(o)}</div>` : ''}</article>`).join('')}
  ${tips.map(({ o, t }) => `<article class="card stripe" style="--stripe:#d98a74" data-tip="${esc(o.id)}"><div class="row between"><b>${esc(o.no)}</b><span class="tag cream">顧客小費</span></div>
  <div class="kv"><span>顧客</span><b>${esc(custName(o.customerId))}</b></div><div class="kv"><span>給</span><b>${(t.playerIds || o.slots.map(s => s.playerId)).map((pid, i) => (t.parts[i] ? `${esc(Orders.pname(pid))} ${money(t.parts[i])}` : '')).filter(Boolean).join('、')}</b></div>
  <div class="kv"><span>付款方式</span><b>${esc(methodName(t.method))}</b></div>${t.report ? `<div class="kv"><span>回報內容</span><b>${esc(t.report)}</b></div>` : ''}<div class="kv"><span>小費</span><b class="price">${money(t.amount)}</b></div>
  <button class="btn block" style="margin-top:12px" data-act="confirm-tip" data-id="${esc(o.id)}" data-tip="${esc(t.id)}">確認小費入帳</button></article>`).join('')}
  ${ups.map(Wallet.pendingCard).join('')}
  ${total ? '' : '<div class="card empty">沒有待確認的款項，可以去喝珍奶了。</div>'}</div>`;
};
UI.actions['confirm-pay'] = b => {
  if (!can('pending')) return;
  let got = 0;
  act(async () => { got = await rpc('confirm_payment', { p_order: b.dataset.id }); }).then(ok => { if (ok) UI.toast(`已收款 ${money(got)}`); });
};
UI.actions['confirm-tip'] = b => { if (can('pending')) act(() => rpc('confirm_tip', { p_tip: b.dataset.tip }), '小費已入帳'); };

/* ---------- 支出 ---------- */
const monthExpenses = () => Store.list('expenses').filter(e => e.date.startsWith(Admin.month)).sort((a, b) => b.date.localeCompare(a.date));
PANELS.expenses = el => {
  const es = monthExpenses();
  el.innerHTML = `<h2>支出</h2><div class="filters">${monthPicker()}</div>
  <div class="card" style="margin-bottom:16px"><h3>新增支出</h3><div class="form-grid">
  <label class="f">日期<input type="date" id="ex-date" value="${ymd(nowTpe())}"></label><label class="f">項目<input id="ex-item" maxlength="40"></label>
  <label class="f">金額<input type="number" id="ex-amount" min="1"></label><label class="f">類別<select id="ex-cat">${options(['行銷', '系統', '福利', '其他'], '其他')}</select></label>
  <label class="f full">備註<input id="ex-note" maxlength="100"></label></div><button class="btn" style="margin-top:12px" data-act="add-exp">新增</button></div>
  <p>本月支出合計：<b class="price" id="ex-total">${money(sumBy(es, 'amount'))}</b></p>
  ${table(['日期', '項目', '類別', '#金額', '備註', ''], es.map(e => `<tr><td>${esc(e.date)}</td><td>${esc(e.item)}</td><td><span class="tag">${esc(e.cat)}</span></td><td class="n">${money(e.amount)}</td><td>${esc(e.note)}</td><td><button class="btn sm danger" data-act="del-exp" data-id="${esc(e.id)}">刪除</button></td></tr>`), '這個月還沒有支出')}`;
};
UI.actions['add-exp'] = () => {
  if (!can('expenses')) return;
  const date = $('#ex-date').value, item = $('#ex-item').value.trim(), amount = toMoney($('#ex-amount').value);
  if (!date || !item || !amount) return UI.toast('請填日期、項目與金額', 'bad');
  const row = { club_id: clubId(), spent_on: date, item, amount, category: $('#ex-cat').value, note: $('#ex-note').value.trim() };
  UI.dirty = false;
  act(async () => { await q(sb.from('expenses').insert(row)); Admin.month = date.slice(0, 7); }, '已新增支出');
};
UI.actions['del-exp'] = async b => {
  if (!can('expenses')) return;
  const e = Store.get('expenses', b.dataset.id);
  if (!await UI.ask({ title: '刪除支出', text: `刪除「${e.item}」${money(e.amount)}？`, ok: '刪除', danger: true })) return;
  act(() => q(sb.from('expenses').delete().eq('id', e.id)), '已刪除');
};

/* ---------- 薪資 ---------- */
const PAYROLL_HEADS = ['#結單數', '#實收合計', '#已扣抽成', '#加給', '#分潤', '#固定薪資', '#加扣', '#合計', '#已發放'];
const payrollCells = r => `<td class="n">${r.order_count}</td><td class="n">${money(r.received)}</td><td class="n">${money(r.cut)}</td><td class="n">${money(r.tip)}</td><td class="n" data-col="share">${money(r.share)}</td><td class="n" data-col="fixed">${money(r.fixed_pay)}</td><td class="n" data-col="adjust">${signedMoney(r.adjust)}</td><td class="n" data-col="total"><b>${money(r.total)}</b></td><td class="n">${money(r.paid)}</td>`;
const signedMoney = n => (n > 0 ? `+${money(n)}` : money(n));
const staffAccounts = () => Store.list('accounts').filter(a => a.roles.some(r => r !== 'customer'));
/* 名單外的員工：沒有固定薪資、不是打手、這個月也還沒有加扣紀錄 */
const offPayroll = rows => staffAccounts().filter(a => !rows.some(r => r.user_id === a.user_id || (a.player_id && r.player_id === a.player_id)));
const payState = r => (r.paid && r.remain < 0 ? `<span class="badge warn">多發 ${money(-r.remain)}</span>` : r.total <= 0 && !r.paid ? '<span class="muted">—</span>' : r.remain <= 0 ? '<span class="badge ok">已發放</span>'
  : role() === 'cs' && (r.user_id === Store.me.userId || Store.list('accounts').some(a => a.user_id === r.user_id && a.roles.includes('accountant'))) ? '<span class="muted small">請老闆發放</span>'
  : `<button class="btn sm cream" data-act="payout" data-player="${esc(r.player_id || '')}" data-user="${esc(r.user_id || '')}">標記已發放</button>`);
/* 員工看自己的加薪／扣薪（作廢的不列） */
function myAdjustments(month) {
  const list = Store.query(`myadj:${month || 'all'}`, () => rpc('my_pay_adjustments', { p_club: clubId(), p_month: month }));
  return `<div class="card" id="my-adjust" style="margin-top:18px"><h3>${month ? '本月' : '最近'}加薪／扣薪</h3>${!list ? loading : table(['日期', '薪資月份', '#金額', '原因'],
    list.map(x => `<tr><td>${esc(fmtStamp(tpeStamp(x.created_at)))}</td><td>${esc(monthLabel(x.month))}</td><td class="n">${signedMoney(x.amount)}</td><td>${esc(x.reason)}</td></tr>`), '沒有加薪或扣薪紀錄')}</div>`;
}
/* person：{ player_id, user_id, name } */
function adjustModal(person) {
  const month = Admin.month, self = role() !== 'boss' && person.user_id === Store.me.userId;
  const mine = x => (person.player_id ? x.player_id === person.player_id : x.user_id === person.user_id);
  UI.modal({
    title: `加薪／扣薪：${person.name}・${monthLabel(month)}`,
    body: `<div class="stack">${self ? '<p class="small muted" style="margin:0">不能替自己加薪或扣薪，請找老闆。</p>' : `<form class="stack" id="aj-form" novalidate>
      <div class="row" role="radiogroup" aria-label="類型"><label class="opt"><input type="radio" name="aj-kind" value="1" checked> 加薪</label><label class="opt"><input type="radio" name="aj-kind" value="-1"> 扣薪</label></div>
      <label class="f">金額<input type="number" id="aj-amount" min="1" max="1000000" step="1" inputmode="numeric"></label>
      <label class="f">原因（必填，最多 100 個字）<input type="text" id="aj-reason" maxlength="100" autocomplete="off"></label>
      <p class="err" id="aj-err" role="alert"></p><button class="btn block" id="aj-ok">送出</button></form>`}
      <h4 style="margin:0">本月紀錄</h4><div class="stack" id="aj-list">${loading}</div></div>`,
    onMount: m => {
      const draw = async () => {
        let rows;
        try { rows = (await rpc('pay_adjustments_list', { p_club: clubId(), p_month: month })).filter(mine); } catch (e) { $('#aj-list', m).innerHTML = `<p class="err">${esc(errText(e))}</p>`; return; }
        const at = v => esc(fmtStamp(tpeStamp(v)));
        $('#aj-list', m).innerHTML = rows.map(x => {
          const text = `<b>${signedMoney(x.amount)}</b>　${esc(x.reason)}`;
          return `<div class="row between" data-adj="${esc(x.id)}"><div><div>${x.voided_at ? `<s>${text}</s>` : text}</div><div class="small muted">${esc(x.created_by_name)}・${at(x.created_at)}${x.voided_at ? `｜已作廢：${esc(x.voided_by_name)}・${at(x.voided_at)}` : ''}</div></div>${x.voided_at || self ? '' : '<button type="button" class="btn sm danger" data-void>作廢</button>'}</div>`;
        }).join('') || '<p class="small muted" style="margin:0">這個月還沒有紀錄。</p>';
        $$('[data-void]', m).forEach(b => b.addEventListener('click', async () => {
          const x = rows.find(r => r.id === b.closest('[data-adj]').dataset.adj);
          if (!await UI.ask({ title: '作廢這筆紀錄', text: `作廢「${signedMoney(x.amount)} ${x.reason}」？作廢後不計入薪資，紀錄仍會保留。`, ok: '作廢', danger: true })) return;
          if (await act(() => rpc('void_pay_adjustment', { p_id: x.id }), '已作廢')) await draw();
        }));
      };
      const form = $('#aj-form', m);
      if (form) form.addEventListener('submit', async e => {
        e.preventDefault();
        const err = $('#aj-err', m), amount = Number($('#aj-amount', m).value), reason = $('#aj-reason', m).value.trim();
        err.textContent = '';
        if (!Number.isInteger(amount) || amount < 1 || amount > 1000000) { err.textContent = '金額請填 1 到 1,000,000 的整數'; return; }
        if (!reason) { err.textContent = '請填寫原因'; return; }
        const args = { p_club: clubId(), p_player: person.player_id || null, p_user: person.player_id ? null : person.user_id, p_month: month,
          p_amount: amount * Number($('input[name="aj-kind"]:checked', m).value), p_reason: reason };
        if (await act(() => rpc('add_pay_adjustment', args), '已儲存', err)) { $('#aj-amount', m).value = ''; $('#aj-reason', m).value = ''; await draw(); }
      });
      draw();
    }
  });
}
UI.actions.adjust = b => {
  if (!can('payroll')) return;
  const r = (payrollQuery(Admin.month) || []).find(x => (b.dataset.player ? x.player_id === b.dataset.player : x.user_id === b.dataset.user));
  if (r) adjustModal(r);
};
UI.actions['adjust-other'] = () => {
  if (!can('payroll')) return;
  const list = offPayroll(payrollQuery(Admin.month) || []);
  if (!list.length) return;
  UI.modal({
    title: '選擇員工',
    body: `<label class="f">員工<select id="aj-who">${list.map(a => `<option value="${esc(a.user_id)}">${esc(a.nick || fmtPhone(a.phone) || '（未命名）')}</option>`).join('')}</select></label>`,
    foot: '<button class="btn soft" data-close>取消</button><button class="btn" id="aj-next">下一步</button>',
    onMount: (m, close) => $('#aj-next', m).addEventListener('click', () => {
      const a = list.find(x => x.user_id === $('#aj-who', m).value);
      close();
      adjustModal({ user_id: a.user_id, player_id: a.player_id, name: a.nick || fmtPhone(a.phone) || '（未命名）' });
    })
  });
};
PANELS.payroll = el => {
  const rows = payrollQuery(Admin.month), tierOn = Store.settings().tierOn, tiers = tierOn ? tierQuery(Admin.month) : null;
  el.innerHTML = `<div class="row between"><h2 style="margin:0">薪資</h2><div class="row">${tierOn && role() === 'boss' ? '<button class="btn sm soft" data-act="retier">重新套用本月級距</button>' : ''}<button class="btn sm" data-act="csv" data-kind="payroll">匯出 CSV</button></div></div>
  <div class="filters" style="margin-top:12px" data-nodirty>${monthPicker()}</div><p class="small muted">分潤依「結單月份」計算（實收 − 抽成 + 加給）；固定薪資依下面的設定；合計 = 分潤 + 固定薪資 + 加扣（加薪為正、扣薪為負）。</p>
  ${!rows ? loading : `<div id="payroll-table">${table(['姓名', ...PAYROLL_HEADS, '狀態'], rows.map(r => `<tr data-player="${esc(r.player_id || '')}" data-user="${esc(r.user_id || '')}"><td><b>${esc(r.name)}</b>${tierLine(tiers, r.player_id, Admin.month)}</td>${payrollCells(r)}<td><div class="row">${payState(r)}<button class="btn sm soft" data-act="adjust" data-player="${esc(r.player_id || '')}" data-user="${esc(r.user_id || '')}">加薪／扣薪</button></div></td></tr>`))}</div>
  ${offPayroll(rows).length ? '<p style="margin-top:12px"><button class="btn sm soft" data-act="adjust-other">替名單外的員工加薪／扣薪</button></p>' : ''}
  <p style="margin-top:12px">本月應發合計 <b class="price">${money(sumBy(rows, 'total'))}</b>　尚未發放 <b class="price">${money(sumOf(rows, r => Math.max(0, r.remain)))}</b></p>`}
  ${Accounts.paySettings()}`;
};
PANELS.mypay = el => {
  const rows = payrollQuery(Admin.month), mine = (rows || []).filter(r => r.user_id === Store.me.userId);
  const tiers = Store.me.playerId ? tierQuery(Admin.month) : null;
  const set = Store.list('memberPay').find(x => x.user_id === Store.me.userId);
  el.innerHTML = `<h2>我的薪資</h2><div class="filters" data-nodirty>${monthPicker()}</div>
  <p class="small muted">${set && set.amount != null ? `目前設定：${Accounts.PAY_TYPES[set.pay_type]} ${money(set.amount)}` : '俱樂部還沒有設定你的固定薪資。'}</p>
  ${!rows ? loading : table(['姓名', ...PAYROLL_HEADS], mine.map(r => `<tr data-user="${esc(r.user_id)}"><td><b>${esc(r.name)}</b>${tierLine(tiers, r.player_id, Admin.month)}</td>${payrollCells(r)}</tr>`), '這個月沒有薪資資料')}
  ${myAdjustments(Admin.month)}`;
};
UI.actions.retier = async () => {
  if (!can('payroll') || role() !== 'boss') return;
  const month = Admin.month;
  if (!await UI.ask({ title: '重新套用本月級距', text: `照目前的級距重算 ${monthLabel(month)} 已結單訂單的抽成？已發薪的打手不會變。`, ok: '重新套用' })) return;
  act(() => rpc('retier', { p_club: clubId(), p_month: month }), '已重新套用級距');
};
UI.actions.payout = async b => {
  if (!can('payroll')) return;
  const rows = payrollQuery(Admin.month) || [];
  const r = rows.find(x => (b.dataset.player ? x.player_id === b.dataset.player : x.user_id === b.dataset.user));
  if (!r || !await UI.ask({ title: '標記已發放', text: `${r.name} ${monthLabel(Admin.month)} 本次發放 ${money(r.remain)}？`, ok: '已發放' })) return;
  act(() => rpc('mark_paid', { p_club: clubId(), p_month: Admin.month, p_player: r.player_id, p_user: r.player_id ? null : r.user_id }), '已標記發放');
};

/* ---------- 匯出 ---------- */
PANELS.export = el => {
  el.innerHTML = `<h2>匯出</h2><div class="filters" data-nodirty>${monthPicker()}${`<label class="f">帳務表付款狀態<select data-change="payfilter">${options(['全部', ...PAY_STATES], Admin.payFilter)}</select></label>`}</div>
  <div class="grid">${[['ledger', '帳務表', '一列一筆訂單，含合計列。', 'sheet'], ['expenses', '支出', '本月支出明細。', 'wallet'], ['payroll', '薪資', '本月每位員工的應發金額。', 'coin'], ['cash', '現金收入', '本月訂單收款、儲值收款與現金退款，含合計列。', 'coin'], ...(role() === 'boss' ? [['wallet', '儲值紀錄', '全部儲值變動（不分月份）。', 'wallet']] : [])]
    .map(([k, t, d, ic]) => `<div class="card stripe"><span style="width:34px;display:block">${icon(ic)}</span><h3>${t}</h3><p class="muted small">${d}</p><div class="row"><button class="btn" data-act="csv" data-kind="${k}">匯出 CSV（Excel 可開）</button><button class="btn soft" data-act="csv-copy" data-kind="${k}">複製文字</button></div></div>`).join('')}
  ${role() === 'boss' ? `<div class="card stripe" style="--stripe:#d98a74"><span style="width:34px;display:block">${icon('box')}</span><h3>匯出備份</h3><p class="muted small">把老闆看得到的全部資料存成一個 JSON 檔（不含密碼與圖片檔）。免費方案沒有自動備份，請定期按。</p><button class="btn" data-act="backup">匯出備份</button></div>` : ''}</div>`;
};
function csvText(rows) {
  const cell = v => {
    let s = String(v == null ? '' : v);
    /* 避免試算表把文字當公式執行 */
    if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map(r => r.map(cell).join(',')).join('\r\n');
}
async function csvData(kind) {
  let rows;
  if (kind === 'ledger') {
    const os = ledgerRows();
    rows = [LEDGER.map(c => c.t), ...os.map(o => LEDGER.map(c => (c.k === 'share' && noPlayer(o) ? '待指派' : c.v(o)))),
      LEDGER.map(c => (c.k === 'date' ? '合計' : TOTAL_KEYS.includes(c.k) ? sumOf(os, o => (c.k === 'share' && noPlayer(o) ? 0 : c.v(o))) : ''))];
  } else if (kind === 'cash') {
    const list = await rpc('cash_rows', { p_club: clubId(), p_month: Admin.month });
    rows = [['日期', '類型', '單號／方案／備註', '顧客', '金額'], ...list.map(r => [r.date, r.kind, r.ref, r.customer, r.amount]), ['合計', '', '', '', sumBy(list, 'amount')]];
  } else if (kind === 'wallet') {
    rows = await Wallet.logRows();
  } else if (kind === 'expenses') {
    const es = monthExpenses();
    rows = [['日期', '項目', '類別', '金額', '備註'], ...es.map(e => [e.date, e.item, e.cat, e.amount, e.note]), ['合計', '', '', sumBy(es, 'amount'), '']];
  } else {
    const list = await rpc('payroll', { p_club: clubId(), p_month: Admin.month });
    const keys = ['order_count', 'received', 'cut', 'tip', 'share', 'fixed_pay', 'adjust', 'total', 'paid'];
    rows = [['姓名', '結單數', '實收合計', '已扣抽成', '加給', '分潤', '固定薪資', '加扣', '合計', '已發放', '尚未發放'],
      ...list.map(r => [r.name, ...keys.map(k => r[k]), Math.max(0, r.remain)]),
      ['合計', ...keys.map(k => sumBy(list, k)), sumOf(list, r => Math.max(0, r.remain))]];
  }
  const names = { ledger: '帳務表', expenses: '支出', payroll: '薪資', cash: '現金收入', wallet: '儲值紀錄' };
  return { filename: `${names[kind]}_${Admin.month}.csv`, text: csvText(rows) };
}
function csvModal({ filename, text }) {
  UI.modal({
    title: filename, wide: true,
    body: '<p class="small muted">若沒有自動下載，請複製下面的文字貼到 Excel 或記事本。</p><textarea id="csvtext" readonly style="min-height:260px;font-family:monospace;font-size:.8rem"></textarea>',
    foot: '<button class="btn soft" data-close>關閉</button><button class="btn" id="csvcopy">複製</button>',
    onMount: m => { $('#csvtext', m).value = text; $('#csvcopy', m).addEventListener('click', () => UI.copy(text)); }
  });
}
function download(filename, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  UI.toast(`已下載 ${filename}`);
}
async function exportCSV(kind) {
  let file;
  try { file = await csvData(kind); } catch (e) { return UI.toast(errText(e), 'bad'); }
  try { download(file.filename, new Blob(['\ufeff' + file.text], { type: 'text/csv;charset=utf-8' })); } catch (e) { csvModal(file); }
}
/* 老闆看得到的每一張表，整包存成 JSON */
const BACKUP_TABLES = { club_settings: ['club_id'], club_private: ['club_id'], memberships: ['user_id'], customers: ['id'], players: ['id'], player_private: ['player_id'], payment_methods: ['id'], plans: ['id'], sub_plans: ['id'], addons: ['id'],
  orders: ['id'], order_bills: ['order_id'], order_finance: ['order_id'], order_slots: ['order_id', 'idx'], slot_finance: ['order_id', 'idx'], bounties: ['order_id'], order_events: ['id'], tips: ['id'], reviews: ['id'], payouts: ['id'], expenses: ['id'], pay_adjustments: ['id'],
  wallet_plans: ['id'], wallets: ['customer_id'], wallet_topups: ['id'], wallet_txns: ['id'], staff_applications: ['id'], member_pay: ['user_id'], pay_entries: ['user_id', 'month'], slot_members: ['order_id', 'idx', 'seq'], slot_member_contribs: ['order_id', 'idx', 'seq'], slot_member_finance: ['order_id', 'idx', 'seq'], slot_overdue: ['order_id', 'idx'], contribution_log: ['id'], self_assign_log: ['id'], account_audit: ['id'], order_deletions: ['id'] };
async function backup() {
  const out = { club: CFG.clubSlug, exported_at: new Date().toISOString(), tables: {} };
  out.tables.clubs = await q(sb.from('clubs').select('*').eq('id', clubId()));
  for (const [t, keys] of Object.entries(BACKUP_TABLES)) out.tables[t] = await fetchAll(() => keys.reduce((x, k) => x.order(k), sb.from(t).select('*').eq('club_id', clubId())));
  download(`備份_${CFG.clubSlug}_${ymd(nowTpe())}.json`, new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' }));
}
UI.actions.backup = () => { if (role() === 'boss') backup().catch(e => UI.toast(errText(e), 'bad')); };
/* 帳務表、薪資頁上的匯出鈕跟著那一頁；其他種類要有「匯出」頁 */
const csvOk = kind => can('export') || (kind === 'ledger' && can('ledger')) || (kind === 'payroll' && can('payroll'));
UI.actions.csv = b => { if (csvOk(b.dataset.kind)) exportCSV(b.dataset.kind); };
UI.actions['csv-copy'] = async b => { if (csvOk(b.dataset.kind)) { try { csvModal(await csvData(b.dataset.kind)); } catch (e) { UI.toast(errText(e), 'bad'); } } };
