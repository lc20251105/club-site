/* 逾時沒回報結單。誰逾時、誰被鎖一律由資料庫在查詢當下判斷，這裡只顯示。 */
const Overdue = (() => {
  const staff = () => ['boss', 'cs'].includes(roleNow());
  const minutesSince = iso => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60000));
  const durText = m => (m >= 1440 ? `${Math.floor(m / 1440)} 天 ${Math.floor(m % 1440 / 60)} 小時` : m >= 60 ? `${Math.floor(m / 60)} 小時 ${m % 60} 分鐘` : `${m} 分鐘`);
  const clock = iso => fmtStamp(tpeStamp(iso));
  /* over 跟著時間變，查詢結果一變就重畫 */
  const list = () => (staff() && feat('overdue') ? Store.query('due:list', async () => (await rpc('overdue_list', { p_club: Store.settings().clubId })).map(x => ({ ...x, over: minutesSince(x.expected_end) }))) || [] : []);
  const mine = () => (roleNow() === 'player' && feat('overdue') ? Store.query('due:mine', () => rpc('my_due_slots', { p_club: Store.settings().clubId })) || [] : []);
  const due = (id, idx) => mine().find(x => x.order_id === id && x.idx === idx && x.ask);
  const locked = pid => list().some(x => x.player_id === pid);
  /* 打手下拉選單：客服不能選被鎖的人，老闆可以強制指派 */
  const optionText = pid => (locked(pid) ? (roleNow() === 'boss' ? '（逾時鎖定，可強制指派）' : '（逾時鎖定）') : '');
  const optionAttr = pid => (locked(pid) && roleNow() !== 'boss' ? ' disabled' : '');

  function playerHTML() {
    const rows = mine();
    if (!rows.length) return '';
    const isLocked = rows.some(x => x.overdue);
    return `<section id="due-mine" style="margin-bottom:20px">${isLocked ? '<div class="card due-banner" id="due-banner" role="alert"><b>你有逾時未回報的訂單，暫時不能接單。</b><p class="small" style="margin:4px 0 0">打完了請按「回報打完了」上傳結算截圖；還在打請按「還沒打完，繼續打」，按了馬上可以接單。</p></div>' : ''}
      <div class="grid">${rows.map(x => `<article class="card stripe" style="--stripe:${x.overdue ? 'var(--danger)' : '#e2a93f'}" data-due="${esc(x.order_id)}"><div class="row between"><b>${esc(x.order_no)}</b><span class="badge ${x.overdue ? 'bad' : 'warn'}">${x.overdue ? '逾時未回報' : x.ask ? '已到預計結束時間' : '已延長'}</span></div>
        <div class="kv"><span>預計結束</span><b>${esc(clock(x.expected_end))}</b></div>${x.ask ? '' : `<div class="kv"><span>延長到</span><b>${esc(clock(x.deadline))}</b></div>`}
        <div class="row" style="margin-top:12px">${x.ask ? `<button class="btn sm ghost" data-act="due-extend" data-id="${esc(x.order_id)}" data-i="${x.idx}">還沒打完，繼續打</button>` : ''}<button class="btn sm cream" data-act="due-report" data-id="${esc(x.order_id)}">回報打完了</button></div></article>`).join('')}</div></section>`;
  }
  function staffHTML() {
    const rows = list();
    if (!rows.length) return '';
    return `<section id="overdue" style="margin-bottom:24px"><h3 style="color:var(--danger)">逾時未回報（${rows.length}）</h3><p class="small muted">超過預計結束時間還沒回報，這些打手暫時不能接單。顧客看不到這裡。</p><div class="grid">${rows.map(x => `<article class="card stripe urgent" style="--stripe:var(--danger)" data-overdue="${esc(x.order_id)}" data-player="${esc(x.player_id)}"><div class="row between"><b>${esc(x.order_no)}</b><span class="badge bad">逾時未回報</span></div>
      <div class="kv"><span>打手</span><b>${esc(x.player_name)}</b></div><div class="kv"><span>預計結束</span><b>${esc(clock(x.expected_end))}</b></div><div class="kv"><span>已超過</span><b>${durText(x.over)}</b></div>
      <div class="row" style="margin-top:12px"><button class="btn sm danger" data-act="due-unlock" data-id="${esc(x.order_id)}" data-i="${x.idx}">解除鎖定</button><button class="btn sm soft" data-act="detail" data-id="${esc(x.order_id)}">查看訂單</button></div></article>`).join('')}</div></section>`;
  }

  const choices = () => rule('extend_choices').map(m => [m, m % 60 ? `${m} 分鐘` : `${m / 60} 小時`]);
  /* 選時間的彈窗；preset 是預先選好的分鐘數（打手的「繼續打」不預選） */
  function ask({ title, text, ok, preset, submit, done }) {
    if (preset && !choices().some(c => c[0] === preset)) preset = choices()[0][0];
    UI.modal({
      title,
      body: `<div class="stack"><p style="margin:0">${text}</p>${choices().map(([v, t]) => `<label class="check"><input type="radio" name="due-min" value="${v}"${v === preset ? ' checked' : ''}><span>${t}</span></label>`).join('')}
        <label class="check"><input type="radio" name="due-min" value="custom"><span>自訂</span></label>
        <label class="f">自訂幾小時（最多 8）<input type="number" id="due-hours" min="0.5" max="8" step="0.5"></label><p class="err" id="due-err" role="alert"></p></div>`,
      foot: `<button class="btn soft" data-close>取消</button><button class="btn" id="due-ok">${ok}</button>`,
      onMount: m => {
        $('#due-hours', m).addEventListener('input', () => { $('input[value="custom"]', m).checked = true; });
        $('#due-ok', m).addEventListener('click', async () => {
          const pick = $('input[name="due-min"]:checked', m), err = $('#due-err', m);
          if (!pick) { err.textContent = '請選擇時間'; return; }
          const minutes = pick.value === 'custom' ? Math.round(Number($('#due-hours', m).value) * 60) : +pick.value;
          if (!(minutes >= 1 && minutes <= 480)) { err.textContent = '自訂時間請填 0.5–8 小時'; return; }
          if (await act(() => submit(minutes), done, err)) after();
        });
      }
    });
  }
  const extend = (id, idx) => ask({ title: '還沒打完，繼續打', text: '大概還要多久？時間到了還沒回報會再問一次。', ok: '確定', done: '已延長',
    submit: minutes => rpc('extend_slot', { p_order: id, p_slot: idx, p_minutes: minutes }) });
  const unlock = (id, idx) => ask({ title: '解除鎖定', text: '解除後這位打手可以接單；選的時間到了（加上寬限）還沒回報會再次鎖定。', ok: '解除鎖定', preset: 60, done: '已解除鎖定',
    submit: minutes => rpc('unlock_overdue', { p_order: id, p_slot: idx, p_minutes: minutes }) });

  return { list, mine, due, locked, optionText, optionAttr, playerHTML, staffHTML, extend, unlock };
})();
UI.actions['due-extend'] = b => { if (roleNow() === 'player') Overdue.extend(b.dataset.id, +b.dataset.i); };
UI.actions['due-report'] = b => { if (roleNow() === 'player') OrderUI.report(b.dataset.id); };
UI.actions['due-unlock'] = b => { if (['boss', 'cs'].includes(roleNow())) Overdue.unlock(b.dataset.id, +b.dataset.i); };
