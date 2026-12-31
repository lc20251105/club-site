/* 測試共用工具：開分頁、登入、下單、讀資料庫。所有分頁的 console 錯誤都收在 problems。 */
const { chromium } = require('playwright');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
const { start } = require('../harness/stack');
const { seed, PEOPLE, PASSWORD } = require('../harness/seed');

const VIEWS = { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844 } };
const SHOTS = path.resolve(__dirname, '../shots');
const problems = [];
const T = { env: null, data: null, browser: null, problems, current: '' };

const assert = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => assert(a === b, `${m}：期望 ${JSON.stringify(b)}，實際 ${JSON.stringify(a)}`);
const num = s => Number(String(s).replace(/[^0-9\-]/g, '') || 0);
const sql = async (text, args) => (await T.env.db.query(text, args)).rows;
const one = async (text, args) => (await sql(text, args))[0];
const club = slug => T.data.clubs[slug].id;

async function setup() {
  T.env = await start();
  T.data = await seed(T.env);
  /* 既有情境走「顧客確認」流程；預設（關閉）由 H4 另外測 */
  await sql('update club_settings set customer_confirm_required = true');
  /* 既有情境照原本的人數規則（預設 1 位）；預設雙護由 D 系列另外打開來測 */
  await sql('update club_settings set default_duo = false');
  T.browser = await chromium.launch();
}
async function teardown() {
  if (T.browser) await T.browser.close().catch(() => {});
  if (T.env) await T.env.stop();
}

/* allow：這個分頁預期會出現的錯誤（例如故意打錯密碼時瀏覽器記的 400） */
function watch(page, tag) {
  page.allow = [];
  const add = text => { if (!page.allow.some(r => r.test(text))) problems.push(`[${T.current}] ${tag}: ${text}`); };
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') add(`${m.text()} ${(m.location() || {}).url || ''}`); });
  page.on('pageerror', e => add(`pageerror ${e.message}`));
  page.on('dialog', d => { add(`native dialog ${d.message()}`); d.dismiss().catch(() => {}); });
  page.external = [];
  page.on('request', r => { if (!/^(data|blob):/.test(r.url()) && !r.url().startsWith(T.env.url)) add(`外部連線 ${r.url()}`); });
}
const ready = p => p.waitForSelector('#app > :not(.boot-notice)', { timeout: 15000 });
const idle = p => p.waitForFunction(() => !document.body.classList.contains('busy'), null, { timeout: 15000 });
const settle = async p => { await idle(p); await p.waitForFunction(() => !document.querySelector('#app .loading'), null, { timeout: 15000 }); };

async function open({ user, slug = 'lc', admin = false, view = 'desktop', hash = '', record = false, context } = {}) {
  const ctx = context || await T.browser.newContext({ viewport: VIEWS[view], timezoneId: 'Asia/Taipei', locale: 'zh-TW', acceptDownloads: true, ...(view === 'mobile' ? { hasTouch: true, isMobile: true } : {}) });
  /* 官方 LINE 是外部網站：測試裡用假頁面接住，不真的連出去 */
  if (!context) await ctx.route(/^https:\/\/(line\.me|lin\.ee)\//, r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>LINE</title>' }));
  const page = await ctx.newPage();
  watch(page, `${slug}${admin ? '/admin' : ''} ${user || '訪客'}`);
  if (record) {
    page.seen = [];
    page.on('response', async r => {
      if (!/\/(rest|auth|storage)\/v1\//.test(r.url())) return;
      let body = '';
      try { body = await r.text(); } catch (e) { /* 204 沒有內容 */ }
      page.seen.push({ url: decodeURIComponent(r.url()), method: r.request().method(), status: r.status(), body });
    });
  }
  await page.goto(`${T.env.url}/${slug}/${admin ? 'admin/' : ''}${hash ? '#' + hash : ''}`);
  await ready(page);
  if (user) await login(page, user);
  return page;
}
const close = p => p.context().close();
const credentials = user => (PEOPLE[user] ? { phone: PEOPLE[user][0], password: PASSWORD } : T.data.users[user]);
async function login(p, user, password) {
  const c = typeof user === 'string' ? credentials(user) : user;
  if (await p.$('#gate [data-act="login"]')) await p.click('#gate [data-act="login"]'); else await p.click('#userbtn');
  await p.fill('#lg-phone', c.phone);
  await p.fill('#lg-pass', password || c.password);
  await p.click('#lg-ok');
  await p.waitForSelector('#lg-form', { state: 'detached', timeout: 15000 });
  await p.waitForFunction(() => document.querySelector('#userbtn').textContent !== '登入', null, { timeout: 15000 });
  await settle(p);
}
async function reload(p) { await p.reload(); await ready(p); await settle(p); }
async function go(p, hash) { await p.evaluate(h => UI.go(h), hash); await settle(p); }
async function tab(p, t) {
  await p.click(`[data-act="tab"][data-tab="${t}"]`);
  await p.waitForSelector(`#panel[data-panel="${t}"]`);
  await settle(p);
}
async function role(p, r) { await p.click(`#rolebar [data-role="${r}"]`); await settle(p); }
const closeModals = p => p.evaluate(() => UI.closeAll());
const PNG = async p => Buffer.from(await p.evaluate(() => { const c = document.createElement('canvas'); c.width = 900; c.height = 600; const g = c.getContext('2d'); g.fillStyle = '#c33'; g.fillRect(0, 0, 900, 600); g.fillStyle = '#fff'; g.fillRect(100, 100, 300, 200); return c.toDataURL('image/png').split(',')[1]; }), 'base64');
const upload = async (p, selector) => p.setInputFiles(selector, { name: 'shot.png', mimeType: 'image/png', buffer: await PNG(p) });
const shot = (p, name, full = false) => p.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: full });

const plan = (slug, name) => one('select id, name from plans where club_id = $1 and name = $2', [club(slug), name]);
const orderByNo = (slug, no) => one(`select o.*, b.due, b.pay_status, f.received, f.cut, f.share, f.tip from orders o join order_bills b on b.order_id = o.id join order_finance f on f.order_id = o.id where o.club_id = $1 and o.order_no = $2`, [club(slug), no]);
const slotsOf = id => sql('select s.idx, s.player_id, s.amount, s.designate_fee, s.bonus, s.invite_player_id, f.player_share, f.club_cut, f.tip_share, f.commission_pct from order_slots s join slot_finance f using (order_id, idx) where s.order_id = $1 order by s.idx', [id]);

/* 顧客（已登入的分頁）走完預約精靈。players 是打手 id 陣列，'' ＝不指定。回傳訂單編號 */
async function book(p, { planName = '絕密護航單', sub = 0, players = [''], addons = [], day = 1, hour = null, note = '', slug = 'lc', expectDue, method } = {}) {
  const pl = await plan(slug, planName);
  await closeModals(p);
  await go(p, 'plans');
  await p.click(`[data-act="plan"][data-id="${pl.id}"]`);
  await p.click(`.modal [data-sub="${sub}"]`);
  for (const name of addons) await p.check(`.modal label.opt:has-text("${name}") input`);
  await p.click('.modal [data-book]');
  await p.waitForSelector('[data-act="bteam"]');
  if (players.length === 2) await p.click('[data-act="bteam"][data-n="2"]');
  for (const [i, id] of players.entries()) {
    if (players.length === 2) await p.click(`[data-act="bpos"][data-i="${i}"]`);
    await p.click(`[data-act="bplayer"][data-id="${id}"]`);
  }
  await p.click('#bnext');
  await p.locator('[data-act="bdate"]').nth(day).click();
  const slot = hour == null ? p.locator('.slot.ok').first() : p.locator(`.slot.ok[data-h="${hour}"]`);
  await slot.click();
  await p.click('#bnext');
  if (note) await p.fill('textarea[name="note"]', note);
  if (expectDue != null) await p.waitForFunction(v => document.querySelector('#due').textContent === v, `$${expectDue.toLocaleString('en-US')}`);
  if (method) await p.selectOption('select[name="method"]', method);
  await p.click('#bsubmit');
  await p.waitForSelector('#done-id', { timeout: 15000 });
  return (await p.textContent('#done-id')).trim();
}
/* 直接用 API 做事（準備情境用，權限一樣受資料庫限制） */
let serial = 0;
/* 每個情境用自己的顧客，避免撞到「未付款最多 3 張」與限購 */
async function newCustomer(nick, slug = 'lc') {
  const key = `n${++serial}`, phone = `09550000${String(serial).padStart(2, '0')}`;
  const sb = createClient(T.env.url, T.env.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await sb.auth.signUp({ email: `${phone}@phone.invalid`, password: PASSWORD });
  if (error) throw new Error(error.message);
  T.data.users[key] = { sb, id: data.user.id, phone, nick, password: PASSWORD };
  await api(key, 'join_club', { p_slug: slug, p_nick: nick, p_game_id: `${key}-game`, p_line_id: `${key}-line` });
  return key;
}
/* 付款回報＋會計確認（指定打手的單收款後才會排定） */
async function payFor(customer, orderId) {
  await api(customer, 'report_payment', { p_order: orderId, p_text: '測試 00000', p_images: [] });
  await api('accountant', 'confirm_payment', { p_order: orderId });
}
async function api(user, fn, args) {
  const { data, error } = await T.data.users[user].sb.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data;
}

module.exports = { T, VIEWS, assert, eq, num, sql, one, club, setup, teardown, open, close, login, reload, go, tab, role, idle, settle, ready, closeModals, upload, shot, plan, orderByNo, slotsOf, book, api, newCustomer, payFor, credentials, PEOPLE, PASSWORD };
