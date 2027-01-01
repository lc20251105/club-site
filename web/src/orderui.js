/* 訂單詳情（各身分共用）、付款／結單回報、顧客確認、爭議、小費、通知 */
const Notices = {
  /* 前台只看「顧客」通知，後台看員工身分的通知 */
  mine() { const staff = APP === 'admin'; return Store.list('notices').filter(n => (n.audience === 'customer') !== staff); }
};
const roleNow = () => (UI.session() || {}).role;
const meId = () => (UI.session() || {}).id;
const isStaff = () => ['boss', 'cs', 'accountant'].includes(roleNow());
/* 目前畫面的身分在權限表上有沒有其中一頁（老闆一律有）。按鈕顯示用；能不能做由資料庫決定 */
const allow = (...pages) => { const r = roleNow(); return r === 'boss' || ((r === 'cs' || r === 'accountant') && pages.some(p => permOn(Store.settings().perms, r, p))); };
/* 處理訂單（編輯、裁定、接力、逾時、退款）：有「訂單管理」，或客服身分有「派單台」 */
const canHandle = () => allow('orders') || (roleNow() === 'cs' && allow('dispatch'));
/* 指派、發到大廳、收回、取消邀請 */
const canMove = () => allow('dispatch', 'orders', 'hall');
const seesMoney = () => allow('ledger', 'pending', 'export');
/* 顧客頁的代客儲值、退現金、調整餘額、延長期限：要同時有「顧客」和「待確認收款」 */
const canWallet = () => allow('customers') && allow('pending');
function canView(o) {
  const r = roleNow();
  if (!o || !r) return false;
  if (r === 'customer') return o.customerId === meId();
  if (r === 'player') return Orders.involved(o, meId()) || Orders.isBounty(o);
  return true;
}
const myRating = (orderId, pid) => Store.list('reviews').find(r => r.orderId === orderId && r.playerId === pid);
/* 這張單上還沒評分的打手 */
const toRate = o => (feat('ratings') && o.status === '已結單' ? Orders.holders(o).filter(pid => !myRating(o.id, pid)) : []);
const myRatingsHTML = o => Orders.holders(o).map(pid => myRating(o.id, pid)).filter(Boolean).map(r => `<div class="card my-rating"><b>${esc(Orders.pname(r.playerId))}</b>${scoreItems().map(([k, label]) => kv(esc(label), esc(r[k]))).join('')}${r.comment ? `<p class="small" style="margin:6px 0 0">${esc(r.comment)}</p>` : ''}</div>`).join('');
const rateForm = pid => `<fieldset class="rate stack" data-rate="${esc(pid)}"><legend>${TH('rating.name')}：<b>${esc(Orders.pname(pid))}</b></legend>
  <div class="form-grid">${scoreItems().map(([k, label]) => `<label class="f">${esc(label)}<select data-k="${k}"><option value="">未填</option>${[5, 4, 3, 2, 1].map(n => `<option value="${n}">${n} 分</option>`).join('')}</select></label>`).join('')}</div>
  <label class="f">意見給予（可不填寫）<textarea maxlength="500"></textarea></label></fieldset>`;
const shots = (images, label) => (images && images.length ? `<div class="shots">${images.map((path, i) => `<button class="shot" data-act="zoom" data-label="${esc(label)} ${i + 1}"><img data-shot="${esc(path)}" alt="${esc(label)} ${i + 1}"></button>`).join('')}</div>` : '');
UI.actions.zoom = b => { const src = $('img', b).src; UI.modal({ title: b.dataset.label, wide: true, body: '<img class="zoomed" alt="">', onMount: m => { $('.zoomed', m).src = src; } }); };
const after = id => { UI.closeAll(); if (id) OrderUI.detail(id); };
const kv = (k, v, cls = '') => `<div class="kv ${cls}"><span>${k}</span><b>${v}</b></div>`;
const RESULT_FIELDS = { actual_value: 'report.valueLabel', big_red: 'report.redLabel' };
const reportResult = r => Object.entries(RESULT_FIELDS).map(([k, key]) => (r.result[k] === undefined || r.result[k] === '' ? '' : kv(TH(key), esc(r.result[k])))).join('');
const uploadShots = (orderId, images) => Promise.all(images.map(u => Files.upload('order-shots', `${Store.settings().clubId}/${orderId}`, u)));

const OrderUI = {
  detail(id) {
    const o = Orders.get(id);
    if (!canView(o)) return UI.toast('沒有權限查看這張訂單', 'bad');
    const r = roleNow(), c = Store.get('customers', o.customerId) || {};
    const mine = r === 'player' ? Relay.myPart(o, meId()) : null;
    const contactOk = !['待確認', '已取消'].includes(o.status);
    let money_ = '';
    if (r === 'customer') {
      money_ = `${slotLines(o)}${feeLines(o)}${o.addons.map(a => kv(`加購：${esc(a.name)}`, money(a.price))).join('')}
        ${kv('應付金額', money(o.due), 'total')}${o.wallet ? kv('付款方式', esc(payText(o))) : ''}${kv('付款狀態', payBadge(o))}${!reportOn() && owes(o) ? sendSlip('pay.intro') : ''}${o.payReport ? kv('我的付款回報', esc(o.payReport)) : ''}${shots(o.payImages, '付款截圖')}${o.tips.map(t => kv('我給的小費', `${money(t.amount)} ${t.status === '待確認' ? '（會計確認中）' : '（已送達）'}`)).join('')}`;
    } else if (r === 'player') {
      money_ = mine ? `${kv(mine.relayed ? '位置金額（接力依比例分）' : '我的位置金額', money(mine.amount))}${mine.relayed && mine.got ? kv('我分到的金額', money(mine.got)) : ''}${mine.designateFee ? kv(`其中指定費（${esc(Orders.pname(mine.designatedId))}）`, `+${money(mine.designateFee)}`, 'fee') : ''}${mine.commissionPct == null ? '' : kv('俱樂部抽成', `${esc(mine.commissionPct)}%${mine.got ? `（${money(mine.clubCut)}）` : ''}`)}${mine.designateFee && !mine.feeCommissioned ? '<p class="small muted fee-exempt">這張單的指定費不抽成，全額給打手。</p>' : ''}${kv('懸賞加給', money(mine.bonus), 'bonus')}${kv('顧客小費', money(mine.tipShare), 'custtip')}${mine.extra ? kv('其他加給', money(mine.extra)) : ''}${kv('我的分潤', mine.got ? money(mine.playerShare) : '待收款', 'total')}` : '<p class="small muted">接受邀請後就能看到你的金額。</p>';
    } else {
      const full = seesMoney();
      money_ = `${o.slots.map((s, i) => kv(`位置 ${i + 1}・${esc(s.playerId ? Orders.slotMembers(s).map(Orders.pname).join('→') : '未定')}`, full && s.relay.length ? `${money(s.amount)}・接力分潤合計 ${money(s.playerShare)}` : full ? `${money(s.amount)}・抽 ${esc(s.playerId ? s.commissionPct : o.baseRate)}%・分潤 ${s.playerId ? money(s.playerShare) : '待指派'}${s.designateFee && !s.feeCommissioned ? `（指定費 ${money(s.feeExempt || s.designateFee)} 不抽成）` : ''}` : money(s.amount))).join('')}${feeLines(o, '（含在位置金額內）')}${o.addons.map(a => kv(`加購：${esc(a.name)}`, money(a.price))).join('')}
        ${full ? kv('應收／實收', `${money(o.due)}／${money(o.received)}`) : kv('應收', money(o.due))}${o.wallet ? kv('付款方式', esc(payText(o))) : ''}${kv('付款狀態', badge(o.payStatus, PAY_BADGE))}${o.payReport ? kv('顧客回報', esc(o.payReport)) : ''}${shots(o.payImages, '付款截圖')}
        ${kv('懸賞加給', money(o.bonus), 'bonus')}${full ? kv('顧客小費', `${money(o.custTip)}${o.tips.some(t => t.status === '待確認') ? `（另有 ${money(sumOf(o.tips.filter(t => t.status === '待確認'), 'amount'))} 待確認）` : ''}`, 'custtip') : ''}`;
    }
    const team = o.slots.map((s, i) => `<div class="slotline">${s.playerId ? `<span class="ava sm">${avatarSVG(Store.get('players', s.playerId) || { name: '' })}</span><span><b>${esc(Orders.slotMembers(s).map(Orders.pname).join(' → '))}</b><br><span class="small muted">位置 ${i + 1}${s.relay.length ? '・接力' : r === 'customer' || !s.source ? '' : `・${esc(s.source)}`}</span></span>` : `<span class="ava sm">${brandMark()}</span><span><b>${s.invite ? `邀請中：${esc(Orders.pname(s.invite.playerId))}` : '尚未安排'}</b><br><span class="small muted">位置 ${i + 1}</span></span>`}</div>`).join('');
    const rep = o.report ? `<h4 class="sec">打手回報</h4>${kv('回報人', esc(Orders.pname(o.report.by)))}${kv('實際完成', esc(o.report.actual))}${reportResult(o.report)}${o.report.note ? kv('備註', esc(o.report.note)) : ''}${shots(o.report.images, '結算畫面')}` : '';
    const dis = o.dispute ? `<h4 class="sec">爭議</h4>${kv('顧客說明', esc(o.dispute.reason))}${shots(o.dispute.images, '顧客截圖')}${o.dispute.result ? `${kv('裁定', `${esc(o.dispute.result)}（${esc(o.dispute.by)}）`)}${kv('處理說明', esc(o.dispute.note))}` : kv('裁定', '客服處理中')}` : '';
    const btn = (op, label, cls = '') => `<button class="btn sm ${cls}" data-op="${op}">${label}</button>`;
    const acts = [];
    if (r === 'customer') {
      if (o.status === '待顧客確認') acts.push(btn('confirm', TH('btn.confirm')), btn('problem', '有問題，找客服', 'danger'));
      if (reportOn() && owes(o)) acts.push(btn('pay', TH('btn.reportPay')));
      if (!reportOn() && owes(o)) acts.push(lineCta(slipText(o)));
      if (reportOn() && o.payStatus === '已回報' && lineHref()) acts.push(lineLink(slipText(o), '開啟官方 LINE', 'btn sm soft'));
      if (o.status === '已結單') { if (toRate(o).length) acts.push(btn('review', '填評分表', 'cream')); if (feat('tips') && o.slots.some(s => s.playerId)) acts.push(btn('tip', '給小費', 'cream')); }
      if (canReportIssue(o)) acts.push(btn('issue', '回報問題', 'soft'));
      if (canSelfCancel(o)) acts.push(btn('cancel', '取消訂單', 'danger'));
    } else if (r === 'player') {
      if (mine && o.status === '已排定') acts.push(btn('start', '開始'));
      const late = mine && mine.holder && Overdue.due(o.id, mine.idx);
      if (late) acts.push(btn('extend', '還沒打完，繼續打', 'ghost'));
      if (mine && mine.holder && (o.status === '進行中' || (late && o.status === '已排定'))) acts.push(btn('done', TH('btn.reportDone'), 'cream'));
      if (rule('player_can_quit') && mine && mine.holder && !mine.relayed && !late && ['待確認', '已排定'].includes(o.status)) acts.push(btn('quit', '退單', 'danger'));
    } else {
      if (canMove() && o.status === '待確認' && o.slots.some(s => !s.playerId)) acts.push(btn('assign', '直接指派'), ...(!feat('hall') ? [] : [o.bounty ? btn('withdraw', '收回懸賞', 'danger') : btn('bounty', '發到搶單大廳', 'cream')]));
      if (canHandle()) {
        if (o.status === '有爭議') acts.push(btn('resolve', '裁定爭議'));
        acts.push(btn('edit', '編輯訂單', 'soft'));
      }
      if (OrderUI.canRefund(o)) acts.push(btn('refund', '退款並取消', 'danger'));
      if (r === 'boss' && OrderUI.deletable(o)) acts.push(btn('delete', '刪除訂單', 'danger'));
    }
    const state = r === 'customer' && Orders.isBounty(o) ? badge('待確認', ORDER_BADGE) : statusBadge(o);
    UI.modal({
      title: `訂單 ${o.no}`, wide: true,
      body: `<div class="row between"><b>${esc(o.planName)}</b><span class="row" style="gap:4px">${longBadge(o.isLong)}${state}</span></div>
        ${o.status === '待顧客確認' ? `<p class="small auto-note">打手回報打完了，顧客 ${esc(Store.settings().autoHours)} 小時沒動作會自動完成。</p>` : ''}
        ${r === 'customer' ? rateInvite(o) + paidNote(o) + lateNote(o) : ''}
        ${kv('子方案', `${esc(o.subName)} × ${esc(o.qty)}${esc(o.unit)}`)}${kv('時間', `${esc(startText(o))}・${r === 'customer' ? durText(o.hours, o.hoursMin) : staffDur(o)}`)}
        ${o.isLong ? `<p class="small">${r === 'customer' ? `${LONG_NOTE}。` : '長單：目前只保留第一段時段，後續場次請客服與顧客另外約。'}</p>` : ''}
        ${o.flash && r !== 'player' ? kv('優惠', flashPaid(o)) : ''}
        ${ruleBox(o.rules)}
        ${r === 'customer' ? '' : kv('顧客', esc(c.nick))}
        ${r === 'customer' || (r === 'player' && (!contactOk || !rule('player_sees_contact'))) ? '' : `${kv('遊戲 ID', esc(c.gameId))}${kv('LINE ID', esc(c.line || '—'))}`}
        ${isStaff() ? kv('手機', esc(fmtPhone(c.phone))) : ''}
        ${o.note && r !== 'player' ? kv('備註', esc(o.note)) : ''}
        <h4 class="sec">打手（${esc(o.teamSize)} 人）</h4><div class="team">${team}</div>
        ${r === 'customer' ? '' : Relay.html(o)}<h4 class="sec">金額</h4>${money_}${rep}${dis}${r === 'customer' && myRatingsHTML(o) ? `<h4 class="sec">我填的評分</h4><div class="stack">${myRatingsHTML(o)}</div>` : ''}
        <h4 class="sec">時間軸</h4><ol class="timeline">${o.timeline.map(t => `<li><span class="small muted">${esc(fmtStamp(t.at))}・${esc(t.by)}</span><br>${esc(t.text)}</li>`).join('')}</ol>`,
      foot: acts.join('') || '<button class="btn soft" data-close>關閉</button>',
      onMount: m => {
        Relay.mount(m, o);
        m.addEventListener('click', e => {
          const b = e.target.closest('[data-op]');
          if (!b) return;
          const slot = +b.dataset.slot;
          if (b.dataset.op === 'contrib-save') return Relay.save(o.id, slot, m);
          if (b.dataset.op === 'relay-add') return Relay.add(o.id, slot);
          if (b.dataset.op === 'relay-remove') return Relay.remove(o.id, slot);
          OrderUI.op(b.dataset.op, o.id);
        });
      }
    });
  },

  async op(op, id) {
    const o = Orders.get(id), r = roleNow();
    if (!canView(o)) return;
    if (r === 'customer') {
      if (op === 'pay') return OrderUI.pay(id);
      if (op === 'confirm') { if (await act(() => rpc('confirm_done', { p_order: id }), '已確認完成，謝謝老闆！')) { after(); OrderUI.feedback(id); } return; }
      if (op === 'problem') return OrderUI.problem(id);
      if (op === 'issue') return OrderUI.issue(id);
      if (op === 'review') return OrderUI.feedback(id, { tip: false });
      if (op === 'tip') return OrderUI.feedback(id, { review: false });
      if (op === 'cancel' && o.status === '待確認' && !paidLock(o)) {
        if (await UI.ask({ title: '取消訂單', text: `確定取消 ${o.no}？${reportOn() ? '' : '如果已經匯款，請聯絡客服退款。'}`, ok: '取消訂單', danger: true })) { await act(() => rpc('cancel_order', { p_order: id }), '訂單已取消'); after(); }
      }
    } else if (r === 'player') {
      if (op === 'start') { if (await act(() => rpc('start_order', { p_order: id }), '出發！')) after(id); return; }
      if (op === 'done') return OrderUI.report(id);
      if (op === 'extend') { const part = Relay.myPart(o, meId()); return part && Overdue.extend(id, part.idx); }
      if (op === 'quit' && await UI.ask({ title: '退單', text: `確定退出 ${o.no}？${feat('hall') ? '這個位置會回到搶單大廳，客服會收到通知。' : '客服會收到通知並重新安排。'}`, ok: '退單', danger: true })) {
        await act(() => rpc('withdraw_slot', { p_order: id }), '已退單');
        after();
      }
    } else {
      if (['assign', 'bounty', 'withdraw'].includes(op) && !canMove()) return;
      if (op === 'assign') return Dispatch.assign(id);
      if (op === 'bounty') return Dispatch.post(id);
      if (op === 'withdraw') { if (await act(() => rpc('recall_from_hall', { p_order: id }), '已收回懸賞')) after(id); return; }
      if (op === 'refund') return OrderUI.refund(id);
      if (!canHandle()) return;
      if (op === 'edit') return Admin.edit(id);
      if (op === 'resolve') return OrderUI.resolve(id);
      if (op === 'delete') return OrderUI.remove(id);
    }
  },

  /* 只是決定要不要顯示按鈕；能不能刪由資料庫決定 */
  deletable: o => o.status === '已取消' && o.payStatus === '未付款' && !o.wallet && !o.received && !o.tips.length && !o.payReport && !o.payImages.length,
  remove(id) {
    const o = Orders.get(id);
    if (roleNow() !== 'boss' || !o || !OrderUI.deletable(o)) return;
    UI.modal({
      title: '刪除訂單',
      body: `<div class="stack"><p style="margin:0">確定刪除 ${esc(o.no)}？訂單的內容、時間軸與通知會一起刪掉，<b>刪除後無法復原</b>。只會留下單號、金額、刪除者與時間。</p><label class="f">原因（選填，最多 100 個字）<input type="text" id="del-reason" maxlength="100" autocomplete="off"></label><p class="err" id="del-err" role="alert"></p></div>`,
      foot: '<button class="btn soft" data-close>先不要</button><button class="btn danger" id="del-ok">刪除訂單</button>',
      onMount: m => $('#del-ok', m).addEventListener('click', async () => {
        if (await act(() => rpc('delete_order', { p_order: id, p_reason: $('#del-reason', m).value }), '訂單已刪除', $('#del-err', m))) { UI.closeAll(); UI.refresh(); }
      })
    });
  },

  /* 只是決定要不要顯示按鈕；誰能退由資料庫決定（老闆；老闆打開 cs_refund 後，能處理訂單的員工也行） */
  canRefund: o => OrderUI.refundable(o) && (roleNow() === 'boss' || (canHandle() && rule('cs_refund') && (o.status !== '已結單' || rule('cs_cancel_closed')))),
  refundable: o => o.status !== '已取消' && (['已回報', '已收款'].includes(o.payStatus) || o.received > 0 || (o.wallet && !o.walletRefunded)),
  async refund(id) {
    const o = Orders.get(id);
    if (!o || !OrderUI.canRefund(o)) return;
    let paid;
    try { paid = (await rpc('refund_preview', { p_order: id })).paid; } catch (e) { return UI.toast(errText(e), 'bad'); }
    const tips = sumOf(o.tips.filter(t => t.status === '已收款'), 'amount');
    const steps = ['訂單改為「已取消」，付款狀態改為「已退款」，這張單不再計入營收、抽成與打手分潤。',
      o.wallet ? `儲值付款：<b>${money(o.due)}</b> 會自動退回顧客的儲值餘額，不用另外轉帳。` : '系統只做紀錄，不會自動轉帳。<b>匯款的款項請自行轉回給顧客</b>。'];
    if (!o.wallet && o.payStatus === '已回報') steps.push('顧客回報已付款、還沒確認收款，請先查帳確認錢有沒有進來。');
    if (o.status === '已結單') steps.push('這張單已經結單，<b>打手在這張單的分潤會從薪資移除</b>。');
    if (tips) steps.push(`顧客小費 ${money(tips)} 也會一起從打手薪資移除，要不要退給顧客請自行處理。`);
    UI.closeAll();
    UI.modal({
      title: `退款並取消 ${o.no}`,
      body: `<div class="stack"><ul id="rf-steps" style="margin:0;padding-left:1.2em">${steps.map(t => `<li>${t}</li>`).join('')}</ul>
        ${paid.length ? `<p class="err" id="rf-paid">注意：${esc(paid.join('、'))} 這個月的薪資已標記發放，發放紀錄不會自動更改，薪資頁可能顯示「多發」，請自行核對差額。</p>` : ''}
        <label class="f">原因（選填，最多 100 個字，顧客看得到）<input type="text" id="rf-reason" maxlength="100" autocomplete="off"></label><p class="err" id="rf-err" role="alert"></p></div>`,
      foot: '<button class="btn soft" data-close>先不要</button><button class="btn danger" id="rf-ok">確定退款並取消</button>',
      onMount: m => $('#rf-ok', m).addEventListener('click', async () => {
        if (await act(() => rpc('refund_and_cancel', { p_order: id, p_reason: $('#rf-reason', m).value }), '已退款並取消', $('#rf-err', m))) after(id);
      })
    });
  },

  pay(id) {
    const o = Orders.get(id);
    if (!reportOn()) return;
    const href = lineHref(slipText(o));
    UI.modal({
      title: '回報付款',
      body: `<div class="stack"><p style="margin:0">訂單 ${esc(o.no)}・應付 <b>${money(o.due)}</b></p><p class="small pl" style="margin:0">${TH('report.intro', { line: `<b>${esc(Store.settings().lineId || '')}</b>` })}</p><label class="f">末五碼或備註（選填）<input id="rp-text" maxlength="60" placeholder="例如：末五碼 12345"></label>
        <label class="f">付款截圖（選填，最多 3 張）<input type="file" accept="image/*" multiple></label><div class="picked"></div><p class="err" id="rp-err" role="alert"></p></div>`,
      foot: `<button class="btn soft" data-close>取消</button>${href ? `<a class="btn line-open" id="rp-ok" href="${esc(href)}" target="_blank" rel="noopener">${TH('report.lineButton')}</a>` : `<button class="btn" id="rp-ok">${TH('report.button')}</button>`}`,
      onMount: m => {
        const images = OrderUI.picker(m, 3);
        /* 連結本身在點擊當下就開 LINE；這裡不能 preventDefault，回報在後面做 */
        $('#rp-ok', m).addEventListener('click', async e => {
          if (acting) return e.preventDefault();
          const v = $('#rp-text', m).value.trim() || '已匯款，明細傳至官方 LINE';
          if (await act(async () => rpc('report_payment', { p_order: id, p_text: v, p_images: await uploadShots(id, images) }), '收到！等會計確認', $('#rp-err', m))) after();
        });
      }
    });
  },

  /* 多張截圖選擇器：回傳目前已選的圖 */
  picker(m, max) {
    const images = [];
    const draw = () => { $('.picked', m).innerHTML = images.map((u, i) => `<span class="thumb"><img src="${esc(u)}" alt="截圖 ${i + 1}"><button class="iconbtn" data-rm="${i}" aria-label="移除截圖 ${i + 1}">${icon('close')}</button></span>`).join(''); };
    $('input[type=file]', m).addEventListener('change', async e => {
      for (const f of [...e.target.files]) {
        if (images.length >= max) { UI.toast(`最多 ${max} 張`, 'bad'); break; }
        try { images.push(await resizeImage(f, 640, 0.7)); } catch (err) { UI.toast('這個檔案讀不出圖片', 'bad'); }
      }
      e.target.value = '';
      draw();
    });
    m.addEventListener('click', e => { const b = e.target.closest('[data-rm]'); if (b) { images.splice(+b.dataset.rm, 1); draw(); } });
    return images;
  },

  report(id) {
    const o = Orders.get(id);
    UI.modal({
      title: '回報打完了',
      body: `<div class="stack">${ruleBox(o.rules)}${confirmRequired() ? '' : `<p class="small auto-note" style="margin:0">送出後訂單會直接結單，不需顧客確認。${Relay.missing(o) ? '這張是接力單，還有人沒填「打了多少」，請先填好再送出。' : ''}</p>`}<label class="f">實際局數／時數 *<input id="dn-actual" maxlength="30" value="${esc(`${o.qty} ${o.unit}`)}"></label>
        <label class="f">${TH('report.valueLabel')}（選填）<input id="dn-value" maxlength="40" placeholder="${TH('report.valuePh')}"></label>
        <label class="f">${TH('report.redLabel')}（選填）<input id="dn-red" type="number" min="0" max="999" step="1"></label>
        <label class="f">備註<textarea id="dn-note" maxlength="200" placeholder="${TH('report.notePh')}"></textarea></label>
        <label class="f">結算畫面截圖（${rule('report_shot_required') ? '必填，1–3 張' : '選填，最多 3 張'}）<input type="file" accept="image/*" multiple id="dn-file"></label><div class="picked"></div><p class="err" id="dn-err" role="alert"></p></div>`,
      foot: '<button class="btn soft" data-close>取消</button><button class="btn" id="dn-ok">送出回報</button>',
      onMount: m => {
        const images = OrderUI.picker(m, 3);
        $('#dn-ok', m).addEventListener('click', async () => {
          const actual = $('#dn-actual', m).value.trim();
          if (!actual) { $('#dn-err', m).textContent = '請填實際局數或時數'; return; }
          if (rule('report_shot_required') && !images.length) { $('#dn-err', m).textContent = '請至少上傳 1 張結算畫面截圖'; return; }
          const result = {}, value = $('#dn-value', m).value.trim(), red = $('#dn-red', m).value;
          if (value) result.actual_value = value;
          if (red !== '') result.big_red = Math.max(0, Math.round(+red));
          if (await act(async () => rpc('report_done', { p_order: id, p_actual: actual, p_note: $('#dn-note', m).value.trim(), p_images: await uploadShots(id, images), p_result: Object.keys(result).length ? result : null }), confirmRequired() ? '已回報，等顧客確認' : '已回報，訂單已結單', $('#dn-err', m))) after(id);
        });
      }
    });
  },

  problem(id) {
    UI.modal({
      title: '有問題，找客服',
      body: `<div class="stack"><label class="f">發生什麼事 *<textarea id="dp-reason" maxlength="300"></textarea></label><label class="f">附上你的截圖（選填，最多 3 張）<input type="file" accept="image/*" multiple></label><div class="picked"></div><p class="err" id="dp-err" role="alert"></p></div>`,
      foot: '<button class="btn soft" data-close>取消</button><button class="btn" id="dp-ok">送給客服</button>',
      onMount: m => {
        const images = OrderUI.picker(m, 3);
        $('#dp-ok', m).addEventListener('click', async () => {
          const reason = $('#dp-reason', m).value.trim();
          if (!reason) { $('#dp-err', m).textContent = '請寫下問題'; return; }
          if (await act(async () => rpc('raise_dispute', { p_order: id, p_reason: reason, p_images: await uploadShots(id, images) }), '已送給客服處理', $('#dp-err', m))) after(id);
        });
      }
    });
  },

  /* 結單後有問題（開關關閉時）：只通知客服與老闆，不改訂單 */
  issue(id) {
    UI.modal({
      title: '回報問題',
      body: `<div class="stack"><p class="small" style="margin:0">客服與老闆會收到通知，再和你聯絡。</p><label class="f">發生什麼事 *<textarea id="is-text" maxlength="300"></textarea></label><p class="err" id="is-err" role="alert"></p></div>`,
      foot: '<button class="btn soft" data-close>取消</button><button class="btn" id="is-ok">送出</button>',
      onMount: m => $('#is-ok', m).addEventListener('click', async () => {
        const text = $('#is-text', m).value.trim();
        if (!text) { $('#is-err', m).textContent = '請寫下問題'; return; }
        if (await act(() => rpc('report_issue', { p_order: id, p_text: text }), '已通知客服', $('#is-err', m))) after(id);
      })
    });
  },

  resolve(id) {
    const o = Orders.get(id);
    UI.modal({
      title: `裁定爭議 ${o.no}`,
      body: `<p><b>顧客說明：</b>${esc(o.dispute.reason)}</p>${shots(o.dispute.images, '顧客截圖')}<h4>打手回報</h4>${o.report ? shots(o.report.images, '結算畫面') : ''}<label class="f">處理說明 *<textarea id="rs-note" maxlength="300"></textarea></label><p class="err" id="rs-err" role="alert"></p>`,
      foot: '<button class="btn soft" data-close>取消</button><button class="btn danger" data-r="取消／退款">取消／退款</button><button class="btn" data-r="完成">判定完成</button>',
      onMount: m => $$('[data-r]', m).forEach(b => b.addEventListener('click', async () => {
        const note = $('#rs-note', m).value.trim();
        if (!note) { $('#rs-err', m).textContent = '請寫處理說明'; return; }
        if (await act(() => rpc('resolve_dispute', { p_order: id, p_result: b.dataset.r, p_note: note }), '已裁定', $('#rs-err', m))) after(id);
      }))
    });
  },

  /* 評分表＋小費（可只開其中一個） */
  feedback(id, { review = true, tip = true } = {}) {
    const o = Orders.get(id);
    if (!o || o.status !== '已結單') return;
    /* 依「位置、接手順序」列出每一位（與資料庫 add_tip 的順序相同） */
    const ids = o.slots.flatMap(Orders.slotMembers);
    const names = ids.filter(Boolean).map(x => Orders.pname(x));
    const rateIds = review ? toRate(o) : [];
    review = rateIds.length > 0;
    const methods = Store.settings().payments.filter(m => m.on);
    tip = tip && feat('tips') && names.length > 0 && methods.length > 0;
    if (!review && !tip) return;
    const duo = names.length >= 2;
    const reviewHTML = review ? `<p class="invite pl" style="margin:0">${TH('rating.invite')}</p><h4 style="margin:0">${TH('rating.title')}（填 1～5，5 為滿分）</h4>${rateIds.map(rateForm).join('')}` : '';
    const tipHTML = tip ? `<div class="tipbox stack"><div><b>給小費（全額給打手，不抽成）</b></div>
      ${duo ? `<div class="chips" style="margin:0"><button class="chip on" data-mode="even">${names.length === 2 ? '兩位平分' : '大家平分'}</button><button class="chip" data-mode="each">各自金額</button></div>` : ''}
      <div id="tp-even"><div class="chips" style="margin:0">${[[0, '不給'], ...rule('tip_choices').map(v => [v, money(v)]), [-1, '自訂']].map(([v, t], i) => `<button class="chip${i ? '' : ' on'}" data-amt="${v}">${t}</button>`).join('')}</div><label class="f" id="tp-custom-wrap" hidden>自訂金額<input type="number" min="1" id="tp-custom"></label></div>
      ${duo ? `<div id="tp-each" class="form-grid" hidden>${names.map((n, i) => `<label class="f">給 ${esc(n)}<input type="number" min="0" data-each="${i}" value="0"></label>`).join('')}</div>` : ''}
      <div id="tp-payinfo" class="stack" hidden><p class="small" style="margin:0">本次小費 <b class="price" id="tp-total"></b></p>
      <label class="f">付款方式<select id="tp-method">${methods.map(m => `<option value="${esc(m.id)}">${esc(m.name)}｜${esc(m.account)}</option>`).join('')}</select></label>
      <p class="small muted pl" style="margin:0">${TH('tip.intro', { line: esc(Store.settings().lineId || '') })}</p>${reportOn() ? '<label class="f">末五碼或備註（選填）<input id="tp-report" maxlength="60"></label>' : ''}</div></div>` : '';
    UI.modal({
      title: review && tip ? '評分與小費' : review ? '填評分表' : '給小費',
      body: `<div class="stack">${reviewHTML}${tipHTML}<p class="err" id="fb-err" role="alert"></p></div>`,
      foot: '<button class="btn soft" data-close>之後再說</button><a class="btn" id="fb-ok" role="button" tabindex="0">送出</a>',
      onMount: m => {
        let mode = 'even', amt = 0;
        const num = v => Math.max(0, Math.round(Number(v) || 0));
        /* 回傳每個位置分到多少 */
        const parts = () => {
          if (!tip) return [];
          const each = mode === 'each' ? $$('[data-each]', m).map(i => num(i.value)) : Orders.split(amt < 0 ? num($('#tp-custom', m).value) : amt, names.length);
          let k = 0;
          return ids.map(p => (p ? each[k++] : 0));
        };
        const draw = () => {
          if (!tip) return;
          const total = sumOf(parts(), x => x);
          $('#tp-payinfo', m).hidden = !total;
          $('#tp-total', m).textContent = money(total);
          /* 有小費金額時，送出鈕同時是開啟官方 LINE 的連結 */
          const ok = $('#fb-ok', m), href = total ? lineHref(`訂單 ${o.no} 小費 ${money(total)}，已匯款，附上明細`) : '';
          ok.textContent = href ? '送出並開啟官方 LINE' : '送出';
          if (href) Object.entries({ href, target: '_blank', rel: 'noopener' }).forEach(([k, v]) => ok.setAttribute(k, v));
          else ['href', 'target', 'rel'].forEach(k => ok.removeAttribute(k));
          $('#tp-custom-wrap', m).hidden = amt >= 0;
          $('#tp-even', m).hidden = mode !== 'even';
          if (duo) $('#tp-each', m).hidden = mode !== 'each';
        };
        m.addEventListener('click', e => {
          const a = e.target.closest('[data-amt]'), md = e.target.closest('[data-mode]');
          if (a) { amt = +a.dataset.amt; $$('[data-amt]', m).forEach(x => x.classList.toggle('on', x === a)); draw(); }
          if (md) { mode = md.dataset.mode; $$('[data-mode]', m).forEach(x => x.classList.toggle('on', x === md)); draw(); }
        });
        m.addEventListener('input', draw);
        $('#fb-ok', m).addEventListener('keydown', e => { if (!e.currentTarget.href && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.currentTarget.click(); } });
        $('#fb-ok', m).addEventListener('click', async e => {
          /* 檢查沒過就擋下連結（下面的檢查都在第一個 await 之前，來得及） */
          const err = t => { e.preventDefault(); $('#fb-err', m).textContent = t; };
          if (acting) return e.preventDefault();
          const p = parts(), total = sumOf(p, x => x);
          /* 整張沒動＝略過；填了就要四項都填 */
          const ratings = [];
          for (const box of $$('[data-rate]', m)) {
            const picked = $$('select', box).map(x => [x.dataset.k, x.value]), comment = $('textarea', box).value.trim();
            if (!comment && picked.every(x => !x[1])) continue;
            if (picked.some(x => !x[1])) return err(`${Orders.pname(box.dataset.rate)}：四項分數請都填，或整張留空`);
            ratings.push({ player_id: box.dataset.rate, ...Object.fromEntries(picked.map(([k, v]) => [k, +v])), comment });
          }
          if (!ratings.length && !total) return err(review ? '請填評分表，或按「之後再說」' : '請選擇小費金額');
          const tipArgs = total ? { p_order: o.id, p_parts: p, p_method: $('#tp-method', m).value, p_report: $('#tp-report', m) ? $('#tp-report', m).value.trim() || '已匯款，明細傳至官方 LINE' : '' } : null;
          if (await act(async () => {
            if (ratings.length) await rpc('add_ratings', { p_order: o.id, p_ratings: ratings });
            if (tipArgs) await rpc('add_tip', tipArgs);
          }, total ? '收到！小費等會計確認' : '感謝填寫！', $('#fb-err', m))) after();
        });
        draw();
      }
    });
  }
};

UI.actions.detail = b => OrderUI.detail(b.dataset.id);
UI.actions.report = b => OrderUI.pay(b.dataset.id);
UI.actions.op = b => OrderUI.op(b.dataset.op, b.dataset.id);

/* ---------- 通知 ---------- */
const markRead = ids => act(() => rpc('mark_notifications_read', { p_club: Store.settings().clubId, p_ids: ids }));
UI.actions.bell = () => {
  const list = Notices.mine();
  UI.modal({
    title: '通知',
    body: list.length ? `<div class="stack notices">${list.slice(0, 60).map(n => `<button class="pick notice${n.read ? '' : ' unread'}" data-nid="${esc(n.id)}"><span class="grow">${esc(n.text)}<br><span class="small muted">${esc(fmtStamp(n.at))}</span></span></button>`).join('')}</div>` : '<p class="empty">目前沒有通知</p>',
    foot: '<button class="btn soft" id="nt-all">全部標已讀</button>',
    onMount: m => {
      $('#nt-all', m).addEventListener('click', async () => {
        const ids = Notices.mine().filter(n => !n.read).map(n => n.id);
        if (!ids.length) return;
        await markRead(ids);
        $$('.notice', m).forEach(x => x.classList.remove('unread'));
      });
      $$('[data-nid]', m).forEach(b => b.addEventListener('click', async () => {
        const n = Store.list('notices').find(x => String(x.id) === b.dataset.nid);
        if (!n) return;
        if (!n.read) await markRead([n.id]);
        UI.closeAll();
        if (APP === 'admin') {
          const want = n.audience === 'owner' ? 'boss' : n.audience;
          if (UI.staffRoles().includes(want) && roleNow() !== want) UI.switchRole(want);
          if (!n.orderId) { if (roleNow() === 'boss') { Admin.tab = 'accounts'; UI.render(); } return; }
        }
        const o = n.orderId && Orders.get(n.orderId);
        /* 打手收到懸賞或邀請時，帶去搶單大廳 */
        if (roleNow() === 'player' && (!o || !Orders.members(o).includes(meId()))) { Admin.tab = 'hall'; UI.render(); }
        else if (o) OrderUI.detail(o.id);
      }));
    }
  });
};

/* ---------- 我的訂單（顧客） ---------- */
UI.pages.me = el => {
  const me = Store.me;
  if (!me) {
    el.innerHTML = `<div class="card center"><div class="success-badge">${brandMark()}</div><h2>我的訂單</h2><p class="muted pl">${TH('me.guest')}</p><button class="btn" data-act="login">登入</button></div>`;
    return;
  }
  const rank = o => (o.status === '待顧客確認' ? 0 : 1);
  const os = Store.list('orders').slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const active = os.filter(o => !isHistory(o)).sort((a, b) => rank(a) - rank(b));
  const history = os.filter(isHistory);
  const spent = sumOf(os, o => (o.payStatus === '已收款' ? o.due : 0) + sumOf(o.tips.filter(t => t.status === '已收款'), 'amount'));
  const c = me.customer;
  const b = (op, id, label, cls = '') => `<button class="btn sm ${cls}" data-act="op" data-op="${op}" data-id="${esc(id)}">${label}</button>`;
  const orderCard = o => `<article class="card stripe order-card${o.status === '待顧客確認' ? ' attention' : ''}" data-order="${esc(o.id)}"><div class="row between"><b>${esc(o.no)}</b><span class="row" style="gap:4px">${badge(o.status, ORDER_BADGE)}${payBadge(o)}</span></div>
    <div class="kv"><span>方案</span><b>${esc(o.planName)}・${esc(o.subName)} × ${esc(o.qty)}</b></div><div class="kv"><span>打手</span><b>${esc(teamNames(o))}</b></div>
    <div class="kv"><span>時間</span><b>${esc(startText(o))}</b></div><div class="kv"><span>時數</span><b>${durText(o.hours, o.hoursMin)}</b></div>${feeLines(o)}<div class="kv"><span>${o.slots.some(s => s.designateFee) ? '金額（含指定費）' : '金額'}</span><b>${money(o.due)}</b></div>
    ${o.status === '待顧客確認' && o.report ? `<p class="small" style="margin:10px 0 4px"><b>打手回報打完了</b>，請確認（${esc(Store.settings().autoHours)} 小時沒動作會自動完成）</p>${shots(o.report.images, '結算畫面')}` : ''}
    ${rateInvite(o)}${paidNote(o)}
    ${!reportOn() && owes(o) ? sendSlip('pay.intro') : ''}
    <div class="row" style="margin-top:12px">${o.status === '待顧客確認' ? b('confirm', o.id, '確認完成') + b('problem', o.id, '有問題，找客服', 'danger') : ''}
    ${reportOn() && owes(o) ? b('pay', o.id, '回報付款') : ''}${!reportOn() && owes(o) ? lineCta(slipText(o)) : ''}
    ${canSelfCancel(o) ? b('cancel', o.id, '取消訂單', 'danger') : ''}
    ${o.status === '已結單' ? (toRate(o).length ? b('review', o.id, '填評分表', 'cream') : '') + (feat('tips') && o.slots.some(s => s.playerId) ? b('tip', o.id, '給小費', 'cream') : '') : ''}
    ${canReportIssue(o) ? b('issue', o.id, '回報問題', 'soft') : ''}
    <button class="btn sm soft" data-act="detail" data-id="${esc(o.id)}">詳情</button></div></article>`;
  const section = (id, title, list, empty) => `<section id="${id}" class="me-sec"><h3>${title}（${list.length}）</h3><div class="grid">${list.map(orderCard).join('') || `<p class="empty">${empty}</p>`}</div></section>`;
  el.innerHTML = `${sectionHead('我的訂單', 'list', '<a class="btn sm" href="#booking">再約一單</a>')}
  <p class="muted small">${esc(c.nick)}・${esc(fmtPhone(c.phone))}</p>
  <div class="chips">${[['me-active', `進行中（${active.length}）`], ['me-history', `歷史訂單（${history.length}）`], ...(Wallet.card() ? [['my-wallet', '我的儲值']] : [])].map(([id, t]) => `<button class="chip" data-act="me-jump" data-to="${id}">${t}</button>`).join('')}</div>
  <div class="stats three"><div class="card stat"><span class="lab">累計消費</span><span class="num" id="me-spent">${money(spent)}</span></div><div class="card stat"><span class="lab">訂單數</span><span class="num">${os.length}</span></div><div class="card stat"><span class="lab">已完成</span><span class="num">${os.filter(o => o.status === '已結單').length}</span></div></div>
  ${os.length ? section('me-active', '進行中', active, '目前沒有進行中的訂單') + section('me-history', '歷史訂單', history, '還沒有已結單或已取消的訂單') : `<p class="empty">${TH('me.empty')}</p>`}
  ${Wallet.card()}`;
};
UI.actions['me-jump'] = b => { const t = document.getElementById(b.dataset.to); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
