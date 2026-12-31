/* 中途換打手（接力）：打了多少、比例與預估金額、客服／老闆加接手打手。實際金額一律由資料庫計算，這裡只做預覽。 */
const Relay = (() => {
  const OPEN = ['已排定', '進行中', '待顧客確認', '有爭議'];
  const fmtNum = v => String(Math.round(v * 100) / 100);
  /* 和資料庫 app.weighted_split 同一套：尾差給第一位；全沒填或合計 0 → 平分；未填算 0 */
  function weighted(total, ws) {
    let w = ws.map(v => (v == null ? 0 : Math.round(v * 100)));
    if (!w.some(v => v > 0)) w = w.map(() => 1);
    const sum = w.reduce((a, b) => a + b, 0), out = w.map(v => Math.floor(total * v / sum));
    out[0] += total - out.reduce((a, b) => a + b, 0);
    return out;
  }
  /* 指定費整筆給原打手（第一位），其餘依比例 */
  function amounts(slot, ws) {
    const fee = Math.min(slot.designateFee, slot.amount), out = weighted(slot.amount - fee, ws);
    out[0] += fee;
    return out;
  }
  const warning = slot => {
    if (!slot.relay.length || slot.relay.every(m => m.contribution != null) && slot.relay.some(m => m.contribution > 0)) return '';
    return slot.relay.some(m => m.contribution > 0) ? '接力單有人還沒填比例，未填的以 0 計算' : '接力單尚未填比例，將平分';
  };
  const missing = o => o.status !== '已取消' && o.slots.some(warning);
  const canEdit = (o, m) => {
    if (o.status === '已取消') return false;
    const r = roleNow();
    if (r === 'boss') return true;
    if (o.status === '已結單') return false;
    return r === 'cs' || (r === 'player' && m.playerId === meId());
  };
  const paidNotes = new Map();   // orderId -> 這次修改後要提醒的已發薪打手

  function historyHTML(o, idx) {
    const rows = o.contribLog.filter(x => x.idx === idx);
    if (roleNow() !== 'boss' || !rows.length) return '';
    const v = x => (x == null ? '未填' : fmtNum(x));
    return `<details class="relay-log" open><summary>修改紀錄（${rows.length}）</summary><ol class="timeline">${rows.map(x => `<li><span class="small muted">${esc(fmtStamp(x.at))}・${esc(x.by)}</span><br>位置 ${idx + 1}・${esc(Orders.pname(x.playerId))}：${v(x.from)} → ${v(x.to)}</li>`).join('')}</ol></details>`;
  }

  function slotHTML(o, slot, idx) {
    const r = roleNow(), manage = r === 'boss' || r === 'cs';
    const addable = feat('relay') && manage && slot.playerId && OPEN.includes(o.status) && slot.relay.length < rule('relay_max');
    if (!slot.relay.length) {
      return addable ? `<div class="row" style="margin-top:8px"><button class="btn sm ghost" data-op="relay-add" data-slot="${idx}">加入接手打手${o.teamSize === 2 ? `（位置 ${idx + 1}）` : ''}</button></div>` : '';
    }
    const mine = r === 'player' && slot.relay.some(m => m.playerId === meId());
    if (r === 'player' && !mine) return '';
    const warn = warning(slot), editable = slot.relay.some(m => canEdit(o, m));
    const rows = slot.relay.map((m, k) => `<div class="relay-row" data-member="${esc(m.playerId)}"><div class="row between"><b>${esc(Orders.pname(m.playerId))}</b><span class="small muted">${k ? '接手' : '原打手'}${m.note && r !== 'player' ? `・${esc(m.note)}` : ''}</span></div>
      <label class="f">打了多少（${TH('unit.contrib')}）<input type="number" min="0" step="0.01" inputmode="decimal" data-contrib="${esc(m.playerId)}" data-old="${m.contribution == null ? '' : esc(fmtNum(m.contribution))}" value="${m.contribution == null ? '' : esc(fmtNum(m.contribution))}"${canEdit(o, m) ? '' : ' disabled'} placeholder="未填"></label>
      <div class="small muted" data-est></div></div>`).join('');
    const money_ = seesMoney() ? `<div class="small">${slot.relay.map(m => `<div class="kv relay-money"><span>${esc(Orders.pname(m.playerId))}・抽 ${esc(m.commissionPct)}%</span><b>${m.got ? `分到 ${money(m.got)}・分潤 ${money(m.playerShare)}` : '待收款'}</b></div>`).join('')}</div>` : '';
    return `<div class="relay" data-relay="${idx}"><h4 class="sec">接力分配${o.teamSize === 2 ? `・位置 ${idx + 1}` : ''}</h4>
      ${warn ? `<p class="err relay-warn">${esc(warn)}</p>` : ''}${rows}
      <p class="small muted">位置金額 ${money(slot.amount)}，依各人打的數字比例分${slot.designateFee ? `（指定費 ${money(slot.designateFee)} 全給原打手，不參與比例）` : ''}。抽成依各人自己的比例。</p>${money_}
      <p class="err" data-relay-err role="alert"></p><div class="row">${editable ? `<button class="btn sm" data-op="contrib-save" data-slot="${idx}">儲存打了多少</button>` : ''}
      ${addable ? `<button class="btn sm ghost" data-op="relay-add" data-slot="${idx}">加入接手打手</button>` : ''}
      ${manage && !['已結單', '已取消'].includes(o.status) ? `<button class="btn sm danger" data-op="relay-remove" data-slot="${idx}">移除接手</button>` : ''}</div>${historyHTML(o, idx)}</div>`;
  }

  const html = o => {
    const paid = paidNotes.get(o.id);
    return `${paid ? `<p class="err" id="relay-paid">注意：${esc(paid.join('、'))} 這個月的薪資已標記發放，發放紀錄不會自動更改，請到薪資頁核對差額。</p>` : ''}${o.slots.map((s, i) => slotHTML(o, s, i)).join('')}`;
  };

  /* 邊打邊顯示比例與預估金額 */
  function mount(m, o) {
    $$('[data-relay]', m).forEach(box => {
      const slot = o.slots[+box.dataset.relay], inputs = $$('[data-contrib]', box);
      const draw = () => {
        const ws = inputs.map(i => (i.value === '' || !(+i.value >= 0) ? null : +i.value));
        const real = ws.map(v => v || 0), sum = real.reduce((a, b) => a + b, 0), parts = amounts(slot, ws);
        inputs.forEach((input, k) => {
          const member = slot.relay[k];
          let text = `占 ${fmtNum(sum ? real[k] / sum * 100 : 100 / inputs.length)}%・位置金額約分到 ${money(parts[k])}`;
          if (roleNow() === 'player' && member.playerId === meId() && member.commissionPct != null) {
            const exempt = k === 0 && !member.feeCommissioned ? Math.min(slot.designateFee, parts[k]) : 0;
            text += `・扣抽成後約 ${money(parts[k] - Math.round((parts[k] - exempt) * member.commissionPct / 100))}`;
          }
          $('[data-est]', input.closest('.relay-row')).textContent = text;
        });
      };
      box.addEventListener('input', draw);
      draw();
    });
  }

  async function save(id, idx, m) {
    const box = $(`[data-relay="${idx}"]`, m), err = $('[data-relay-err]', box);
    const changed = $$('[data-contrib]', box).filter(i => !i.disabled && i.value !== i.dataset.old);
    if (!changed.length) { err.textContent = '沒有改任何數字'; return; }
    if (changed.some(i => i.validity.badInput || (i.value !== '' && !(+i.value >= 0 && Math.abs(Math.round(+i.value * 100) - +i.value * 100) < 1e-6)))) { err.textContent = '請填 0 以上的數字，最多 2 位小數'; return; }
    const paid = new Set();
    const ok = await act(async () => {
      for (const i of changed) {
        const r = await rpc('set_contribution', { p_order: id, p_slot: idx, p_player: i.dataset.contrib, p_value: i.value === '' ? null : +i.value });
        ((r && r.paid) || []).forEach(n => paid.add(n));
      }
    }, '已儲存', err);
    if (!ok) return;
    if (paid.size) paidNotes.set(id, [...paid]); else paidNotes.delete(id);
    after(id);
  }

  function add(id, idx) {
    const o = Orders.get(id);
    if (!o || !['boss', 'cs'].includes(roleNow())) return;
    const free = activePlayers().filter(p => !Orders.involved(o, p.id));
    UI.modal({
      title: `加入接手打手 ${o.no}`,
      body: `<div class="stack"><p style="margin:0">原打手 <b>${esc(Orders.pname(o.slots[idx].playerId))}</b> 留在單上；接手的人負責回報結單。</p>
        <label class="f">接手打手<select id="rl-player"><option value="">請選擇</option>${free.map(p => `<option value="${esc(p.id)}"${Overdue.optionAttr(p.id)}>${esc(p.name)}${Orders.clash(o, p.id) ? '（該時段有單）' : ''}${Overdue.optionText(p.id)}</option>`).join('')}</select></label>
        <label class="f">備註（選填，顧客看不到）<input id="rl-note" maxlength="100"></label><p class="err" id="rl-err" role="alert"></p></div>`,
      foot: '<button class="btn soft" data-close>取消</button><button class="btn" id="rl-ok">加入</button>',
      onMount: m => $('#rl-ok', m).addEventListener('click', async () => {
        const player = $('#rl-player', m).value;
        if (!player) { $('#rl-err', m).textContent = '請選擇打手'; return; }
        if (await act(() => rpc('add_relay', { p_order: id, p_slot: idx, p_player: player, p_note: $('#rl-note', m).value.trim() }), '已加入接手打手', $('#rl-err', m))) after(id);
      })
    });
  }

  async function remove(id, idx) {
    const o = Orders.get(id), last = o && o.slots[idx].relay[o.slots[idx].relay.length - 1];
    if (!last || !await UI.ask({ title: '移除接手', text: `確定移除 ${Orders.pname(last.playerId)}？位置會還給前一位打手。`, ok: '移除', danger: true })) return;
    if (await act(() => rpc('remove_relay', { p_order: id, p_slot: idx }), '已移除接手打手')) after(id);
  }

  /* 某位打手在這張單上的那一份（接力與否都用同一個形狀） */
  function myPart(o, pid) {
    for (const [i, s] of o.slots.entries()) {
      const k = s.relay.findIndex(m => m.playerId === pid);
      if (k >= 0) return { ...s.relay[k], idx: i, amount: s.amount, designateFee: k ? 0 : s.designateFee, designatedId: pid, holder: s.playerId === pid, relayed: true };
      if (!s.relay.length && s.playerId === pid) return { ...s, idx: i, designatedId: pid, holder: true, relayed: false };
    }
    return null;
  }

  return { html, mount, save, add, remove, missing, warning, weighted, myPart };
})();
