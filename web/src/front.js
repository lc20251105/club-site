/* 前台：首頁、方案、打手、預約精靈、付款、評價、我的訂單 */
const PAY_BADGE = { 未付款: 'bad', 已回報: 'warn', 已收款: 'ok', 已退款: 'dim' };
const ORDER_BADGE = { 待確認: 'warn', 已排定: 'info', 進行中: 'info', 待顧客確認: 'warn', 已結單: 'ok', 有爭議: 'bad', 已取消: 'dim', 搶單中: 'bad' };
const statusBadge = o => (Orders.isBounty(o) ? badge('搶單中', ORDER_BADGE) : badge(o.status, ORDER_BADGE));
const badge = (v, map) => `<span class="badge ${map[v] || 'dim'}">${esc(map === ORDER_BADGE ? statusName(v) : v)}</span>`;
const activePlans = () => Store.list('plans').filter(p => p.on && p.subs.length).sort((a, b) => a.sort - b.sort);
const activePlayers = () => Store.list('players').filter(p => p.on);
const playerName = id => (id ? Orders.pname(id) : '客服安排');
const ruleBox = t => (t ? `<div class="rules"><b>完成條件</b><br>${esc(t)}</div>` : '');
const teamNames = (o, empty = '客服安排') => (o.slots.some(s => s.playerId) ? o.slots.map(s => (s.playerId ? Orders.slotMembers(s).map(Orders.pname).join('→') : '未定')).join('、') : empty);
/* 時數一律是預估值；必出大紅類沒有上限，寫「至少」 */
const durText = (hours, isMin) => `預估${isMin ? '至少' : '約'} ${hours} 小時`;
const longBadge = isLong => (isLong ? '<span class="badge warn long">長單</span>' : '');
const LONG_NOTE = '此單時間較長，可分次進行，實際時段由客服與你約定';
/* 員工看的時數：長單另外寫只先保留幾小時 */
const staffDur = o => `${durText(o.hours, o.hoursMin)}${o.isLong ? `（先保留 ${o.reservedHours} 小時）` : ''}`;
const rateTag = p => `<span class="pill">${money(p.hourlyRate)}／小時</span>`;
const feeTag = p => `<span class="pill">指定費 +${money(p.designateFee)}</span>`;
/* 指定費是 0 或俱樂部沒開指定功能，就整個不顯示 */
const showFee = p => feat('designate') && p.designateFee > 0;
/* 空的欄位不要留下「擅長：」這種只有標題的行 */
/* 老闆可以不公開年齡（資料庫也不給顧客）；沒填或 0 就不顯示 */
const ageText = p => (rule('show_player_age') && p.age ? `${p.age} 歲` : '');
const filled = list => (list || []).filter(v => String(v == null ? '' : v).trim());
const tagList = list => filled(list).map(t => `<span class="tag">${esc(t)}</span>`).join('');
const HOURLY_NOTE = '計時單依打手時薪計價，不另收指定費';
/* ---------- 限購（規則由資料庫執行，這裡只顯示） ---------- */
const PERIODS = [['forever', '永久'], ['day', '每天'], ['week', '每週'], ['month', '每月']];
const periodWord = p => ({ day: '每天', week: '每週', month: '每月' }[p] || '');
const limitText = s => [s.newOnly ? '限首次下單的新客' : '', s.limitCount ? `${periodWord(s.limitPeriod) || '每個帳號'}限購 ${s.limitCount} 次` : ''].filter(Boolean).join('・');
/* 登入顧客在這個子方案的狀態；「下次可購買」的日子到了就當作可以買 */
const myLimit = s => { const r = Store.list('myLimits').find(x => x.sub_plan_id === s.id); return r && !(r.next && ymd(nowTpe()) >= r.next) ? r : null; };
const soldOut = s => { const r = myLimit(s); return !!r && !r.available; };
/* 還能買幾個（沒限購就是 Infinity） */
const limitLeft = s => { const r = myLimit(s); return r && r.remaining != null ? r.remaining : Infinity; };
const qtyMax = s => Math.max(1, Math.min(rule('qty_max_customer'), limitLeft(s)));
const firstOpenSub = p => Math.max(0, p.subs.findIndex(s => !soldOut(s)));
const soldText = s => { const r = myLimit(s); return r.next ? `下次可購買：${+r.next.slice(5, 7)}/${+r.next.slice(8, 10)}` : s.newOnly && !s.limitCount ? '限新客，你已下過單' : '已達限購次數'; };
const limitLine = s => { const t = limitText(s); return t ? `<br><span class="small limit-text">${t}${soldOut(s) ? `・<b class="limit-next">${soldText(s)}</b>` : ''}</span>` : ''; };
/* 指定費明細列（訂單） */
const feeLines = (o, suffix = '') => o.slots.map(s => (s.designateFee ? `<div class="kv fee"><span>指定費（${esc(Orders.pname(Orders.slotMembers(s)[0]))}）</span><b>+${money(s.designateFee)}${suffix}</b></div>` : '')).join('');
const slotLines = o => o.slots.map((s, i) => `<div class="kv"><span>${o.teamSize === 2 ? `位置 ${i + 1}` : '打手費用'}</span><b>${money(s.amount - s.designateFee)}</b></div>`).join('');
const custName = id => { const c = Store.get('customers', id); return c ? c.nick || fmtPhone(c.phone) || '（未命名）' : '（顧客）'; };
const methodName = id => (Store.settings().payments.find(m => m.id === id) || {}).name || id || '—';
/* 老闆可以關掉「客人匯款回報」：顧客只看得到「傳明細到官方 LINE」，沒有回報按鈕與欄位 */
const reportOn = () => Store.settings().reportOn;
/* 「結單要顧客確認」：關閉時打手回報就結單 */
const confirmRequired = () => Store.settings().confirmRequired;
/* 只是決定要不要顯示按鈕；能不能回報由資料庫決定（結單後 72 小時內） */
const canReportIssue = o => !confirmRequired() && o.status === '已結單' && !!o.closedIso && Date.now() - Date.parse(o.closedIso) < rule('issue_hours') * 3600e3;
const rateInvite = o => (!confirmRequired() && o.report && toRate(o).length ? '<p class="small rate-invite" style="margin:10px 0 0"><b>打手已回報完成，歡迎留下評分</b>（選填）</p>' : '');
const sendSlip = key => `<p class="small pl send-slip" style="margin:10px 0 0">${TH(key, { line: `<b>${esc(Store.settings().lineId || '')}</b>` })}</p>`;
const owes = o => o.payStatus === '未付款' && o.status !== '已取消';
/* 付過款（含已回報、儲值、部分收款）的單顧客不能自己取消；能不能取消仍由資料庫決定 */
const paidLock = o => o.payStatus !== '未付款' || o.wallet || o.moneyReceived;
const paidNote = o => (paidLock(o) && ['待確認', '已排定'].includes(o.status)
  ? `<div class="paid-note" style="margin-top:10px"><p class="small" style="margin:0 0 6px">已付款的訂單如需取消請聯絡客服</p>${lineLink(`訂單 ${o.no}，想取消訂單`, '開啟官方 LINE', 'btn sm soft') || (Store.settings().lineId ? `<button class="btn sm soft" data-act="copy" data-text="${esc(Store.settings().lineId)}">複製 LINE ID</button>` : '')}</div>` : '');
/* 離開始太近（本店設定的時數內）就要找客服；能不能取消仍由資料庫決定 */
const tooLate = o => rule('self_cancel_hours') > 0 && Orders.startsAt(o) - nowTpe() < rule('self_cancel_hours') * 3600e3;
const lateNote = o => (feat('self_cancel') && o.status === '待確認' && !paidLock(o) && tooLate(o) ? `<p class="small late-note" style="margin:10px 0 0">開始前 ${esc(rule('self_cancel_hours'))} 小時內要取消請聯絡客服。</p>` : '');
const canSelfCancel = o => feat('self_cancel') && o.status === '待確認' && !paidLock(o) && !tooLate(o);
/* 開啟官方 LINE 時幫顧客預先打好的字 */
const slipText = o => `訂單 ${o.no}，應付 ${money(o.due)}，已匯款，附上明細`;
/* 顧客看的付款狀態：關閉回報時，「已收款」寫成「已付款」 */
const payBadge = o => (APP === 'site' && !reportOn() && o.payStatus === '已收款' ? '<span class="badge ok">已付款</span>' : badge(o.payStatus, PAY_BADGE));
/* 訂單的付款方式：儲值付款的單附上本金／贈送金拆分 */
const payText = o => (o.wallet ? `儲值（本金 ${o.walletPrincipal}／贈 ${o.walletBonus}）` : methodName(o.payMethod));
const minPrice = p => (p.subs.length ? Math.min(...p.subs.map(s => priceNow(p, s))) : 0);
/* 預設雙護：單護最低價（沒有任何子方案開放單護就是 null）。計時單看基本時薪 */
const minSolo = p => { const v = p.subs.filter(s => Orders.soloOk(p, s)).map(s => (Orders.soloOnly(s) ? priceNow(p, s) : Orders.soloPrice(p, s))); return v.length ? Math.min(...v) : null; };
const planFrom = p => {
  if (!Orders.duoDefault()) return `<span class="price">${money(minPrice(p))}<span class="small muted"> 起</span></span>`;
  const solo = minSolo(p), hourly = p.billing === 'hourly';
  /* 整個方案都只能單護：只出單護價，不出現雙護字樣 */
  if (p.subs.length && p.subs.every(Orders.soloOnly)) return `<span class="price solo-from"><span class="small">單護 </span>${money(solo)}<span class="small muted">${hourly ? '／時' : ''} 起</span></span>`;
  const duoSubs = p.subs.filter(s => !Orders.soloOnly(s)), duoMin = Math.min(...duoSubs.map(s => priceNow(p, s)));
  return `<span><span class="price"><span class="small">雙護${hourly ? '每位' : ''} </span>${money(duoSubs.length ? duoMin : minPrice(p))}<span class="small muted">${hourly ? '／時' : ''} 起</span></span>${solo == null ? '' : `<br><span class="small muted solo-from">單護 ${money(solo)}${hourly ? '／時' : ''} 起</span>`}</span>`;
};
const stars = n => `<span class="star" aria-label="${esc(n)} 顆星">${'★'.repeat(n)}${'☆'.repeat(5 - n)}</span>`;
const onToday = p => !!p.shifts[nowTpe().getDay()];
const startText = o => `${fmtDate(o.date)} ${o.start}${Orders.toSlot(o.start) >= 24 ? '（凌晨）' : ''}`;

const planCard = (p, i) => `<article class="card stripe lift plan-card" style="--stripe:${['#7ba68a', '#e2a93f', '#d98a74'][i % 3]}" data-act="plan" data-id="${esc(p.id)}" role="button" tabindex="0">
  ${safeImage(p.image) ? `<img class="plan-img" src="${p.image}" alt="">` : ''}<div class="row between">${safeImage(p.image) ? '' : `<span class="emo">${icon(p.icon)}</span>`}<span class="tags">${p.tags.map((t, k) => `<span class="tag${k ? '' : ' cream'}">${esc(t)}</span>`).join('')}</span></div>
  <h3>${esc(p.name)}</h3><p class="muted small">${esc(p.intro)}</p>${flashCard(p)}
  <div class="foot">${planFrom(p)}<span class="btn sm ghost">看內容</span></div></article>`;

const playerCard = p => `<article class="card lift pcard" data-act="player" data-id="${esc(p.id)}" role="button" tabindex="0">
  <div class="phead"><div class="ava">${avatarSVG(p)}</div><div style="min-width:0"><h3>${esc(p.name)}</h3>
  <div>${starText(p)} <span class="small muted">${esc(filled([ageText(p), p.cls]).join('・'))}</span></div>
  <div class="small"><span class="dot${onToday(p) ? '' : ' off'}"></span>${onToday(p) ? '今天有上班' : '今天休假'}</div></div></div>
  <div class="pills"><span class="pill-pair">${rateTag(p)}<span class="small muted">計時單</span></span>${showFee(p) ? feeTag(p) : ''}</div>
  <div class="tags">${p.cat ? `<span class="tag green">${esc(p.cat)}</span>` : ''}${tagList(p.tags)}</div>
  ${p.bio && p.bio.trim() ? `<p class="small clamp" style="margin:0">${esc(p.bio)}</p>` : ''}
  ${filled(p.roles).length ? `<div class="small muted skills">擅長：${filled(p.roles).map(esc).join('、')}</div>` : ''}</article>`;

/* 陪陪評分表的四個項目 */
const scoreItems = () => ['skill', 'voice', 'emotion', 'overall'].map(k => [k, T(`rating.${k}`)]);
const starText = p => (!feat('ratings') ? '' : p.score ? `<span class="star">★ ${p.score.overall.toFixed(1)}</span> <span class="small muted">（${p.score.count}）</span>` : '<span class="small muted">尚無評分</span>');
const scoreRows = sc => scoreItems().map(([k, label]) => `<div class="kv" data-score-row="${k}"><span>${esc(label)}</span><b>${sc[k].toFixed(1)}</b></div>`).join('') + `<div class="kv total"><span>四項平均</span><b data-score-row="average">${sc.average.toFixed(1)}</b></div>`;
const ratedPlayers = () => (!feat('ratings') ? [] : activePlayers()).filter(p => p.score).sort((a, b) => b.score.overall - a.score.overall || b.score.count - a.score.count);
const scoreCard = p => `<article class="card stripe score-card" style="--stripe:#e2a93f" data-score="${esc(p.id)}"><div class="row between"><b>${esc(p.name)}</b><span class="small muted">${p.score.count} 份評分</span></div>${scoreRows(p.score)}</article>`;

const sectionHead = (title, ic, right = '') => `<div class="section-head"><h2>${icon(ic)}${title}</h2>${right}</div>`;

const heroArt = () => `<svg viewBox="0 0 480 380" role="img" aria-label="戴頭盔的小老鼠抱著戰利品準備撤離">
  <circle cx="250" cy="180" r="160" fill="#ffe7a3"/><circle cx="250" cy="180" r="122" fill="#fff2c4"/>
  <g class="float d2" fill="#fff"><path d="M60 82q6-26 32-18 16-24 40-4 28-2 24 22z"/><path d="M350 60q4-18 22-12 12-18 30-2 20 0 16 14z"/></g>
  <path d="M10 330q100-80 210-34t250-20v104H10z" fill="#9dbb9a"/><path d="M10 350q130-60 260-18t200-6v54H10z" fill="#6f9577"/>
  <g transform="translate(372 196)"><path d="M0 120V0" stroke="#5a4a34" stroke-width="6" stroke-linecap="round"/><path d="M3 4h66l-14 20 14 20H3z" fill="#d9604c"/><text x="33" y="30" font-size="17" font-weight="bold" text-anchor="middle" fill="#fff">撤離</text></g>
  <g>
    <path d="M148 298q-60 14-62-34" stroke="#d9909a" stroke-width="10" fill="none" stroke-linecap="round"/>
    <rect x="128" y="188" width="70" height="100" rx="26" fill="#8a6d45"/><rect x="138" y="226" width="44" height="40" rx="10" fill="#a98a5c"/>
    <circle cx="170" cy="102" r="42" fill="#b9ab98"/><circle cx="170" cy="102" r="24" fill="#f3b5a5"/>
    <circle cx="316" cy="102" r="42" fill="#b9ab98"/><circle cx="316" cy="102" r="24" fill="#f3b5a5"/>
    <ellipse cx="243" cy="276" rx="58" ry="52" fill="#4f7359"/>
    <ellipse cx="216" cy="328" rx="24" ry="13" fill="#5a4a34"/><ellipse cx="274" cy="328" rx="24" ry="13" fill="#5a4a34"/>
    <ellipse cx="243" cy="172" rx="86" ry="74" fill="#d8ccb9"/>
    <path d="M157 160c2-60 42-82 86-82s84 22 86 82c-54-22-118-22-172 0z" fill="#2f4a3a"/><path d="M160 150q83-32 166 0" stroke="#223628" stroke-width="10" fill="none"/>
    <circle cx="243" cy="104" r="15" fill="#ffe7a3"/><path d="M243 95l3 7 7 1-5 5 1 7-6-4-6 4 1-7-5-5 7-1z" fill="#c98a12"/>
    <ellipse cx="212" cy="182" rx="10" ry="12" fill="#2b2a24"/><ellipse cx="276" cy="182" rx="10" ry="12" fill="#2b2a24"/><circle cx="216" cy="177" r="4" fill="#fff"/><circle cx="280" cy="177" r="4" fill="#fff"/>
    <ellipse cx="244" cy="204" rx="11" ry="8" fill="#d9688a"/><path d="M230 218q14 16 28 0" stroke="#2b2a24" stroke-width="4" fill="none" stroke-linecap="round"/>
    <circle cx="184" cy="208" r="13" fill="#f3a596" opacity=".7"/><circle cx="304" cy="208" r="13" fill="#f3a596" opacity=".7"/>
    <path d="M168 196l-34-6M170 210l-32 8M318 196l34-6M316 210l32 8" stroke="#8d806d" stroke-width="3" stroke-linecap="round"/>
    <rect x="200" y="250" width="88" height="56" rx="10" fill="#b9432f"/><rect x="200" y="266" width="88" height="10" fill="#8f2f20"/><rect x="233" y="260" width="22" height="22" rx="5" fill="#ffe7a3"/>
    <circle cx="200" cy="274" r="16" fill="#d8ccb9"/><circle cx="288" cy="274" r="16" fill="#d8ccb9"/>
  </g>
  <g class="float" fill="#e2a93f"><path d="M94 150l7 15 16 2-12 11 3 16-14-8-14 8 3-16-12-11 16-2z"/></g>
  <g class="float d3"><circle cx="400" cy="138" r="22" fill="#f2c14e"/><circle cx="400" cy="138" r="15" fill="none" stroke="#c98a12" stroke-width="3"/><text x="400" y="145" font-size="20" font-weight="bold" text-anchor="middle" fill="#8a5b08">$</text></g>
  <g class="float d2" fill="#2f4a3a" opacity=".5"><circle cx="70" cy="226" r="6"/><circle cx="83" cy="214" r="6"/><circle cx="98" cy="216" r="6"/><ellipse cx="87" cy="234" rx="13" ry="10"/></g>
</svg>`;

/* 顧客進行中的訂單數（沒登入就是 0） */
const isHistory = o => ['已結單', '已取消'].includes(o.status);
const activeCount = () => (APP === 'site' && Store.me ? Store.list('orders').filter(o => !isHistory(o)).length : 0);
const activeBadge = () => { const n = activeCount(); return n ? `<span class="count" aria-label="進行中 ${n} 張">${n > 99 ? '99+' : n}</span>` : ''; };
UI.actions.myorders = () => (Store.me ? UI.go('me') : UI.loginModal(() => UI.go('me')));

/* ---------- 現在推薦（老闆挑、老闆排；首頁主視覺下面） ---------- */
const featuredExpired = x => !!x.endsAt && Date.parse(x.endsAt) <= Date.now();
/* 推薦項目對到的方案與子方案；子方案被刪掉就是 null */
const featuredTarget = x => { const plan = Store.get('plans', x.planId); const sub = plan && x.subId ? plan.subs.find(s => s.id === x.subId) : null; return plan && plan.subs.length && (!x.subId || sub) ? { x, plan, sub } : null; };
const featuredNow = () => (!feat('featured') ? [] : Store.list('featured').filter(x => !featuredExpired(x)).map(featuredTarget).filter(t => t && t.plan.on));
/* 價錢、限購、限時特價都用方案頁同一套顯示 */
const featuredCard = ({ x, plan, sub }) => `<article class="card stripe lift plan-card feat-card" style="--stripe:#d9604c" data-act="featured" data-id="${esc(x.id)}" role="button" tabindex="0">
  ${x.note ? `<div><span class="tag flash feat-note">${esc(x.note)}</span></div>` : ''}<h3>${esc(sub ? sub.name : plan.name)}</h3><div class="small muted feat-plan">${sub ? esc(plan.name) : '整個方案'}</div>
  ${sub ? `<div class="feat-info">${limitLine(sub)}${flashLine(plan, sub)}</div>` : flashCard(plan)}
  <div class="foot">${sub ? `<b class="price">${subPrice(plan, sub)}</b>` : planFrom(plan)}<span class="btn sm">${sub ? '預約' : '看內容'}</span></div></article>`;
const featuredSection = () => {
  const list = featuredNow();
  return list.length ? `<section class="section" id="home-featured">${sectionHead(TH('home.featuredTitle'), 'rocket')}${T('home.featuredSub') ? `<p class="muted pl feat-sub">${TH('home.featuredSub')}</p>` : ''}<div class="grid enter">${list.map(featuredCard).join('')}</div></section>` : '';
};
/* 子方案：直接帶進預約（和方案頁按「預約這個方案」一樣）；整個方案或買不了的項目：開方案彈窗 */
UI.actions.featured = btn => {
  const t = featuredNow().find(y => y.x.id === btn.dataset.id);
  if (!t) return;
  if (!t.sub || soldOut(t.sub)) return UI.actions.plan({ dataset: { id: t.plan.id } });
  Booking.begin({ planId: t.plan.id, sub: t.plan.subs.indexOf(t.sub), qty: 1, addons: [] });
  UI.go('booking');
};

/* ---------- 首頁 ---------- */
UI.pages.home = el => {
  const st = Store.settings();
  const hot = activePlans().slice(0, 3);
  const top = [...activePlayers()].sort((a, b) => (b.rating || 0) - (a.rating || 0)).slice(0, 4);
  el.innerHTML = `
  <section class="hero enter"><div>
    <span class="kicker">${icon('paw').replace('<svg', '<svg style="width:18px;height:18px"')}${TH('home.badge')}</span>
    <h1>${TH('home.title1')}<br><em>${TH('home.title2')}</em></h1>
    <p class="muted" style="font-size:calc(1.1rem * var(--fs-body-scale))">${esc(st.tagline)}</p>
    <div class="row hero-cta"><a class="btn" href="#booking">${TH('home.btnBook')}</a><a class="btn ghost" href="#players">${TH('home.btnPlayers')}</a><button class="btn cream" id="home-orders" data-act="myorders">${icon('list')}${TH('home.btnOrders')}${activeBadge()}</button></div>
  </div><div class="hero-art">${safeImage(Look.get().cover) ? `<img class="cover" src="${Look.get().cover}" alt="首頁封面">` : heroArt()}</div></section>
  ${featuredSection()}
  <section class="card line-card">
    <span class="bubble">${icon('chat')}</span>
    <div class="grow"><div class="small">${TH('line.label', { open: esc(st.open), close: esc(st.close) })}</div><div class="id">${esc(st.lineId)}</div></div>
    ${lineLink('', '開啟官方 LINE', 'btn cream')}<button class="btn cream" data-act="copy" data-text="${esc(st.lineId)}">${TH('line.button')}</button>
  </section>
  <section class="section">${sectionHead(TH('home.stepsTitle'), 'paw')}
    <div class="steps enter">${[1, 2, 3].map(n => `<div class="card step"><div class="num">${n}</div><h3>${TH(`home.step${n}t`)}</h3><p class="muted small pl" style="margin:0">${n === 2 && !feat('designate') && T('home.step2d') === Texts.defaults['home.step2d'] ? '打手由客服安排。' : TH(`home.step${n}d`)}</p></div>`).join('')}</div></section>
  <section class="section">${sectionHead(TH('home.plansTitle'), 'gift', '<a class="btn soft sm" href="#plans">全部方案</a>')}<div class="grid enter">${hot.map(planCard).join('')}</div></section>
  <section class="section">${sectionHead(TH('home.playersTitle'), 'star', '<a class="btn soft sm" href="#players">全部打手</a>')}<div class="grid players enter">${top.map(playerCard).join('') || `<p class="muted">${TH('home.playersEmpty')}</p>`}</div></section>
  ${feat('ratings') ? `<section class="section" id="home-scores">${sectionHead(TH('home.scoresTitle'), 'star', '<a class="btn soft sm" href="#reviews">全部評分</a>')}<div class="grid enter">${ratedPlayers().slice(0, 3).map(scoreCard).join('') || `<p class="muted">${TH('home.scoresEmpty')}</p>`}</div></section>` : ''}`;
};

/* ---------- 服務方案 ---------- */
UI.pages.plans = el => {
  el.innerHTML = `${sectionHead(TH('plans.title'), 'gift')}<p class="muted pl">${TH('plans.intro')}</p>
  <div class="grid enter">${activePlans().map(planCard).join('') || `<p class="empty">${TH('plans.empty')}</p>`}</div>`;
};
/* ---------- 打手名冊 ---------- */
let playerFilter = '全部';
UI.pages.players = el => {
  const cats = Store.settings().playerCats || [];
  if (playerFilter !== '全部' && !cats.includes(playerFilter)) playerFilter = '全部';
  const list = activePlayers().filter(p => playerFilter === '全部' || p.cat === playerFilter);
  el.innerHTML = `${sectionHead(TH('players.title'), 'users')}
  <div class="chips">${['全部', ...cats].map(c => `<button class="chip${c === playerFilter ? ' on' : ''}" data-act="pfilter" data-v="${esc(c)}">${esc(c)}</button>`).join('')}</div>
  <div class="grid players enter">${list.map(playerCard).join('') || `<p class="empty">${TH('players.empty')}</p>`}</div>`;
};
UI.actions.pfilter = b => { playerFilter = b.dataset.v; UI.refresh(); };
UI.actions.player = btn => {
  const p = Store.get('players', btn.dataset.id);
  if (!p) return;
  const week = Array.from({ length: 7 }, (_, i) => { const d = nowTpe(); d.setDate(d.getDate() + i); return ymd(d); });
  UI.modal({
    title: `打手介紹：${p.name}`,
    body: `<div class="center"><div class="ava lg" style="margin:0 auto 10px">${avatarSVG(p)}</div>
      <div>${starText(p)} ${esc(filled([ageText(p), p.cat, p.cls]).join('・'))}</div>
      <div class="pills center"><span class="pill-pair"><span class="small muted">計時單</span>${rateTag(p)}</span>${showFee(p) ? `<span class="pill-pair">${feeTag(p)}<span class="small muted">（一般方案指定時加收）</span></span>` : ''}</div>
      <div class="tags" style="justify-content:center;margin:8px 0">${tagList(p.tags)}</div></div>
      ${p.bio && p.bio.trim() ? `<p>${esc(p.bio)}</p>` : ''}${filled(p.roles).length ? `<p class="small muted">擅長角色：${filled(p.roles).map(esc).join('、')}</p>` : ''}
      <h4>本週可上班時段</h4>${week.map((d, i) => { const sh = p.shifts[parseYmd(d).getDay()]; return `<div class="kv"><span>${i ? esc(fmtDate(d)) : '今天'}</span><b>${sh ? `${esc(sh.s)} – ${esc(sh.e)}` : '<span class="muted">休假</span>'}</b></div>`; }).join('')}
      ${feat('ratings') ? `<h4 style="margin-top:18px">顧客評分（${p.score ? p.score.count : 0} 份）</h4><div id="pl-score">${p.score ? scoreRows(p.score) : '<p class="muted">還沒有評分，當第一個吧！</p>'}</div>` : ''}`,
    foot: feat('designate') ? `<button class="btn block" data-book>指定此打手下單</button>` : '',
    onMount: m => feat('designate') && $('[data-book]', m).addEventListener('click', () => { Booking.begin({ playerId: p.id }); UI.go('booking'); })
  });
};

/* ---------- 付款方式 ---------- */
UI.pages.pay = el => {
  const st = Store.settings();
  const list = st.payments.filter(m => m.on);
  el.innerHTML = `${sectionHead(TH('pay.title'), 'wallet')}<p class="muted pl">${TH('pay.intro', { line: `<b>${esc(st.lineId)}</b>` })}</p>
  ${lineHref() ? `<p>${lineLink()}</p>` : ''}
  <div class="grid enter">${list.map((m, i) => `<article class="card stripe" style="--stripe:${['#7ba68a', '#4caf6d', '#e2a93f', '#d98a74'][i % 4]}"><h3>${esc(m.name)}</h3><p class="muted">${esc(m.desc)}</p>
  <p style="background:var(--bg2);border-radius:14px;padding:10px 14px;overflow-wrap:anywhere"><b>${esc(m.account)}</b></p><button class="btn soft sm" data-act="copy" data-text="${esc(m.account)}">複製</button></article>`).join('') || `<div class="card empty">${TH('pay.empty')}</div>`}</div>`;
};

UI.pages.privacy = el => { el.innerHTML = `${sectionHead('隱私權說明', 'shield')}<div class="card">${PRIVACY_HTML()}</div>`; };

/* ---------- 顧客評價 ---------- */
UI.pages.reviews = el => {
  const list = ratedPlayers();
  const count = list.reduce((n, p) => n + p.score.count, 0);
  const avg = count ? list.reduce((n, p) => n + p.score.overall * p.score.count, 0) / count : 0;
  el.innerHTML = `${sectionHead(TH('reviews.title'), 'star')}<div class="card row" style="margin-bottom:18px"><span style="font-size:calc(3rem * var(--fs-head-scale));font-weight:900">${avg.toFixed(1)}</span><div>${stars(Math.round(avg))}<div class="muted small pl">${TH('reviews.intro', { count: esc(count) })}</div></div></div>
  <div class="grid enter">${list.map(scoreCard).join('') || `<p class="muted">${TH('reviews.empty')}</p>`}</div>`;
};
