/* 共用工具：跳脫、金額、圖示、頭像、彈窗、提示、路由、登入 */
const esc = v => String(v == null ? '' : v).replace(/[&<>"'`]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const money = n => `${n < 0 ? '-' : ''}$${Math.abs(Math.round(n || 0)).toLocaleString('en-US')}`;
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
const fmtDate = s => { const d = parseYmd(s.slice(0, 10)); return `${d.getMonth() + 1}/${d.getDate()}（${WEEK[d.getDay()]}）`; };
const curMonth = () => ymd(nowTpe()).slice(0, 7);
/* 營業日的第幾小時，可帶 .5（13.5 → 13:30） */
const hourLabel = h => `${pad2(Math.floor(h) % 24)}:${h % 1 ? '30' : '00'}`;
const hm = t => { const [h, m] = String(t).split(':'); return +h + (+m || 0) / 60; };
const fmtPhone = v => { const d = normPhone(v); return d.length === 10 ? `${d.slice(0, 4)}-${d.slice(4, 7)}-${d.slice(7)}` : String(v || ''); };
const fmtStamp = s => `${+s.slice(5, 7)}/${+s.slice(8, 10)} ${s.slice(11, 16)}`;
/* 只接受本機預覽（data:）或自己這個專案的儲存空間網址 */
const safeImage = v => /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(v || '') || (!!v && String(v).startsWith(`${CFG.supabaseUrl}/storage/v1/object/`) && !/["<>\s]/.test(v));
/* 照片縮圖：最長邊 max、JPEG 品質 q。src 可以是檔案或 data URL */
function resizeImage(src, max, q, opt = {}) {
  return new Promise((res, rej) => {
    const draw = url => {
      const img = new Image();
      img.onerror = rej;
      img.onload = () => {
        const k = Math.min(1, max / (opt.byWidth ? img.width : Math.max(img.width, img.height)));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * k));
        c.height = Math.max(1, Math.round(img.height * k));
        const g = c.getContext('2d');
        g.drawImage(img, 0, 0, c.width, c.height);
        if (opt.keepAlpha && g.getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 3 && v < 250)) return res(c.toDataURL('image/png'));
        g.globalCompositeOperation = 'destination-over';
        g.fillStyle = '#fff';
        g.fillRect(0, 0, c.width, c.height);
        res(c.toDataURL('image/jpeg', q));
      };
      img.src = url;
    };
    if (typeof src === 'string') return draw(src);
    if (!/^image\//.test(src.type)) return rej(new Error('type'));
    const fr = new FileReader();
    fr.onerror = rej;
    fr.onload = () => draw(fr.result);
    fr.readAsDataURL(src);
  });
}
const safeColor = (c, d = '#cccccc') => (/^#[0-9a-fA-F]{6}$/.test(c) ? c : d);

const ICONS = {
  home: '<path d="M3 11l9-7 9 7v9a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1z"/>',
  gift: '<path d="M4 11h16v9H4zM3 7h18v4H3zM12 7v13M12 7c-5 0-5-5-2-4 1.5.5 2 4 2 4zm0 0c5 0 5-5 2-4-1.5.5-2 4-2 4z"/>',
  shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.500-1-8-4-8-9V6zM8.500 12l2.500 2.500 4.500-5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.500 2"/>',
  bed: '<path d="M3 19V6M3 15h18v4M3 11h12a6 6 0 016 4M7 11V9h4v2"/>',
  box: '<path d="M3 8l9-5 9 5v8l-9 5-9-5zM3 8l9 5 9-5M12 13v8"/>',
  dice: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M8.500 8.500h.01M15.500 8.500h.01M12 12h.01M8.500 15.500h.01M15.500 15.500h.01"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3M8 21h8"/>',
  moon: '<path d="M20 14.500A8.500 8.500 0 019.500 4a8.500 8.500 0 1010.500 10.500z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.500 1.500M17.500 17.500L19 19M19 5l-1.500 1.500M6.500 17.500L5 19"/>',
  rocket: '<path d="M12 3c4 2 6 6 5 11l-2 2H9l-2-2C6 9 8 5 12 3zM7 13l-3 3v4l4-2M17 13l3 3v4l-4-2M10.500 19v2M13.500 19v2"/><circle cx="12" cy="10" r="2"/>',
  users: '<circle cx="9" cy="8" r="3.500"/><path d="M2.500 20c0-4 3-6 6.500-6s6.500 2 6.500 6M16 5a3.500 3.500 0 010 6.500M17.500 14.500c2.500.8 4 2.700 4 5.500"/>',
  cal: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4M9 15l2 2 4-4"/>',
  star: '<path d="M12 3l2.700 5.600 6.100.8-4.500 4.200 1.200 6-5.500-3-5.500 3 1.200-6L3.200 9.400l6.100-.8z"/>',
  wallet: '<rect x="3" y="6" width="18" height="14" rx="3"/><path d="M3 10h18M16 15h2M6 6l10-3 1 3"/>',
  chart: '<path d="M4 20V4M4 20h16M8 17v-5M12 17V8M16 17v-7"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  sheet: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M3 14.500h18M9 9v11M15 9v11"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="M8 12.500l3 3 5-6"/>',
  down: '<path d="M12 3v12M7 11l5 5 5-5M4 20h16"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>',
  tag: '<path d="M3 12V4h8l10 10-8 8zM7.500 8.500h.01"/>',
  music: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
  bell: '<path d="M6 17v-6a6 6 0 0112 0v6l2 2H4zM10 21h4M12 3v2"/>',
  grab: '<path d="M13 3L5 14h6l-1 7 9-12h-6z"/>',
  head: '<path d="M4 14v-2a8 8 0 0116 0v2M4 14h3v5H5a1 1 0 01-1-1zM20 14h-3v5h2a1 1 0 001-1zM17 19c0 2-3 2-5 2"/>',
  mute: '<path d="M9 18V9m0-4l11-2v12M3 3l18 18"/><circle cx="6" cy="18" r="3"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  chat: '<path d="M21 11.500c0 4.400-4 8-9 8-1.200 0-2.300-.2-3.400-.6L3 21l1.600-4.200C3.600 15.300 3 13.500 3 11.500c0-4.400 4-8 9-8s9 3.600 9 8zM8 11.500h.01M12 11.500h.01M16 11.500h.01"/>',
  coin: '<circle cx="12" cy="12" r="9"/><path d="M15 8.500c-4-2-7 2-3 3.500s1 5.500-3 3.500M12 6v1.500M12 16.500V18"/>',
  paw: '<circle cx="6" cy="10" r="2"/><circle cx="10" cy="6" r="2"/><circle cx="15" cy="6" r="2"/><circle cx="19" cy="10" r="2"/><path d="M12.500 11c-3 0-6 4-5 7 .8 2 3 .5 5 .5s4.200 1.500 5-.5c1-3-2-7-5-7z"/>'
};
const icon = n => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n] || ICONS.paw}</svg>`;

const logoSVG = () => `<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="15" cy="17" r="12" fill="#b9ab98"/><circle cx="15" cy="17" r="6.500" fill="#f3b5a5"/><circle cx="49" cy="17" r="12" fill="#b9ab98"/><circle cx="49" cy="17" r="6.500" fill="#f3b5a5"/><ellipse cx="32" cy="37" rx="23" ry="21" fill="#d8ccb9"/><path d="M10 31C11 16 21 12 32 12s21 4 22 19c-14-5-30-5-44 0z" fill="#2f4a3a"/><circle cx="32" cy="19" r="4" fill="#ffe7a3"/><circle cx="23" cy="39" r="3.500" fill="#2b2a24"/><circle cx="41" cy="39" r="3.500" fill="#2b2a24"/><circle cx="24.200" cy="37.800" r="1.200" fill="#fff"/><circle cx="42.200" cy="37.800" r="1.200" fill="#fff"/><ellipse cx="32" cy="46" rx="3.500" ry="2.500" fill="#d9688a"/><path d="M28 50q4 4 8 0" stroke="#2b2a24" stroke-width="2" fill="none" stroke-linecap="round"/><circle cx="17" cy="47" r="3.500" fill="#f3b5a5"/><circle cx="47" cy="47" r="3.500" fill="#f3b5a5"/></svg>`;

/* Q 版原創頭像：依兵種與配色組合 */
function avatarSVG(p) {
  if (safeImage(p.photo)) return `<img src="${esc(p.photo)}" alt="${esc(p.name)} 的照片">`;
  const L = p.look || {};
  const bg = safeColor(L.bg, '#bfdccf'), gear = safeColor(L.gear, '#2f4a3a'), hair = safeColor(L.hair, '#3b2a22');
  const n = Math.abs(Number(L.style) || 0) % 12;
  const female = !/男/.test(p.cat || '');
  const skin = ['#ffe0c4', '#f8d0ac', '#ffe8d2', '#eec29c'][n % 4];
  const ink = '#2b2a24';
  let back = '', top = '';
  if (female) {
    back = [
      `<path d="M22 52C18 22 82 22 78 52l4 28q-10 6-16-2H34q-6 8-16 2z" fill="${hair}"/>`,
      `<circle cx="22" cy="30" r="12" fill="${hair}"/><circle cx="78" cy="30" r="12" fill="${hair}"/><circle cx="50" cy="50" r="31" fill="${hair}"/>`,
      `<path d="M50 20c-40 0-30 45-32 60h64c-2-15 8-60-32-60z" fill="${hair}"/><path d="M74 34q24 8 12 38-2-18-14-24z" fill="${hair}"/>`
    ][n % 3];
  }
  const fringe = [
    `<path d="M24 50C24 24 76 24 76 50q-10-2-14-14-12 16-38 14z" fill="${hair}"/>`,
    `<path d="M24 50C22 22 78 22 76 50l-9-13-6 9-9-11-9 11-7-9z" fill="${hair}"/>`,
    `<path d="M24 48C26 22 74 22 76 48q-26-20-52 0z" fill="${hair}"/>`
  ][(n + 1) % 3];
  const helmet = `<path d="M21 46C19 8 81 8 79 46q-29-12-58 0z" fill="${gear}"/><path d="M22 43q28-12 56 0" stroke="#00000030" stroke-width="5" fill="none"/>`;
  if (p.cls === '突擊') top = helmet + (n % 2 ? `<rect x="30" y="24" width="40" height="9" rx="4.500" fill="#ffe7a3" stroke="${ink}" stroke-width="2"/>` : `<path d="M50 13l5 11h-10z" fill="#ffe7a3"/>`);
  else if (p.cls === '支援') top = n % 2 ? `${fringe}<path d="M27 30q23-20 46 0l-4 6q-19-12-38 0z" fill="${gear}"/><circle cx="72" cy="27" r="7" fill="#fff"/><path d="M72 23v8M68 27h8" stroke="#d9534f" stroke-width="3"/>` : `${fringe}<path d="M30 24h40l-4-12q-16-7-32 0z" fill="#fff" stroke="${gear}" stroke-width="3"/><path d="M50 12v9M45.500 16.500h9" stroke="${gear}" stroke-width="3.500"/>`;
  else if (p.cls === '工程') top = `<path d="M24 42C22 10 78 10 76 42z" fill="${gear}"/><rect x="17" y="39" width="66" height="7" rx="3.500" fill="${gear}"/><rect x="45" y="17" width="10" height="21" rx="4" fill="#ffffff55"/>${n % 2 ? `<circle cx="38" cy="32" r="6" fill="#bfe3f2" stroke="${ink}" stroke-width="2"/><circle cx="62" cy="32" r="6" fill="#bfe3f2" stroke="${ink}" stroke-width="2"/>` : ''}`;
  else top = `${fringe}<path d="M22 44C20 6 80 6 78 44l-5-4C72 20 28 20 27 40z" fill="${gear}"/><circle cx="${n % 2 ? 68 : 32}" cy="24" r="7" fill="#d6f3ff" stroke="${ink}" stroke-width="2.500"/>`;
  const eyes = [
    `<circle cx="39" cy="54" r="4" fill="${ink}"/><circle cx="61" cy="54" r="4" fill="${ink}"/><circle cx="40.500" cy="52.500" r="1.400" fill="#fff"/><circle cx="62.500" cy="52.500" r="1.400" fill="#fff"/>`,
    `<path d="M34 55q5-7 10 0M56 55q5-7 10 0" stroke="${ink}" stroke-width="3" fill="none" stroke-linecap="round"/>`,
    `<ellipse cx="39" cy="54" rx="3.500" ry="5" fill="${ink}"/><path d="M56 54h10" stroke="${ink}" stroke-width="3" stroke-linecap="round"/>`
  ][female ? n % 3 : [0, 0, 2, 1][n % 4]];
  const mouth = [`<path d="M43 65q7 7 14 0" stroke="${ink}" stroke-width="2.600" fill="none" stroke-linecap="round"/>`, `<path d="M43 64h14q-1 9-7 9t-7-9z" fill="#c0495c"/>`, `<path d="M44 66q3 4 6 0 3 4 6 0" stroke="${ink}" stroke-width="2.200" fill="none" stroke-linecap="round"/>`][(n + 2) % 3];
  const badge = { 突擊: '<path d="M2-9l-9 11h6l-2 8 9-11H0z" fill="#fff"/>', 支援: '<path d="M-2.500-8h5v5.500H8v5H2.500V8h-5V2.500H-8v-5h5.500z" fill="#fff"/>', 工程: '<path d="M7-5a6 6 0 01-8 7l-5 6-3-3 6-5a6 6 0 017-8l-3 4 3 3z" fill="#fff"/>', 偵察: '<path d="M-9 0q9-10 18 0-9 10-18 0z" fill="#fff"/><circle r="3" fill="#2b2a24"/>' }[p.cls] || '';
  return `<svg viewBox="0 0 100 100" role="img" aria-label="${esc(p.name)} 的頭像"><rect width="100" height="100" fill="${bg}"/><circle cx="14" cy="18" r="3" fill="#ffffffaa"/><circle cx="88" cy="30" r="2" fill="#ffffffaa"/><circle cx="84" cy="12" r="4" fill="#ffffff66"/>${back}<path d="M18 100q4-24 32-24t32 24z" fill="${gear}"/><path d="M42 78l8 10 8-10z" fill="#ffffff88"/><circle cx="50" cy="52" r="27" fill="${skin}"/>${top}${eyes}${mouth}<circle cx="31" cy="63" r="5" fill="#f28b82" opacity=".45"/><circle cx="69" cy="63" r="5" fill="#f28b82" opacity=".45"/><g transform="translate(80 80)"><circle r="14" fill="${gear}" stroke="#fff" stroke-width="3"/>${badge}</g></svg>`;
}

const PRIVACY_HTML = () => {
  const st = Store.settings();
  return `<p class="small muted">這是範本文字，俱樂部可依實際情況修改。</p>
  <h4>我們收集哪些資料</h4><p>手機號碼（當作登入帳號）、暱稱、遊戲 ID、LINE ID（選填），你回報付款或爭議時上傳的末五碼、說明與截圖，以及你填的陪陪評分表（分數與意見）。使用儲值時，另外保存儲值紀錄（儲值與扣款金額、餘額變動、你回報的付款資訊）。</p>
  <h4>用在哪裡</h4><p>建立與管理訂單、安排打手、核對款項、處理爭議與客服聯繫、製作俱樂部內部帳務。不會販售給第三人。</p>
  <h4>誰看得到</h4><p>你自己與俱樂部依職務分配的員工。評分表只公開每位打手的平均分數，意見只有老闆與客服看得到。打手只在排定後看得到你的遊戲 ID 與 LINE ID，看不到手機號碼。</p>
  <h4>保存與刪除</h4><p>訂單與帳務紀錄會保存供對帳使用。想查詢、更正或刪除資料，請聯絡客服。</p>
  <h4>聯絡方式</h4><p>LINE 官方客服：<b>${esc(st.lineId || '（尚未提供）')}</b></p>`;
};
/* 功能開關。這裡只決定畫面顯不顯示，真正的限制在資料庫 */
const feat = k => (Store.settings().features || {})[k] !== false;

/* 官方 LINE 連結：老闆填了完整連結就照用；否則用 @ 開頭的官方帳號 ID（有預填文字就開對話帶字，沒有就開官方帳號）。都沒有回空字串 */
const LINE_URL_RE = /^https:\/\/(line\.me|lin\.ee)\/[^\s"<>]*$/;
const buildLineHref = (lineId, lineUrl, text = '') => {
  if (lineUrl) return lineUrl.length <= 200 && LINE_URL_RE.test(lineUrl) ? lineUrl : '';
  const id = String(lineId || '').trim();
  if (!/^@[A-Za-z0-9._-]+$/.test(id)) return '';
  return text ? `https://line.me/R/oaMessage/${encodeURIComponent(id)}/?${encodeURIComponent(text)}` : `https://line.me/R/ti/p/${encodeURIComponent(id)}`;
};
const lineHref = text => buildLineHref(Store.settings().lineId, Store.settings().lineUrl, text);
/* 一定用真的連結（不是 window.open），iPhone Safari 才不會擋 */
const lineLink = (text = '', label = '開啟官方 LINE', cls = 'btn sm') => { const href = lineHref(text); return href ? `<a class="${cls} line-open" href="${esc(href)}" target="_blank" rel="noopener">${label}</a>` : ''; };
/* 「傳明細」用：沒有可開的連結時，退回複製 ID */
const lineCta = (text, cls = 'btn sm') => lineLink(text, '開啟官方 LINE 傳明細', cls) || (Store.settings().lineId ? `<button class="${cls} soft" data-act="copy" data-text="${esc(Store.settings().lineId)}">複製 LINE ID</button>` : '');
const forgotText = () => `忘記密碼請聯絡 LINE 官方客服${Store.settings().lineId ? `（${Store.settings().lineId}）` : ''}，由客服幫你重設。`;

const UI = {
  pages: {}, actions: {}, changes: {}, route: 'home', dirty: false,

  /* ----- 提示與彈窗 ----- */
  toast(msg, type) {
    const t = document.createElement('div');
    t.className = 'toast' + (type ? ' ' + type : '');
    t.textContent = msg;
    $('#toasts').appendChild(t);
    setTimeout(() => t.remove(), 2800);
  },
  modals: [],
  modal({ title, body, foot = '', wide = false, onMount, onClose }) {
    const prev = document.activeElement;
    const ov = document.createElement('div');
    ov.className = 'overlay';
    ov.innerHTML = `<div class="modal${wide ? ' wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}" tabindex="-1">
      <div class="modal-head"><h3>${esc(title)}</h3><button class="iconbtn" data-close aria-label="關閉">${icon('close')}</button></div>
      <div class="modal-body">${body}</div>${foot ? `<div class="modal-foot">${foot}</div>` : ''}</div>`;
    const close = () => {
      if (!ov.isConnected) return;
      ov.remove();
      UI.modals = UI.modals.filter(m => m.el !== ov);
      if (!UI.modals.length) document.body.style.overflow = '';
      if (prev && prev.isConnected) prev.focus();
      if (onClose) onClose();
    };
    ov.addEventListener('click', e => { if (e.target === ov || e.target.closest('[data-close]')) close(); });
    document.body.appendChild(ov);
    document.body.style.overflow = 'hidden';
    UI.modals.push({ el: ov, close });
    Files.hydrate(ov);
    $('.modal', ov).focus();
    if (onMount) onMount(ov, close);
    return close;
  },
  closeAll() { [...UI.modals].reverse().forEach(m => m.close()); },
  ask({ title, text, ok = '確定', danger = false }) {
    return new Promise(res => {
      let yes = false;
      UI.modal({
        title, body: `<p>${esc(text)}</p>`,
        foot: `<button class="btn soft" data-close>先不要</button><button class="btn ${danger ? 'danger' : ''}" data-ok>${esc(ok)}</button>`,
        onMount: (el, close) => $('[data-ok]', el).addEventListener('click', () => { yes = true; close(); }),
        onClose: () => res(yes)
      });
    });
  },

  /* ----- 身分 ----- */
  roleName: { customer: '顧客', player: '打手', cs: '客服', accountant: '會計', boss: '老闆' },
  /* 資料庫叫 owner，畫面沿用展示版的 boss */
  staffRoles() { const me = Store.me; return me ? ['owner', 'cs', 'accountant', 'player'].filter(r => me.roles.includes(r)).map(r => (r === 'owner' ? 'boss' : r)) : []; },
  session() {
    const me = Store.me;
    if (!me) return null;
    if (APP === 'site') return { role: 'customer', id: me.customer.id };
    const list = UI.staffRoles().filter(r => r !== 'player' || me.playerId);
    if (!list.length) return null;
    const role = list.includes(Store.pref('role')) ? Store.pref('role') : list[0];
    return { role, id: role === 'player' ? me.playerId : me.userId, roles: list };
  },
  userName(s = UI.session()) {
    if (!s) return '';
    const c = Store.me.customer;
    if (s.role === 'customer') return c.nick || fmtPhone(c.phone) || '會員';
    if (s.role === 'player') return Orders.pname(s.id);
    return UI.roleName[s.role];
  },
  switchRole(role) { Store.setPref('role', role); Admin.tab = ''; UI.closeAll(); UI.render(); window.scrollTo(0, 0); },
  forgetForm() { Booking.s = null; },
  async logout() {
    UI.forgetForm();
    await Auth.signOut();
    Store.reset();
    Featured.reset();
    await Store.reload();
    UI.toast('已登出');
    if (APP === 'site') UI.go('home'); else UI.render();
  },
  async afterAuth(after) {
    Store.reset();
    await Store.reload();
    UI.toast(`歡迎，${Store.me ? Store.me.customer.nick || '回來' : ''}`);
    if (after) after(); else UI.render();
  },
  loginModal(after, { register = false } = {}) {
    UI.modal({
      title: '登入／註冊',
      body: `<form class="stack" id="lg-form" novalidate><div class="login-mark">${brandMark()}</div>
        <div class="chips" style="margin:0" ${APP === 'admin' ? 'hidden' : ''}><button type="button" class="chip" data-mode="login">登入</button><button type="button" class="chip" data-mode="register">註冊新帳號</button></div>
        <div class="stack" data-reg hidden><label class="f">暱稱 *（顧客與員工都看得到，不要填密碼）<input type="text" id="lg-nick" name="display-name" maxlength="30" autocomplete="off" autocapitalize="off"></label><label class="f">遊戲 ID *<input type="text" id="lg-gameid" name="game-id" maxlength="40" autocomplete="off"></label><label class="f">LINE ID（選填）<input type="text" id="lg-line" name="line-id" maxlength="40" autocomplete="off"></label></div>
        <label class="f">手機號碼<input type="tel" inputmode="numeric" id="lg-phone" placeholder="09xx-xxx-xxx" maxlength="16" autocomplete="username"></label>
        <label class="f">密碼（至少 8 個字）<input type="password" id="lg-pass" maxlength="72" autocomplete="current-password"></label>
        <div class="stack" data-reg hidden>
          <p class="small muted" style="margin:0">註冊即表示同意 <button type="button" class="linkbtn" id="lg-privacy">隱私權說明</button>。我們不寄簡訊驗證碼。</p></div>
        <p class="small muted" style="margin:0" data-login><button type="button" class="linkbtn" id="lg-forgot">忘記密碼？</button></p><p class="small" id="lg-forgot-text" hidden style="margin:0">${esc(forgotText())} ${lineLink('', '開啟官方 LINE', 'linkbtn')}</p>
        <p class="err" id="lg-err" role="alert"></p><button class="btn block" id="lg-ok">登入</button></form>`,
      onMount: (el, close) => {
        let reg = register;
        const draw = () => {
          $$('[data-mode]', el).forEach(x => x.classList.toggle('on', (x.dataset.mode === 'register') === reg));
          $$('[data-reg]', el).forEach(x => { x.hidden = !reg; });
          $('[data-login]', el).hidden = reg;
          if (reg) $('#lg-forgot-text', el).hidden = true;
          $('#lg-ok', el).textContent = reg ? '註冊並登入' : '登入';
          $('#lg-pass', el).autocomplete = reg ? 'new-password' : 'current-password';
          $('#lg-err', el).textContent = '';
        };
        $$('[data-mode]', el).forEach(b => b.addEventListener('click', () => { reg = b.dataset.mode === 'register'; draw(); }));
        $('#lg-forgot', el).addEventListener('click', () => { $('#lg-forgot-text', el).hidden = false; });
        $('#lg-privacy', el).addEventListener('click', () => UI.privacy());
        $('#lg-form', el).addEventListener('submit', async e => {
          e.preventDefault();
          const err = t => { $('#lg-err', el).textContent = t; };
          const phone = $('#lg-phone', el).value, pass = $('#lg-pass', el).value;
          if (!validPhone(phone)) return err('請輸入 09 開頭的 10 碼手機號碼');
          if (pass.length < 8) return err('密碼至少 8 個字');
          const nick = $('#lg-nick', el).value.trim(), gameId = $('#lg-gameid', el).value.trim();
          if (reg && (!nick || !gameId)) return err('請填暱稱與遊戲 ID');
          const line = $('#lg-line', el).value.trim();
          if (reg && [nick, gameId, line].some(v => v && v === pass)) return err('暱稱、遊戲 ID、LINE ID 不能和密碼一樣（大家都看得到），請重新填寫');
          if ($('#lg-ok', el).disabled) return;
          $('#lg-ok', el).disabled = true;
          err('');
          try {
            if (reg) await Auth.signUp(phone, pass, { nick, gameId, line: $('#lg-line', el).value.trim() });
            else await Auth.signIn(phone, pass);
            close();
            await UI.afterAuth(after);
          } catch (ex) {
            err(errText(ex));
            const ok = $('#lg-ok', el);
            if (ok) ok.disabled = false;
          }
        });
        draw();
      }
    });
  },
  privacy() { UI.modal({ title: '隱私權說明', body: PRIVACY_HTML() }); },

  /* ----- 路由 ----- */
  ROUTES: APP === 'admin' ? ['admin'] : ['home', 'plans', 'players', 'booking', 'pay', 'reviews', 'me', 'privacy'],
  home: APP === 'admin' ? 'admin' : 'home',
  go(route) {
    if (!UI.ROUTES.includes(route)) route = UI.home;
    UI.closeAll();
    UI.route = route;
    try { if (location.hash !== '#' + route) location.hash = route; } catch (e) { /* 改不了網址也能運作 */ }
    UI.render();
    window.scrollTo(0, 0);
    Store.poll();
  },
  render() {
    Sortable.cancel();
    if (UI.route === 'reviews' && !feat('ratings')) UI.route = 'home';
    UI.renderChrome();
    const main = $('#app');
    const strip = $('.days', main);
    const stripX = strip ? strip.scrollLeft : 0;
    main.classList.toggle('admin-main', UI.route === 'admin');
    main.innerHTML = '';
    UI.pages[UI.route](main);
    Files.hydrate(main);
    UI.dirty = false;
    if ($('.days', main)) $('.days', main).scrollLeft = stripX;
  },
  /* 局部更新：保留捲動位置 */
  refresh() {
    const y = window.scrollY;
    const side = $('.side'), sheet = $('#sheet');
    const x = side ? side.scrollLeft : 0, sx = sheet ? sheet.scrollLeft : 0, sy = sheet ? sheet.scrollTop : 0;
    UI.render();
    if ($('.side')) $('.side').scrollLeft = x;
    if ($('#sheet')) { $('#sheet').scrollLeft = sx; $('#sheet').scrollTop = sy; }
    window.scrollTo(0, y);
  },
  /* 背景更新：使用者正在打字或表單改到一半時不重畫 */
  softRender() {
    const f = document.activeElement;
    const typing = f && $('#app').contains(f) && f.matches('select,textarea,input:not([type=checkbox]):not([type=radio])') && !f.closest('[data-nodirty]');
    if (typing || UI.dirty || Sortable.active || Featured.busy) UI.renderChrome(); else UI.refresh();
  },
  renderChrome() {
    Names.sync();
    const st = Store.settings();
    const s = UI.session();
    document.title = (APP === 'admin' ? '後台｜' : '') + st.name;
    const link = (r, label, ic, extra = '') => `<a href="#${r}" class="${UI.route === r ? 'on' : ''}">${ic ? icon(ic) : ''}<span>${label}</span>${extra}</a>`;
    const out = (href, label) => `<a href="${href}" data-out-link>${label}</a>`;
    Look.apply();
    $('#brandname').textContent = st.name;
    $('#footname').textContent = T('footer.text').replace(/\{name\}/g, () => st.name);
    $('#logo').innerHTML = brandMark();
    if (APP === 'site') {
      $('#topnav').innerHTML = link('plans', TH('nav.plans')) + link('players', TH('nav.players')) + (feat('ratings') ? link('reviews', TH('nav.reviews')) : '') + link('pay', TH('nav.pay')) +
        (s ? link('me', TH('nav.me')) : '') + (UI.staffRoles().length ? out('admin/', '後台') : '');
      $('#tabbar').innerHTML = link('home', TH('tab.home'), 'home') + link('plans', TH('tab.plans'), 'tag') + link('players', TH('tab.players'), 'users') +
        link('booking', TH('tab.booking'), 'cal') + link('me', TH('tab.me'), 'list', activeBadge()) + (feat('ratings') ? link('reviews', TH('tab.reviews'), 'star') : '') + link('pay', TH('tab.pay'), 'wallet');
    } else {
      $('#topnav').innerHTML = out('../', '回前台網站');
      $('#tabbar').hidden = true;
      document.body.classList.add('is-admin');
      let bar = $('#rolebar');
      if (!bar) { bar = document.createElement('div'); bar.id = 'rolebar'; $('header.top').appendChild(bar); }
      bar.hidden = !(s && s.roles.length > 1);
      bar.innerHTML = bar.hidden ? '' : `<div class="chips" role="radiogroup" aria-label="切換身分">${s.roles.map(r => `<button class="chip${r === s.role ? ' on' : ''}" role="radio" aria-checked="${r === s.role}" data-act="role" data-role="${r}">${UI.roleName[r]}</button>`).join('')}</div>`;
    }
    const bell = $('#bellbtn');
    bell.hidden = !s;
    const unread = s ? Notices.mine().filter(n => !n.read).length : 0;
    bell.innerHTML = icon('bell') + (unread ? `<span class="count">${unread > 99 ? '99+' : unread}</span>` : '');
    bell.setAttribute('aria-label', unread ? `通知，${unread} 則未讀` : '通知');
    const u = $('#userbtn');
    u.textContent = Store.me ? (s ? UI.userName(s) : Store.me.customer.nick || '帳號') : '登入';
    u.title = u.textContent;
    const dark = document.documentElement.dataset.theme === 'dark';
    $('#themebtn').innerHTML = icon(dark ? 'sun' : 'moon');
    Music.sync();
    $('#musicbtn').hidden = Music.mode() === 'off';
    $('#musicbtn').innerHTML = icon(Music.playing ? 'music' : 'mute');
    $('#musicbtn').classList.toggle('playing', Music.playing);
    $('#musicbtn').setAttribute('aria-pressed', String(Music.playing));
  },
  userMenu() {
    const me = Store.me;
    if (!me) return UI.loginModal();
    const staff = UI.staffRoles(), app = me.application;
    const b = (attr, label, cls = '') => `<button class="btn ${cls} block" ${attr}>${label}</button>`;
    UI.modal({
      title: `${me.customer.nick || '帳號'}・${fmtPhone(me.customer.phone)}`,
      body: `<div class="stack">${APP === 'site' ? b('data-go="me"', '我的訂單') + (staff.length ? b('data-href="admin/"', '進入後台', 'soft') : '') : b('data-href="../"', '回前台網站', 'soft')}
        ${APP === 'site' && app && app.status === 'pending' ? `<p class="small center" id="apply-state" style="margin:0"><span class="badge warn">員工申請審核中</span></p>` : ''}
        ${APP === 'site' && !(app && app.status === 'pending') && !staff.includes('boss') ? b('data-apply', '申請成為員工', 'soft') : ''}
        ${APP === 'site' && app && app.status === 'rejected' ? '<p class="small muted center" style="margin:0">上一次的員工申請沒有通過。</p>' : ''}
        ${me.customer.id ? b('data-profile', '修改資料', 'soft') : ''}
        ${b('data-password', '修改密碼', 'soft')}
        ${b('data-out', '登出', 'danger')}</div>`,
      onMount: (el, close) => {
        const on = (sel, fn) => { const x = $(sel, el); if (x) x.addEventListener('click', fn); };
        on('[data-go]', () => UI.go('me'));
        on('[data-href]', e => { location.href = e.currentTarget.dataset.href; });
        on('[data-apply]', () => { close(); Accounts.applyModal(); });
        on('[data-out]', () => { close(); UI.logout(); });
        on('[data-password]', () => { close(); UI.passwordModal(); });
        on('[data-profile]', () => { close(); UI.profileModal(); });
      }
    });
  },

  /* 顧客自己改暱稱／遊戲 ID／LINE ID（只改這家俱樂部的資料）。欄位一律文字框、關掉自動填入，避免手機把密碼填進暱稱 */
  profileModal() {
    if (!Store.me || !Store.me.customer.id) return;
    const c = Store.me.customer;
    const field = (id, label, v, max) => `<label class="f">${label}<input type="text" id="${id}" name="${id}" value="${esc(v || '')}" maxlength="${max}" autocomplete="off" autocapitalize="off"></label>`;
    UI.modal({
      title: '修改資料',
      body: `<form class="stack" id="me-form" novalidate autocomplete="off">
        <div class="kv"><span>手機號碼</span><b id="me-phone">${esc(c.phone ? fmtPhone(c.phone) : '—')}</b></div>
        <p class="small muted" style="margin:0">手機號碼是登入帳號，不能自行修改；換號碼請聯絡客服</p>
        ${field('me-nick', '暱稱 *（顧客與員工都看得到，不要填密碼）', c.nick, 30)}${field('me-game', '遊戲 ID', c.gameId, 40)}${field('me-line', 'LINE ID', c.line, 40)}
        <p class="err" id="me-err" role="alert"></p><button class="btn block" id="me-ok">儲存</button></form>`,
      onMount: (el, close) => $('#me-form', el).addEventListener('submit', async e => {
        e.preventDefault();
        const v = id => $('#' + id, el).value.trim();
        if (!v('me-nick')) { $('#me-err', el).textContent = '請填暱稱'; return; }
        const args = { p_club: Store.settings().clubId, p_nick: v('me-nick'), p_game_id: v('me-game'), p_line_id: v('me-line') };
        if (await act(() => rpc('update_my_customer', args), '資料已更新', $('#me-err', el))) close();
      })
    });
  },

  passwordModal() {
    if (!Store.me) return;
    UI.modal({
      title: '修改密碼',
      body: `<form class="stack" id="pw-form" novalidate>
        <label class="f">新密碼（至少 8 個字）<input type="password" id="pw-new" maxlength="72" autocomplete="new-password"></label>
        <label class="f">再輸入一次新密碼<input type="password" id="pw-again" maxlength="72" autocomplete="new-password"></label>
        <p class="err" id="pw-err" role="alert"></p><button class="btn block" id="pw-ok">修改密碼</button></form>`,
      onMount: (el, close) => $('#pw-form', el).addEventListener('submit', async e => {
        e.preventDefault();
        const err = t => { $('#pw-err', el).textContent = t; };
        const pass = $('#pw-new', el).value, ok = $('#pw-ok', el);
        if (pass.length < 8) return err('密碼至少 8 個字');
        if (new TextEncoder().encode(pass).length > 72) return err('密碼太長');
        if (pass !== $('#pw-again', el).value) return err('兩次輸入的密碼不一樣');
        if (ok.disabled) return;
        ok.disabled = true;
        err('');
        try {
          await q(sb.auth.updateUser({ password: pass }));
          close();
          UI.toast('密碼已修改，下次請用新密碼登入');
        } catch (ex) {
          err(errText(ex));
          ok.disabled = false;
        }
      })
    });
  },

  async copy(text) {
    try { await navigator.clipboard.writeText(text); UI.toast('已複製'); return; } catch (e) { /* 改用舊方法 */ }
    const t = document.createElement('textarea');
    t.value = text;
    document.body.appendChild(t);
    t.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    t.remove();
    UI.toast(ok ? '已複製' : '無法自動複製，請手動選取', ok ? '' : 'bad');
  },

  fatal(text) {
    $('#app').innerHTML = `<div class="boot-notice" id="boot-error"><p>頁面載入失敗，請重新整理；如果還是不行，請截圖給管理員。</p><p class="detail">${esc(text)}</p><button class="btn" id="boot-retry">重新載入</button></div>`;
    $('#boot-retry').addEventListener('click', () => location.reload());
  },
  async start() {
    if (!sb) return UI.fatal('缺少 config.js 或 supabase.js');
    document.documentElement.dataset.theme = Store.pref('theme') === 'dark' ? 'dark' : 'light';
    try { await Store.reload(); } catch (e) { console.warn(e); return UI.fatal(errText(e)); }
    document.addEventListener('click', e => {
      if (e.target.closest('[data-privacy]')) { e.preventDefault(); UI.privacy(); return; }
      const a = e.target.closest('a[href^="#"]');
      if (a) { e.preventDefault(); const r = a.getAttribute('href').slice(1); if (r === 'booking') Booking.restart(); UI.go(r); return; }
      const b = e.target.closest('[data-act]');
      if (b && UI.actions[b.dataset.act]) UI.actions[b.dataset.act](b, e);
    });
    document.addEventListener('change', e => {
      const b = e.target.closest('[data-change]');
      if (b && UI.changes[b.dataset.change]) UI.changes[b.dataset.change](b, e);
    });
    const dirty = e => { if ($('#app').contains(e.target) && !e.target.closest('[data-nodirty],[data-change]')) UI.dirty = true; };
    document.addEventListener('input', dirty);
    document.addEventListener('change', dirty);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && UI.modals.length) UI.modals[UI.modals.length - 1].close();
      if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-act][role="button"]')) { e.preventDefault(); e.target.click(); }
    });
    window.addEventListener('hashchange', () => {
      const h = location.hash.slice(1) || UI.home;
      if (h !== UI.route && UI.ROUTES.includes(h)) { UI.closeAll(); UI.route = h; UI.render(); window.scrollTo(0, 0); }
    });
    /* 另一個分頁登入或登出 */
    sb.auth.onAuthStateChange((event, session) => {
      const uid = session ? session.user.id : '';
      setTimeout(async () => {
        if (acting || (Store.me ? Store.me.userId : '') === uid || UI.modals.length) return;
        Store.reset();
        await Store.reload().catch(() => {});
        UI.render();
      }, 300);
    });
    const h = location.hash.slice(1);
    UI.route = UI.ROUTES.includes(h) ? h : UI.home;
    Music.init();
    UI.render();
    if (Store.notice) { UI.toast(Store.notice, 'bad'); }
    Store.live();
  }
};

UI.actions.user = () => UI.userMenu();
UI.actions.login = () => UI.loginModal();
UI.actions.register = () => UI.loginModal(null, { register: true });
UI.actions.role = b => UI.switchRole(b.dataset.role);
UI.actions.theme = () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  Store.setPref('theme', next);
  UI.renderChrome();
};
UI.actions.music = () => { Music.toggle(); UI.renderChrome(); UI.toast(Music.playing ? '♪ 音樂開啟' : '音樂與音效已關閉'); };
UI.actions.copy = el => UI.copy(el.dataset.text);
