/* 儲值（辦卡）與後台「顧客」頁。餘額與扣款全部由資料庫函式處理，這裡只顯示與送出。 */
const TXN_NAMES = { topup: '儲值', bonus: '贈送金', spend: '訂單扣款', refund_to_wallet: '退回餘額', cash_refund: '現金退款', adjust: '調整' };
const signed = n => (n > 0 ? `+${money(n)}` : n < 0 ? money(n) : '—');

const Wallet = (() => {
  const balance = () => { const w = Store.list('wallet'); return w.principal + w.bonus; };
  const activePlansW = () => Store.list('walletPlans').filter(p => p.on);
  /* 期限存的是「到期日的隔天 0 點」，顯示時退一秒就是最後可用日 */
  const lastDay = at => tpeStamp(new Date(new Date(at).getTime() - 1000).toISOString()).slice(0, 10);
  const expired = () => { const w = Store.list('wallet'); return !!w.expiresAt && new Date(w.expiresAt) <= new Date() && balance() > 0; };
  const expiryText = at => (at ? `${lastDay(at).replace(/-/g, '/')} 前有效` : '無使用期限');
  const validText = days => (days ? `儲值後 ${days} 天內有效` : '無使用期限');
  const expiredBadge = '<span class="badge bad">已過期</span>';
  /* 能不能再儲值看開關；關掉後有餘額的人仍看得到、用得到 */
  const canTopup = () => feat('wallet') && activePlansW().length > 0;
  const visible = () => canTopup() || balance() > 0;
  const orderNo = id => (id ? (Orders.get(id) || {}).no || '' : '');
  const txnNote = t => [orderNo(t.order_id) && `訂單 ${orderNo(t.order_id)}`, t.order_id ? '' : t.note].filter(Boolean).join('・');
  const txnTable = (rows, who) => table(['時間', ...(who ? ['顧客'] : []), '類型', '#本金', '#贈送金', '#餘額', '說明', ...(who ? ['經手'] : [])], rows.map(t =>
    `<tr data-txn="${esc(t.type)}"><td class="nowrap">${esc(fmtStamp(tpeStamp(t.at)))}</td>${who ? `<td>${esc(custName(t.customer_id))}</td>` : ''}<td class="nowrap">${TXN_NAMES[t.type] || esc(t.type)}</td><td class="n">${signed(t.principal_delta)}</td><td class="n">${signed(t.bonus_delta)}</td><td class="n">${money(t.principal_after + t.bonus_after)}</td><td>${esc(txnNote(t))}</td>${who ? `<td>${esc(t.actor)}</td>` : ''}</tr>`), '還沒有儲值紀錄');
  const planLabel = p => `${p.name}：付 ${money(p.pay)}${p.bonus ? `，送 ${money(p.bonus)}` : ''}`;

  /* 顧客看的紀錄用清單（手機上不用左右捲） */
  const txnList = rows => rows.map(t => `<div class="kv" data-txn="${esc(t.type)}"><span style="flex:1;min-width:0">${TXN_NAMES[t.type] || esc(t.type)}<br><span class="small muted">${esc([fmtStamp(tpeStamp(t.at)), txnNote(t)].filter(Boolean).join('・'))}</span></span>
    <b>${[['本金', t.principal_delta], ['贈送金', t.bonus_delta]].filter(x => x[1]).map(([k, n]) => `${k} ${signed(n)}`).join('<br>') || '—'}<br><span class="small muted">餘額 ${money(t.principal_after + t.bonus_after)}</span></b></div>`).join('') || '<p class="small muted">還沒有儲值紀錄</p>';

  /* ---------- 顧客：我的儲值 ---------- */
  function card() {
    if (!visible() && !Store.list('topups').some(t => t.status === '已回報')) return '';
    const w = Store.list('wallet');
    const ups = Store.list('topups').filter(t => t.status !== '已入帳').slice(0, 5);
    return `<section class="card stripe" id="my-wallet" style="--stripe:#e2a93f;margin-bottom:18px"><div class="row between"><h3 style="margin:0">我的儲值</h3>${canTopup() ? '<button class="btn sm" data-act="topup">儲值</button>' : ''}</div>
      <div class="kv total"><span>儲值餘額</span><span class="price" id="wl-balance">${money(balance())}</span></div>
      <div class="kv"><span>有效期限</span><b id="wl-expiry">${expired() ? `${expiredBadge} ${lastDay(w.expiresAt).replace(/-/g, '/')}` : expiryText(w.expiresAt)}</b></div>${expired() ? '<p class="err">儲值已過期，請聯絡客服</p>' : ''}
      <div class="kv"><span>本金</span><b id="wl-principal">${money(w.principal)}</b></div><div class="kv"><span>贈送金</span><b id="wl-bonus">${money(w.bonus)}</b></div>
      ${ups.map(t => `<div class="kv" data-topup="${esc(t.status)}"><span>${esc(t.plan_name)} ${money(t.pay_amount)}</span><b>${t.status === '已回報' ? '<span class="badge warn">確認中</span>' : `<span class="badge bad">未通過</span> ${esc(t.reason)}`}</b></div>`).join('')}
      <h4 class="sec">儲值紀錄</h4>${txnList(Store.list('walletTxns').slice(0, 30))}</section>`;
  }
  const topupText = p => `儲值 ${money(p.pay)}（${p.name}），已匯款，附上明細`;
  UI.actions.topup = () => {
    const plans = activePlansW(), methods = Store.settings().payments.filter(m => m.on), me = Store.me;
    if (!me || !plans.length || !feat('wallet')) return;
    if (!methods.length) return UI.toast('目前沒有可用的付款方式，請聯絡客服', 'bad');
    const info = id => { const m = methods.find(x => x.id === id) || {}; return `<div class="kv"><span>收款資訊</span><b>${esc(m.account)}</b></div><p class="small muted">${esc(m.desc)}</p>`; };
    UI.modal({
      title: '儲值',
      body: `<div class="stack"><p class="small muted" id="tu-terms" style="margin:0;white-space:pre-line">${esc(Store.settings().walletTerms)}</p>
        <div class="stack" role="radiogroup" aria-label="儲值方案" id="tu-plans">${plans.map((p, i) => `<label class="opt" data-wplan="${esc(p.id)}"><input type="radio" name="tu-plan" value="${esc(p.id)}"${i ? '' : ' checked'}><span><b>${esc(planLabel(p))}</b><br><span class="small muted">${validText(p.days)}</span></span></label>`).join('')}</div>
        <label class="f">付款方式<select id="tu-method">${options(methods.map(m => [m.id, m.name]), methods[0].id)}</select></label><div id="tu-info">${info(methods[0].id)}</div>
        ${reportOn() ? `<p class="small pl" style="margin:0">${TH('topup.intro', { line: `<b>${esc(Store.settings().lineId || '')}</b>` })}</p><label class="f">末五碼或備註（選填）<input id="tu-text" maxlength="60" placeholder="例如：末五碼 12345"></label>
        <label class="f">付款截圖（選填，最多 3 張）<input type="file" accept="image/*" multiple></label><div class="picked"></div><p class="err" id="tu-err" role="alert"></p>` : sendSlip('topup.intro')}</div>`,
      foot: !reportOn() ? `<button class="btn soft" data-close>關閉</button>${lineCta(topupText(plans[0]), 'btn')}`
        : `<button class="btn soft" data-close>取消</button>${lineHref() ? `<a class="btn line-open" id="tu-ok" href="${esc(lineHref(topupText(plans[0])))}" target="_blank" rel="noopener">送出並開啟官方 LINE</a>` : '<button class="btn" id="tu-ok">我已付款，送出</button>'}`,
      onMount: m => {
        /* 換方案時連結裡的預填文字跟著換 */
        $('#tu-plans', m).addEventListener('change', e => { const a = $('a.line-open', m), p = plans.find(x => x.id === e.target.value); if (a && p) a.href = lineHref(topupText(p)); });
        $('#tu-method', m).addEventListener('change', e => { $('#tu-info', m).innerHTML = info(e.target.value); });
        if (!$('#tu-ok', m)) return;
        const images = OrderUI.picker(m, 3);
        $('#tu-ok', m).addEventListener('click', async e => {
          if (acting) return e.preventDefault();
          const text = $('#tu-text', m).value.trim() || '已匯款，明細傳至官方 LINE', plan = $('[name="tu-plan"]:checked', m).value, method = $('#tu-method', m).value;
          const ok = await act(async () => {
            const dir = `${clubId()}/topups/${me.customer.id}`;
            const paths = await Promise.all(images.map(u => Files.upload('order-shots', dir, u)));
            await rpc('request_topup', { p_club: clubId(), p_plan: plan, p_method: method, p_report: text, p_images: paths });
          }, '收到！等會計確認', $('#tu-err', m));
          if (ok) UI.closeAll();
        });
      }
    });
  };

  /* ---------- 會計／老闆：待確認儲值 ---------- */
  const pendingCard = t => `<article class="card stripe" style="--stripe:#7ba68a" data-topup="${esc(t.id)}"><div class="row between"><b>${esc(t.plan_name)}</b><span class="tag green">儲值</span></div>
    <div class="kv"><span>顧客</span><b>${esc(custName(t.customer_id))}</b></div><div class="kv"><span>付款方式</span><b>${esc(methodName(t.method_id))}</b></div>
    <div class="kv"><span>回報內容</span><b>${esc(t.report)}</b></div>${shots(t.images, '付款截圖')}
    ${t.bonus_amount ? `<div class="kv"><span>贈送金</span><b>${money(t.bonus_amount)}</b></div>` : ''}<div class="kv"><span>應收</span><b class="price">${money(t.pay_amount)}</b></div>
    <div class="row" style="margin-top:12px"><button class="btn" data-act="confirm-topup" data-id="${esc(t.id)}">確認收款入帳</button><button class="btn danger" data-act="reject-topup" data-id="${esc(t.id)}">退回</button></div></article>`;
  UI.actions['confirm-topup'] = b => { if (can('pending')) act(() => rpc('confirm_topup', { p_id: b.dataset.id }), '儲值已入帳'); };
  UI.actions['reject-topup'] = b => {
    if (!can('pending')) return;
    form('退回儲值申請', '<label class="f">原因（顧客看得到）*<input id="wf-note" maxlength="200"></label>', '退回', (m, close) =>
      act(() => rpc('reject_topup', { p_id: b.dataset.id, p_reason: $('#wf-note', m).value }), '已退回', $('#wf-err', m)).then(ok => ok && close()));
  };
  function form(title, body, ok, submit) {
    UI.modal({
      title, body: `<div class="stack">${body}<p class="err" id="wf-err" role="alert"></p></div>`,
      foot: `<button class="btn soft" data-close>取消</button><button class="btn" id="wf-ok">${ok}</button>`,
      onMount: (m, close) => $('#wf-ok', m).addEventListener('click', () => submit(m, close))
    });
  }

  /* ---------- 現金收入與營業額 ---------- */
  function moneyCard(month) {
    const s = Store.query(`money:${month}`, () => rpc('money_summary', { p_club: clubId(), p_month: month }));
    if (!s) return `<div class="card" style="margin-bottom:16px">${loading}</div>`;
    const line = (label, v, id, cls = '') => `<div class="kv ${cls}"><span>${label}</span><b id="${id}">${money(v)}</b></div>`;
    return `<div class="grid" id="money-views" style="margin-bottom:16px">
      <div class="card"><h3>現金收入（${monthLabel(month)}）</h3>${line('訂單收款', s.cash_orders, 'mv-cash-orders')}${line('儲值收款', s.cash_topups, 'mv-cash-topups')}${line('減：現金退款', s.cash_refunds, 'mv-cash-refunds')}${line('現金收入', s.cash_income, 'mv-cash', 'total')}</div>
      <div class="card"><h3>營業額（消費）</h3>${line('已確認付款的訂單', s.sales, 'mv-sales', 'total')}${line('其中用儲值支付', s.sales_wallet, 'mv-sales-wallet')}${line('其中贈送金折抵', s.sales_bonus, 'mv-sales-bonus')}</div>
      <div class="card"><h3>未使用儲值餘額（目前）</h3>${line('本金', s.owed_principal, 'mv-owed-principal')}${line('贈送金', s.owed_bonus, 'mv-owed-bonus')}${line('合計', s.owed_principal + s.owed_bonus, 'mv-owed', 'total')}${line('其中已過期', s.owed_expired, 'mv-owed-expired')}</div></div>`;
  }

  /* ---------- 老闆：儲值方案與說明 ---------- */
  const planRow = p => `<div class="rowbox" data-row="wplan" data-id="${esc(p.id || '')}">${inp('name', '方案名稱', p.name, 'wide')}<label class="check"><input type="checkbox" data-f="on"${p.on ? ' checked' : ''}>啟用</label><button class="btn sm danger" data-act="del-wplan">刪除</button>${inp('pay', '付款金額', p.pay, '', 'number')}${inp('bonus', '贈送金', p.bonus, '', 'number')}${inp('note', '備註', p.note, '')}${inp('days', '有效天數（空＝無期限）', p.days || '', '', 'number')}</div>`;
  const settingsCard = () => !feat('wallet') ? '' : `<div class="card" style="margin-top:18px" id="st-wallet"><h3>儲值方案</h3><p class="small muted">沒有啟用中的方案時，顧客看不到儲值功能（已經有餘額的顧客仍看得到、可以使用）。</p>
    <div class="rows-edit" id="st-wplans">${Store.list('walletPlans').map(planRow).join('')}</div><button class="btn sm ghost" data-act="add-wplan" style="margin-top:8px">＋ 儲值方案</button>
    <label class="f" style="margin-top:14px">儲值說明（退款方式等，儲值畫面會顯示）<textarea id="st-wterms" maxlength="1000">${esc(Store.settings().walletTerms)}</textarea></label>
    <p class="err" id="wp-err" role="alert"></p><div style="margin-top:12px"><button class="btn" data-act="save-wallet">儲存儲值設定</button></div></div>`;
  UI.actions['add-wplan'] = () => { $('#st-wplans').insertAdjacentHTML('beforeend', planRow({ name: '', pay: '', bonus: 0, note: '', days: null, on: true })); UI.dirty = true; };
  UI.actions['del-wplan'] = b => { b.closest('.rowbox').remove(); UI.dirty = true; };
  UI.actions['save-wallet'] = () => {
    if (!can('settings')) return;
    const rows = $$('#st-wplans .rowbox').map(r => { const v = f => $(`[data-f="${f}"]`, r).value.trim(); return { id: r.dataset.id, name: v('name'), pay_amount: toMoney(v('pay')), bonus_amount: toMoney(v('bonus')), note: v('note'), valid_days: v('days') === '' ? null : Math.round(Number(v('days'))), active: $('[data-f="on"]', r).checked }; });
    if (rows.some(r => !r.name || r.pay_amount < 1)) return UI.toast('每個方案都要有名稱與大於 0 的付款金額', 'bad');
    if (rows.some(r => r.valid_days !== null && !(r.valid_days >= 1 && r.valid_days <= 3650))) return UI.toast('有效天數請填 1–3650，或留空', 'bad');
    const old = Store.list('walletPlans'), cid = clubId(), terms = $('#st-wterms').value.trim();
    UI.dirty = false;
    act(async () => {
      const gone = old.filter(o => !rows.some(r => r.id === o.id)).map(o => o.id);
      for (const [k, { id, ...row }] of rows.entries()) {
        if (id) await mustChange(sb.from('wallet_plans').update({ ...row, sort: k + 1 }).eq('id', id));
        else await q(sb.from('wallet_plans').insert({ ...row, club_id: cid, sort: k + 1 }));
      }
      if (gone.length) await q(sb.from('wallet_plans').delete().in('id', gone));
      await q(sb.from('club_settings').update({ wallet_terms: terms }).eq('club_id', cid));
    }, '儲值設定已儲存', $('#wp-err'));
  };

  /* ---------- 後台：顧客 ---------- */
  const view = { q: '', sort: 'spent' };
  const SORTS = { spent: '累計消費', order_count: '單數', last_date: '最近消費', balance: '儲值餘額' };
  const summary = () => Store.query('customer-list', async () => (await rpc('customer_list', { p_club: clubId() })).map(r => ({ ...r, balance: r.principal + r.bonus })));
  const lastText = d => (d ? `${d.slice(0, 4)}/${+d.slice(5, 7)}/${+d.slice(8, 10)}` : '—');
  function listHTML(all) {
    const q = view.q.trim().toLowerCase(), digits = q.replace(/\D/g, '');
    const rows = all.filter(r => !q || String(r.nick).toLowerCase().includes(q) || (digits.length >= 3 && String(r.phone).includes(digits)))
      .sort((a, b) => (view.sort === 'last_date' ? String(b.last_date || '').localeCompare(String(a.last_date || '')) : b[view.sort] - a[view.sort]) || String(a.nick).localeCompare(String(b.nick), 'zh-Hant'));
    return `<p class="small muted">共 ${rows.length} 位</p>` + table(['顧客', '手機', '遊戲 ID', '#累計消費', '#單數', '最近消費', '#儲值餘額', '#小費合計'], rows.map(r =>
      `<tr data-customer="${esc(r.customer_id)}" data-act="customer" data-id="${esc(r.customer_id)}" tabindex="0" style="cursor:pointer"><td><button class="btn sm soft" data-act="customer" data-id="${esc(r.customer_id)}">${esc(r.nick || '（未命名）')}</button>${r.user_id ? '' : ' <span class="tag">LINE 來客</span>'}</td><td class="nowrap">${esc(r.phone ? fmtPhone(r.phone) : '—')}</td><td>${esc(r.game_id || '—')}</td><td class="n" data-col="spent">${money(r.spent)}</td><td class="n" data-col="count">${r.order_count}</td><td class="nowrap">${esc(lastText(r.last_date))}</td><td class="n" data-col="balance">${money(r.balance)}${r.expired ? `<br>${expiredBadge}` : ''}</td><td class="n" data-col="tips">${money(r.tips)}</td></tr>`), '沒有符合的顧客');
  }
  PANELS.customers = el => {
    const all = summary(), boss = role() === 'boss';
    const log = boss ? Store.query('wallet-log', () => q(sb.from('wallet_txns').select('*').eq('club_id', clubId()).order('id', { ascending: false }).limit(100))) : null;
    el.innerHTML = `<h2>顧客</h2><p class="small muted">累計消費只算款項已確認（含儲值付款）、沒有取消或退款的訂單；小費另外列。點顧客看明細。</p>
      <div class="filters" data-nodirty><label class="f">搜尋<input type="search" id="csearch" value="${esc(view.q)}" placeholder="暱稱或手機"></label>
      <label class="f">排序<select id="csort" data-change="csort">${options(Object.entries(SORTS), view.sort)}</select></label></div><div id="clist">${all ? listHTML(all) : loading}</div>
      ${boss && log && log.length ? `<h3 style="margin-top:22px">儲值紀錄（最近 100 筆）</h3><div id="wallet-log">${txnTable(log, true)}</div>` : ''}`;
    $('#csearch').addEventListener('input', e => { view.q = e.target.value; const now = summary(); if (now) $('#clist').innerHTML = listHTML(now); });
  };
  UI.changes.csort = b => { view.sort = b.value; const all = summary(); if (all) $('#clist').innerHTML = listHTML(all); };

  const fetchDetail = async id => {
    const [list, orders, txns] = await Promise.all([rpc('customer_list', { p_club: clubId() }), rpc('customer_orders', { p_club: clubId(), p_customer: id }),
      fetchAll(() => sb.from('wallet_txns').select('*').eq('club_id', clubId()).eq('customer_id', id).order('id', { ascending: false }))]);
    return { c: list.find(r => r.customer_id === id), orders, txns };
  };
  const canEditCustomer = () => role() === 'boss' || (role() === 'cs' && allow('customers'));
  /* 只有老闆、只有註冊過帳號的純顧客。對方是不是別家的員工由資料庫擋 */
  const canChangePhone = c => role() === 'boss' && !!c.user_id && !Store.list('accounts').some(a => a.user_id === c.user_id && a.roles.some(r => r !== 'customer'));
  async function detail(id) {
    if (!can('customers')) return;
    let d;
    try { d = await fetchDetail(id); } catch (e) { return UI.toast(errText(e), 'bad'); }
    const { c, orders, txns } = d;
    if (!c) return;
    const staff = canWallet();
    UI.modal({
      title: `顧客・${c.nick || '（未命名）'}`, wide: true,
      body: `<div id="cust-detail"><div class="kv"><span>手機</span><b><span id="cd-phone">${esc(c.phone ? fmtPhone(c.phone) : '—')}</span>${canChangePhone(c) ? ' <button class="btn sm soft" data-w="phone">更換手機號碼</button>' : ''}</b></div><div class="kv"><span>遊戲 ID</span><b>${esc(c.game_id || '—')}</b></div>
        <div class="kv"><span>累計消費（${c.order_count} 單）</span><b id="cd-spent">${money(c.spent)}</b></div><div class="kv"><span>小費合計</span><b id="cd-tips">${money(c.tips)}</b></div>
        <div class="kv"><span>儲值餘額（本金／贈送金）</span><b id="cd-balance">${money(c.principal + c.bonus)}（${money(c.principal)}／${money(c.bonus)}）</b></div>
        <div class="kv"><span>有效期限</span><b id="cd-expiry">${c.expired ? `${expiredBadge} ${lastDay(c.expires_at).replace(/-/g, '/')}` : expiryText(c.expires_at)}</b></div>
        <div class="row" style="margin-top:10px">${canEditCustomer() ? '<button class="btn sm" data-w="edit">修改資料</button>' : ''}${staff ? `${feat('wallet') ? '<button class="btn sm" data-w="topup">代客儲值</button>' : ''}<button class="btn sm soft" data-w="refund">現金退款</button><button class="btn sm soft" data-w="adjust">調整餘額</button><button class="btn sm soft" data-w="expiry">延長期限</button>` : ''}<button class="btn sm cream" data-w="csv">匯出 CSV</button></div>
        <h4 class="sec">訂單（${orders.length}）</h4><div id="cd-orders">${table(['日期', '訂單編號', '方案', '打手', '#應收', '#計入消費', '付款方式', '付款', '狀態'], orders.map(o =>
    `<tr data-order="${esc(o.order_id)}" style="cursor:pointer"><td class="nowrap">${esc(lastText(o.date))}</td><td><button class="btn sm soft">${esc(o.order_no)}</button></td><td>${esc(o.plan_name)}・${esc(o.sub_name)}</td><td>${esc(o.players || '')}</td><td class="n">${money(o.due)}</td><td class="n">${money(o.spent)}</td><td>${esc(o.pay_method)}</td><td>${badge(o.pay_status, PAY_BADGE)}</td><td>${badge(o.status, ORDER_BADGE)}</td></tr>`), '還沒有訂單')}</div>
        <h4 class="sec">儲值紀錄</h4><div id="cd-txns">${txnTable(txns)}</div></div>`,
      onMount: m => m.addEventListener('click', e => {
        const tr = e.target.closest('tr[data-order]');
        if (tr) return OrderUI.detail(tr.dataset.order);
        const b = e.target.closest('[data-w]');
        if (b) staffOp(b.dataset.w, d);
      })
    });
  }
  UI.actions.customer = b => detail(b.dataset.id);

  const reopen = id => { UI.closeAll(); detail(id); };
  function staffOp(op, { c, orders }) {
    const id = c.customer_id, cid = clubId();
    if (op === 'csv') {
      const rows = [['日期', '訂單編號', '方案', '打手', '應收', '計入消費', '小費', '付款方式', '付款狀態', '訂單狀態'],
        ...orders.map(o => [o.date, o.order_no, `${o.plan_name}・${o.sub_name}`, o.players || '', o.due, o.spent, o.tips, o.pay_method, o.pay_status, o.status]),
        ['合計', '', '', '', sumBy(orders, 'due'), sumBy(orders, 'spent'), sumBy(orders, 'tips'), '', '', '']];
      const file = { filename: `顧客消費_${(c.nick || '顧客').replace(/[\\/:*?"<>|]/g, '')}.csv`, text: csvText(rows) };
      try { download(file.filename, new Blob(['\ufeff' + file.text], { type: 'text/csv;charset=utf-8' })); } catch (e) { csvModal(file); }
      return;
    }
    if (op === 'edit') return editCustomer(c);
    if (op === 'phone') return changePhone(c);
    if (!canWallet()) return;
    const num = (i, label, v = '', min = ' min="0"') => `<label class="f">${label}<input type="number" step="1"${min} id="${i}" value="${v}"></label>`;
    const val = (m, i) => Math.round(Number($(`#${i}`, m).value) || 0);
    const run = (m, fn, msg) => act(fn, msg, $('#wf-err', m)).then(ok => ok && reopen(id));
    if (op === 'topup') {
      const plans = activePlansW(), methods = Store.settings().payments;
      form('代客儲值', `<p class="small muted" style="margin:0">請確認已經收到款項，送出後立即入帳。</p><label class="f">方案<select id="wf-plan">${options([['', '自訂金額'], ...plans.map(p => [p.id, planLabel(p)])], '')}</select></label>
        <div class="stack" id="wf-custom">${num('wf-amount', '收款金額')}${num('wf-bonus', '贈送金', 0)}${num('wf-days', '有效天數（空＝無期限）', '', ' min="1"')}</div>
        <label class="f">收款方式<select id="wf-method">${options([['', '現金／其他'], ...methods.map(x => [x.id, x.name])], '')}</select></label><label class="f">備註<input id="wf-note" maxlength="60"></label>`, '入帳', m => {
        const plan = $('#wf-plan', m).value;
        run(m, () => rpc('staff_topup', { p_club: cid, p_customer: id, p_plan: plan || null, p_amount: plan ? null : val(m, 'wf-amount'), p_bonus: plan ? 0 : val(m, 'wf-bonus'), p_method: $('#wf-method', m).value || null, p_note: $('#wf-note', m).value, p_days: plan || $('#wf-days', m).value === '' ? null : val(m, 'wf-days') }), '儲值已入帳');
      });
      $('#wf-plan').addEventListener('change', e => { $('#wf-custom').hidden = !!e.target.value; });
    } else if (op === 'refund') {
      form('現金退款', `<p class="small muted" style="margin:0">只能退剩餘本金 ${money(c.principal)}。贈送金 ${money(c.bonus)} 不退現金。</p>${num('wf-amount', '退款金額', c.principal)}
        <label class="check"><input type="checkbox" id="wf-forfeit"><span>同時收回全部贈送金</span></label><label class="f">備註<input id="wf-note" maxlength="200"></label>`, '確認退款', m =>
        run(m, () => rpc('wallet_cash_refund', { p_club: cid, p_customer: id, p_amount: val(m, 'wf-amount'), p_forfeit: $('#wf-forfeit', m).checked, p_note: $('#wf-note', m).value }), '已記錄退款'));
    } else if (op === 'expiry') {
      form('延長期限', `<p class="small muted" style="margin:0">目前：${expiryText(c.expires_at)}。</p><label class="f">新的最後可用日<input type="date" id="wf-date" min="${ymd(nowTpe())}" value="${c.expires_at && !c.expired ? lastDay(c.expires_at) : ''}"></label>
        <label class="check"><input type="checkbox" id="wf-noexpiry"><span>清除期限（改為無使用期限）</span></label><label class="f">備註<input id="wf-note" maxlength="100"></label>`, '儲存', m => {
        const clear = $('#wf-noexpiry', m).checked, date = $('#wf-date', m).value;
        if (!clear && !date) { $('#wf-err', m).textContent = '請選日期，或勾選清除期限'; return; }
        run(m, () => rpc('wallet_set_expiry', { p_club: cid, p_customer: id, p_date: clear ? null : date, p_note: $('#wf-note', m).value }), '期限已更新');
      });
    } else if (op === 'adjust') {
      form('調整餘額', `<p class="small muted" style="margin:0">填正數增加、負數減少。</p>${num('wf-principal', '本金', 0, '')}${num('wf-bonus', '贈送金', 0, '')}<label class="f">原因 *<input id="wf-note" maxlength="200"></label>`, '調整', m =>
        run(m, () => rpc('wallet_adjust', { p_club: cid, p_customer: id, p_principal: val(m, 'wf-principal'), p_bonus: val(m, 'wf-bonus'), p_note: $('#wf-note', m).value }), '已調整'));
    }
  }

  function changePhone(c) {
    if (!canChangePhone(c)) return;
    const field = (i, label) => `<label class="f">${label}<input type="text" inputmode="numeric" id="${i}" name="${i}" maxlength="16" placeholder="09xx-xxx-xxx" autocomplete="off"></label>`;
    form('更換手機號碼', `<p class="small" style="margin:0"><b>這位顧客在本系統的所有俱樂部都會改用新號碼登入，密碼不變</b></p><p class="small muted" style="margin:0">送出前請先確認對方是本人。目前號碼：${esc(c.phone ? fmtPhone(c.phone) : '—')}</p>${field('cp-new', '新手機號碼')}${field('cp-again', '再輸入一次新手機號碼')}`, '確認更換', m => {
      const err = t => { $('#wf-err', m).textContent = t; };
      const phone = $('#cp-new', m).value, again = $('#cp-again', m).value;
      if (!validPhone(phone)) return err('請輸入 09 開頭的 10 碼手機號碼');
      if (normPhone(phone) !== normPhone(again)) return err('兩次輸入的號碼不一樣');
      err('');
      act(() => rpc('change_account_phone', { p_club: clubId(), p_user: c.user_id, p_new_phone: normPhone(phone) }), '已更換，請通知顧客改用新號碼登入', $('#wf-err', m)).then(ok => ok && reopen(c.customer_id));
    });
  }

  function editCustomer(c) {
    if (!canEditCustomer()) return;
    const id = c.customer_id, cur = Store.get('customers', id) || {};
    const field = (i, label, v, max) => `<label class="f">${label}<input type="text" id="${i}" value="${esc(v || '')}" maxlength="${max}" autocomplete="off" autocapitalize="off"></label>`;
    const before = { nick: c.nick || '', game: c.game_id || '', line: cur.line || '' };
    form('修改顧客資料', `<p class="small muted" style="margin:0">暱稱顧客與員工都看得到，不可以填密碼。</p>${field('ce-nick', '暱稱', before.nick, 30)}${field('ce-game', '遊戲 ID', before.game, 40)}${field('ce-line', 'LINE ID', before.line, 40)}`, '儲存', m => {
      const v = i => $(`#${i}`, m).value.trim();
      const nick = v('ce-nick');
      /* 原本就沒有暱稱、這次也沒填：不送暱稱 */
      act(() => rpc('update_customer', { p_customer: id, p_nick: nick || before.nick ? nick : null, p_game_id: v('ce-game'), p_line_id: v('ce-line') }), '顧客資料已更新', $('#wf-err', m)).then(ok => ok && reopen(id));
    });
  }

  async function logRows() {
    const list = await fetchAll(() => sb.from('wallet_txns').select('*').eq('club_id', clubId()).order('id'));
    return [['時間', '顧客', '類型', '本金', '贈送金', '本金餘額', '贈送金餘額', '說明', '經手'],
      ...list.map(t => [tpeStamp(t.at).replace('T', ' '), custName(t.customer_id), TXN_NAMES[t.type], t.principal_delta, t.bonus_delta, t.principal_after, t.bonus_after, txnNote(t), t.actor]),
      ['合計', '', '', sumBy(list, 'principal_delta'), sumBy(list, 'bonus_delta'), '', '', '', '']];
  }

  return { balance, expired, visible, card, pendingCard, moneyCard, settingsCard, logRows };
})();
