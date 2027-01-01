/* 帳號管理、員工申請、薪資設定 */
const Accounts = (() => {
  const APPLY = [['player', '打手'], ['cs', '客服'], ['accountant', '會計']];
  const ALL = [...APPLY, ['owner', '老闆']];
  const PAY_TYPES = { monthly: '月薪', hourly: '時薪', per_order: '按單' };
  const UNIT_LABEL = { monthly: '', hourly: '本月時數', per_order: '本月單數' };
  const nameOf = uid => { const a = Store.list('accounts').find(x => x.user_id === uid); const c = !a && Store.get('customers', uid); return a ? a.nick || a.player_name || fmtPhone(a.phone) || '（未命名）' : c ? c.nick || fmtPhone(c.phone) || '（未命名）' : uid === (Store.me || {}).userId ? '我' : '（其他帳號）'; };
  const roleText = roles => roles.filter(r => r !== 'customer').map(r => (ALL.find(x => x[0] === r) || [r, r])[1]).join('、') || '顧客';
  const checks = (list, chosen) => list.map(([v, t]) => `<label class="check"><input type="checkbox" value="${v}"${chosen.includes(v) ? ' checked' : ''}>${t}</label>`).join('');

  /* ---------- 前台：申請成為員工 ---------- */
  function applyModal() {
    UI.modal({
      title: '申請成為員工',
      body: `<div class="stack"><p class="small muted" style="margin:0">老闆核准後才能進後台。</p><div class="row" id="ap-roles">${checks(APPLY, [])}</div><label class="f">備註<textarea id="ap-note" maxlength="200" placeholder="例如：我是紅狼，晚上可以上班"></textarea></label><p class="err" id="ap-err" role="alert"></p></div>`,
      foot: '<button class="btn soft" data-close>取消</button><button class="btn" id="ap-ok">送出申請</button>',
      onMount: (m, close) => $('#ap-ok', m).addEventListener('click', async () => {
        const roles = $$('#ap-roles input:checked', m).map(x => x.value);
        if (!roles.length) { $('#ap-err', m).textContent = '請選擇要申請的身分'; return; }
        const note = $('#ap-note', m).value.trim();
        if (await act(() => rpc('apply_staff', { p_club: Store.settings().clubId, p_roles: roles, p_note: note }), '已送出，等老闆審核', $('#ap-err', m))) close();
      })
    });
  }

  /* ---------- 後台：帳號管理 ---------- */
  let search = '';
  const canTouch = () => ['boss', 'cs'].includes(roleNow());
  function memberCards() {
    const boss = roleNow() === 'boss', k = search.trim().toLowerCase();
    const list = Store.list('accounts').filter(a => !k || `${a.nick} ${a.phone} ${a.player_name || ''} ${roleText(a.roles)}`.toLowerCase().includes(k));
    const unbound = Store.list('players').filter(p => !p.userId);
    return list.map(a => `<article class="card member${a.active ? '' : ' off'}" data-user="${esc(a.user_id)}">
      <div class="row between"><b>${esc(a.nick || a.player_name || '（未命名）')}</b><span class="row" style="gap:4px">${a.active ? '' : '<span class="badge bad">已停用</span>'}<span class="tag">${esc(roleText(a.roles))}</span></span></div>
      <div class="small muted">${esc(fmtPhone(a.phone))}${a.player_name ? `・打手資料：${esc(a.player_name)}` : ''}</div>
      ${boss ? `<div class="row roles">${checks(ALL, a.roles)}</div>${a.player_id || !unbound.length ? '' : `<label class="f bind" data-nodirty>打手身分綁定<select data-bind><option value="">建立新的打手資料</option>${unbound.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label>`}` : ''}
      <div class="row" style="margin-top:10px">${boss ? '<button class="btn sm" data-act="acc-roles">儲存身分</button>' : ''}
      <button class="btn sm soft" data-act="acc-reset">重設密碼</button><button class="btn sm ${a.active ? 'danger' : ''}" data-act="acc-active">${a.active ? '停用' : '啟用'}</button>
      ${Store.list('customers').some(c => !c.userId) && a.active ? '<button class="btn sm soft" data-act="acc-link">合併來客資料</button>' : ''}</div></article>`).join('') || '<p class="muted">沒有符合的帳號。</p>';
  }
  function panel(el) {
    if (!canTouch()) return;
    const boss = roleNow() === 'boss';
    const apps = Store.list('applications').filter(a => a.status === 'pending');
    const unbound = Store.list('players').filter(p => !p.userId);
    const audit = Store.list('audit'), self = Store.list('selfLog');
    const ACT = { set_roles: '設定身分', activate: '啟用', deactivate: '停用', reset_password: '重設密碼', link_walkin: '合併來客', update_customer: '修改顧客資料', change_phone: '更換手機號碼' };
    const SELF = { assign: '派單給自己', create_order: '代客下單指定自己', claim_own_bounty: '接了自己發的懸賞' };
    el.innerHTML = `<h2>帳號管理</h2>
    ${boss ? `<section id="applications"><h3>待審申請（${apps.length}）</h3><div class="grid">${apps.map(a => `<article class="card stripe application" style="--stripe:#e2a93f" data-app="${esc(a.id)}" data-user="${esc(a.user_id)}">
      <b>${esc(nameOf(a.user_id))}</b><div class="small muted">${esc(fmtPhone((Store.list('accounts').find(x => x.user_id === a.user_id) || {}).phone))}・${esc(fmtStamp(tpeStamp(a.created_at)))}</div>
      ${a.note ? `<p class="small">「${esc(a.note)}」</p>` : ''}<div class="small">申請：${esc(roleText(a.wanted_roles))}</div>
      <div class="row roles">${checks(APPLY, a.wanted_roles)}</div>
      ${unbound.length ? `<label class="f" data-nodirty>打手身分綁定<select data-bind><option value="">建立新的打手資料</option>${unbound.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label>` : ''}
      <div class="row" style="margin-top:10px"><button class="btn sm" data-act="acc-approve">核准</button><button class="btn sm danger" data-act="acc-reject">退回</button></div></article>`).join('') || '<p class="muted">沒有待審的申請。</p>'}</div></section>`
      : '<p class="muted small">客服只能處理純顧客帳號（重設密碼、停用）。員工帳號請找老闆。</p>'}
    <section style="margin-top:22px"><h3>${boss ? '成員' : '顧客帳號'}</h3><label class="f" data-nodirty style="max-width:320px">搜尋<input type="search" id="acc-search" value="${esc(search)}" placeholder="暱稱、手機"></label><div class="grid" id="members" style="margin-top:12px">${memberCards()}</div></section>
    ${boss ? `<section style="margin-top:22px"><h3>帳號操作紀錄</h3><div id="audit">${table(['時間', '誰', '動作', '對象', '內容'], audit.map(x => `<tr><td>${esc(fmtStamp(tpeStamp(x.at)))}</td><td>${esc(nameOf(x.actor_id))}</td><td>${esc(ACT[x.action] || x.action)}</td><td>${esc(nameOf(x.target_id))}</td><td>${esc(x.action === 'set_roles' ? roleText(x.detail.split(',')) : x.detail)}</td></tr>`), '還沒有紀錄')}</div></section>
    <section style="margin-top:22px"><h3>派單給自己的紀錄</h3><div id="selflog">${table(['時間', '誰', '訂單', '打手', '動作'], self.map(x => `<tr><td>${esc(fmtStamp(tpeStamp(x.at)))}</td><td>${esc(nameOf(x.user_id))}</td><td>${esc((Orders.get(x.order_id) || {}).no || '')}</td><td>${esc(Orders.pname(x.player_id))}</td><td>${esc(SELF[x.action] || x.action)}</td></tr>`), '還沒有紀錄')}</div></section>` : ''}`;
    $('#acc-search', el).addEventListener('input', e => { search = e.target.value; $('#members').innerHTML = memberCards(); });
  }

  const clubArgs = card => ({ p_club: Store.settings().clubId, p_user: card.dataset.user });
  const bound = card => { const s = $('[data-bind]', card); return s && s.value ? s.value : null; };
  const ticked = card => $$('.roles input:checked', card).map(x => x.value);
  function review(b, ok) {
    if (roleNow() !== 'boss') return;
    const card = b.closest('[data-app]'), roles = ticked(card);
    if (ok && !roles.length) return UI.toast('請勾選身分', 'bad');
    const args = { p_id: card.dataset.app, p_approve: ok, p_roles: ok ? roles : null, p_player_id: ok && roles.includes('player') ? bound(card) : null };
    UI.dirty = false;
    act(() => rpc('review_application', args), ok ? '已核准' : '已退回');
  }
  UI.actions['acc-approve'] = b => review(b, true);
  UI.actions['acc-reject'] = b => review(b, false);
  UI.actions['acc-roles'] = async b => {
    if (roleNow() !== 'boss') return;
    const card = b.closest('[data-user]'), roles = ticked(card), a = Store.list('accounts').find(x => x.user_id === card.dataset.user);
    const args = { ...clubArgs(card), p_roles: roles, p_player_id: roles.includes('player') ? bound(card) : null };
    if (roles.includes('owner') && !a.roles.includes('owner') && !await UI.ask({ title: '設為老闆', text: '老闆可以看全部帳務並管理所有帳號。確定嗎？', ok: '確定' })) return;
    UI.dirty = false;
    act(() => rpc('set_member_roles', args), '身分已更新');
  };
  UI.actions['acc-active'] = async b => {
    if (!canTouch()) return;
    const card = b.closest('[data-user]'), a = Store.list('accounts').find(x => x.user_id === card.dataset.user), args = clubArgs(card);
    if (a.active && !await UI.ask({ title: '停用帳號', text: `停用「${a.nick || fmtPhone(a.phone)}」？停用後不能下單、不能進後台，舊訂單與帳務保留。`, ok: '停用', danger: true })) return;
    act(() => rpc('set_member_active', { ...args, p_active: !a.active }), a.active ? '已停用' : '已啟用');
  };
  UI.actions['acc-reset'] = b => {
    if (!canTouch()) return;
    const card = b.closest('[data-user]'), args = clubArgs(card), a = Store.list('accounts').find(x => x.user_id === card.dataset.user);
    UI.modal({
      title: `重設密碼：${a.nick || fmtPhone(a.phone)}`,
      body: '<div class="stack"><p class="small muted" style="margin:0">請先確認是本人。設好後把新密碼告訴對方。</p><label class="f">新密碼（至少 8 個字）<input type="text" id="rs-pass" maxlength="72" autocomplete="off"></label><p class="err" id="rs-err" role="alert"></p></div>',
      foot: '<button class="btn soft" data-close>取消</button><button class="btn" id="rs-ok">重設</button>',
      onMount: (m, close) => $('#rs-ok', m).addEventListener('click', async () => {
        const pass = $('#rs-pass', m).value;
        if (pass.length < 8) { $('#rs-err', m).textContent = '密碼至少 8 個字'; return; }
        if (await act(() => rpc('reset_password', { ...args, p_new_password: pass }), '密碼已重設', $('#rs-err', m))) close();
      })
    });
  };
  UI.actions['acc-link'] = b => {
    if (!canTouch()) return;
    const card = b.closest('[data-user]'), args = clubArgs(card), walkins = Store.list('customers').filter(c => !c.userId);
    UI.modal({
      title: '合併來客資料',
      body: `<div class="stack"><p class="small muted" style="margin:0">把 LINE 來客的舊訂單併到這個帳號。請先確認是同一個人。</p><label class="f">來客<select id="lk-walkin">${walkins.map(c => `<option value="${esc(c.id)}">${esc(c.nick)} ${esc(fmtPhone(c.phone))}</option>`).join('')}</select></label><p class="err" id="lk-err" role="alert"></p></div>`,
      foot: '<button class="btn soft" data-close>取消</button><button class="btn" id="lk-ok">合併</button>',
      onMount: (m, close) => $('#lk-ok', m).addEventListener('click', async () => {
        const id = $('#lk-walkin', m).value;
        if (await act(() => rpc('link_walkin', { p_club: args.p_club, p_walkin_customer_id: id, p_user_id: args.p_user }), '已合併', $('#lk-err', m))) close();
      })
    });
  };

  /* ---------- 薪資設定（老闆、有「薪資」頁的員工） ---------- */
  /* 客服拿到「薪資」頁時，自己的和會計的薪水資料庫不收（只有老闆能改），按鈕直接換成說明 */
  const lockedPay = a => (roleNow() !== 'cs' ? '' : a.roles.includes('accountant') ? '會計的薪水只有老闆可以調整。' : a.user_id === Store.me.userId ? '不能改自己的薪資，請找老闆。' : '');
  function paySettings() {
    if (!allow('payroll')) return '';
    const month = Admin.month;
    const staff = Store.list('accounts').filter(a => a.roles.some(r => r !== 'customer'));
    return `<section style="margin-top:24px" id="paysettings"><h3>固定薪資設定</h3><p class="small muted">金額空白＝沒有固定薪資（打手仍照分潤算）。時薪與按單要填${esc(monthLabel(month))}的時數／單數。</p><div class="grid">${staff.map(a => {
      const pay = Store.list('memberPay').find(x => x.user_id === a.user_id), units = Store.list('payEntries').find(x => x.user_id === a.user_id && x.month === month);
      const type = pay ? pay.pay_type : 'monthly';
      return `<article class="card pay-card" data-user="${esc(a.user_id)}"><b>${esc(a.player_name || a.nick || '（未命名）')}</b> <span class="tag">${esc(roleText(a.roles))}</span>
        <div class="form-grid" style="margin-top:8px"><label class="f">計薪方式<select data-pay="type">${options(Object.entries(PAY_TYPES), type)}</select></label>
        <label class="f">金額<input type="number" min="0" step="1" data-pay="amount" value="${pay && pay.amount != null ? esc(pay.amount) : ''}"></label>
        <label class="f">${type === 'monthly' ? '時數／單數' : UNIT_LABEL[type]}<input type="number" min="0" step="0.5" data-pay="units" value="${units ? esc(Number(units.units)) : ''}"></label></div>
        ${lockedPay(a) ? `<p class="small muted" style="margin:10px 0 0">${lockedPay(a)}</p>` : '<button class="btn sm" style="margin-top:10px" data-act="pay-save">儲存</button>'}</article>`;
    }).join('') || '<p class="muted">還沒有員工。</p>'}</div></section>`;
  }
  UI.actions['pay-save'] = b => {
    if (!allow('payroll')) return;
    const card = b.closest('[data-user]'), v = k => $(`[data-pay="${k}"]`, card).value;
    const club_id = Store.settings().clubId, user_id = card.dataset.user, month = Admin.month;
    const amount = v('amount') === '' ? null : Math.max(0, Math.round(+v('amount')));
    const type = v('type'), units = v('units');
    UI.dirty = false;
    act(async () => {
      await q(sb.from('member_pay').upsert({ club_id, user_id, pay_type: type, amount }));
      if (units !== '') await q(sb.from('pay_entries').upsert({ club_id, user_id, month, units: Math.max(0, +units) }));
    }, '薪資設定已儲存');
  };
  PANELS.accounts = panel;

  return { applyModal, paySettings, PAY_TYPES, roleText };
})();
