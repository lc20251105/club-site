/* 網站文字：顧客看得到、老闆可以自己改的字。老闆改過的存在 club_settings.texts（兩家各自一份），沒改的用這裡的預設。
   一律當純文字：放進 HTML 用 TH()（先跳脫，再代入 {line} 這類代號），放進 textContent 用 T()。 */
const Texts = (() => {
  const list = [];
  const add = (group, rows) => rows.forEach(([key, label, def, multiline = false]) => list.push({ key, group, label, def, multiline, max: multiline ? 300 : 120 }));
  add('首頁', [
    ['home.badge', '主視覺小標籤', '三角洲行動 護航陪玩'],
    ['home.title1', '大標題第一行', '跟緊打手'],
    ['home.title2', '大標題第二行（有底線）', '滿載撤離'],
    ['home.btnBook', '主視覺按鈕：預約', '立即預約'],
    ['home.btnPlayers', '主視覺按鈕：看打手', '看看打手'],
    ['home.btnOrders', '主視覺按鈕：我的訂單', '我的訂單'],
    ['home.stepsTitle', '步驟區標題', '三步驟開撤'],
    ['home.step1t', '步驟 1 標題', '選方案'],
    ['home.step1d', '步驟 1 說明', '體驗、護航、賭紅、趣味單，挑你想玩的。', true],
    ['home.step2t', '步驟 2 標題', '選打手和時間'],
    ['home.step2d', '步驟 2 說明', '指定喜歡的打手，或交給客服安排。', true],
    ['home.step3t', '步驟 3 標題', '匯款完成'],
    ['home.step3d', '步驟 3 說明', '明細截圖或拍照傳至官方 LINE，會計確認就排單。', true],
    ['home.plansTitle', '方案區標題', '熱門方案'],
    ['home.playersTitle', '打手區標題', '人氣打手'],
    ['home.playersEmpty', '打手區沒有資料時', '打手資料整理中。'],
    ['home.scoresTitle', '評分區標題', '打手評分'],
    ['home.scoresEmpty', '評分區沒有資料時', '還沒有評分。']
  ]);
  add('LINE 客服列與頁尾', [
    ['line.label', '客服列小字', 'LINE 官方客服・營業 {open}–{close}'],
    ['line.button', '客服列按鈕', '複製 ID'],
    ['footer.text', '頁尾文字', '{name}']
  ]);
  add('服務方案', [
    ['plans.title', '頁面標題', '服務方案'],
    ['plans.intro', '頁面說明', '點卡片看子方案、完成條件與加購項目。', true],
    ['plans.empty', '沒有方案時', '目前沒有上架的方案']
  ]);
  add('打手名冊', [
    ['players.title', '頁面標題', '打手名冊'],
    ['players.empty', '分類裡沒有人時', '這個分類目前沒有人']
  ]);
  add('顧客評價', [
    ['reviews.title', '頁面標題', '顧客評價'],
    ['reviews.intro', '總分旁的說明', '總滿意度・共 {count} 份評分・已結單的顧客可在「我的訂單」填陪陪評分表', true],
    ['reviews.empty', '沒有評分時', '還沒有評分。']
  ]);
  add('付款方式', [
    ['pay.title', '頁面標題', '付款方式'],
    ['pay.intro', '付款說明', '匯款完成後，請把明細截圖或拍照傳至官方 LINE {line}。', true],
    ['pay.empty', '還沒有收款方式時', '俱樂部還沒有設定收款方式。']
  ]);
  add('預約', [
    ['booking.doneTitle', '預約送出後的標題', '預約送出啦！'],
    ['booking.notOpenTitle', '尚未開放下單的標題', '目前尚未開放線上下單'],
    ['booking.notOpen', '尚未開放下單的說明', '俱樂部還在設定收款方式，想預約請先聯絡 LINE 客服 {line}。', true]
  ]);
  add('回報付款、儲值、小費', [
    ['report.intro', '回報付款視窗的說明', '匯款完成後，請把明細截圖或拍照傳至官方 LINE {line}，再按下面的按鈕通知會計。', true],
    ['report.button', '回報付款視窗的送出按鈕（沒有官方 LINE 連結時）', '我已匯款，通知會計'],
    ['report.lineButton', '回報付款視窗的送出按鈕（會同時開啟官方 LINE）', '回報並開啟官方 LINE'],
    ['topup.intro', '儲值的付款說明', '匯款完成後，請把明細截圖或拍照傳至官方 LINE {line}。', true],
    ['tip.intro', '小費的付款說明', '匯款完成後，請把明細截圖或拍照傳至官方 LINE。', true]
  ]);
  add('我的訂單與評分表', [
    ['me.guest', '沒登入時的說明', '用手機號碼登入後就能看到自己的訂單。', true],
    ['me.empty', '沒有訂單時', '還沒有訂單'],
    ['rating.invite', '評分表邀請文字', '如果闆闆願意，可以幫我們填寫一下陪陪評分表～這能讓我們更直接的收到闆闆意見，便加以改進', true]
  ]);
  add('員工後台', [['admin.gate', '後台登入前的說明', '請用員工帳號登入。']]);
  return { list, defaults: Object.fromEntries(list.map(x => [x.key, x.def])) };
})();

const T = key => { const v = (Store.settings().texts || {})[key]; return typeof v === 'string' && v.trim() ? v : Texts.defaults[key]; };
/* vars 的值要是已經跳脫過的 HTML */
const TH = (key, vars = {}) => esc(T(key)).replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m));

/* ---------- 後台：網站文字（老闆） ---------- */
const TextsPanel = (() => {
  const CODES = { line: 'LINE ID', open: '開始營業時間', close: '打烊時間', name: '俱樂部名稱', count: '評分份數' };
  let draft = null;   // 存檔失敗時保留打好的內容
  const item = x => {
    const val = draft && x.key in draft ? draft[x.key] : T(x.key);
    const attrs = `data-f maxlength="${x.max}" placeholder="${esc(x.def)}"`;
    const codes = (x.def.match(/\{\w+\}/g) || []).map(c => `${c} 會換成${CODES[c.slice(1, -1)]}`).join('、');
    return `<div class="tx-item" data-tx="${x.key}"><label class="f">${esc(x.label)}${x.multiline ? `<textarea ${attrs} rows="3">${esc(val)}</textarea>` : `<input ${attrs} value="${esc(val)}">`}</label>
      <div class="tx-foot"><span class="small muted">預設：${esc(x.def)}${codes ? `<br>${esc(codes)}` : ''}</span><button class="btn sm soft" data-act="tx-reset" data-k="${x.key}">恢復預設</button></div></div>`;
  };
  async function write(texts) {
    const rows = await q(sb.from('club_settings').update({ texts }).eq('club_id', Store.settings().clubId).select('club_id'));
    if (!rows.length) throw new Error('沒有權限');
    draft = null;
  }
  PANELS.texts = el => {
    const groups = [...new Set(Texts.list.map(x => x.group))];
    el.innerHTML = `<h2>網站文字</h2><p class="muted small">改好後按最下面的「儲存文字」，顧客就會看到。留空或按「恢復預設」會用原本的字（也要記得儲存）。</p>
    <div class="stack tx-panel">${groups.map(g => `<div class="card"><h3>${esc(g)}</h3>${Texts.list.filter(x => x.group === g).map(item).join('')}</div>`).join('')}
      <p class="err" id="tx-err" role="alert"></p><div class="row between"><button class="btn" data-act="tx-save">儲存文字</button><button class="btn danger" data-act="tx-reset-all">全部恢復預設</button></div></div>`;
  };
  UI.actions['tx-reset'] = b => {
    const x = Texts.list.find(t => t.key === b.dataset.k);
    $('[data-f]', b.closest('.tx-item')).value = x.def;
    UI.dirty = true;
  };
  UI.actions['tx-save'] = async () => {
    if (!can('texts')) return;
    const values = {}, changed = {};
    for (const x of Texts.list) {
      const v = $(`[data-tx="${x.key}"] [data-f]`).value.trim();
      values[x.key] = v || x.def;
      if (v.length > x.max) return UI.toast(`「${x.group}・${x.label}」最多 ${x.max} 個字`, 'bad');
      if (v && v !== x.def) changed[x.key] = v;
    }
    draft = values;
    UI.dirty = false;
    if (!await act(() => write(changed), '文字已儲存', $('#tx-err'))) UI.dirty = true;
  };
  UI.actions['tx-reset-all'] = async () => {
    if (!can('texts')) return;
    if (!await UI.ask({ title: '全部恢復預設文字', text: '所有改過的網站文字都會換回原本的字。', ok: '恢復預設', danger: true })) return;
    UI.dirty = false;
    act(() => write({}), '已恢復預設文字');
  };
})();
