/* 方案彈窗與四步驟預約精靈 */
const subPrice = (plan, sub) => {
  const hourly = plan.billing === 'hourly';
  if (Orders.soloOnly(sub)) return `<span class="small">單護 </span>${priceHTML(plan, sub)}<span class="small muted">／${hourly ? '小時' : esc(sub.unit)}</span>`;
  if (!Orders.duoDefault()) return `${priceHTML(plan, sub)}<span class="small muted">／${hourly ? '小時起' : esc(sub.unit)}</span>`;
  return `<span class="small">雙護${hourly ? '每位' : ''} </span>${priceHTML(plan, sub)}<span class="small muted">／${hourly ? '小時起' : esc(sub.unit)}</span>${Orders.soloOk(plan, sub) ? `<br><span class="small muted solo-price">${hourly ? '可單護' : `單護 ${money(sub.priceSolo)}`}</span>` : ''}`;
};
/* 子方案說明裡的人數那一行 */
const teamLine = (p, s) => (Orders.soloOnly(s) ? '單護（1 位打手）' : Orders.duoDefault() ? (Orders.soloOk(p, s) ? '可選雙護（預設）或單護' : '雙護（2 位打手）')
  : Orders.canDuo(p, s) ? `可雙護${p.billing === 'hourly' ? '' : `（兩位共 ${money(duoNow(p, s))}）`}` : '限 1 位打手');
const qtyStepper = (unit, qty, act) => `<div class="row qty"><b>數量（${esc(unit)}）</b><button class="iconbtn" ${act} data-d="-1" aria-label="減少">－</button><b class="qtyn">${esc(qty)}</b><button class="iconbtn" ${act} data-d="1" aria-label="增加">＋</button></div>`;
const radioCard = (on, attrs, title, desc, right = '') => `<button type="button" class="pick radio${on ? ' on' : ''}" role="radio" aria-checked="${on}" ${attrs}><span class="mark" aria-hidden="true">✓</span><span class="grow"><b>${title}</b>${desc ? `<br><span class="small muted">${desc}</span>` : ''}</span>${right ? `<span class="right">${right}</span>` : ''}</button>`;
const addonChecks = (plan, chosen, attr) => (plan.addons.length ? `<h4 style="margin-top:16px">加購（可複選）</h4>${plan.addons.map(a => `<label class="check opt"><input type="checkbox" ${attr} value="${esc(a.id)}"${chosen.includes(a.id) ? ' checked' : ''}><span class="grow">${esc(a.name)}</span><b>+${money(a.price)}</b></label>`).join('')}` : '');

const FLASH_USED = '你已用過本次特價，這次以原價計算';
/* 方案彈窗：選子方案、加購、數量，再帶進預約 */
const quoteRpc = input => rpc('quote_order', { p_club: Store.settings().clubId, p_input: input });
const quoteCached = input => Store.query(`quote:${Store.me ? Store.me.userId : ''}:${JSON.stringify(input)}`, () => quoteRpc(input));
const freeTag = sub => (sub.freeDesignate && feat('designate') ? '<span class="tag green">可免費指定</span>' : '');
UI.actions.plan = btn => {
  const p = Store.get('plans', btn.dataset.id);
  if (!p || !p.subs.length) return;
  const sel = { sub: firstOpenSub(p), qty: 1, addons: [] };
  UI.modal({
    title: p.name,
    body: `${safeImage(p.image) ? `<img class="plan-banner" src="${p.image}" alt="">` : ''}<p>${esc(p.intro)}</p><h4>選子方案</h4><div class="stack subs" role="radiogroup">${p.subs.map((s, i) => radioCard(i === sel.sub, `data-sub="${i}"${soldOut(s) ? ' disabled' : ''}`, esc(s.name), `${esc(s.desc)}${p.billing === 'hourly' ? '' : `<br><span class="dur">${durText(s.hours, s.hoursMin)}</span>`}<br>${teamLine(p, s)} ${freeTag(s)}${limitLine(s)}${flashLine(p, s)}`, `<b class="price">${subPrice(p, s)}</b>`)).join('')}</div>
      <div id="pm-rules"></div>
      ${p.billing === 'hourly' ? `<p class="small muted" style="margin-top:10px">${HOURLY_NOTE}。未指定用上面的基本時薪。${Orders.duoDefault() && !p.subs.every(Orders.soloOnly) ? '雙護是兩位打手的時薪相加。' : ''}</p>` : ''}
      <div id="pm-qty" style="margin-top:14px"></div>${addonChecks(p, [], 'data-addon')}<p class="small" id="pm-flash-used" role="status"></p><p class="err" id="pm-limit" role="status"></p>`,
    foot: `<div class="subtotal">小計 <b class="price" id="pm-total">…</b></div><button class="btn" data-book>預約這個方案</button>`,
    onMount: m => {
      let seq = 0;
      const draw = async () => {
        const s = p.subs[sel.sub], mine = ++seq;
        $('#pm-qty', m).innerHTML = qtyStepper(s.unit, sel.qty, 'data-q');
        $('#pm-rules', m).innerHTML = ruleBox(s.rules);
        try {
          const quote = await quoteRpc({ plan_id: p.id, sub_plan_id: s.id, qty: sel.qty, team_size: Orders.sizes(p, s)[0], player_ids: Array(Orders.sizes(p, s)[0]).fill(null), addon_ids: sel.addons });
          if (mine !== seq) return;
          $('#pm-total', m).textContent = money(quote.due);
          const no = quote.limit && !quote.limit.available;
          $('#pm-limit', m).textContent = no ? quote.limit.reason : '';
          $('#pm-flash-used', m).textContent = quote.flash_used_up ? FLASH_USED : '';
          $('[data-book]', m).disabled = no;
        } catch (e) { if (mine === seq) { $('#pm-total', m).textContent = '—'; $('#pm-limit', m).textContent = errText(e); } }
      };
      m.addEventListener('click', e => {
        const r = e.target.closest('[data-sub]'), qq = e.target.closest('[data-q]');
        if (r) {
          sel.sub = +r.dataset.sub;
          sel.qty = Math.min(sel.qty, qtyMax(p.subs[sel.sub]));
          $$('[data-sub]', m).forEach(x => { x.classList.toggle('on', x === r); x.setAttribute('aria-checked', String(x === r)); });
          draw();
        }
        if (qq) { sel.qty = Math.min(qtyMax(p.subs[sel.sub]), Math.max(1, sel.qty + +qq.dataset.d)); draw(); }
      });
      m.addEventListener('change', e => {
        if (!e.target.matches('[data-addon]')) return;
        sel.addons = $$('[data-addon]:checked', m).map(x => x.value);
        draw();
      });
      $('[data-book]', m).addEventListener('click', () => { Booking.begin({ planId: p.id, sub: sel.sub, qty: sel.qty, addons: [...sel.addons] }); UI.go('booking'); });
      draw();
    }
  });
};

const Booking = {
  s: null,
  blank() { return { step: 1, planId: '', sub: 0, qty: 1, addons: [], teamSize: 0, players: ['', ''], pos: 0, date: ymd(nowTpe()), hour: null, nick: null, gameId: null, line: null, note: '', method: '', doneId: '', error: '' }; },
  fresh() { if (!Booking.s || Booking.s.doneId) Booking.s = Booking.blank(); return Booking.s; },
  /* 底部「預約」或「立即預約」：從步驟 1 開始 */
  restart() { Booking.fresh().step = 1; },
  /* 從方案彈窗或打手頁進來：有方案就落在「打手」這一步，絕不跳到時間 */
  begin(pre = {}) {
    const s = Booking.fresh();
    if (pre.planId) { Object.assign(s, { planId: pre.planId, sub: pre.sub || 0, qty: pre.qty || 1, addons: pre.addons || [] }); if (Orders.duoDefault()) s.teamSize = 0; }
    if (pre.playerId) { s.players = [pre.playerId, s.players[1] === pre.playerId ? '' : s.players[1]]; s.pos = 0; }
    s.hour = null;
    s.step = s.planId ? 2 : 1;
  },
  plan() { const p = Booking.s.planId && Store.get('plans', Booking.s.planId); return p && p.on && p.subs.length ? p : null; },
  subPlan() { const p = Booking.plan(); return p ? p.subs[Booking.s.sub] || p.subs[0] : null; },
  duration() { const sb = Booking.subPlan(); return sb ? Math.max(0.5, Math.ceil(sb.hours * Booking.s.qty * 2) / 2) : 0.5; },
  isLong() { return Booking.duration() > Store.settings().longHours; },
  /* 要連續空出的長度：長單只卡第一段 */
  reserved() { return Math.min(Booking.duration(), Store.settings().longHours); },
  team() { return Booking.s.players.slice(0, Booking.s.teamSize); },
  input() {
    const p = Booking.plan(), s = Booking.s;
    return p ? { plan_id: p.id, sub_plan_id: Booking.subPlan().id, qty: s.qty, team_size: s.teamSize, player_ids: Booking.team().map(x => x || null), addon_ids: s.addons } : null;
  },
  /* 金額由伺服器算；還沒回來是 undefined */
  quote() { const i = Booking.input(); return i ? quoteCached(i) : null; },
  normalize() {
    const s = Booking.s;
    if (!Booking.plan()) { s.planId = ''; s.step = 1; }
    else { const sizes = Orders.sizes(Booking.plan(), Booking.subPlan()); if (!sizes.includes(s.teamSize)) s.teamSize = sizes[0]; }   // 0＝還沒選，用預設
    s.players = s.players.map(id => (feat('designate') && id && (Store.get('players', id) || {}).on ? id : ''));
    if (s.players[0] && s.players[0] === s.players[1]) s.players[1] = '';
    if (s.pos >= s.teamSize) s.pos = 0;
  },
  timeValid() {
    const s = Booking.s;
    return s.hour != null && Orders.teamState(Booking.team(), s.date, s.hour, Booking.reserved()) === 'ok';
  }
};

function summaryHTML() {
  const s = Booking.s, p = Booking.plan(), sb = Booking.subPlan(), qt = Booking.quote();
  const addonNames = p ? p.addons.filter(a => s.addons.includes(a.id)) : [];
  s.shownDue = qt ? qt.due : null;   // 顧客眼前看到的金額，送出時交給伺服器核對
  const fl = qt && qt.flash;
  return `<aside class="card summary" id="summary"><h3>訂單明細</h3>
    <div class="kv"><span>方案</span><b>${p ? esc(p.name) : '尚未選擇'}</b></div>
    ${p ? `<div class="kv"><span>子方案</span><b>${esc(sb.name)} × ${esc(s.qty)}${esc(sb.unit)}</b></div>` : ''}
    ${p && (Orders.duoDefault() || Orders.soloOnly(sb)) ? `<div class="kv"><span>護航</span><b id="sum-mode">${s.teamSize === 2 ? '雙護（2 位打手）' : '單護（1 位打手）'}</b></div>` : ''}
    ${qt ? qt.amounts.map((a, i) => `<div class="kv"><span>${qt.team_size === 2 ? `位置 ${i + 1}` : '打手'}・${esc(playerName(s.players[i]))}</span><b data-amount="${i}">${money(a - qt.fees[i])}</b></div>${qt.fees[i] ? `<div class="kv fee"><span>指定費（${esc(playerName(s.players[i]))}）</span><b>+${money(qt.fees[i])}</b></div>` : ''}`).join('') : ''}
    ${addonNames.map(a => `<div class="kv"><span>加購：${esc(a.name)}</span><b>${money(a.price)}</b></div>`).join('')}
    ${fl ? `<div class="kv flash-sum" id="sum-flash"><span>${flashTag(fl.label)}</span><b><s class="was">${money(fl.list_total)}</s> ${money(fl.total)}</b></div><p class="small muted" style="margin:2px 0">${fl.remaining != null ? `剩 ${esc(fl.remaining)} 單・` : ''}到 ${esc(flashTime(fl.ends_at))} 截止，以送出預約的時間為準。</p>` : ''}
    ${qt && qt.flash_used_up ? `<p class="small" id="sum-flash-used" style="margin:2px 0">${FLASH_USED}</p>` : ''}
    ${p && s.teamSize === 1 && Orders.duoDefault() && !Orders.soloOnly(sb) && flashOn(p, sb) ? '<p class="small muted" id="sum-solo-noflash" style="margin:2px 0">限時特價僅限雙護，單護照單護價。</p>' : ''}
    <div class="kv"><span>時間</span><b>${s.hour != null ? `${esc(fmtDate(s.date))} ${hourLabel(s.hour)}` : '尚未選擇'}</b></div>
    ${p ? `<div class="kv"><span>時數</span><b id="sum-dur">${durText(Booking.duration(), sb.hoursMin)}</b></div>${Booking.isLong() ? `<p class="small">${LONG_NOTE}。</p>` : ''}` : ''}
    <div class="kv total"><span>應付金額</span><span class="price" id="due">${qt ? money(qt.due) : p ? '計算中…' : money(0)}</span></div>
    ${p && sb.rules ? ruleBox(sb.rules) : ''}
    ${qt && qt.limit && !qt.limit.available ? `<p class="err" id="limit-reason">${esc(qt.limit.reason)}${qt.limit.remaining ? '。' : '，請改選其他方案。'}</p>` : ''}</aside>`;
}

function stepPlan() {
  const s = Booking.s, p = Booking.plan();
  return `<h3>1. 選方案</h3><div class="picks">${activePlans().map(x => `<button class="pick${x.id === s.planId ? ' on' : ''}" data-act="bplan" data-id="${esc(x.id)}"><span class="pic">${icon(x.icon)}</span><span class="grow"><b>${esc(x.name)}</b><br><span class="small muted">${Orders.duoDefault() ? `雙護${x.billing === 'hourly' ? '每位' : ''} ` : ''}${money(minPrice(x))} 起</span></span></button>`).join('')}</div>
  ${p ? `<h3 style="margin-top:22px">子方案</h3><div class="picks" role="radiogroup">${p.subs.map((x, i) => radioCard(i === s.sub, `data-act="bsub" data-i="${i}"${soldOut(x) ? ' disabled' : ''}`, esc(x.name), `${esc(x.desc)} ${freeTag(x)}${limitLine(x)}${flashLine(p, x)}`, `<b class="price">${Orders.duoDefault() ? subPrice(p, x) : priceHTML(p, x)}</b>`)).join('')}</div>
  <div style="margin-top:14px">${qtyStepper(Booking.subPlan().unit, s.qty, 'data-act="bqty"')}<span class="small muted" id="bk-dur">${durText(Booking.duration(), Booking.subPlan().hoursMin)}</span></div>
  ${Booking.isLong() ? `<p class="small" id="bk-long">${LONG_NOTE}。</p>` : ''}
  ${addonChecks(p, s.addons, 'data-change="baddon"')}` : ''}`;
}
function stepPlayer() {
  const s = Booking.s, p = Booking.plan(), sb = Booking.subPlan(), duo = Orders.canDuo(p, sb);
  const hourly = p.billing === 'hourly';
  const other = s.teamSize === 2 ? s.players[1 - s.pos] : '';
  const card = (id, pic, name, desc, price) => {
    const taken = id && id === other;
    return `<button class="pick${s.players[s.pos] === id ? ' on' : ''}" data-act="bplayer" data-id="${esc(id)}"${taken ? ' disabled' : ''}>${pic}<span class="grow"><b>${name}</b><br><span class="small muted">${taken ? `已在位置 ${2 - s.pos}` : desc}</span></span>${price}</button>`;
  };
  const chip = (n, label) => `<button class="chip${s.teamSize === n ? ' on' : ''}" role="radio" aria-checked="${s.teamSize === n}" data-act="bteam" data-n="${n}">${label}</button>`;
  const price = v => (hourly ? '' : ` ${money(v * s.qty)}`);
  const sizes = Orders.soloOnly(sb) ? '<p class="small" id="bk-solo-only">單護：由 1 位打手護航。</p>'
    : Orders.duoDefault()
    ? (Orders.soloOk(p, sb) ? `<div class="chips" role="radiogroup" aria-label="打手人數">${chip(2, `雙護${price(priceNow(p, sb))}（預設）`)}${chip(1, `單護${price(sb.priceSolo)}`)}</div>`
      : '<p class="small" id="bk-duo-only">雙護：由 2 位打手一起護航，價錢是兩位合計。</p>')
    : `<div class="chips" role="radiogroup" aria-label="打手人數"><button class="chip${s.teamSize === 1 ? ' on' : ''}" data-act="bteam" data-n="1">1 位打手</button>${duo ? `<button class="chip${s.teamSize === 2 ? ' on' : ''}" data-act="bteam" data-n="2">2 位打手（雙護）</button>` : ''}</div>
  ${duo ? '' : '<p class="small muted">這個子方案只開放 1 位打手。</p>'}`;
  if (!feat('designate')) return `<h3>2. 打手</h3>${sizes}<p id="bk-nopick">打手由客服安排。</p>${hourly ? `<p class="small muted">計時單 ${money(sb.price)}／時。</p>` : ''}`;
  return `<h3>2. 選打手</h3>
  ${sizes}
  <p class="small muted">${hourly ? HOURLY_NOTE : sb.freeDesignate ? '這個子方案可免費指定打手。' : '指定打手會加收該打手的指定費；交給客服安排免指定費。'}</p>
  ${s.teamSize === 2 ? `<div class="positions">${[0, 1].map(i => `<button class="pos${s.pos === i ? ' on' : ''}" data-act="bpos" data-i="${i}" aria-pressed="${s.pos === i}"><span class="small">位置 ${i + 1}</span><b>${s.players[i] ? esc(Orders.pname(s.players[i])) : '客服安排'}</b></button>`).join('')}</div><p class="small muted">點上面切換位置，再從下面挑人。兩個位置不能選同一位。</p>` : ''}
  <div class="picks">${card('', `<span class="ava sm">${brandMark()}</span>`, '不指定，由客服安排', '最快排到人', hourly ? `<span class="right rate">${money(sb.price)}／時</span>` : '<span class="right small muted">免指定費</span>')}
  ${activePlayers().map(x => card(x.id, `<span class="ava sm">${avatarSVG(x)}</span>`, esc(x.name), `${x.score && feat('ratings') ? `★ ${x.score.overall.toFixed(1)}・` : ''}${esc(x.cat)}・${esc(x.cls)}`, hourly ? `<span class="right rate">${money(x.hourlyRate)}／時</span>` : sb.freeDesignate ? '<span class="right small muted">免指定費</span>' : x.designateFee > 0 ? `<span class="right rate small">指定費<br>+${money(x.designateFee)}</span>` : '')).join('')}</div>`;
}
function stepTime() {
  const s = Booking.s, dur = Booking.reserved(), team = Booking.team().filter(Boolean);
  const days = Array.from({ length: rule('booking_days') || 7 }, (_, i) => { const d = nowTpe(); d.setDate(d.getDate() + i); return d; });
  const label = { ok: '可預約', past: '已過', soon: '來不及', off: '沒上班', full: '已滿', short: '時間不足', wait: '查詢中' };
  return `<h3>3. 選日期與時間 <span class="tag cream">必填</span></h3>
  <div class="days">${days.map((d, i) => `<button class="day${ymd(d) === s.date ? ' on' : ''}" data-act="bdate" data-v="${ymd(d)}">${i ? `週${WEEK[d.getDay()]}` : '今天'}<b>${d.getDate()}</b><span class="small">${d.getMonth() + 1}月</span></button>`).join('')}</div>
  <p class="small muted">${team.length ? `${team.map(id => esc(Orders.pname(id))).join('、')} ${team.length > 1 ? '兩位都有空' : ''}的可預約時段（本單需連續 ${dur} 小時）` : '客服安排：營業時段內都可以選'}，凌晨時段算在前一天的營業日。</p>
  ${Booking.isLong() ? `<p class="small" id="bk-long">${LONG_NOTE}。請先選希望的日期與開始時間（這裡只需要連續 ${dur} 小時）。</p>` : ''}
  <div class="slots">${Orders.hoursList().map(h => {
    const st = Orders.teamState(Booking.team(), s.date, h, dur);
    return `<button class="slot ${st}${s.hour === h && st === 'ok' ? ' on' : ''}" data-act="bhour" data-h="${h}"${st === 'ok' ? '' : ' disabled'}>${hourLabel(h)}<small>${h >= 24 ? '凌晨・' : ''}${label[st]}</small></button>`;
  }).join('')}</div>`;
}
function stepContact() {
  const s = Booking.s, me = Store.me;
  if (!me) return `<h3>4. 聯絡資料與付款</h3><div class="card center" id="need-login"><p>最後一步：請先登入或註冊，訂單才查得到。</p><div class="row" style="justify-content:center"><button class="btn" data-act="register">註冊新帳號</button><button class="btn soft" data-act="login">已有帳號，登入</button></div></div>`;
  const c = me.customer, methods = Store.settings().payments.filter(m => m.on);
  const balance = Wallet.balance(), due = (Booking.quote() || {}).due, canWallet = Wallet.visible() && !Wallet.expired() && due > 0 && balance >= due;
  if (!methods.some(m => m.id === s.method) && !(s.method === 'wallet' && (canWallet || due == null))) s.method = methods[0] ? methods[0].id : '';
  const val = (k, from) => esc(s[k] == null ? from : s[k]);
  return `<h3>4. 聯絡資料與付款</h3><p class="small muted">登入帳號：${esc(fmtPhone(c.phone))}</p><div class="form-grid">
    <label class="f">暱稱 *<input data-change="bfield" name="nick" value="${val('nick', c.nick)}" maxlength="30" autocomplete="off"></label>
    <label class="f">遊戲 ID *<input data-change="bfield" name="gameId" value="${val('gameId', c.gameId)}" maxlength="40" autocomplete="off"></label>
    <label class="f">LINE ID（選填）<input data-change="bfield" name="line" value="${val('line', c.line)}" maxlength="40" autocomplete="off"></label>
    <label class="f">付款方式<select data-change="bfield" name="method">${canWallet ? `<option value="wallet"${s.method === 'wallet' ? ' selected' : ''}>用儲值餘額付</option>` : ''}${methods.map(m => `<option value="${esc(m.id)}"${m.id === s.method ? ' selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>
    <label class="f full">備註<textarea data-change="bfield" name="note" maxlength="200" placeholder="想打哪張圖、有沒有怕黑……">${esc(s.note)}</textarea></label></div>
    ${Wallet.visible() ? `<p class="small" id="bk-balance">儲值餘額 <b>${money(balance)}</b>${Wallet.expired() ? '。<span class="err">儲值已過期，請聯絡客服</span>' : canWallet ? '，付款方式可以選「用儲值餘額付」，送出後直接完成付款。' : due > balance ? '，不足以支付整筆（目前不能部分使用）。' : ''}</p>` : ''}`;
}
function stepDone() {
  const o = Orders.get(Booking.s.doneId);
  const m = o.wallet ? { name: payText(o) } : Store.settings().payments.find(x => x.id === o.payMethod) || {};
  return `<div class="card center" style="max-width:560px;margin:0 auto"><div class="success-badge">${brandMark()}</div>
    <h2>${TH('booking.doneTitle')}</h2><p>訂單編號</p><div class="bigid" id="done-id">${esc(o.no)}</div>
    <div style="text-align:left;margin:18px 0"><div class="kv"><span>方案</span><b>${esc(o.planName)}・${esc(o.subName)} × ${esc(o.qty)}</b></div>
    <div class="kv"><span>打手（${esc(o.teamSize)} 位）</span><b>${esc(teamNames(o))}</b></div><div class="kv"><span>時間</span><b>${esc(startText(o))}</b></div><div class="kv"><span>時數</span><b>${durText(o.hours, o.hoursMin)}</b></div>${o.isLong ? `<p class="small">${LONG_NOTE}。</p>` : ''}
    ${slotLines(o)}${feeLines(o)}${o.addons.map(a => `<div class="kv"><span>加購：${esc(a.name)}</span><b>${money(a.price)}</b></div>`).join('')}
    ${o.flash ? `<div class="kv"><span>優惠</span><b>${flashPaid(o)}</b></div>` : ''}
    <div class="kv"><span>應付金額</span><b class="price">${money(o.due)}</b></div><div class="kv"><span>付款方式</span><b>${esc(m.name)}</b></div>
    ${o.wallet ? '' : `<div class="kv"><span>收款資訊</span><b>${esc(m.account)}</b></div>`}<div class="kv"><span>付款狀態</span><b>${payBadge(o)}</b></div></div>
    ${o.wallet ? `<p class="small muted">已用儲值餘額付款${reportOn() ? '，不需要回報' : ''}。</p>` : `<p class="small muted">${esc(m.desc)}</p>${!reportOn() && owes(o) ? sendSlip('pay.intro') : ''}`}
    <div class="row" style="justify-content:center">${reportOn() && owes(o) ? `<button class="btn" data-act="report" data-id="${esc(o.id)}">我已付款，回報</button>` : ''}${!reportOn() && !o.wallet && owes(o) ? lineCta(slipText(o), 'btn') : ''}
    <a class="btn ghost" href="#me">看我的訂單</a><button class="btn soft" data-act="bagain">再約一單</button></div></div>`;
}

UI.pages.booking = el => {
  if (!Booking.s) Booking.s = Booking.blank();
  if (Booking.s.doneId && !Orders.get(Booking.s.doneId)) Booking.s = Booking.blank();
  if (Booking.s.doneId) { el.innerHTML = stepDone(); return; }
  if (!Store.settings().payments.some(m => m.on)) {
    el.innerHTML = `${sectionHead('預約下單', 'cal')}<div class="card center" id="not-open"><h3>${TH('booking.notOpenTitle')}</h3><p class="muted pl">${TH('booking.notOpen', { line: `<b>${esc(Store.settings().lineId)}</b>` })}</p>${lineLink('', '開啟官方 LINE', 'btn')}</div>`;
    return;
  }
  const s = Booking.s;
  Booking.normalize();
  if (s.hour != null) { const st = Orders.teamState(Booking.team(), s.date, s.hour, Booking.reserved()); if (st !== 'ok' && st !== 'wait') s.hour = null; }
  const names = ['方案', '打手', '時間', '送出'];
  const body = [stepPlan, stepPlayer, stepTime, stepContact][s.step - 1]();
  const qt = Booking.quote(), blocked = !!(qt && qt.limit && !qt.limit.available);
  el.innerHTML = `${sectionHead('預約下單', 'cal')}<ol class="stepper">${names.map((n, i) => `<li class="${i + 1 === s.step ? 'on' : i + 1 < s.step ? 'done' : ''}">${i + 1 < s.step ? `<button data-act="bstep" data-n="${i + 1}" aria-label="回到${n}">✓ ${n}</button>` : `<span>${n}</span>`}</li>`).join('')}</ol>
  <div class="book"><div class="card">${body}
    <p class="err" id="berr" role="alert">${esc(s.error)}</p>
    <div class="row between" style="margin-top:14px">${s.step > 1 ? '<button class="btn soft" data-act="bprev">上一步</button>' : '<span></span>'}
    ${s.step < 4 ? `<button class="btn" data-act="bnext" id="bnext"${blocked ? ' disabled' : ''}>下一步</button>` : Store.me ? `<button class="btn" data-act="bsubmit" id="bsubmit"${blocked ? ' disabled' : ''}>${TH('btn.book')}</button>` : '<span></span>'}</div></div>${summaryHTML()}</div>`;
  s.error = '';
};
const bUpdate = fn => { fn(Booking.s); UI.refresh(); };
const bGo = n => { Booking.s.step = n; UI.render(); window.scrollTo(0, 0); };
UI.actions.bplan = b => bUpdate(s => { if (s.planId !== b.dataset.id) { s.planId = b.dataset.id; s.sub = firstOpenSub(Store.get('plans', b.dataset.id)); s.qty = 1; s.addons = []; s.hour = null; if (Orders.duoDefault()) s.teamSize = 0; } });
UI.actions.bsub = b => bUpdate(s => { s.sub = +b.dataset.i; s.qty = 1; s.hour = null; if (Orders.duoDefault()) s.teamSize = 0; });
UI.actions.bqty = b => bUpdate(s => { s.qty = Math.min(qtyMax(Booking.subPlan()), Math.max(1, s.qty + +b.dataset.d)); });
UI.changes.baddon = b => bUpdate(s => { s.addons = s.addons.filter(x => x !== b.value); if (b.checked) s.addons.push(b.value); });
UI.actions.bteam = b => bUpdate(s => { s.teamSize = +b.dataset.n; s.pos = 0; s.hour = null; });
UI.actions.bpos = b => bUpdate(s => { s.pos = +b.dataset.i; });
UI.actions.bplayer = b => bUpdate(s => { s.players[s.pos] = b.dataset.id; s.hour = null; });
UI.actions.bdate = b => bUpdate(s => { s.date = b.dataset.v; s.hour = null; });
UI.actions.bhour = b => bUpdate(s => { s.hour = +b.dataset.h; });
UI.changes.bfield = b => { Booking.s[b.name] = b.value; };
const bError = msg => { $('#berr').textContent = msg; UI.toast(msg, 'bad'); };
UI.actions.bprev = () => bGo(Booking.s.step - 1);
UI.actions.bstep = b => { if (+b.dataset.n < Booking.s.step) bGo(+b.dataset.n); };
UI.actions.bnext = () => {
  const s = Booking.s;
  if (s.step === 1 && !Booking.plan()) return bError('請先選一個方案');
  if (s.step === 3 && !Booking.timeValid()) return bError('請選擇預約日期與時間');
  bGo(s.step + 1);
};
UI.actions.bsubmit = async () => {
  const s = Booking.s;
  $$('#app [data-change="bfield"]').forEach(i => { s[i.name] = i.value; });
  if (!Booking.plan()) return bError('請先選一個方案');
  if (!Booking.timeValid()) { s.hour = null; s.step = 3; s.error = '請選擇預約日期與時間（原時段可能剛被訂走）'; return UI.render(); }
  if (!(s.nick || '').trim() || !(s.gameId || '').trim()) return bError('請填寫暱稱與遊戲 ID');
  if (!s.method) return bError('目前沒有可用的付款方式，請聯絡客服');
  if (s.shownDue == null) return bError('金額計算中，請稍候再送出');
  const input = { ...Booking.input(), date: s.date, start: hourLabel(s.hour), note: s.note.trim(), expected_total: s.shownDue, ...(s.method === 'wallet' ? { pay_with_wallet: true } : { pay_method_id: s.method }) };
  const ok = await act(async () => {
    try {
    await rpc('join_club', { p_slug: CFG.clubSlug, p_nick: s.nick.trim(), p_game_id: s.gameId.trim(), p_line_id: (s.line || '').trim() });
    s.doneId = (await rpc('create_order', { p_club: Store.settings().clubId, p_input: input })).id;
    } catch (e) { s.error = errText(e); throw e; }
  }, '預約成功！');
  if (ok) window.scrollTo(0, 0);
};
UI.actions.bagain = () => { Booking.s = Booking.blank(); UI.render(); };
