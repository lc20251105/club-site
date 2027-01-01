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
    ['home.featuredTitle', '推薦區標題（老闆在「方案管理」挑項目）', '現在推薦'],
    ['home.featuredSub', '推薦區副標題（選填）', ''],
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
  add('名稱與用語：身分名稱（改了之後全站都跟著換）', [
    ['role.customer', '顧客', '顧客'], ['role.player', '打手', '打手'], ['role.cs', '客服', '客服'], ['role.accountant', '會計', '會計'], ['role.boss', '老闆', '老闆']
  ]);
  add('名稱與用語：單護、雙護的叫法（改了之後全站都跟著換）', [['term.solo', '單護（1 位打手）', '單護'], ['term.duo', '雙護（2 位打手）', '雙護']]);
  add('名稱與用語：訂單狀態（只改顯示的字）', ['待確認', '已排定', '進行中', '待顧客確認', '已結單', '有爭議', '已取消', '搶單中'].map(s => [`status.${s}`, s, s]));
  add('名稱與用語：選單與按鈕', [
    ['nav.plans', '上方選單：方案', '服務方案'], ['nav.players', '上方選單：打手', '打手名冊'], ['nav.reviews', '上方選單：評價', '顧客評價'], ['nav.pay', '上方選單：付款', '付款方式'], ['nav.me', '上方選單：訂單', '我的訂單'],
    ['tab.home', '下方選單：首頁', '首頁'], ['tab.plans', '下方選單：方案', '方案'], ['tab.players', '下方選單：打手', '打手'], ['tab.booking', '下方選單：預約', '預約'], ['tab.me', '下方選單：訂單', '我的訂單'], ['tab.reviews', '下方選單：評價', '評價'], ['tab.pay', '下方選單：付款', '付款'],
    ['btn.book', '按鈕：送出預約', '送出預約'], ['btn.reportPay', '按鈕：回報付款', '回報付款'], ['btn.reportDone', '按鈕：回報打完了', '回報打完了'], ['btn.confirm', '按鈕：確認完成', '確認完成'], ['btn.claim', '按鈕：我來接', '我來接']
  ]);
  add('名稱與用語：評分表與結單回報', [
    ['rating.title', '評分表名稱', '陪陪評分表'], ['rating.name', '評分表的對象', '陪陪名稱'],
    ['rating.skill', '評分第 1 項', '技術評價'], ['rating.voice', '評分第 2 項', '聲音評價'], ['rating.emotion', '評分第 3 項', '情緒價值'], ['rating.overall', '評分第 4 項', '總滿意度'],
    ['report.valueLabel', '回報欄位 1', '實際撤離金額／保底數字'], ['report.valuePh', '回報欄位 1 的範例', '例如：750W'], ['report.redLabel', '回報欄位 2', '大紅數'], ['report.notePh', '回報備註的範例', '例如：出了一紅，老闆很開心'],
    ['unit.contrib', '接力「打了多少」的單位', '萬']
  ]);
  return { list, defaults: Object.fromEntries(list.map(x => [x.key, x.def])) };
})();

const T = key => { const v = (Store.settings().texts || {})[key]; return typeof v === 'string' && v.trim() ? v : Texts.defaults[key]; };
/* vars 的值要是已經跳脫過的 HTML */
const TH = (key, vars = {}) => esc(T(key)).replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m));

/* ---------- 身分名稱：老闆改了「打手」等稱呼後，把畫面上的字換掉（只換顯示；資料庫與顧客自己打的字不動） ---------- */
const Names = (() => {
  const ROLES = ['customer', 'player', 'cs', 'accountant', 'boss'];
  /* 這幾句裡的「老闆」指的是顧客 */
  const CUSTOMER_PHRASES = ['謝謝老闆', '老闆趕時間', '老闆很開心', '匿名老闆'];
  /* 使用者自己打的欄位：裡面就算有「打手」也不能改 */
  const USER_KEYS = new Set(['name', 'nick', 'intro', 'desc', 'bio', 'rules', 'note', 'reason', 'comment', 'tags', 'cat', 'cls', 'tagline', 'walletTerms', 'account', 'payReport', 'actual', 'gameId', 'line', 'label', 'rateNote', 'unit', 'texts', 'playerCats']);
  const ATTRS = ['placeholder', 'title', 'aria-label'];
  const texts = new WeakMap(), attrs = new WeakMap();
  let map = {}, re = null, signature = '', safe = null, observer = null;

  function userStrings() {
    const out = new Set();
    const walk = (v, mine) => {
      if (typeof v === 'string') { if (mine && v.search(re) >= 0 && !map[v]) out.add(v); re.lastIndex = 0; return; }
      if (Array.isArray(v)) return v.forEach(x => walk(x, mine));
      if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => { if (k !== 'timeline') walk(x, mine || USER_KEYS.has(k)); });
    };
    ['plans', 'players', 'reviews', 'orders', 'customers', 'expenses', 'accounts', 'featured'].forEach(k => walk(Store.list(k), false));
    walk(Store.settings(), false);
    if (Store.me) walk(Store.me.customer, false);
    return [...out].sort((a, b) => b.length - a.length);
  }
  const swap = s => s.replace(re, m => map[m]);
  function convert(s) {
    if (!re) return s;
    safe = safe || userStrings();
    const hit = safe.find(x => s.includes(x));
    if (!hit) return swap(s);
    return s.split(hit).map(convert).join(hit);
  }
  const skip = el => !el || !!el.closest('script,style,textarea,[data-noterm]');
  function textNode(n) {
    if (skip(n.parentElement)) return;
    let rec = texts.get(n);
    if (!rec || n.data !== rec.out) rec = { orig: n.data };
    rec.out = convert(rec.orig);
    texts.set(n, rec);
    if (n.data !== rec.out) {
      const p = n.parentElement;
      if (p.tagName === 'OPTION' && !p.hasAttribute('value')) p.setAttribute('value', p.value);
      n.data = rec.out;
    }
  }
  function element(el) {
    if (el.closest('[data-noterm]')) return;
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (v == null) continue;
      const all = attrs.get(el) || {};
      const rec = all[a] && all[a].out === v ? all[a] : { orig: v };
      rec.out = convert(rec.orig);
      all[a] = rec;
      attrs.set(el, all);
      if (v !== rec.out) el.setAttribute(a, rec.out);
    }
  }
  function walk(root) {
    if (root.nodeType === 3) return textNode(root);
    if (root.nodeType !== 1) return;
    element(root);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) (n.nodeType === 3 ? textNode : element)(n);
  }
  function onMutations(list) {
    if (!re) return;
    safe = null;
    for (const m of list) {
      if (m.type === 'childList') m.addedNodes.forEach(walk);
      else if (m.type === 'characterData') textNode(m.target);
      else element(m.target);
    }
  }
  /* 每次重畫後呼叫：名稱有改動才重掃整頁（改回預設時會還原） */
  function sync() {
    const pairs = [...ROLES.map(r => `role.${r}`), 'term.solo', 'term.duo'].map(k => [Texts.defaults[k], T(k)]).filter(([a, b]) => a !== b);
    const next = JSON.stringify(pairs);
    safe = null;
    if (next === signature) return;
    signature = next;
    map = Object.fromEntries(pairs);
    if (pairs.length) CUSTOMER_PHRASES.forEach(x => { map[x] = x.replace('老闆', T('role.customer') === '顧客' ? '老闆' : T('role.customer')); });
    const keys = Object.keys(map).sort((a, b) => b.length - a.length);
    re = keys.length ? new RegExp(keys.join('|'), 'g') : null;
    if (!observer) {
      observer = new MutationObserver(onMutations);
      observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    }
    walk(document.body);
  }
  return { sync };
})();

/* ---------- 後台：網站文字（老闆） ---------- */
const TextsPanel = (() => {
  const CODES = { line: 'LINE ID', open: '開始營業時間', close: '打烊時間', name: '俱樂部名稱', count: '評分份數' };
  let draft = null;   // 存檔失敗時保留打好的內容
  const item = x => {
    const val = draft && x.key in draft ? draft[x.key] : T(x.key);
    const attrs = `data-f maxlength="${x.max}" placeholder="${esc(x.def)}"`;
    const codes = (x.def.match(/\{\w+\}/g) || []).map(c => `${c} 會換成${CODES[c.slice(1, -1)]}`).join('、');
    return `<div class="tx-item" data-tx="${x.key}"><label class="f">${esc(x.label)}${x.multiline ? `<textarea ${attrs} rows="3">${esc(val)}</textarea>` : `<input ${attrs} value="${esc(val)}">`}</label>
      <div class="tx-foot"><span class="small muted">預設：${esc(x.def || '（空白）')}${codes ? `<br>${esc(codes)}` : ''}</span><button class="btn sm soft" data-act="tx-reset" data-k="${x.key}">恢復預設</button></div></div>`;
  };
  async function write(texts) {
    const rows = await q(sb.from('club_settings').update({ texts }).eq('club_id', Store.settings().clubId).select('club_id'));
    if (!rows.length) throw new Error('沒有權限');
    draft = null;
  }
  PANELS.texts = el => {
    const groups = [...new Set(Texts.list.map(x => x.group))];
    el.innerHTML = `<h2>網站文字</h2><p class="muted small">改好後按最下面的「儲存文字」，顧客就會看到。留空或按「恢復預設」會用原本的字（也要記得儲存）。</p>
    <div class="stack tx-panel" data-noterm>${groups.map(g => `<div class="card"><h3>${esc(g)}</h3>${Texts.list.filter(x => x.group === g).map(item).join('')}</div>`).join('')}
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
