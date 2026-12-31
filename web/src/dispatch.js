/* 派單台與搶單大廳 */
const Dispatch = {
  assign(id) {
    const o = Orders.get(id);
    if (!o || !isStaff()) return;
    const free = Orders.availableFor(o);
    const empty = o.slots.map((s, i) => [s, i]).filter(([s]) => !s.playerId);
    UI.modal({
      title: `直接指派 ${o.no}`,
      body: `<p>${esc(o.planName)}・${esc(startText(o))}・${staffDur(o)}</p><p class="small muted">只列出該時段在班且沒被訂走的打手。</p>
        <div class="stack">${empty.map(([s, i]) => `<label class="f">位置 ${i + 1}${s.invite ? `（邀請中：${esc(Orders.pname(s.invite.playerId))}，指派會取代邀請）` : ''}<select data-slot="${i}" id="as-${i}"><option value="">先不指派</option>${free.map(p => `<option value="${esc(p.id)}"${Overdue.optionAttr(p.id)}>${esc(p.name)}・今天已接 ${Orders.todayCount(p.id)} 單${Overdue.optionText(p.id)}</option>`).join('')}</select></label>`).join('')}</div>
        ${free.length ? '' : `<p class="err">這個時段沒有人有空${feat('hall') ? '，可以改發到搶單大廳' : ''}。</p>`}<p class="err" id="as-err" role="alert"></p>`,
      foot: '<button class="btn soft" data-close>取消</button><button class="btn" id="as-ok">指派</button>',
      onMount: m => $('#as-ok', m).addEventListener('click', async () => {
        const players = o.slots.map(s => s.playerId);
        $$('[data-slot]', m).forEach(x => { if (x.value) players[+x.dataset.slot] = x.value; });
        const chosen = players.filter(Boolean);
        if (new Set(chosen).size !== chosen.length) { $('#as-err', m).textContent = '兩個位置不能是同一人'; return; }
        if (chosen.length === o.slots.filter(s => s.playerId).length) { $('#as-err', m).textContent = '請至少指派一位'; return; }
        const changed = players.map((p, i) => ({ i, p })).filter(x => x.p !== o.slots[x.i].playerId);
        if (await act(async () => { for (const x of changed) await rpc('assign_slot', { p_order: id, p_slot: x.i, p_player: x.p }); }, '已指派', $('#as-err', m))) after();
      })
    });
  },
  post(id) {
    const o = Orders.get(id);
    if (!o || !isStaff()) return;
    const solo = o.teamSize === 2 && Orders.openSlots(o).length === 2;
    UI.modal({
      title: `發到搶單大廳 ${o.no}`,
      body: `<p>${esc(o.planName)}・${esc(startText(o))}・缺 ${Orders.openSlots(o).length} 人</p><div class="stack">
        <label class="f">懸賞加給（不抽成，俱樂部出）<input type="number" min="0" step="10" id="bt-amount" value="0"><span class="small muted">整張單的金額，平分給這次開放的空位。</span></label>
        <label class="f">備註<input id="bt-note" maxlength="100" placeholder="例如：老闆趕時間"></label>
        ${solo ? '<label class="check"><input type="checkbox" id="bt-solo"><span>人手不足可單人完成</span></label>' : ''}<p class="err" id="bt-err" role="alert"></p></div>`,
      foot: '<button class="btn soft" data-close>取消</button><button class="btn" id="bt-ok">發出懸賞</button>',
      onMount: m => $('#bt-ok', m).addEventListener('click', async () => {
        const args = { p_order: id, p_amount: toMoney($('#bt-amount', m).value), p_note: $('#bt-note', m).value.trim(), p_solo: solo && $('#bt-solo', m).checked };
        if (await act(() => rpc('post_to_hall', args), '已發到搶單大廳', $('#bt-err', m))) after();
      })
    });
  }
};

/* ---------- 派單台 ---------- */
PANELS.dispatch = el => {
  const all = Store.list('orders');
  const byStart = (a, b) => Orders.startsAt(a) - Orders.startsAt(b);
  const open = all.filter(o => o.status === '待確認' && o.slots.some(s => !s.playerId)).sort(byStart);
  const disputes = all.filter(o => o.status === '有爭議').sort(byStart);
  const waiting = all.filter(o => o.status === '待顧客確認').sort(byStart);
  const det = o => `<button class="btn sm soft" data-act="detail" data-id="${esc(o.id)}">詳情</button>${refundBtn(o)}`;
  const act = (op, o, label, cls = '') => `<button class="btn sm ${cls}" data-act="op" data-op="${op}" data-id="${esc(o.id)}">${label}</button>`;
  const head = o => `<div class="kv"><span>時間</span><b>${longBadge(o.isLong)} ${esc(startText(o))}・${staffDur(o)}</b></div><div class="kv"><span>方案</span><b>${esc(o.planName)}・${esc(o.subName)}</b></div><div class="kv"><span>顧客</span><b>${esc(custName(o.customerId))}</b></div>`;
  const unfilled = all.filter(Relay.missing).sort(byStart);
  el.innerHTML = `<h2>派單台</h2>
  ${Overdue.staffHTML()}
  ${unfilled.length ? `<section id="relay-missing" style="margin-bottom:24px"><h3>接力單比例未填（${unfilled.length}）</h3><div class="grid">${unfilled.map(o => `<article class="card stripe" style="--stripe:var(--danger)" data-order="${esc(o.id)}"><div class="row between"><b>${esc(o.no)}</b>${statusBadge(o)}</div>${o.slots.map((s, i) => (Relay.warning(s) ? `<p class="err">位置 ${i + 1}（${esc(Orders.slotMembers(s).map(Orders.pname).join('→'))}）：${esc(Relay.warning(s))}</p>` : '')).join('')}<div class="row" style="margin-top:12px">${det(o)}</div></article>`).join('')}</div></section>` : ''}
  <section id="disputes"><h3>爭議（${disputes.length}）</h3><div class="grid">${disputes.map(o => `<article class="card stripe" style="--stripe:var(--danger)" data-order="${esc(o.id)}"><div class="row between"><b>${esc(o.no)}</b>${statusBadge(o)}</div>${head(o)}<div class="kv"><span>顧客說明</span><b>${esc(o.dispute.reason)}</b></div><div class="row" style="margin-top:12px">${roleNow() === 'accountant' ? '' : act('resolve', o, '裁定爭議')}${det(o)}</div></article>`).join('') || '<p class="muted">目前沒有爭議。</p>'}</div></section>
  <section id="openlist" style="margin-top:24px"><h3>待安排（${open.length}）</h3><div class="grid">${open.map(o => {
    const left = Orders.startsAt(o) - nowTpe();
    const urgent = left < 3 * 3600000;
    return `<article class="card stripe${urgent ? ' urgent' : ''}" style="--stripe:${urgent ? 'var(--danger)' : '#e2a93f'}" data-order="${esc(o.id)}"><div class="row between"><b>${esc(o.no)}</b><span class="row" style="gap:4px">${urgent ? `<span class="badge bad">${left < 0 ? '已過時間' : '快到時間'}</span>` : ''}${statusBadge(o)}${badge(o.payStatus, PAY_BADGE)}</span></div>${head(o)}
      ${o.slots.map((s, i) => `<div class="kv"><span>位置 ${i + 1}</span><b>${s.playerId ? esc(Orders.pname(s.playerId)) : s.invite ? `邀請中：${esc(Orders.pname(s.invite.playerId))} <button class="btn sm danger" data-act="uninvite" data-id="${esc(o.id)}" data-i="${i}">取消邀請</button>` : '<span class="badge warn">空位</span>'}</b></div>`).join('')}
      ${o.bounty && feat('hall') ? `<div class="kv"><span>懸賞加給</span><b>${money(o.bounty.amount)}${o.bounty.solo ? '・可單人' : ''}${o.bounty.note ? `・${esc(o.bounty.note)}` : ''}</b></div>` : ''}
      <div class="row" style="margin-top:12px">${act('assign', o, '直接指派')}${!feat('hall') ? '' : o.bounty ? act('withdraw', o, '收回懸賞', 'danger') : act('bounty', o, '發到搶單大廳', 'cream')}${det(o)}</div></article>`;
  }).join('') || '<p class="muted">每張單都有人了。</p>'}</div></section>
  ${confirmRequired() || waiting.length ? `<section style="margin-top:24px"><h3>待顧客確認（${waiting.length}）</h3><div class="grid">${waiting.map(o => `<article class="card stripe" data-order="${esc(o.id)}"><div class="row between"><b>${esc(o.no)}</b>${statusBadge(o)}</div>${head(o)}<div class="row" style="margin-top:12px">${det(o)}</div></article>`).join('') || '<p class="muted">沒有。</p>'}</div></section>` : ''}`;
};
UI.actions.uninvite = b => { if (isStaff()) act(() => rpc('cancel_invite', { p_order: b.dataset.id, p_slot: +b.dataset.i }), '已取消邀請'); };

/* ---------- 搶單大廳 ---------- */
/* 打手的大廳卡片（能不能接、扣抽成後可拿多少）由伺服器給 */
const Hall = {
  staffList() { return Store.list('orders').filter(o => Orders.isBounty(o)).sort((a, b) => Orders.startsAt(a) - Orders.startsAt(b)); },
  cards() { return !feat('hall') ? [] : Store.query('hall', () => rpc('hall_list', { p_club: Store.settings().clubId })); },
  actionable() { return (Hall.cards() || []).filter(c => c.invited || (!c.mine && c.open_count > c.inviting.length && !c.blocked)).map(c => c.order_id); },
  seen(pid) { try { return JSON.parse(Store.pref('hall:' + pid) || '[]'); } catch (e) { return []; } },
  unread(pid) { const s = Hall.seen(pid); return Hall.actionable().filter(id => !s.includes(id)).length; }
};
const hallButton = id => (act_, label, cls = '') => `<button class="btn sm ${cls}" data-act="${act_}" data-id="${esc(id)}">${label}</button>`;
function hallShell(c, { gain, bonus, acts, people }) {
  return `<article class="card stripe bounty" data-order="${esc(c.id)}" style="--stripe:#d9604c"><div class="row between"><b>${esc(c.plan)}</b>${c.amount ? `<span class="tag cream">懸賞 +${money(c.amount)}</span>` : ''}</div>
    <div class="kv"><span>子方案</span><b>${esc(c.sub)} × ${esc(c.qty)}</b></div><div class="kv"><span>時間</span><b>${esc(c.when)}</b></div><div class="kv"><span>時數</span><b>${longBadge(c.isLong)} ${durText(c.hours, c.hoursMin)}</b></div>
    ${gain}<div class="kv"><span>懸賞加給</span><b>${money(bonus)}</b></div>
    <div class="kv"><span>人數</span><b>${esc(people)}</b></div>${c.note ? `<p class="small" style="margin:8px 0 0">「${esc(c.note)}」</p>` : ''}
    <div class="row" style="margin-top:12px">${acts}</div></article>`;
}
const peopleText = (taken, inviting, need, size) => (taken.length ? `${taken.join('、')}已接，還缺 ${need} 人${inviting.length ? `（邀請中：${inviting.join('、')}）` : ''}` : `需要 ${size} 人，目前沒人接`);
function playerHallCard(h) {
  const b = hallButton(h.order_id), free = h.open_count - h.inviting.length;
  let acts = '';
  if (h.invited) acts = h.blocked ? `<p class="err">${esc(h.blocked)}</p>${b('inv-no', '婉拒', 'danger')}` : b('inv-yes', '接受') + b('inv-no', '婉拒', 'danger');
  else if (h.mine) acts = `<span class="small muted">你已接下，等隊友</span>${b('op-quit', '退單', 'danger')}`;
  else if (free <= 0) acts = '<span class="small muted">位置已滿或邀請中</span>';
  else if (h.blocked) acts = `<button class="btn sm" disabled>${esc(h.blocked)}</button>`;
  else if (h.team_size === 1) acts = b('claim', TH('btn.claim'));
  else if (free === 2) acts = b('claim', '我先接，等隊友') + b('claim-mate', '帶隊友一起接', 'ghost') + (h.solo ? b('claim-solo', `我單獨接整單（可拿 ${money(h.solo_take_home)}）`, 'cream') : '');
  else acts = b('claim', '我來補位');
  const when = startText({ date: h.play_date, start: hourLabel(h.start_hour) });
  return hallShell({ id: h.order_id, plan: h.plan_name, sub: h.sub_name, qty: h.qty, hours: h.hours, isLong: h.is_long, hoursMin: h.hours_min, when, amount: h.bounty_amount, note: h.note },
    { gain: `<div class="kv"><span>這個位置可拿</span><b class="price">${money(h.take_home)}</b></div><p class="small muted" style="margin:0">已扣抽成</p>`, bonus: h.bonus, acts, people: peopleText(h.taken_by, h.inviting, h.open_count, h.team_size) });
}
function staffHallCard(o) {
  const b = hallButton(o.id);
  const taken = o.slots.filter(s => s.playerId).map(s => Orders.pname(s.playerId)), inviting = o.slots.filter(s => s.invite).map(s => Orders.pname(s.invite.playerId));
  return hallShell({ id: o.id, plan: o.planName, sub: o.subName, qty: o.qty, hours: o.hours, isLong: o.isLong, hoursMin: o.hoursMin, when: startText(o), amount: o.bounty.amount, note: o.bounty.note },
    { gain: `<div class="kv"><span>每個位置金額</span><b>${o.slots.map(s => money(s.amount)).join('／')}</b></div>`, bonus: o.bounty.amount, people: peopleText(taken, inviting, o.slots.filter(s => !s.playerId).length, o.teamSize),
      acts: `${b('op-withdraw', '收回懸賞', 'danger')}${b('op-assign', '直接指派')}<button class="btn sm soft" data-act="detail" data-id="${esc(o.id)}">詳情</button>` });
}
PANELS.hall = el => {
  const isPlayer = roleNow() === 'player';
  const cards = isPlayer ? Hall.cards() : Hall.staffList();
  const head = `<h2>搶單大廳</h2><p class="small muted">${isPlayer ? '先按先得。開始之前都可以退單。' : '打手看到的懸賞列表。'}</p>`;
  if (!cards) { el.innerHTML = head + loading; return; }
  const invites = isPlayer ? cards.filter(c => c.invited) : [];
  const rest = cards.filter(c => !invites.includes(c)), draw = isPlayer ? playerHallCard : staffHallCard;
  el.innerHTML = `${head}${isPlayer ? Overdue.playerHTML() : ''}${invites.length ? `<h3>隊友邀請（${invites.length}）</h3><div class="grid" style="margin-bottom:22px">${invites.map(draw).join('')}</div>` : ''}
  <div class="grid">${rest.map(draw).join('') || '<div class="card empty">目前沒有懸賞單。</div>'}</div>`;
  if (isPlayer) Store.setPref('hall:' + meId(), JSON.stringify(Hall.actionable()));
};
const asPlayer = fn => b => { if (roleNow() === 'player') fn(b.dataset.id); };
const hallCardOf = id => (Hall.cards() || []).find(c => c.order_id === id);
UI.actions.claim = asPlayer(id => {
  const h = hallCardOf(id);
  if (!h) return;
  const fn = h.team_size === 1 ? 'claim_slot' : h.open_count === 2 ? 'claim_and_wait' : 'fill_slot';
  act(() => rpc(fn, { p_order: id }), '接單成功！');
});
UI.actions['claim-solo'] = asPlayer(async id => {
  if (await UI.ask({ title: '單獨接整單', text: '確定一個人完成整張雙護單嗎？金額全部歸你。', ok: '我單獨接' })) act(() => rpc('claim_solo', { p_order: id }), '整張單是你的了！');
});
UI.actions['claim-mate'] = asPlayer(async id => {
  const h = hallCardOf(id), pid = meId();
  let busy;
  try { busy = await rpc('busy_hours', { p_club: Store.settings().clubId, p_date: h.play_date }); } catch (e) { return UI.toast(errText(e), 'bad'); }
  /* 在班、沒撞單的其他打手；最後能不能邀請由伺服器判斷 */
  const mates = activePlayers().filter(p => { const r = Orders.shiftRange(p, h.play_date); return p.id !== pid && r && h.start_hour >= r[0] && h.start_hour < r[1] && !Orders.busyHit(busy, p.id, h.start_hour, h.start_hour + h.reserved_hours); });
  if (!mates.length) return UI.toast('這個時段沒有其他人有空，可以先接等隊友', 'bad');
  UI.modal({
    title: '帶隊友一起接',
    body: `<label class="f">邀請哪位隊友<select id="mt-id">${mates.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label><p class="small muted">對方要在搶單大廳按接受。</p><p class="err" id="mt-err" role="alert"></p>`,
    foot: '<button class="btn soft" data-close>取消</button><button class="btn" id="mt-ok">接單並邀請</button>',
    onMount: m => $('#mt-ok', m).addEventListener('click', async () => {
      const mate = $('#mt-id', m).value;
      if (await act(() => rpc('invite_teammate', { p_order: id, p_mate: mate }), '已接單，等隊友回覆', $('#mt-err', m))) after();
    })
  });
});
UI.actions['inv-yes'] = asPlayer(id => act(() => rpc('respond_invite', { p_order: id, p_accept: true }), '組隊成功！'));
UI.actions['inv-no'] = asPlayer(id => act(() => rpc('respond_invite', { p_order: id, p_accept: false }), '已婉拒'));
UI.actions['op-quit'] = b => OrderUI.op('quit', b.dataset.id);
UI.actions['op-withdraw'] = b => OrderUI.op('withdraw', b.dataset.id);
UI.actions['op-assign'] = b => OrderUI.op('assign', b.dataset.id);
