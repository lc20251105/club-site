/* 資料庫驗收測試。由 run_tests.sh 啟動（PGHOST/PGPORT 指向臨時資料庫）。 */
const { Client } = require('pg');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const DEMO_SRC = process.env.DEMO_SRC || '/mnt/project-files/club-site/source/src/';
const conn = async () => { const c = new Client({ user: 'postgres', database: 'postgres' }); await c.connect(); return c; };
let db;
const su = async (sql, p) => (await db.query(sql, p)).rows;
const one = async (sql, p) => (await su(sql, p))[0];

/* 以某個身分執行一個交易；uid = null 代表未登入（anon） */
async function begin(c, uid) {
  await c.query('begin');
  await c.query(`set local role ${uid ? 'authenticated' : 'anon'}`);
  await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(uid ? { sub: uid, role: 'authenticated' } : { role: 'anon' })]);
}
async function as(uid, sql, p) {
  await begin(db, uid);
  try { const r = await db.query(sql, p); await db.query('commit'); return r.rows; }
  catch (e) { await db.query('rollback'); throw e; }
}
async function rpc(uid, fn, ...args) {
  const r = await as(uid, `select public.${fn}(${args.map((_, i) => '$' + (i + 1)).join(',')}) as r`, args);
  return r[0].r;
}
const DENIED = { code: '42501' };
const rejects = async (promise, what, label) => {
  try { await promise; } catch (e) {
    if (what === DENIED) assert.equal(e.code, '42501', `${label}: 預期權限錯誤，實際 ${e.code} ${e.message}`);
    else assert.match(e.message, what, label);
    return;
  }
  assert.fail(`${label || ''} 應該被拒絕，卻成功了`);
};

/* ---------- 展示版的 orders.js（拿來對數字） ---------- */
function demo() {
  if (!fs.existsSync(path.join(DEMO_SRC, 'orders.js'))) return null;
  const store = fs.readFileSync(path.join(DEMO_SRC, 'store.js'), 'utf8').split('const Store =')[0];
  const data = { orders: [], players: [], notices: [], payouts: [] };
  let seq = 0, settings = { rate: 18, open: '12:00', close: '04:00' };
  const Store = {
    list: k => data[k], get: (k, id) => data[k].find(x => x.id === id), settings: () => settings, save() {}, newId: k => k + (++seq),
    add: (k, o) => (data[k].push(o), o), remove: (k, id) => { data[k] = data[k].filter(x => x.id !== id); }
  };
  const ctx = { Store, console };
  vm.createContext(ctx);
  vm.runInContext(store + fs.readFileSync(path.join(DEMO_SRC, 'orders.js'), 'utf8') + '\n;this.Orders = Orders; this.ymd = ymd;', ctx);
  return { Orders: ctx.Orders, data, settings, ymd: ctx.ymd };
}

/* ---------- 測試框架 ---------- */
const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const SKIP = Symbol('skip');

/* ---------- 固定資料 ---------- */
const F = { u: {}, A: {}, B: {} };
let phoneSeq = 0;
/* 正式版的帳號：<電話>@phone.invalid ＋密碼 */
async function user(phone) {
  phone = phone || `09000000${String(++phoneSeq).padStart(2, '0')}`;
  return (await one("insert into auth.users (email, encrypted_password) values ($1, 'x') returning id", [`${phone}@phone.invalid`])).id;
}
const day = async n => (await one("select to_char((now() at time zone 'Asia/Taipei')::date + $1::int, 'YYYY-MM-DD') d", [n])).d;
let dayNo = 3;
const freshDay = () => day(dayNo++);
const month = async () => (await one("select to_char(now() at time zone 'Asia/Taipei', 'YYYY-MM') m")).m;
const ALL_WEEK = JSON.stringify(Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(d => [d, { s: '12:00', e: '04:00' }])));

async function setupClub(C, slug, name) {
  C.id = (await one('insert into clubs (slug, name) values ($1, $2) returning id', [slug, name])).id;
  C.slug = slug;
  C.owner = await user();
  await su("insert into memberships (club_id, user_id, roles) values ($1, $2, '{customer,owner}')", [C.id, C.owner]);  // 第一位老闆：手動 SQL
  await rpc(C.owner, 'join_club', slug, '老闆', null, null);
  // 既有測試走「顧客確認」流程；關閉（預設）的行為由 27 系列另外測
  await su('update club_settings set customer_confirm_required = true, default_duo = false where club_id = $1', [C.id]);   // 預設雙護由 30 系列另外測
  await as(C.owner, 'update club_private set commission_pct = 18 where club_id = $1', [C.id]);
  C.method = (await as(C.owner, "insert into payment_methods (club_id, name, account) values ($1, '銀行轉帳', '示範帳號') returning id", [C.id]))[0].id;
  const plan = async (n, billing) => (await as(C.owner, 'insert into plans (club_id, name, billing) values ($1,$2,$3) returning id', [C.id, n, billing]))[0].id;
  const sub = async (planId, n, price, duo, allow, hours, unit) => (await as(C.owner,
    'insert into sub_plans (club_id, plan_id, name, price, price_duo, allow_duo, hours, unit) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id',
    [C.id, planId, n, price, duo, allow, hours, unit]))[0].id;
  C.planB = await plan('B 保底單', 'flat');
  C.subB = await sub(C.planB, '小康保底', 600, 1080, true, 2, '單');
  C.subSolo = await sub(C.planB, '限單護', 199, null, false, 1, '局');
  C.planC = await plan('C 計時單', 'hourly');
  C.subC = await sub(C.planC, '普通護航', 300, 540, true, 1, '小時');
  C.addon = (await as(C.owner, "insert into addons (club_id, plan_id, name, price) values ($1,$2,'撤離點拍照留念',50) returning id", [C.id, C.planB]))[0].id;
}
async function member(C, role, nick, playerId, existing) {
  const uid = existing || await user();
  await rpc(uid, 'join_club', C.slug, nick, 'GAME-' + nick, 'line_' + nick);
  if (role !== 'customer') await rpc(C.owner, 'set_member_roles', C.id, uid, ['customer', role], playerId || null);
  return uid;
}
async function player(C, key, name, hourly, fee, pct, uid) {
  const id = (await as(C.owner, 'insert into players (club_id, name, hourly_rate, designate_fee, shifts) values ($1,$2,$3,$4,$5) returning id',
    [C.id, name, hourly, fee, ALL_WEEK]))[0].id;
  if (pct != null) await as(C.owner, 'update player_private set commission_pct = $2 where player_id = $1', [id, pct]);
  C[key] = id;
  C[key + 'u'] = await member(C, 'player', name, id, uid);
  return id;
}
async function setup() {
  const A = F.A, B = F.B;
  await setupClub(A, 'mouse', '鼠鼠護航俱樂部');
  await setupClub(B, 'duck', '鴨鴨護航俱樂部');
  await player(A, 'p1', '紅狼', 450, 150, 15);
  await player(A, 'p9', '深藍', 480, 180, 20);
  await player(A, 'p4', '蜂醫', 600, 300, null);
  await player(A, 'p8', '烏魯魯', 250, 50, null);
  await player(A, 'p7', '牧羊人', 300, 60, null);
  A.cs = await member(A, 'cs', '客服');
  A.acct = await member(A, 'accountant', '會計');
  A.c1 = await member(A, 'customer', '顧客甲');
  A.c2 = await member(A, 'customer', '顧客乙');
  await player(B, 'p1', '紅狼B', 500, 100, null, A.p1u);       // 同一個人兩邊跑
  await player(B, 'p2', '鴨打手', 300, 50, null);
  B.cs = await member(B, 'cs', 'B客服');
  B.c1 = await member(B, 'customer', 'B顧客');
}

const input = (C, o) => ({
  plan_id: C[o.plan || 'planB'], sub_plan_id: C[o.sub || (o.plan === 'planC' ? 'subC' : 'subB')], qty: o.qty || 1, team_size: o.team || 1,
  player_ids: (o.players || []).map(k => (k ? C[k] : null)), addon_ids: o.addons || [], date: o.date, start: o.start || '18:00', pay_method_id: C.method, ...(o.extra || {})
});
/* 多數測試會讓同一位顧客下很多張未付款單；把舊單標成「員工代建」就不佔 3 筆上限。
   上限本身在「8 未付款上限」用真實流程測 */
const relaxQuota = () => su('update orders set by_staff = true where not by_staff');
/* 顧客下單；沒給日期就用一個全新的日子，避免互相撞單 */
async function order(C, o = {}) {
  o.date = o.date || await freshDay();
  await relaxQuota();
  return rpc(o.by || C.c1, 'create_order', C.id, input(C, o));
}
const O = async id => one(`select o.*, b.due, b.pay_status, b.note, f.received, f.cut, f.share, f.tip, f.bonus, f.cust_tip
  from orders o join order_bills b on b.order_id = o.id join order_finance f on f.order_id = o.id where o.id = $1`, [id]);
const slots = async id => su(`select s.*, f.commission_pct::float pct, f.got, f.club_cut, f.player_share, f.extra, f.tip_share
  from order_slots s join slot_finance f using (order_id, idx) where s.order_id = $1 order by idx`, [id]);
const shot = (C, id, n = 1) => `${C.id}/${id}/shot${n}.jpg`;
/* 走到待顧客確認 */
async function toReported(C, id, starter) {
  await rpc(C.acct || C.owner, 'confirm_payment', id);
  await rpc(C[starter + 'u'], 'start_order', id);
  await rpc(C[starter + 'u'], 'report_done', id, '1 單', '撤離成功', [shot(C, id)]);
}

/* ================= 驗收 1～7 ================= */
test('1a 顧客甲讀不到顧客乙的訂單（含金額、位置、時間軸、通知）', async () => {
  const A = F.A;
  const mine = await order(A, { by: A.c1 }), theirs = await order(A, { by: A.c2 });
  for (const t of ['orders', 'order_bills', 'order_slots', 'order_events']) {
    const col = t === 'orders' ? 'id' : 'order_id';
    assert.ok((await as(A.c1, `select * from ${t} where ${col} = $1`, [mine.id])).length, t + ' 自己的要看得到');
    assert.equal((await as(A.c1, `select * from ${t} where ${col} = $1`, [theirs.id])).length, 0, t);
  }
  assert.equal((await as(A.c1, 'select * from customers')).length, 1);
  assert.equal((await as(A.c1, 'select * from notifications where user_id <> $1', [A.c1])).length, 0);
  await rejects(rpc(A.c1, 'cancel_order', theirs.id), DENIED, '取消別人的單');
  await rejects(rpc(A.c1, 'report_payment', theirs.id, '12345', []), DENIED, '替別人回報付款');
  await rejects(as(A.c1, 'select * from order_contact($1)', [theirs.id]), DENIED, 'order_contact');
});

test('1b A 俱樂部的任何身分讀不到 B 俱樂部的資料', async () => {
  const A = F.A, B = F.B;
  /* 讓 B 的每一張私有表都有資料 */
  const done = await order(B, { by: B.c1, players: ['p2'] });
  await rpc(B.owner, 'confirm_payment', done.id);
  await rpc(B.p2u, 'start_order', done.id);
  await rpc(B.p2u, 'report_done', done.id, '1 單', '', [shot(B, done.id)]);
  await rpc(B.c1, 'confirm_done', done.id);
  await rpc(B.c1, 'add_tip', done.id, [10], B.method, '末五碼');
  await rpc(B.c1, 'add_ratings', done.id, JSON.stringify([{ player_id: B.p2, skill: 5, voice: 5, emotion: 5, overall: 5, comment: '讚' }]));
  await su('update reviews set published = false where club_id = $1', [B.id]);
  await rpc(B.owner, 'mark_paid', B.id, await month(), B.p2, null);
  await as(B.owner, "insert into member_pay (club_id, user_id, pay_type, amount) values ($1, $2, 'hourly', 100)", [B.id, B.cs]);
  await as(B.owner, "insert into pay_entries (club_id, user_id, month, units) values ($1, $2, $3, 5)", [B.id, B.cs, await month()]);
  const applicant = await member(B, 'customer', 'B應徵者');
  await rpc(applicant, 'apply_staff', B.id, ['player'], '想加入');
  const self = await order(B, { by: B.c1 });
  await rpc(B.owner, 'set_member_roles', B.id, B.owner, ['owner', 'player'], null);
  const ownPlayer = (await one('select player_id from player_private where club_id = $1 and user_id = $2', [B.id, B.owner])).player_id;
  await as(B.owner, 'update players set active = true where id = $1', [ownPlayer]);
  await rpc(B.owner, 'assign_slot', self.id, 0, ownPlayer);
  await as(B.owner, "insert into expenses (club_id, spent_on, item, amount) values ($1, current_date, '宵夜', 100)", [B.id]);
  const open = await order(B, { by: B.c1 });
  await rpc(B.cs, 'post_to_hall', open.id, 100, '急', false);

  const tables = ['memberships', 'customers', 'player_private', 'club_private', 'orders', 'order_bills', 'order_finance', 'order_slots', 'slot_finance',
    'bounties', 'order_events', 'tips', 'reviews', 'payouts', 'expenses', 'notifications', 'staff_applications', 'member_pay', 'pay_entries', 'self_assign_log', 'account_audit'];
  for (const t of tables) assert.ok((await one(`select count(*)::int n from ${t} where club_id = $1`, [B.id])).n > 0, t + ' B 沒資料，測試會是空的');
  const whoA = { 老闆: A.owner, 客服: A.cs, 會計: A.acct, 打手: A.p9u, 顧客: A.c1 };
  for (const [name, uid] of Object.entries(whoA)) for (const t of tables) {
    const rows = await as(uid, `select * from ${t} where club_id = $1`, [B.id]).catch(e => { if (e.code !== '42501') throw e; return []; });
    assert.equal(rows.length, 0, `A 的${name}讀到了 B 的 ${t}`);
  }
  for (const [name, uid] of Object.entries(whoA)) {
    const m = await month();
    await rejects(rpc(uid, 'revenue_summary', B.id, m), DENIED, name + ' revenue B');
    await rejects(as(uid, 'select * from ledger($1, current_date - 40, current_date + 40)', [B.id]), DENIED, name + ' ledger B');
    await rejects(as(uid, 'select * from payroll($1, $2)', [B.id, m]), DENIED, name + ' payroll B');
    await rejects(as(uid, 'select * from hall_list($1)', [B.id]), DENIED, name + ' hall B');
    await rejects(as(uid, 'select * from order_contact($1)', [done.id]), DENIED, name + ' contact B');
    for (const [fn, args] of [['cancel_order', [done.id]], ['confirm_payment', [open.id]], ['assign_slot', [open.id, 0, B.p2]], ['claim_slot', [open.id]], ['set_order_status', [open.id, '已取消']]])
      await rejects(rpc(uid, fn, ...args), DENIED, `${name} ${fn} B`);
  }
  /* 兩邊跑的打手：在 B 只看得到 B 打手身分該看的，看不到 B 的帳 */
  assert.equal((await as(A.p1u, 'select * from order_finance where club_id = $1', [B.id])).length, 0);
  assert.equal((await as(A.p1u, 'select * from order_bills where club_id = $1', [B.id])).length, 0);
});

test('2 直接 INSERT/UPDATE/DELETE 訂單、金額、狀態、抽成、付款一律被拒（顧客與老闆皆同）', async () => {
  const A = F.A;
  const o = await order(A, { players: ['p1'] });
  const before = await O(o.id);
  const attempts = [
    'update order_bills set due = 1', "update orders set status = '已結單'", "update order_bills set pay_status = '已收款'", 'update order_finance set received = 999999',
    'update order_finance set base_rate = 0', 'update slot_finance set commission_pct = 0', 'update order_slots set amount = 1', 'update slot_finance set tip_share = 9999',
    `insert into orders (club_id, order_no, customer_id, plan_name, sub_name, unit, billing, qty, hours, team_size, play_date, start_hour, starts_at, ends_at) select club_id, 'X', customer_id, 'x','x','x','flat',1,1,1,current_date,12,now(),now() from orders limit 1`,
    `insert into order_slots (order_id, club_id, idx, amount) values ('${o.id}', '${A.id}', 1, 0)`,
    `insert into tips (order_id, club_id, amount, parts) values ('${o.id}', '${A.id}', 1, '{1}')`,
    `insert into payouts (club_id, player_id, month, amount) values ('${A.id}', '${A.p1}', '2026-01', 1)`,
    `insert into notifications (club_id, user_id, audience, text) values ('${A.id}', '${A.c2}', 'customer', 'x')`,
    `insert into order_events (order_id, club_id, actor, text) values ('${o.id}', '${A.id}', 'x', 'x')`,
    "update memberships set roles = '{customer,owner}'", "update memberships set active = true", `insert into memberships (club_id, user_id, roles) values ('${A.id}', gen_random_uuid(), '{customer,owner}')`,
    `insert into staff_applications (club_id, user_id, wanted_roles) values ('${A.id}', '${A.c1}', '{cs}')`, "update staff_applications set status = 'approved'",
    'delete from self_assign_log', 'delete from account_audit', "update auth.users set encrypted_password = 'x'",
    "update customers set nick = 'x'", 'update player_private set user_id = null',
    'delete from orders', 'delete from order_events', 'truncate orders cascade'
  ];
  for (const uid of [A.c1, A.owner]) for (const sql of attempts) await rejects(as(uid, sql), DENIED, sql);
  assert.deepEqual(await O(o.id), before);
  /* 整體稽核：anon/authenticated 在受保護的表上沒有任何寫入權 */
  const bad = await su(`select grantee, table_name, privilege_type from information_schema.role_table_grants
    where table_schema = 'public' and grantee in ('anon','authenticated','PUBLIC') and privilege_type <> 'SELECT'
      and (grantee <> 'authenticated' or table_name not in ('players','plans','sub_plans','addons','payment_methods','expenses','reviews','member_pay','pay_entries','wallet_plans','featured_items'))`);   // featured_items 和方案一樣，由 policy 限老闆
  assert.deepEqual(bad, []);
  const noRls = await su("select tablename from pg_tables where schemaname = 'public' and not rowsecurity");
  assert.deepEqual(noRls, []);
});

/* 金額案例：預期值 = 展示版 test.js 的數字，並用 orders.js 現場再算一次 */
const PRICE_CASES = [
  { name: '一般單人', o: { players: ['p1'] }, due: 750, amounts: [750], fees: [150] },
  { name: '雙護（priceDuo 平分 + 指定一位）', o: { team: 2, players: ['p4', null] }, due: 1380, amounts: [840, 540], fees: [300, 0] },
  { name: '計時單兩位不同時薪', o: { plan: 'planC', team: 2, players: ['p4', 'p8'] }, due: 850, amounts: [600, 250], fees: [0, 0] },
  { name: '指定費兩位', o: { team: 2, players: ['p1', 'p9'] }, due: 1410, amounts: [690, 720], fees: [150, 180] }
];
for (const c of PRICE_CASES) test(`3 送假金額仍存伺服器算的金額：${c.name}`, async () => {
  const A = F.A;
  const forged = { due: 1, amount: 1, amounts: [1, 1], price: 1, due_override: 1, designate: [false, false], commission_pct: 0, received: 99999, pay_status: '已收款', status: '已結單', base_rate: 0 };
  const r = await order(A, { ...c.o, extra: forged });
  const o = await O(r.id), s = await slots(r.id);
  assert.equal(r.due, c.due);
  assert.equal(o.due, c.due);
  assert.equal(o.status, '待確認');
  assert.equal(o.pay_status, '未付款');
  assert.equal(o.received, 0);
  assert.deepEqual(s.map(x => x.amount), c.amounts);
  assert.deepEqual(s.map(x => x.designate_fee), c.fees);
  assert.deepEqual(s.map(x => x.pct), c.o.players.map(k => (k === 'p1' ? 15 : k === 'p9' ? 20 : 18)));
});

test('3+ 加購與數量照資料庫價格；quote_order 與 orders.js 在所有組合都一致', async () => {
  const A = F.A;
  const r = await order(A, { qty: 2, addons: [A.addon], players: ['p1'] });
  assert.equal(r.due, 600 * 2 + 150 + 50);
  const d = demo();
  if (!d) return SKIP;
  const PL = { p1: [450, 150], p9: [480, 180], p4: [600, 300], p8: [250, 50] };
  for (const [k, [hourlyRate, designateFee]] of Object.entries(PL)) d.data.players.push({ id: A[k], hourlyRate, designateFee, on: true });
  const addons = [{ name: '撤離點拍照留念', price: 50 }];
  const PLANS = { planB: { billing: 'flat', addons }, planC: { billing: 'hourly', addons: [] } };
  const SUBS = [['planB', 'subB', { price: 600, priceDuo: 1080, allowDuo: true, hours: 2 }], ['planB', 'subSolo', { price: 199, priceDuo: null, allowDuo: false, hours: 1 }], ['planC', 'subC', { price: 300, priceDuo: 540, allowDuo: true, hours: 1 }]];
  let n = 0;
  for (const [plan, subKey, sub] of SUBS) for (const qty of [1, 2, 3]) for (const team of [1, 2]) for (const who of [[], ['p1'], ['p4', 'p8'], [null, 'p9']]) {
    const ids = who.map(k => (k ? A[k] : ''));
    const want = d.Orders.quote(PLANS[plan], sub, qty, team, ids, ['撤離點拍照留念']);
    const got = await rpc(null, 'quote_order', A.id, { plan_id: A[plan], sub_plan_id: A[subKey], qty, team_size: team, player_ids: ids, addon_ids: [A.addon] });
    assert.deepEqual([got.team_size, got.amounts, got.fees, got.due], [want.teamSize, [...want.amounts], [...want.fees], want.due], `${subKey} q${qty} t${team} ${who}`);
    n++;
  }
  assert.equal(n, 72);
});

/* 兩條真連線：A 先拿到鎖不提交，B 必須被擋住，A 提交後 B 失敗 */
async function race(uidA, sqlA, argsA, uidB, sqlB, argsB) {
  const a = await conn(), b = await conn();
  try {
    await begin(a, uidA); await begin(b, uidB);
    await a.query(sqlA, argsA);
    let settled = false;
    const pb = b.query(sqlB, argsB).then(() => null, e => e).finally(() => { settled = true; });
    await new Promise(r => setTimeout(r, 400));
    assert.equal(settled, false, 'B 應該在等 A 的鎖');
    await a.query('commit');
    const err = await pb;
    await b.query(err ? 'rollback' : 'commit');
    return err;
  } finally { await a.end(); await b.end(); }
}
const holders = async id => (await slots(id)).filter(s => s.player_id).length;

test('4a 兩位打手同時搶同一個位置，只有一人成功', async () => {
  const A = F.A;
  const o = await order(A);
  await rpc(A.cs, 'post_to_hall', o.id, 0, '', false);
  const err = await race(A.p1u, 'select claim_slot($1)', [o.id], A.p9u, 'select claim_slot($1)', [o.id]);
  assert.match(err && err.message, /被接完了|沒有空位/);
  assert.equal(await holders(o.id), 1);
  assert.equal((await slots(o.id))[0].player_id, A.p1);
  /* 不安排先後、同時送出，多跑幾輪 */
  const a = await conn(), b = await conn();
  for (let i = 0; i < 10; i++) {
    const x = await order(A);
    await rpc(A.cs, 'post_to_hall', x.id, 0, '', false);
    const go = async (c, uid) => { await begin(c, uid); try { await c.query('select claim_slot($1)', [x.id]); await c.query('commit'); return 1; } catch (e) { await c.query('rollback'); assert.equal(e.code, 'P0001', e.message); return 0; } };
    const r = await Promise.all([go(a, A.p4u), go(b, A.p8u)]);
    assert.equal(r[0] + r[1], 1, '第 ' + i + ' 輪成功人數');
    assert.equal(await holders(x.id), 1);
  }
  await a.end(); await b.end();
});

test('4b 時段衝突不可接（含帶隊友、接受邀請、指派、跨俱樂部同一人）', async () => {
  const A = F.A, B = F.B, date = await freshDay();
  await order(A, { date, players: ['p1'], start: '18:00' });             // 18–20
  const clash = await order(A, { date, start: '19:00' });
  await rpc(A.cs, 'post_to_hall', clash.id, 0, '', false);
  await rejects(rpc(A.p1u, 'claim_slot', clash.id), /你這時段有單/);
  await rejects(rpc(A.cs, 'assign_slot', clash.id, 0, A.p1), /該時段有單/);
  const next = await order(A, { date, start: '20:00' });                   // 剛好接著，不算衝突
  await rpc(A.cs, 'post_to_hall', next.id, 0, '', false);
  await rpc(A.p1u, 'claim_slot', next.id);
  const duo = await order(A, { date, start: '19:00', team: 2 });
  await rpc(A.cs, 'post_to_hall', duo.id, 0, '', false);
  await rejects(rpc(A.p9u, 'invite_teammate', duo.id, A.p1), /隊友該時段沒空/);
  const bOrder = await order(B, { date, start: '19:00', by: B.c1 });
  await rpc(B.cs, 'post_to_hall', bOrder.id, 0, '', false);
  await rejects(rpc(A.p1u, 'claim_slot', bOrder.id), /你這時段有單/, '跨俱樂部');
  await rejects(order(B, { date, start: '19:00', by: B.c1, players: ['p1'] }), /已滿/, '跨俱樂部下單');
  const busy = await as(null, 'select * from busy_hours($1, $2) where player_id = $3 order by from_hour', [B.id, date, B.p1]);
  assert.deepEqual(busy.map(x => [x.from_hour, x.to_hour]), [[18, 20], [20, 22]]);
});

test('4c 同一打手同時接兩張重疊的單、同時被兩位顧客指定：都只成功一次', async () => {
  const A = F.A, date = await freshDay();
  const x = await order(A, { date }), y = await order(A, { date });
  await rpc(A.cs, 'post_to_hall', x.id, 0, '', false);
  await rpc(A.cs, 'post_to_hall', y.id, 0, '', false);
  const err = await race(A.p1u, 'select claim_slot($1)', [x.id], A.p1u, 'select claim_slot($1)', [y.id]);
  assert.match(err && err.message, /你這時段有單/);
  await relaxQuota();
  const d2 = await freshDay(), inp = JSON.stringify(input(A, { date: d2, players: ['p9'] }));
  const err2 = await race(A.c1, 'select create_order($1,$2)', [A.id, inp], A.c2, 'select create_order($1,$2)', [A.id, inp]);
  assert.match(err2 && err2.message, /已滿/);
});

test('5 客服讀不到薪資與營收；打手只讀得到自己的薪資', async () => {
  const A = F.A, m = await month();
  const o = await order(A, { team: 2, players: ['p1', 'p9'] });
  await toReported(A, o.id, 'p1');
  await rpc(A.c1, 'confirm_done', o.id);
  await rpc(A.acct, 'mark_paid', A.id, m, A.p9, null);
  /* 客服能呼叫薪資表，但只拿得到自己那一列 */
  assert.ok((await as(A.cs, 'select * from payroll($1,$2)', [A.id, m])).every(r => r.user_id === A.cs), '客服看到別人的薪資');
  for (const uid of [A.cs, A.c1, null]) {
    await rejects(rpc(uid, 'revenue_summary', A.id, m), DENIED, 'revenue');
    await rejects(as(uid, 'select * from ledger($1, current_date - 40, current_date + 40)', [A.id]), DENIED, 'ledger');
    if (uid !== A.cs) await rejects(as(uid, 'select * from payroll($1,$2)', [A.id, m]), DENIED, 'payroll');
    await rejects(as(uid, 'select * from payroll_detail($1,$2,$3)', [A.id, m, A.p1]), DENIED, 'detail');
    await rejects(rpc(uid, 'mark_paid', A.id, m, A.p1, null), DENIED, 'mark_paid');
  }
  for (const t of ['order_finance', 'slot_finance', 'payouts', 'expenses', 'tips', 'club_private'])
    assert.equal((await as(A.cs, `select * from ${t}`)).length, 0, '客服讀到 ' + t);
  const mine = await as(A.p1u, 'select * from payroll($1,$2)', [A.id, m]);
  assert.deepEqual(mine.map(r => r.player_id), [A.p1]);
  assert.ok((await as(A.p1u, 'select * from payroll_detail($1,$2,$3)', [A.id, m, A.p1])).length);
  await rejects(as(A.p1u, 'select * from payroll_detail($1,$2,$3)', [A.id, m, A.p9]), DENIED, '別人的明細');
  await rejects(rpc(A.p1u, 'revenue_summary', A.id, m), DENIED);
  await rejects(as(A.p1u, 'select * from ledger($1, current_date - 40, current_date + 40)', [A.id]), DENIED);
  assert.equal((await as(A.p1u, 'select * from payouts')).length, 0, '看到別人的發薪紀錄');
  const sf = await as(A.p1u, 'select s.player_id from slot_finance f join order_slots s using (order_id, idx)');
  assert.ok(sf.length && sf.every(r => r.player_id === A.p1), '看到隊友的分潤');
  for (const t of ['order_bills', 'order_finance', 'tips', 'club_private'])
    assert.equal((await as(A.p1u, `select * from ${t}`)).length, 0, '打手讀到 ' + t);
  /* customers：只能讀到自己那筆（他在兩家各有一筆） */
  const cus = await as(A.p1u, 'select user_id from customers');
  assert.ok(cus.every(r => r.user_id === A.p1u), '打手讀到別人的顧客資料');
  assert.ok((await as(A.acct, 'select * from payroll($1,$2)', [A.id, m])).length >= 2);
});

test('6 回報 → 確認 → 小費 → 會計確認：帳務與展示版同一案例相同，合計 = 各列加總', async () => {
  /* 用一家乾淨的俱樂部，營收合計才好對 */
  const C = {};
  await setupClub(C, 'flow', '流程測試');
  await player(C, 'p1', '紅狼', 450, 150, 15);
  await player(C, 'p9', '深藍', 480, 180, 20);
  C.acct = await member(C, 'accountant', '會計');
  C.c1 = await member(C, 'customer', '顧客');
  const m = await month();
  const r = await order(C, { team: 2, players: ['p1', 'p9'] });
  await rpc(C.c1, 'report_payment', r.id, '末五碼 12345', []);
  assert.equal(await rpc(C.acct, 'confirm_payment', r.id), 1410);
  await rpc(C.p1u, 'start_order', r.id);
  await rejects(rpc(C.p1u, 'report_done', r.id, '1 單', '', []), /至少上傳 1 張/);
  await rejects(rpc(C.p1u, 'report_done', r.id, '1 單', '', [`${C.id}/00000000-0000-0000-0000-000000000000/a.jpg`]), /路徑不正確/);
  await rpc(C.p1u, 'report_done', r.id, '1 單', '很穩', [shot(C, r.id)]);
  assert.equal((await O(r.id)).status, '待顧客確認');
  await rejects(rpc(C.p9u, 'confirm_done', r.id), DENIED, '打手不能替顧客確認');
  await rpc(C.c1, 'confirm_done', r.id);
  const before = await O(r.id);
  assert.deepEqual([before.status, before.received, before.cut, before.share, before.tip], ['已結單', 1410, 248, 1162, 0]);
  const tip = await rpc(C.c1, 'add_tip', r.id, [70, 30], C.method, '末五碼 24680');
  assert.equal((await O(r.id)).tip, 0, '會計確認前不算');
  await rejects(rpc(C.c1, 'confirm_tip', tip), DENIED);
  await rpc(C.acct, 'confirm_tip', tip);
  await rejects(rpc(C.acct, 'confirm_tip', tip), /處理過了/);
  const after = await O(r.id), s = await slots(r.id);
  assert.deepEqual([after.received, after.cut, after.share, after.tip, after.cust_tip], [1410, 248, 1262, 100, 100]);
  assert.deepEqual(s.map(x => [x.got, x.club_cut, x.tip_share, x.player_share]), [[690, 104, 70, 656], [720, 144, 30, 606]]);

  /* 第二、三張單湊合計（一張懸賞加給、一張未指派） */
  const r2 = await order(C);
  await rpc(C.owner, 'post_to_hall', r2.id, 101, '加給', false);
  await rpc(C.p9u, 'claim_slot', r2.id);
  await toReported(C, r2.id, 'p9');
  await rpc(C.c1, 'confirm_done', r2.id);
  const r3 = await order(C);
  await rpc(C.acct, 'confirm_payment', r3.id);
  await as(C.owner, "insert into expenses (club_id, spent_on, item, amount) values ($1, (now() at time zone 'Asia/Taipei')::date, '廣告', 100)", [C.id]);

  const rows = await as(C.acct, 'select * from ledger($1, current_date - 40, current_date + 40)', [C.id]);
  const sum = k => rows.reduce((n, x) => n + x[k], 0);
  const rev = await rpc(C.acct, 'revenue_summary', C.id, m);
  assert.equal(rows.length, 3);
  assert.deepEqual([rev.revenue, rev.cut, rev.share, rev.tip, rev.due, rev.orders], [sum('received'), sum('cut'), sum('share'), sum('tip'), sum('due'), 3]);
  assert.equal(rev.bonus, 101);
  assert.equal(rev.net, sum('cut') - 100 - 101);
  const row = rows.find(x => x.order_id === r.id);
  assert.deepEqual([row.players, row.rate, row.due, row.received, row.cut, row.share, row.tip, row.team_size], ['紅狼、深藍', '15／20', 1410, 1410, 248, 1262, 100, 2]);
  const pay = await as(C.acct, 'select * from payroll($1,$2)', [C.id, m]);
  const p1 = pay.find(x => x.player_id === C.p1), p9 = pay.find(x => x.player_id === C.p9);
  assert.deepEqual([p1.order_count, p1.received, p1.cut, p1.tip, p1.total, p1.remain], [1, 690, 104, 70, 656, 656]);
  assert.equal(pay.reduce((n, x) => n + x.total, 0), sum('share') - (rows.find(x => x.order_id === r3.id).share));
  assert.deepEqual([p1.share, p1.fixed_pay], [656, 0]);
  assert.equal(await rpc(C.acct, 'mark_paid', C.id, m, C.p1, null), 656);
  assert.equal((await as(C.p1u, 'select remain from payroll($1,$2)', [C.id, m]))[0].remain, 0);

  const d = demo();
  if (!d) return;
  d.data.players.push({ id: C.p1, rate: 15, designateFee: 150, hourlyRate: 450, on: true, shifts: {} }, { id: C.p9, rate: 20, designateFee: 180, hourlyRate: 480, on: true, shifts: {} });
  const x = d.Orders.create({ customerId: 'c', plan: { id: 'b', name: 'B', billing: 'flat', addons: [] }, sub: { name: 's', price: 600, priceDuo: 1080, allowDuo: true, hours: 2 }, qty: 1, teamSize: 2, playerIds: [C.p1, C.p9], addonNames: [], date: '2030-01-01', start: '18:00' }, '測試');
  d.Orders.update(x.id, { payStatus: '已收款' }, '會計');
  d.Orders.start(x.id, C.p1);
  d.Orders.reportDone(x.id, C.p1, { actual: '1', note: '', images: ['x'] });
  d.Orders.confirmDone(x.id, '顧客');
  d.Orders.addTip(x.id, [70, 30], 'bank', 'x', '顧客');
  d.Orders.confirmTip(x.id, x.tips[0].id, '會計');
  assert.deepEqual([x.received, x.cut, x.share, x.tip], [after.received, after.cut, after.share, after.tip], '與 orders.js 不同');
  const dm = d.ymd(new Date()).slice(0, 7), dp = d.Orders.payroll(C.p1, dm);
  assert.deepEqual([dp.received, dp.cut, dp.tip, dp.total], [p1.received, p1.cut, p1.tip, p1.total], '薪資與 orders.js 不同');
});

test('6+ 分攤與抽成的進位：隨機 400 組與 orders.js 逐位置相同', async () => {
  const d = demo();
  if (!d) return SKIP;
  const A = F.A;
  const r = await order(A, { team: 2, players: ['p1', 'p9'] });
  let seed = 7;
  const rnd = n => { seed = (seed * 16807) % 2147483647; return seed % n; };
  for (let i = 0; i < 400; i++) {
    const amt = [rnd(3000), rnd(3000)], pct = [[15, 17.5, 20, 12.5, 33.33, 18][rnd(6)], [15, 17.5, 20, 50, 0, 100][rnd(6)]];
    const received = i % 40 === 0 ? 0 : rnd(6000), bonus = [rnd(200), rnd(200)], extra = [rnd(50), 0], tipShare = [rnd(90), rnd(90)];
    if (i % 50 === 1) amt.fill(0);
    for (const k of [0, 1]) {
      await su('update order_slots set amount = $3, bonus = $4 where order_id = $1 and idx = $2', [r.id, k, amt[k], bonus[k]]);
      await su('update slot_finance set commission_pct = $3, extra = $4, tip_share = $5 where order_id = $1 and idx = $2', [r.id, k, pct[k], extra[k], tipShare[k]]);
    }
    await su('update order_finance set received = $2 where order_id = $1', [r.id, received]);
    await su('select app.recalc($1)', [r.id]);
    const want = d.Orders.calc({ status: '已排定', received, slots: [0, 1].map(k => ({ playerId: 'x' + k, amount: amt[k], commissionPct: pct[k], bonus: bonus[k], extra: extra[k], tipShare: tipShare[k] })) });
    const got = await slots(r.id), o = await O(r.id);
    assert.deepEqual(got.map(s => [s.got, s.club_cut, s.player_share]), want.slots.map(s => [s.got, s.clubCut, s.playerShare]), JSON.stringify({ amt, pct, received }));
    assert.deepEqual([o.cut, o.share, o.bonus, o.cust_tip, o.tip], [want.cut, want.share, want.bonus, want.custTip, want.tip]);
  }
});

test('7 待顧客確認超過 24 小時會自動完成（排程函式，一般使用者不能呼叫）', async () => {
  const A = F.A;
  const old = await order(A, { players: ['p7'] }), fresh = await order(A, { players: ['p7'] }), disputed = await order(A, { players: ['p7'] });
  for (const x of [old, fresh, disputed]) await toReported(A, x.id, 'p7');
  await rpc(A.c1, 'raise_dispute', disputed.id, '少打一局', []);
  await su("update orders set report_at = now() - interval '25 hours' where id in ($1,$2)", [old.id, disputed.id]);
  await su("update orders set report_at = now() - interval '23 hours' where id = $1", [fresh.id]);
  for (const uid of [A.c1, A.owner, null]) await rejects(rpc(uid, 'auto_complete_due'), DENIED);
  await db.query('begin'); await db.query('set local role service_role');
  const n = (await db.query('select auto_complete_due() n')).rows[0].n;
  await db.query('commit');
  assert.ok(n >= 1);
  assert.equal((await O(old.id)).status, '已結單');
  assert.ok((await O(old.id)).closed_at);
  assert.equal((await O(fresh.id)).status, '待顧客確認');
  assert.equal((await O(disputed.id)).status, '有爭議');
  assert.ok(await one("select 1 from order_events where order_id = $1 and actor = '系統（逾時自動完成）'", [old.id]));
});

/* ================= 權限漏洞 ================= */
test('24a 自動完成時數各俱樂部自己設定：只有老闆能改、範圍 1～168、2 小時的店到點才結單、另一家仍是 24', async () => {
  const A = F.A, B = F.B;
  assert.equal((await one('select auto_complete_hours h from club_settings where club_id = $1', [B.id])).h, 24, '預設');
  for (const uid of [A.cs, A.acct, A.p1u, A.c1, B.owner])
    assert.equal((await as(uid, 'update club_settings set auto_complete_hours = 3 where club_id = $1 returning 1', [A.id])).length, 0, '只有該店老闆能改');
  await rejects(as(null, 'update club_settings set auto_complete_hours = 3 where club_id = $1', [A.id]), DENIED, 'anon');
  for (const bad of [0, 169, -1]) await rejects(as(A.owner, 'update club_settings set auto_complete_hours = $2 where club_id = $1', [A.id, bad]), /check constraint/, '範圍 ' + bad);
  await as(A.owner, 'update club_settings set auto_complete_hours = 2 where club_id = $1', [A.id]);
  try {
    const a = await order(A, { players: ['p1'] }), b = await order(B, { by: B.c1, players: ['p2'] });
    await toReported(A, a.id, 'p1');
    await rpc(B.owner, 'confirm_payment', b.id); await rpc(B.p2u, 'start_order', b.id);
    await rpc(B.p2u, 'report_done', b.id, '1 單', '', [shot(B, b.id)]);
    const run = () => db.query('select auto_complete_due()');
    const ago = (id, t) => su('update orders set report_at = now() - $2::interval where id = $1', [id, t]);
    await ago(a.id, '119 minutes'); await ago(b.id, '119 minutes'); await run();
    assert.equal((await O(a.id)).status, '待顧客確認', '未滿 2 小時');
    await ago(a.id, '121 minutes'); await ago(b.id, '121 minutes'); await run();
    assert.equal((await O(a.id)).status, '已結單', '2 小時的店到點完成');
    assert.equal((await O(b.id)).status, '待顧客確認', '另一家仍是 24 小時');
    await ago(b.id, '25 hours'); await run();
    assert.equal((await O(b.id)).status, '已結單');
  } finally { await as(A.owner, 'update club_settings set auto_complete_hours = 24 where club_id = $1', [A.id]); }
});

/* ---------- 接力 ---------- */
const members = async id => su(`select m.idx, m.seq, m.player_id, c.contribution::float c, f.commission_pct::float pct, f.got, f.club_cut, f.player_share, f.tip_share, f.fee_exempt, f.bonus
  from slot_members m join slot_member_contribs c using (order_id, idx, seq) join slot_member_finance f using (order_id, idx, seq) where m.order_id = $1 order by idx, seq`, [id]);
const paid = async (A, o) => { await rpc(A.acct, 'confirm_payment', o.id); };
const near = (rows, key) => rows.reduce((n, r) => n + r[key], 0);
async function booksBalance(id) {
  const s = await slots(id), m = await members(id);
  for (const sl of s) {
    const mine = m.filter(x => x.idx === sl.idx);
    if (!mine.length) continue;
    assert.equal(near(mine, 'got'), sl.got, '各人分到的合計 = 位置實收');
    assert.equal(near(mine, 'player_share') + near(mine, 'club_cut'), sl.got + sl.bonus + sl.extra + sl.tip_share, '分潤＋抽成 = 位置金額＋加給');
    assert.equal(near(mine, 'player_share'), sl.player_share); assert.equal(near(mine, 'club_cut'), sl.club_cut);
  }
  const o = await O(id);
  assert.equal(o.share + o.cut, o.received + o.tip, '整張單的帳');
}
async function payrollOf(C, pid) {
  return (await as(C.owner, 'select * from payroll($1,$2)', [C.id, await month()])).find(r => r.player_id === pid);
}

test('25a 接力：只有客服／老闆能加人；打手只能填自己的；顧客與別家不行；每次變動都有紀錄', async () => {
  const A = F.A, B = F.B;
  const o = await order(A, { players: ['p1'] });
  await rejects(rpc(A.cs, 'add_relay', o.id, 0, A.p9, ''), /只有已排定或進行中/);
  await paid(A, o);
  for (const uid of [A.c1, A.p1u, A.acct]) await rejects(rpc(uid, 'add_relay', o.id, 0, A.p9, ''), DENIED, 'add');
  await rejects(rpc(B.owner, 'add_relay', o.id, 0, A.p9, ''), DENIED, '別家');
  await rejects(rpc(A.cs, 'add_relay', o.id, 0, A.p1, ''), /已經在這張單上/);
  await rejects(rpc(A.cs, 'add_relay', o.id, 0, B.p2, ''), /找不到打手/);
  await rpc(A.p1u, 'start_order', o.id);
  await rpc(A.cs, 'add_relay', o.id, 0, A.p9, '紅狼有事');
  assert.equal((await slots(o.id))[0].player_id, A.p9, '目前拿位置的是接手的人');
  assert.deepEqual((await members(o.id)).map(m => m.player_id), [A.p1, A.p9]);
  await rejects(rpc(A.cs, 'assign_slot', o.id, 0, A.p4), /接手紀錄/);
  await rejects(rpc(A.p1u, 'report_done', o.id, '1 單', '', [shot(A, o.id)]), DENIED, '前一位不能回報');
  /* 打手只能填自己的 */
  await rpc(A.p1u, 'set_contribution', o.id, 0, null, 1000);
  await rejects(rpc(A.p1u, 'set_contribution', o.id, 0, A.p9, 1), DENIED, '填別人的');
  await rejects(rpc(A.p4u, 'set_contribution', o.id, 0, null, 1), DENIED, '單外打手');
  await rejects(rpc(A.p4u, 'set_contribution', o.id, 0, A.p1, 1), DENIED, '單外打手改別人');
  for (const uid of [A.c1, A.acct]) await rejects(rpc(uid, 'set_contribution', o.id, 0, A.p1, 1), DENIED, '顧客／會計');
  for (const uid of [B.owner, B.cs, null]) await rejects(rpc(uid, 'set_contribution', o.id, 0, A.p1, 1), DENIED, '別家／未登入');
  for (const bad of [-1, 1.234]) await rejects(rpc(A.p1u, 'set_contribution', o.id, 0, null, bad), /2 位小數/);
  await rpc(A.cs, 'set_contribution', o.id, 0, A.p9, 2000);
  const log = await as(A.owner, 'select player_id, old_value::float o, new_value::float n, actor, idx from contribution_log where order_id = $1 order by id', [o.id]);
  assert.deepEqual(log.map(x => [x.player_id, x.o, x.n, x.actor, x.idx]), [[A.p1, null, 1000, '紅狼', 0], [A.p9, null, 2000, '客服', 0]]);
  /* 讀取 */
  for (const uid of [A.cs, A.p1u, A.p9u]) assert.equal((await as(uid, 'select * from slot_member_contribs where order_id = $1', [o.id])).length, 2);
  for (const uid of [A.c1, A.p4u, B.owner, B.cs]) assert.equal((await as(uid, 'select * from slot_member_contribs where order_id = $1', [o.id])).length, 0);
  assert.equal((await as(A.c1, 'select * from slot_members where order_id = $1', [o.id])).length, 2, '顧客看得到名字');
  assert.equal((await as(A.p1u, 'select * from slot_member_finance where order_id = $1', [o.id])).length, 1, '打手只看自己的錢');
  assert.equal((await as(A.p9u, 'select * from slot_finance where order_id = $1', [o.id])).length, 0, '接力位置的加總不給打手');
  for (const uid of [A.c1, A.cs]) assert.equal((await as(uid, 'select * from slot_member_finance where order_id = $1', [o.id])).length, 0);
  for (const uid of [A.cs, A.acct, A.p1u, A.c1]) assert.equal((await as(uid, 'select * from contribution_log where order_id = $1', [o.id])).length, 0, '紀錄只有老闆看');
  assert.ok((await as(A.p1u, 'select * from orders where id = $1', [o.id])).length, '交棒的人仍看得到訂單');
  await rejects(rpc(A.p9u, 'withdraw_slot', o.id), /退單/);
  /* 移除接手 → 還給原本的人 */
  await rejects(rpc(A.p9u, 'remove_relay', o.id, 0), DENIED);
  await rpc(A.cs, 'remove_relay', o.id, 0);
  const s = (await slots(o.id))[0];
  assert.deepEqual([s.player_id, s.pct, (await members(o.id)).length], [A.p1, 15, 0]);
  await rpc(A.cs, 'cancel_order', o.id);
});

test('25b 接力 1000：2000 → 1：2，各自的抽成；尾差給第一位；指定費留給原打手；薪資＝分攤合計', async () => {
  const A = F.A;
  const before = {};
  for (const k of ['p1', 'p9']) before[k] = await payrollOf(A, A[k]);
  const o = await order(A, { players: ['p1'] });          // 600 + 指定費 150
  await paid(A, o);
  await rpc(A.p1u, 'start_order', o.id);
  await rpc(A.cs, 'add_relay', o.id, 0, A.p9, '');
  await rpc(A.p1u, 'set_contribution', o.id, 0, null, 1000);
  await rpc(A.p9u, 'set_contribution', o.id, 0, null, 2000);
  await rpc(A.p9u, 'report_done', o.id, '1 單', '', [shot(A, o.id)]);
  await rpc(A.p1u, 'set_contribution', o.id, 0, null, 1000);   // 待確認時仍可填
  await rpc(A.c1, 'confirm_done', o.id);
  await rejects(rpc(A.p1u, 'set_contribution', o.id, 0, null, 3000), /已結單/);
  await rejects(rpc(A.cs, 'set_contribution', o.id, 0, A.p1, 3000), /已結單/);
  const m = await members(o.id);
  // 600 依 1:2 = 200/400，指定費 150 加在原打手：350/400；抽成 15%、20%
  assert.deepEqual(m.map(x => [x.got, x.pct, x.club_cut, x.player_share]), [[350, 15, 53, 297], [400, 20, 80, 320]]);
  await booksBalance(o.id);
  for (const [k, x] of [['p1', m[0]], ['p9', m[1]]]) {
    const now = await payrollOf(A, A[k]);
    assert.equal(now.share - (before[k] ? before[k].share : 0), x.player_share, k + ' 薪資');
    assert.equal(now.order_count - (before[k] ? before[k].order_count : 0), 1, k + ' 單數');
    const d = (await as(A[k + 'u'], 'select * from payroll_detail($1,$2,$3)', [A.id, await month(), A[k]])).find(r => r.order_id === o.id);
    assert.equal(d.share, x.player_share);
  }
  const l = (await as(A.owner, 'select * from ledger($1, current_date - 40, current_date + 40)', [A.id])).find(r => r.order_id === o.id);
  assert.deepEqual([l.players, l.rate, l.cut, l.share], ['紅狼→深藍', '15／20', 133, 617]);
  assert.equal(await (async () => (await rpc(A.owner, 'revenue_summary', A.id, await month())).share)() >= 617, true);

  /* 尾差給第一位：免指定費的 600 依 1:1:1 之類除不盡 */
  const split = async (total, w) => (await one('select app.weighted_split($1, $2::numeric[]) r', [total, w])).r;
  assert.deepEqual(await split(1000, [1000, 2000]), [334, 666]);
  assert.deepEqual(await split(1001, [null, null]), [501, 500]);
  assert.deepEqual(await split(1000, [0, 0, 0]), [334, 333, 333]);
  assert.deepEqual(await split(100, [0.01, 0.02, 0.04]), [15, 28, 57]);
});

test('25c 沒填比例 → 平分並通知客服、老闆；只填一邊 → 未填算 0 並通知', async () => {
  const A = F.A;
  for (const [vals, want, note] of [[[null, null], [300, 300], '尚未填比例，將平分'], [[1000, null], [600, 0], '未填的以 0 計算']]) {
    const o = await order(A, { sub: 'subB', players: [null] });
    await rpc(A.cs, 'assign_slot', o.id, 0, A.p4);
    await paid(A, o);
    await rpc(A.cs, 'add_relay', o.id, 0, A.p8, '');
    await rpc(A.p8u, 'start_order', o.id);
    if (vals[0] != null) await rpc(A.p4u, 'set_contribution', o.id, 0, null, vals[0]);
    await rpc(A.p8u, 'report_done', o.id, '1 單', '', [shot(A, o.id)]);
    await rpc(A.c1, 'confirm_done', o.id);
    assert.deepEqual((await members(o.id)).map(x => x.got), want);
    for (const uid of [A.cs, A.owner]) assert.ok((await as(uid, 'select 1 from notifications where order_id = $1 and text like $2', [o.id, '%' + note + '%'])).length, note);
    await booksBalance(o.id);
  }
});

test('25d 雙護＋接力：各位置各自分；小費照顧客給每一位；老闆結單後修改會重算、記錄、提醒已發薪', async () => {
  const A = F.A;
  const o = await order(A, { team: 2, players: ['p1', 'p9'] });   // 690 / 720
  await paid(A, o);
  await rpc(A.p1u, 'start_order', o.id);
  await rpc(A.cs, 'add_relay', o.id, 0, A.p4, '');
  await rpc(A.cs, 'add_relay', o.id, 1, A.p8, '');
  await rejects(rpc(A.cs, 'add_relay', o.id, 1, A.p4, ''), /已經在這張單上/);
  await rpc(A.cs, 'add_relay', o.id, 0, A.p7, '');               // 三人接力
  for (const [s, p, v] of [[0, 'p1', 1], [0, 'p4', 1], [0, 'p7', 1], [1, 'p9', 3], [1, 'p8', 1]]) await rpc(A[p + 'u'], 'set_contribution', o.id, s, null, v);
  await rpc(A.p7u, 'report_done', o.id, '1 單', '', [shot(A, o.id)]);
  await rpc(A.c1, 'confirm_done', o.id);
  let m = await members(o.id);
  // 位置 0：540 三等分 180，指定費 150 給紅狼；位置 1：540 依 3:1 = 405/135，指定費 180 給深藍
  assert.deepEqual(m.map(x => x.got), [330, 180, 180, 585, 135]);
  await booksBalance(o.id);
  await rejects(rpc(A.c1, 'add_tip', o.id, [50, 50], A.method, '末五碼'), /小費金額不正確/);
  const tip = await rpc(A.c1, 'add_tip', o.id, [10, 20, 30, 40, 50], A.method, '末五碼');
  await rpc(A.acct, 'confirm_tip', tip);
  m = await members(o.id);
  assert.deepEqual(m.map(x => x.tip_share), [10, 20, 30, 40, 50]);
  assert.deepEqual((await slots(o.id)).map(x => x.tip_share), [60, 90]);
  await booksBalance(o.id);
  /* 只評得到目前拿位置的兩位 */
  await rejects(rpc(A.c1, 'add_ratings', o.id, JSON.stringify([{ player_id: A.p1, skill: 5, voice: 5, emotion: 5, overall: 5 }])), /不在這張單上/);
  /* 老闆修改：重算、紀錄、已發薪提醒、發薪紀錄不動 */
  await rpc(A.owner, 'mark_paid', A.id, await month(), A.p9, null);
  const po = await one('select amount from payouts where player_id = $1 and month = $2', [A.p9, await month()]);
  const before = (await payrollOf(A, A.p9)).share, p8Before = (await payrollOf(A, A.p8)).share;
  const r = await rpc(A.owner, 'set_contribution', o.id, 1, A.p9, 1);   // 1:1
  assert.deepEqual(r.paid, ['深藍']);
  const after = (await members(o.id)).filter(x => x.idx === 1);
  assert.deepEqual(after.map(x => x.got), [450, 270]);
  await booksBalance(o.id);
  assert.equal((await payrollOf(A, A.p9)).share, before - m[3].player_share + after[0].player_share);
  assert.equal((await payrollOf(A, A.p8)).share, p8Before - m[4].player_share + after[1].player_share);
  assert.equal((await one('select amount from payouts where player_id = $1 and month = $2', [A.p9, await month()])).amount, po.amount, '發薪紀錄不改');
  assert.equal((await one('select count(*)::int n from contribution_log where order_id = $1 and player_id = $2', [o.id, A.p9])).n, 2);
  await su('delete from payouts where player_id = $1', [A.p9]);
});

test('25e 接手的人在剩下時段算忙碌；不能接手撞單的人', async () => {
  const A = F.A;
  const d = await freshDay();
  const x = await order(A, { date: d, players: ['p1'] }), y = await order(A, { date: d, players: ['p9'] });
  await paid(A, x); await paid(A, y);
  await rejects(rpc(A.cs, 'add_relay', x.id, 0, A.p9, ''), /該時段有單/);
  await rpc(A.cs, 'add_relay', x.id, 0, A.p4, '');
  const busy = (await as(null, 'select * from busy_hours($1, $2)', [A.id, d])).map(r => r.player_id);
  assert.ok(busy.includes(A.p4), '接手的人算忙碌');
  assert.ok(!busy.includes(A.p1), '交棒的人空出來');
  await rpc(A.cs, 'cancel_order', x.id); await rpc(A.cs, 'cancel_order', y.id);
});

/* ---------- 逾時沒回報 ---------- */
/* 把訂單的時段挪到過去：結束時間 = 現在往前 minutes 分鐘 */
const endedAgo = (id, minutes) => su("update orders set starts_at = now() - make_interval(mins => $2 + 60), ends_at = now() - make_interval(mins => $2) where id = $1", [id, minutes]);
const overdueIds = async (uid, C) => (await as(uid, 'select * from overdue_list($1)', [C.id])).map(r => r.order_id);
const running = async (C, key, by) => {
  const o = await order(C, { players: [key], by });
  await rpc(C.acct || C.owner, 'confirm_payment', o.id);
  await rpc(C[key + 'u'], 'start_order', o.id);
  return o;
};
const cleanDue = async () => {
  await su("update orders set status = '已取消' where status in ('已排定','進行中') and ends_at <= now()");
  await su('update club_settings set overdue_grace_minutes = 30');
};

test('26a 逾時判定：寬限內不算、過了才算；繼續打會解除、到期再觸發；回報解除；紀錄顧客看不到', async () => {
  const A = F.A;
  await cleanDue();
  const o = await running(A, 'p1');
  await rejects(rpc(A.p1u, 'extend_slot', o.id, 0, 60), /還沒到預計結束時間/);
  await endedAgo(o.id, 20);
  assert.ok(!(await overdueIds(A.cs, A)).includes(o.id), '寬限 30 分鐘內');
  const d = (await as(A.p1u, 'select * from my_due_slots($1)', [A.id])).find(r => r.order_id === o.id);
  assert.deepEqual([d.ask, d.overdue], [true, false], '過了預計結束就該問打手');
  await endedAgo(o.id, 31);
  assert.ok((await overdueIds(A.cs, A)).includes(o.id), '超過寬限');
  assert.ok((await overdueIds(A.owner, A)).includes(o.id));
  for (const uid of [A.p9u, A.p1u]) await rejects(rpc(uid, 'extend_slot', o.id, 0, 999), uid === A.p1u ? /最多 8 小時/ : DENIED);
  await rpc(A.p1u, 'extend_slot', o.id, 0, 60);
  assert.ok(!(await overdueIds(A.cs, A)).includes(o.id), '延長後解除');
  await su("update slot_overdue set extended_until = now() - interval '29 minutes' where order_id = $1", [o.id]);
  assert.ok(!(await overdueIds(A.cs, A)).includes(o.id), '延長到期後仍有寬限');
  await su("update slot_overdue set extended_until = now() - interval '31 minutes' where order_id = $1", [o.id]);
  assert.ok((await overdueIds(A.cs, A)).includes(o.id), '延長到期又逾時');
  await rpc(A.p1u, 'report_done', o.id, '1 單', '', [shot(A, o.id)]);
  assert.ok(!(await overdueIds(A.cs, A)).includes(o.id), '回報後清除');
  const ev = async uid => (await as(uid, 'select text from order_events where order_id = $1', [o.id])).map(r => r.text).join();
  assert.ok((await ev(A.cs)).includes('延長 60 分鐘') && (await ev(A.cs)).includes('逾時未回報'));
  assert.ok(!/延長|逾時/.test(await ev(A.c1)), '顧客看不到');
  await rejects(as(null, 'select * from overdue_list($1)', [A.id]), DENIED, 'anon');
  await rejects(as(null, 'select * from my_due_slots($1)', [A.id]), DENIED, 'anon');
  await rejects(as(null, 'select * from slot_overdue'), DENIED, 'anon 表');
  for (const uid of [A.c1, A.acct, A.p9u, F.B.owner, F.B.cs]) await rejects(rpc(uid, 'overdue_list', A.id), DENIED, 'overdue_list');
  for (const uid of [A.c1, A.acct, A.p9u, F.B.owner]) assert.equal((await as(uid, 'select * from slot_overdue where order_id = $1', [o.id])).length, 0);
  await rpc(A.c1, 'confirm_done', o.id);
});

test('26b 忘了按開始也能在逾時後回報；長單不列入；晚付款的舊單重新起算', async () => {
  const A = F.A;
  await cleanDue();
  const o = await order(A, { players: ['p1'] });
  await rpc(A.acct, 'confirm_payment', o.id);
  await rejects(rpc(A.p1u, 'report_done', o.id, '1 單', '', [shot(A, o.id)]), /不能回報/);
  await endedAgo(o.id, 40);
  assert.ok((await overdueIds(A.cs, A)).includes(o.id));
  await su('update orders set is_long = true where id = $1', [o.id]);
  assert.ok(!(await overdueIds(A.cs, A)).includes(o.id), '長單不列入');
  await su('update orders set is_long = false where id = $1', [o.id]);
  await rpc(A.p1u, 'report_done', o.id, '1 單', '', [shot(A, o.id)]);
  await rpc(A.cs, 'set_order_status', o.id, '進行中');
  assert.ok(!(await overdueIds(A.cs, A)).includes(o.id), '退回重打：重新起算寬限');
  const late = await order(A, { players: ['p9'] });
  await endedAgo(late.id, 600);
  await rpc(A.acct, 'confirm_payment', late.id);
  assert.ok(!(await overdueIds(A.cs, A)).includes(late.id), '晚付款不立刻鎖');
  await cleanDue();
});

test('26c 鎖定：所有接單管道都擋；客服不能指派、老闆可以；解除後可接', async () => {
  const A = F.A;
  await cleanDue();
  const o = await running(A, 'p1');
  const free = await order(A), pair = await order(A, { team: 2 }), inv = await order(A, { team: 2 }), solo = await order(A, { team: 2 });
  await rpc(A.cs, 'post_to_hall', free.id, 0, '', false);
  await rpc(A.cs, 'post_to_hall', pair.id, 0, '', false);
  await rpc(A.cs, 'post_to_hall', inv.id, 100, '', false);
  await rpc(A.cs, 'post_to_hall', solo.id, 0, '', true);
  await rpc(A.p9u, 'invite_teammate', inv.id, A.p1);           // 還沒逾時時送出的邀請
  const rel = await running(A, 'p4');
  const stale = await order(A, { players: ['p9'] });
  await rpc(A.acct, 'confirm_payment', stale.id);
  await endedAgo(stale.id, 45);
  await rejects(rpc(A.p9u, 'withdraw_slot', stale.id), /不能退單/);
  await rpc(A.cs, 'cancel_order', stale.id);
  await endedAgo(o.id, 45);
  const mine = /^你有逾時未回報的訂單，暫時不能接單$/, theirs = /^這位打手有逾時未回報的訂單，暫時不能接單$/;
  for (const fn of ['claim_slot']) await rejects(rpc(A.p1u, fn, free.id), mine, fn);
  await rejects(rpc(A.p1u, 'claim_and_wait', pair.id), mine, 'claim_and_wait');
  await rejects(rpc(A.p1u, 'invite_teammate', pair.id, A.p8), mine, '帶隊友（自己被鎖）');
  await rejects(rpc(A.p1u, 'claim_solo', solo.id), mine, 'claim_solo');
  await rejects(rpc(A.p1u, 'respond_invite', inv.id, true), mine, '接受邀請');
  await rpc(A.p8u, 'claim_slot', pair.id);
  await rejects(rpc(A.p1u, 'fill_slot', pair.id), mine, 'fill_slot');
  await rejects(rpc(A.p7u, 'invite_teammate', solo.id, A.p1), theirs, '邀請被鎖的隊友');
  assert.equal((await as(A.p1u, 'select blocked from hall_list($1) where order_id = $2', [A.id, free.id]))[0].blocked, '你有逾時未回報的訂單，暫時不能接單');
  const spare = await order(A);
  await rejects(rpc(A.cs, 'assign_slot', spare.id, 0, A.p1), theirs, '客服指派');
  await rejects(rpc(A.acct, 'assign_slot', spare.id, 0, A.p1), theirs, '會計指派');
  await rejects(rpc(A.cs, 'add_relay', rel.id, 0, A.p1, ''), theirs, '接手');
  await rejects(order(A, { players: ['p1'] }), /這位打手目前無法預約/, '顧客指定：不透露原因');
  await rejects(order(A, { by: A.cs, players: ['p1'], extra: { customer_nick: '來客鎖', customer_phone: '0933000111' } }), theirs, '客服代客下單');
  await rpc(A.owner, 'assign_slot', spare.id, 0, A.p1);        // 老闆強制指派
  assert.equal((await slots(spare.id))[0].player_id, A.p1);
  await rpc(A.cs, 'cancel_order', spare.id);
  /* 手動解除 */
  for (const uid of [A.p1u, A.c1, A.acct, F.B.owner, F.B.cs]) await rejects(rpc(uid, 'unlock_overdue', o.id, 0, 60), DENIED, 'unlock');
  await rpc(A.cs, 'unlock_overdue', o.id, 0, 60);
  const v = await one('select unlocked_by, unlocked_at, extended_until > now() + interval \'59 minutes\' ok from slot_overdue where order_id = $1', [o.id]);
  assert.ok(v.unlocked_by === A.cs && v.unlocked_at && v.ok);
  assert.ok(!(await overdueIds(A.owner, A)).includes(o.id));
  await rpc(A.p1u, 'respond_invite', inv.id, true);            // 解除後可接
  await rpc(A.p1u, 'claim_slot', free.id);
  await rejects(rpc(A.cs, 'unlock_overdue', o.id, 0, 60), /沒有逾時/);
  for (const x of [free, pair, inv, solo, o, rel]) await rpc(A.owner, 'cancel_order', x.id);
});

test('26d 寬限分鐘：只有該店老闆能改、0～600、各店分開；通知同一次逾時只發一次', async () => {
  const A = F.A, B = F.B;
  await cleanDue();
  for (const uid of [A.cs, A.acct, A.p1u, A.c1, B.owner])
    assert.equal((await as(uid, 'update club_settings set overdue_grace_minutes = 5 where club_id = $1 returning 1', [A.id])).length, 0);
  for (const bad of [-1, 601]) await rejects(as(A.owner, 'update club_settings set overdue_grace_minutes = $2 where club_id = $1', [A.id, bad]), /check constraint/);
  await as(A.owner, 'update club_settings set overdue_grace_minutes = 0 where club_id = $1', [A.id]);
  const a = await running(A, 'p1');
  const b = await order(B, { by: B.c1, players: ['p2'] });
  await rpc(B.owner, 'confirm_payment', b.id); await rpc(B.p2u, 'start_order', b.id);
  await endedAgo(a.id, 2); await endedAgo(b.id, 2);
  assert.ok((await overdueIds(A.cs, A)).includes(a.id), 'A 寬限 0');
  assert.ok(!(await overdueIds(B.cs, B)).includes(b.id), 'B 仍是 30');
  const count = async (id, uid) => (await one("select count(*)::int n from notifications where order_id = $1 and user_id = $2 and text like '%超過預計結束時間%'", [id, uid])).n;
  for (const uid of [A.c1, A.owner]) await rejects(rpc(uid, 'flag_overdue'), DENIED, 'flag_overdue 只給排程');
  await db.query('select auto_complete_due()'); await db.query('select auto_complete_due()'); await db.query('select flag_overdue()');
  for (const uid of [A.cs, A.owner, A.p1u]) assert.equal(await count(a.id, uid), 1, '只發一次');
  assert.equal(await count(a.id, A.c1), 0, '顧客沒有');
  assert.equal(await count(a.id, A.acct), 0, '會計沒有');
  assert.equal((await as(A.c1, "select * from notifications where text like '%逾時%' or text like '%超過預計%'")).length, 0);
  assert.equal((await one("select count(*)::int n from order_events where order_id = $1 and text like '逾時未回報%'", [a.id])).n, 1);
  await cleanDue();
});

test('S1 未登入讀不到電話、帳號、抽成；只讀得到公開資料', async () => {
  const A = F.A;
  for (const t of ['customers', 'memberships', 'player_private', 'club_private', 'orders', 'order_bills', 'order_slots', 'notifications', 'auth.users'])
    await rejects(as(null, `select * from ${t}`), DENIED, t);
  await rejects(as(null, 'select customer_id from reviews'), DENIED);
  await rejects(as(null, 'select order_id from reviews'), DENIED);
  for (const uid of [A.c1, A.p1u]) await rejects(as(uid, 'select phone from auth.users'), DENIED);
  for (const t of ['clubs', 'club_settings', 'players', 'plans', 'sub_plans', 'addons', 'payment_methods'])
    assert.ok((await as(null, `select * from ${t}`)).length, t);
  await rejects(as(null, 'select nickname from reviews'), DENIED, '評分逐筆不公開');
  const cols = (await su("select table_name, column_name from information_schema.columns where table_schema='public' and table_name in ('clubs','club_settings','players','plans','sub_plans','addons','payment_methods')")).map(c => c.column_name);
  assert.ok(!cols.some(c => /phone|user_id|commission/.test(c)), '公開表出現敏感欄位');
  const anonFns = (await su("select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute') order by 1")).map(x => x.proname);
  assert.deepEqual(anonFns, ['busy_hours', 'flash_sale_list', 'quote_order', 'rating_summary']);
  await as(A.owner, 'update plans set active = false where id = $1', [A.planC]);
  assert.equal((await as(null, 'select * from plans where id = $1', [A.planC])).length, 0);
  assert.equal((await as(null, 'select * from sub_plans where plan_id = $1', [A.planC])).length, 0, '下架方案的子方案');
  await rejects(rpc(null, 'quote_order', A.id, { plan_id: A.planC, sub_plan_id: A.subC }), /找不到方案/);
  await as(A.owner, 'update plans set active = true where id = $1', [A.planC]);
});

test('S2 顧客與打手不能呼叫員工功能；客服不能碰錢與設定', async () => {
  const A = F.A, m = await month();
  const o = await order(A, { players: ['p7'] });
  const staffOnly = [['assign_slot', [o.id, 0, A.p8]], ['post_to_hall', [o.id, 9999, '', false]], ['recall_from_hall', [o.id]], ['confirm_payment', [o.id]],
    ['update_order_finance', [o.id, { received: 1 }]], ['set_order_status', [o.id, '已結單']], ['cancel_invite', [o.id, 0]], ['resolve_dispute', [o.id, '完成', 'x']],
    ['mark_paid', [A.id, m, A.p7, null]], ['set_member_roles', [A.id, A.c2, ['owner'], null]], ['set_member_active', [A.id, A.cs, false]],
    ['reset_password', [A.id, A.acct, 'password123']], ['link_walkin', [A.id, A.id, A.c1]]];
  for (const uid of [A.c1, A.c2, A.p7u]) for (const [fn, args] of staffOnly) await rejects(rpc(uid, fn, ...args), DENIED, fn);
  for (const fn of ['confirm_payment', 'mark_paid', 'update_order_finance', 'set_member_roles'])
    await rejects(rpc(A.cs, fn, ...staffOnly.find(x => x[0] === fn)[1]), DENIED, '客服 ' + fn);
  await rejects(rpc(A.acct, 'set_order_status', o.id, '已結單'), DENIED);
  await rejects(rpc(A.acct, 'set_member_roles', A.id, A.acct, ['owner'], null), DENIED);
  for (const uid of [A.cs, A.acct, A.c1, A.p7u]) {
    await as(uid, 'update club_private set commission_pct = 0 where club_id = $1', [A.id]).catch(() => {});
    await as(uid, 'update club_settings set tagline = $2 where club_id = $1', [A.id, 'hack']).catch(() => {});
    await as(uid, 'update players set designate_fee = 0 where club_id = $1', [A.id]).catch(() => {});
    await as(uid, 'update player_private set commission_pct = 0 where club_id = $1', [A.id]).catch(() => {});
    await rejects(as(uid, "insert into plans (club_id, name) values ($1, 'x')", [A.id]), DENIED, 'insert plan');
  }
  assert.equal((await one('select commission_pct::float p from club_private where club_id = $1', [A.id])).p, 18);
  assert.equal((await one('select designate_fee f from players where id = $1', [A.p1])).f, 150);
  assert.equal((await one('select commission_pct::float p from player_private where player_id = $1', [A.p1])).p, 15);
  assert.equal((await one("select count(*)::int n from club_settings where tagline = 'hack'")).n, 0);
  await rejects(rpc(A.c1, 'create_order', A.id, { ...input(A, { date: await freshDay() }), customer_nick: '假來客', due_override: 1 }), DENIED, '顧客假冒代客下單');
});

test('S3 A 的老闆管不到 B；打手不能在沒有身分的俱樂部接單', async () => {
  const A = F.A, B = F.B;
  await rejects(rpc(A.owner, 'set_member_roles', B.id, B.c1, ['owner'], null), DENIED);
  await rejects(rpc(A.owner, 'set_member_active', B.id, B.c1, false), DENIED);
  await rejects(rpc(A.owner, 'reset_password', B.id, B.c1, 'password123'), DENIED);
  await rejects(rpc(A.owner, 'reset_password', A.id, B.c1, 'password123'), DENIED, '不是自己俱樂部的成員');
  await rejects(rpc(A.owner, 'set_member_roles', A.id, B.c1, ['cs'], null), /還沒加入/);
  await rejects(as(A.owner, "insert into plans (club_id, name) values ($1, 'x')", [B.id]), DENIED);
  await rejects(as(A.owner, 'insert into sub_plans (club_id, plan_id, name, price) values ($1, $2, $3, 1)', [A.id, B.planB, 'x']), /foreign key/, '掛到別家的方案');
  await rejects(as(A.owner, 'update players set club_id = $2 where id = $1', [A.p7, B.id]), /row-level security|foreign key/);
  await as(A.owner, 'update players set hourly_rate = 1 where club_id = $1', [B.id]);
  await as(A.owner, 'update club_private set commission_pct = 0 where club_id = $1', [B.id]);
  assert.equal((await one('select hourly_rate h from players where id = $1', [B.p2])).h, 300);
  assert.equal((await one('select commission_pct::float p from club_private where club_id = $1', [B.id])).p, 18);
  await rejects(rpc(A.owner, 'set_member_roles', A.id, A.c2, ['player'], B.p2), /不存在或已綁定/);
  const x = await order(B, { by: B.c1 });
  await rpc(B.cs, 'post_to_hall', x.id, 0, '', false);
  for (const uid of [A.p9u, A.c1, A.owner]) await rejects(rpc(uid, 'claim_slot', x.id), DENIED, '別家接單');
  await rejects(order(B, { by: A.c1 }), DENIED, '沒加入俱樂部就下單');
  await rejects(order(A, { by: A.c1, extra: { plan_id: B.planB, sub_plan_id: B.subB } }), /找不到方案/);
  await rejects(order(A, { by: A.c1, extra: { player_ids: [B.p2] } }), /找不到打手/);
  await rejects(order(A, { by: A.c1, extra: { pay_method_id: B.method } }), /付款方式不存在/);
  await rejects(rpc(A.cs, 'post_to_hall', x.id, 0, '', false), DENIED);
  await rejects(rpc(A.owner, 'set_member_roles', A.id, A.owner, ['cs'], null), /至少要保留一位啟用中的老闆/);
  await rejects(rpc(A.owner, 'set_member_active', A.id, A.owner, false), /至少要保留一位啟用中的老闆/);
});

test('S4 身分拿掉就失去權限；打手只能改自己的自介與班表', async () => {
  const A = F.A;
  const u = await member(A, 'cs', '臨時客服');
  await order(A);
  assert.ok((await as(u, 'select * from orders where club_id = $1', [A.id])).length > 1);
  await rpc(A.owner, 'set_member_roles', A.id, u, ['customer'], null);
  assert.equal((await as(u, 'select * from orders where club_id = $1', [A.id])).length, 0);
  assert.equal((await as(u, 'select * from notifications')).length, 0, '舊的客服通知');
  await rpc(A.p8u, 'update_my_profile', A.id, '新自介', ['爆破'], null, `${A.id}/players/${A.p8}/me.jpg`);
  assert.equal((await one('select bio from players where id = $1', [A.p8])).bio, '新自介');
  await rejects(rpc(A.p8u, 'update_my_profile', A.id, null, null, null, `${A.id}/players/${A.p1}/x.jpg`), /路徑不正確/);
  await rejects(rpc(A.c1, 'update_my_profile', A.id, 'x', null, null, null), DENIED);
  await as(A.p8u, 'update players set hourly_rate = 99999 where id = $1', [A.p8]);
  assert.equal((await one('select hourly_rate h from players where id = $1', [A.p8])).h, 250);
});

test('S5 打手看不到電話；遊戲 ID 排定後才給；大廳以外的單看不到', async () => {
  const A = F.A;
  const o = await order(A, { team: 2 });
  assert.equal((await as(A.p8u, 'select * from orders where id = $1', [o.id])).length, 0);
  await rejects(as(A.p8u, 'select * from order_contact($1)', [o.id]), DENIED);
  await rpc(A.cs, 'post_to_hall', o.id, 0, '', false);
  assert.equal((await as(A.p8u, 'select * from orders where id = $1', [o.id])).length, 1, '大廳要看得到');
  assert.equal((await as(A.p8u, 'select * from order_events where order_id = $1', [o.id])).length, 0);
  await rpc(A.p8u, 'claim_and_wait', o.id);
  let c = (await as(A.p8u, 'select * from order_contact($1)', [o.id]))[0];
  assert.deepEqual([c.nick, c.game_id, c.phone], ['顧客甲', null, null]);
  await rpc(A.p7u, 'fill_slot', o.id);
  c = (await as(A.p8u, 'select * from order_contact($1)', [o.id]))[0];
  assert.deepEqual([c.game_id, c.line_id, c.phone], ['GAME-顧客甲', 'line_顧客甲', null]);
  assert.match((await as(A.cs, 'select * from order_contact($1)', [o.id]))[0].phone, /^09\d{8}$/);
  assert.equal((await as(A.p4u, 'select * from orders where id = $1', [o.id])).length, 0, '接滿後別人看不到');
});

/* ================= 展示版規則 ================= */
test('R1 搶單：懸賞平分、先接等隊友、補位、滿了自動排定、退單回大廳', async () => {
  const A = F.A;
  const o = await order(A, { team: 2 });
  await rpc(A.cs, 'post_to_hall', o.id, 101, '急', false);
  assert.deepEqual((await slots(o.id)).map(s => s.bonus), [51, 50]);
  let h = (await as(A.p1u, 'select * from hall_list($1) where order_id = $2', [A.id, o.id]))[0];
  assert.deepEqual([h.take_home, h.bonus, h.open_count, h.blocked], [540 - 81, 51, 2, null]);   // 540 × 15% = 81
  await rpc(A.p1u, 'claim_and_wait', o.id);
  await rejects(rpc(A.p1u, 'claim_slot', o.id), /已經在這張單上/);
  await rejects(rpc(A.p9u, 'claim_and_wait', o.id), /需要兩個空位/);
  await rpc(A.p9u, 'fill_slot', o.id);
  assert.equal((await O(o.id)).status, '已排定');
  assert.equal((await su('select 1 from bounties where order_id = $1', [o.id])).length, 0);
  await rpc(A.p9u, 'withdraw_slot', o.id);
  assert.equal((await O(o.id)).status, '待確認');
  const b = await one('select * from bounties where order_id = $1', [o.id]);
  assert.deepEqual([b.amount, b.note, b.solo], [50, '有人退單，徵人補位', false]);
  await rpc(A.cs, 'recall_from_hall', o.id);
  await rejects(rpc(A.p9u, 'claim_slot', o.id), /收回或被接完/);
  assert.deepEqual((await slots(o.id)).map(s => s.bonus), [51, 0]);
});

test('R2 搶單：帶隊友（接受／婉拒／客服取消）、單獨接整單', async () => {
  const A = F.A;
  const mk = async solo => { const o = await order(A, { team: 2 }); await rpc(A.cs, 'post_to_hall', o.id, 100, '', solo); return o; };
  const a = await mk(false);
  await rpc(A.p1u, 'invite_teammate', a.id, A.p9);
  await rejects(rpc(A.p4u, 'claim_slot', a.id), /沒有空位/);
  await rejects(rpc(A.p4u, 'respond_invite', a.id, true), /邀請已經取消/);
  await rpc(A.p9u, 'respond_invite', a.id, false);
  assert.equal((await slots(a.id))[1].invite_player_id, null);
  await rpc(A.p4u, 'fill_slot', a.id);
  assert.equal((await O(a.id)).status, '已排定');
  const b = await mk(false);
  await rpc(A.p1u, 'invite_teammate', b.id, A.p9);
  await rpc(A.p9u, 'respond_invite', b.id, true);
  assert.equal((await O(b.id)).status, '已排定');
  const c = await mk(false);
  await rpc(A.p1u, 'invite_teammate', c.id, A.p9);
  await rpc(A.cs, 'cancel_invite', c.id, 1);
  await rejects(rpc(A.p9u, 'respond_invite', c.id, true), /邀請已經取消/);
  await rejects(rpc(A.p4u, 'claim_solo', c.id), /不能單人接/);
  const d = await mk(true);
  let h = (await as(A.p4u, 'select * from hall_list($1) where order_id = $2', [A.id, d.id]))[0];
  assert.deepEqual([h.solo, h.solo_take_home], [true, 1080 - 194 + 100]);                       // 1080 × 18% = 194.4
  await rpc(A.p4u, 'claim_solo', d.id);
  const s = await slots(d.id);
  assert.deepEqual([s.length, s[0].amount, s[0].bonus, (await O(d.id)).team_size, (await O(d.id)).status], [1, 1080, 100, 1, '已排定']);
});

test('R3 指定費：換人取消並提示退差額；抽成在接單／下單時凍結', async () => {
  const A = F.A;
  const o = await order(A, { players: ['p1'] });
  await rpc(A.acct, 'confirm_payment', o.id);
  assert.equal((await O(o.id)).status, '已排定');
  await rpc(A.cs, 'assign_slot', o.id, 0, A.p8);
  const x = await O(o.id), s = await slots(o.id);
  assert.deepEqual([x.due, x.received, s[0].amount, s[0].designate_fee, s[0].source, s[0].pct], [600, 750, 600, 0, '客服指派', 18]);
  assert.match(x.note, /指定費 \$150 已取消，需退差額/);
  await as(A.owner, 'update club_private set commission_pct = 15 where club_id = $1', [A.id]);
  assert.equal((await slots(o.id))[0].pct, 18, '舊單不變');
  const n = await order(A);
  assert.equal((await slots(n.id))[0].pct, 15, '新單用新的');
  await as(A.owner, 'update club_private set commission_pct = 18 where club_id = $1', [A.id]);
  await rpc(A.cs, 'assign_slot', o.id, 0, null);
  assert.equal((await O(o.id)).status, '待確認');
});

test('R4 爭議：只有客服／老闆能裁定；取消／退款歸零', async () => {
  const A = F.A;
  const o = await order(A, { players: ['p7'] });
  await toReported(A, o.id, 'p7');
  await rpc(A.c1, 'raise_dispute', o.id, '少打一局', []);
  await rejects(rpc(A.acct, 'resolve_dispute', o.id, '完成', 'x'), DENIED);
  await rejects(rpc(A.cs, 'resolve_dispute', o.id, '完成', ''), /處理說明/);
  await rpc(A.cs, 'resolve_dispute', o.id, '取消／退款', '看過截圖');
  const x = await O(o.id);
  assert.deepEqual([x.status, x.pay_status, x.received, x.cut, x.share], ['已取消', '已退款', 0, 0, 0]);
  assert.match(x.note, /已退款，原收 \$660/);
});

test('R5 時段與取消規則、客服代客下單、LINE 來客要由客服合併才看得到舊單', async () => {
  const A = F.A;
  await rejects(order(A, { date: await day(-1) }), /已過/);
  await rejects(order(A, { start: '08:00', players: ['p1'] }), /不在營業時段|沒上班/);
  await rejects(order(A, { start: '03:00', players: ['p1'] }), /時間不足/);
  await rejects(order(A, { team: 2, players: ['p1', 'p1'] }), /同一人/);
  await rejects(order(A, { qty: 9 }), /數量/);
  const paid = await order(A, { players: ['p7'] });
  await rpc(A.acct, 'confirm_payment', paid.id);
  await rejects(rpc(A.c1, 'cancel_order', paid.id), /已付款的訂單不能自行取消/);
  await rpc(A.cs, 'cancel_order', paid.id);
  const manual = await rpc(A.cs, 'create_order', A.id, { ...input(A, { date: await freshDay(), players: ['p1'] }), customer_nick: 'LINE老客', customer_phone: '0911-222-333', due_override: 500 });
  const m = await O(manual.id);
  assert.deepEqual([manual.due, m.status, (await slots(manual.id))[0].designate_fee], [500, '已排定', 0]);
  const u = await user('0911222333');
  await rpc(u, 'join_club', 'mouse', '回鍋老客', null, null);
  assert.equal((await as(u, 'select * from orders where id = $1', [manual.id])).length, 0, '電話沒驗證，註冊不可自動接手舊單');
  const walkin = (await one('select customer_id c from orders where id = $1', [manual.id])).c;
  await rejects(rpc(u, 'link_walkin', A.id, walkin, u), DENIED);
  await rpc(A.cs, 'link_walkin', A.id, walkin, u);
  assert.equal((await as(u, 'select * from orders where id = $1', [manual.id])).length, 1);
  assert.equal((await su('select 1 from customers where id = $1', [walkin])).length, 0);
  await rejects(rpc(A.cs, 'link_walkin', A.id, walkin, u), /找不到這筆來客/);
  /* 通知：只看得到自己的，可標已讀 */
  assert.ok((await as(A.p1u, 'select * from notifications where read_at is null')).length);
  await rpc(A.p1u, 'mark_notifications_read', A.id, null);
  assert.equal((await as(A.p1u, 'select * from notifications where club_id = $1 and read_at is null', [A.id])).length, 0);
});

/* ================= 第二輪：多身分、帳號、薪資、限購、菜單 ================= */
/* 用自己的俱樂部，避免和前面的資料互相影響 */
async function newClub(slug) {
  const C = {};
  await setupClub(C, slug, slug);
  await player(C, 'p1', '紅狼', 450, 150, null);
  await player(C, 'p9', '深藍', 480, 180, null);
  C.cs = await member(C, 'cs', '客服');
  C.acct = await member(C, 'accountant', '會計');
  C.c1 = await member(C, 'customer', '顧客甲');
  return C;
}
const pid = async (C, uid) => (await one('select player_id p from player_private where club_id = $1 and user_id = $2', [C.id, uid])).p;
const newSub = async (C, name, extra = {}) => {
  const cols = { club_id: C.id, plan_id: C.planB, name, price: 300, hours: 1, ...extra };
  const k = Object.keys(cols);
  return (await as(C.owner, `insert into sub_plans (${k}) values (${k.map((_, i) => '$' + (i + 1))}) returning id`, Object.values(cols)))[0].id;
};
/* 不經 relaxQuota 的下單 */
const rawOrder = async (C, uid, extra = {}) => rpc(uid, 'create_order', C.id, input(C, { date: await freshDay(), extra }));

test('7a 一個帳號同時是打手和客服：兩邊功能都能用；自己的單不能裁定；派給自己有紀錄', async () => {
  const C = await newClub('multi');
  await rpc(C.owner, 'set_member_roles', C.id, C.p1u, ['player', 'cs'], null);
  const both = C.p1u, m = await month();
  const other = await order(C), mine = await order(C);
  /* 客服功能 */
  assert.ok((await as(both, 'select * from orders where club_id = $1', [C.id])).length >= 2);
  await rpc(both, 'post_to_hall', other.id, 0, '', false);
  await rpc(both, 'recall_from_hall', other.id);
  await rpc(both, 'assign_slot', mine.id, 0, C.p1);
  /* 打手功能 */
  assert.equal((await as(both, 'select * from hall_list($1)', [C.id])).length, 0);
  await toReported(C, mine.id, 'p1');
  assert.ok((await as(both, 'select * from payroll($1,$2)', [C.id, m])).every(r => r.user_id === both));
  /* 派給自己：有紀錄、有時間軸、只有老闆讀得到 */
  const log = await as(C.owner, 'select * from self_assign_log where club_id = $1', [C.id]);
  assert.deepEqual(log.map(x => [x.order_id, x.user_id, x.player_id, x.action]), [[mine.id, both, C.p1, 'assign']]);
  for (const uid of [both, C.cs, C.acct, C.c1]) assert.equal((await as(uid, 'select * from self_assign_log')).length, 0);
  assert.ok(await one("select 1 from order_events where order_id = $1 and text like '派單給自己%'", [mine.id]));
  /* 自己有接的單：不能裁定，也不能用改狀態、取消、把自己移掉等方式繞過 */
  await rpc(C.c1, 'raise_dispute', mine.id, '有問題', []);
  await rejects(rpc(both, 'resolve_dispute', mine.id, '完成', '我覺得沒問題'), DENIED, 'resolve');
  await rejects(rpc(both, 'set_order_status', mine.id, '已結單'), DENIED, 'status');
  await rejects(rpc(both, 'cancel_order', mine.id), DENIED, 'cancel');
  await rejects(rpc(both, 'assign_slot', mine.id, 0, null), DENIED, '把自己移掉');
  await rpc(C.cs, 'resolve_dispute', mine.id, '完成', '看過截圖');
  /* 別人的爭議，兼職客服可以裁定 */
  const theirs = await order(C, { players: ['p9'] });
  await toReported(C, theirs.id, 'p9');
  await rpc(C.c1, 'raise_dispute', theirs.id, '有問題', []);
  await rpc(both, 'resolve_dispute', theirs.id, '完成', 'ok');
  /* 老闆兼打手：例外可裁定 */
  await rpc(C.owner, 'set_member_roles', C.id, C.owner, ['owner', 'player'], null);
  const op = await pid(C, C.owner);
  await as(C.owner, 'update players set active = true where id = $1', [op]);
  const o3 = await order(C);
  await rpc(C.owner, 'assign_slot', o3.id, 0, op);
  await rpc(C.acct, 'confirm_payment', o3.id);
  await rpc(C.owner, 'start_order', o3.id);
  await rpc(C.owner, 'report_done', o3.id, '1', '', [shot(C, o3.id)]);
  await rpc(C.c1, 'raise_dispute', o3.id, 'x', []);
  await rpc(C.owner, 'resolve_dispute', o3.id, '完成', 'ok');
  /* 自己發懸賞自己接，也留紀錄 */
  const o4 = await order(C);
  await rpc(both, 'post_to_hall', o4.id, 500, '', false);
  await rpc(both, 'claim_slot', o4.id);
  assert.ok(await one("select 1 from self_assign_log where order_id = $1 and action = 'claim_own_bounty'", [o4.id]));
  /* 代客下單直接派給自己 */
  const o5 = await rpc(both, 'create_order', C.id, { ...input(C, { date: await freshDay(), players: ['p1'] }), customer_nick: '來客' });
  assert.ok(await one("select 1 from self_assign_log where order_id = $1 and action = 'create_order'", [o5.id]));
});

test('7b 員工申請核准前讀不到後台；停用後後台與下單全部拒絕，舊帳保留', async () => {
  const C = await newClub('apply'), m = await month();
  const u = await member(C, 'customer', '應徵者');
  const o = await order(C);
  const privateTables = ['orders', 'order_bills', 'order_finance', 'order_slots', 'slot_finance', 'bounties', 'tips', 'payouts', 'expenses', 'member_pay', 'pay_entries', 'self_assign_log', 'account_audit', 'club_private'];
  await rejects(rpc(u, 'apply_staff', C.id, ['owner'], ''), /請選擇要申請的身分/);
  const app1 = await rpc(u, 'apply_staff', C.id, ['player', 'cs'], '我想加入');
  await rejects(rpc(u, 'apply_staff', C.id, ['cs'], ''), /審核中/);
  for (const t of privateTables) assert.equal((await as(u, `select * from ${t} where club_id = $1`, [C.id])).length, 0, '待審者讀到 ' + t);
  for (const [fn, args] of [['post_to_hall', [o.id, 0, '', false]], ['assign_slot', [o.id, 0, C.p1]], ['review_application', [app1, true, null, null]], ['set_member_roles', [C.id, u, ['cs'], null]]])
    await rejects(rpc(u, fn, ...args), DENIED, '待審 ' + fn);
  await rejects(as(u, 'select * from hall_list($1)', [C.id]), DENIED);
  await rejects(as(u, 'select * from payroll($1,$2)', [C.id, m]), DENIED);
  for (const uid of [C.cs, C.acct]) await rejects(rpc(uid, 'review_application', app1, true, null, null), DENIED);
  /* 核准時老闆決定身分 */
  await rpc(C.owner, 'review_application', app1, true, ['player', 'cs'], null);
  await rejects(rpc(C.owner, 'review_application', app1, false, null, null), /處理過了/);
  assert.deepEqual((await one('select roles from memberships where club_id = $1 and user_id = $2', [C.id, u])).roles, ['cs', 'customer', 'player']);
  assert.ok((await as(u, 'select * from orders where club_id = $1', [C.id])).length);
  const p = await pid(C, u);
  assert.equal((await one('select active from players where id = $1', [p])).active, false, '新打手資料預設未上架');
  await as(C.owner, 'update players set active = true, shifts = $2 where id = $1', [p, ALL_WEEK]);
  const u2 = await member(C, 'customer', '被退回');
  await rpc(C.owner, 'review_application', await rpc(u2, 'apply_staff', C.id, ['cs'], ''), false, null, null);
  assert.equal((await as(u2, 'select * from orders where club_id = $1', [C.id])).length, 0);
  /* 做一筆完成的單和自己的顧客單，再停用 */
  const worked = await order(C);
  await rpc(C.cs, 'assign_slot', worked.id, 0, p);
  await rpc(C.acct, 'confirm_payment', worked.id);
  await rpc(u, 'start_order', worked.id);
  await rpc(u, 'report_done', worked.id, '1', '', [shot(C, worked.id)]);
  await rpc(C.c1, 'confirm_done', worked.id);
  const own = await order(C, { by: u });
  const before = await as(C.acct, 'select * from ledger($1, current_date - 40, current_date + 40)', [C.id]);
  const payBefore = (await as(C.acct, 'select * from payroll($1,$2)', [C.id, m])).find(r => r.player_id === p).total;
  assert.ok(payBefore > 0);
  await rpc(C.owner, 'set_member_active', C.id, u, false);
  for (const t of [...privateTables, 'memberships', 'customers', 'player_private', 'order_events', 'notifications', 'staff_applications'])
    assert.equal((await as(u, `select * from ${t} where club_id = $1`, [C.id])).length, 0, '停用後讀到 ' + t);
  const calls = [['join_club', [C.slug, 'x', null, null]], ['apply_staff', [C.id, ['cs'], '']], ['create_order', [C.id, input(C, { date: await freshDay() })]], ['quote_order', [C.id, input(C, {})]],
    ['cancel_order', [own.id]], ['report_payment', [own.id, '1', []]], ['assign_slot', [o.id, 0, C.p1]], ['post_to_hall', [o.id, 0, '', false]], ['claim_slot', [o.id]],
    ['withdraw_slot', [worked.id]], ['update_my_profile', [C.id, 'x', null, null, null]], ['mark_notifications_read', [C.id, null]], ['confirm_done', [own.id]]];
  for (const [fn, args] of calls) await rejects(rpc(u, fn, ...args), DENIED, '停用 ' + fn);
  for (const [sql, args] of [['select * from hall_list($1)', [C.id]], ['select * from payroll($1,$2)', [C.id, m]], ['select * from payroll_detail($1,$2,$3)', [C.id, m, p]], ['select * from order_contact($1)', [worked.id]]])
    await rejects(as(u, sql, args), DENIED, '停用 ' + sql);
  assert.equal((await one('select active from players where id = $1', [p])).active, false);
  assert.equal((await as(C.acct, 'select * from ledger($1, current_date - 40, current_date + 40)', [C.id])).length, before.length + 0, '舊帳要在');
  assert.equal((await as(C.acct, 'select * from payroll($1,$2)', [C.id, m])).find(r => r.player_id === p).total, payBefore);
  await rpc(C.owner, 'set_member_active', C.id, u, true);
  assert.ok((await as(u, 'select * from orders where club_id = $1', [C.id])).length);
  /* 客服只能停用純顧客 */
  await rpc(C.cs, 'set_member_active', C.id, u2, false);
  await rpc(C.cs, 'set_member_active', C.id, u2, true);
  for (const target of [C.acct, C.p1u, C.owner]) await rejects(rpc(C.cs, 'set_member_active', C.id, target, false), DENIED);
});

test('7c 薪資設定：客服讀不到別人的；員工只讀自己的；老闆會計讀全部且薪資表含固定薪資', async () => {
  const C = await newClub('salary'), m = await month();
  const set = (uid, user, type, amount) => as(uid, 'insert into member_pay (club_id, user_id, pay_type, amount) values ($1,$2,$3,$4)', [C.id, user, type, amount]);
  await set(C.owner, C.cs, 'monthly', 30000);
  await set(C.owner, C.acct, 'hourly', 200);
  await set(C.owner, C.p1u, 'per_order', 50);
  await set(C.owner, C.p9u, 'monthly', null);   // 金額空白
  await as(C.owner, 'insert into pay_entries (club_id, user_id, month, units) values ($1,$2,$3,7.5)', [C.id, C.acct, m]);
  await as(C.owner, 'insert into pay_entries (club_id, user_id, month, units) values ($1,$2,$3,3)', [C.id, C.p1u, m]);
  const o = await order(C, { players: ['p1'] });
  await toReported(C, o.id, 'p1');
  await rpc(C.c1, 'confirm_done', o.id);
  for (const uid of [C.owner, C.acct]) {
    assert.equal((await as(uid, 'select * from member_pay where club_id = $1', [C.id])).length, 4);
    const rows = await as(uid, 'select * from payroll($1,$2)', [C.id, m]);
    const by = u => rows.find(r => r.user_id === u);
    assert.deepEqual([by(C.cs).share, by(C.cs).fixed_pay, by(C.cs).total], [0, 30000, 30000]);
    assert.deepEqual([by(C.acct).fixed_pay, by(C.acct).total], [1500, 1500]);
    const share = 750 - Math.round(750 * 0.18);
    assert.deepEqual([by(C.p1u).share, by(C.p1u).fixed_pay, by(C.p1u).total, by(C.p1u).order_count], [share, 150, share + 150, 1]);
    assert.deepEqual([by(C.p9u).unit_amount, by(C.p9u).fixed_pay], [null, 0]);
  }
  for (const [uid, n] of [[C.cs, 1], [C.p1u, 1], [C.p9u, 1], [C.c1, 0]]) {
    const pay = await as(uid, 'select * from member_pay');
    assert.equal(pay.length, n);
    assert.ok(pay.every(r => r.user_id === uid));
    assert.ok((await as(uid, 'select * from pay_entries')).every(r => r.user_id === uid));
    if (uid !== C.c1) assert.deepEqual((await as(uid, 'select * from payroll($1,$2)', [C.id, m])).map(r => r.user_id), [uid]);
  }
  for (const uid of [C.cs, C.p1u, C.c1]) {
    await rejects(set(uid, C.c1, 'monthly', 1), /row-level security/, '非會計新增薪資');
    await as(uid, 'update member_pay set amount = 999999');
    await as(uid, 'delete from member_pay');
    await rejects(rpc(uid, 'mark_paid', C.id, m, null, C.cs), DENIED);
  }
  assert.equal((await one('select sum(amount)::int s from member_pay where club_id = $1', [C.id])).s, 30250);
  await assert.rejects(set(C.owner, await user(), 'monthly', 1), /foreign key/);
  assert.equal(await rpc(C.acct, 'mark_paid', C.id, m, null, C.cs), 30000);
  assert.deepEqual((await as(C.cs, 'select paid, remain from payroll($1,$2)', [C.id, m]))[0], { paid: 30000, remain: 0 });
  assert.equal((await as(C.cs, 'select * from payouts')).length, 1);
  const rev = await rpc(C.acct, 'revenue_summary', C.id, m);
  assert.equal(rev.fixed_pay, 31650);
  assert.equal(rev.net_after_pay, rev.net - 31650);
});

test('7d 首單體驗第二次被拒；每月限一單的兩個方案同月第二次被拒', async () => {
  const C = await newClub('limits');
  C.first = await newSub(C, '首單', { limit_kind: 'once_per_customer' });
  C.m1 = await newSub(C, '700W', { limit_kind: 'monthly_group', limit_group: 'trial' });
  C.m2 = await newSub(C, '2000W', { limit_kind: 'monthly_group', limit_group: 'trial' });
  const buy = (sub, uid = C.c1) => rawOrder(C, uid, { sub_plan_id: sub });
  const quote = async (sub, uid = C.c1) => (await rpc(uid, 'quote_order', C.id, { plan_id: C.planB, sub_plan_id: sub })).limit;
  assert.equal((await quote(C.first)).available, true);
  const a = await buy(C.first);
  assert.deepEqual([(await quote(C.first)).available, (await quote(C.first)).reason], [false, '每個帳號限購 1 次，你已經買過了']);
  await rejects(buy(C.first), /每個帳號限購 1 次/);
  /* 上個月下的首單，這個月仍不能再下 */
  await su("update orders set created_at = now() - interval '70 days' where id = $1", [a.id]);
  await rejects(buy(C.first), /每個帳號限購 1 次/);
  await rpc(C.c1, 'cancel_order', a.id);
  const a2 = await buy(C.first);                       // 取消的不算
  await rpc(C.cs, 'cancel_order', a2.id);
  const b = await buy(C.m1);
  await rejects(buy(C.m1), /每月限購 1 次/);
  await rejects(buy(C.m2), /每月限購 1 次/, '同組');
  await rejects(rpc(C.cs, 'create_order', C.id, { ...input(C, { date: await freshDay(), extra: { sub_plan_id: C.m2 } }), customer_id: (await one('select customer_id c from orders where id = $1', [b.id])).c }), /每月限購 1 次/, '代客下單也算');
  const c2 = await member(C, 'customer', '顧客乙');
  await buy(C.m2, c2);                                  // 別人不受影響
  /* 台北時間的月份：上個月最後一刻下的不算這個月 */
  await su("update orders set created_at = (date_trunc('month', now() at time zone 'Asia/Taipei') - interval '1 minute') at time zone 'Asia/Taipei' where id = $1", [b.id]);
  const b2 = await buy(C.m2);
  await su("update orders set created_at = date_trunc('month', now() at time zone 'Asia/Taipei') at time zone 'Asia/Taipei' where id = $1", [b2.id]);
  await rejects(buy(C.m1), /每月限購 1 次/);
  /* 同時送兩張 */
  const c3 = await member(C, 'customer', '顧客丙');
  const inp = async () => JSON.stringify(input(C, { date: await freshDay(), extra: { sub_plan_id: C.first } }));
  const err = await race(c3, 'select create_order($1,$2)', [C.id, await inp()], c3, 'select create_order($1,$2)', [C.id, await inp()]);
  assert.match(err && err.message, /每個帳號限購 1 次/);
});

test('7e 客服可重設顧客密碼、不能重設員工；老闆兩者都可以；雜湊可驗證、有紀錄', async () => {
  const C = await newClub('pwreset');
  const verify = async (uid, pw) => (await one('select extensions.crypt($2, encrypted_password) = encrypted_password ok from auth.users where id = $1', [uid, pw])).ok;
  await rpc(C.cs, 'reset_password', C.id, C.c1, 'newpass-cs1');
  assert.equal(await verify(C.c1, 'newpass-cs1'), true);
  assert.equal(await verify(C.c1, 'wrong-pass'), false);
  for (const target of [C.p1u, C.acct, C.owner, C.cs]) await rejects(rpc(C.cs, 'reset_password', C.id, target, 'password123'), DENIED, '客服重設員工');
  for (const target of [C.c1, C.p1u, C.acct, C.cs]) {
    await rpc(C.owner, 'reset_password', C.id, target, 'owner-set-99');
    assert.equal(await verify(target, 'owner-set-99'), true);
  }
  for (const uid of [C.c1, C.p1u, C.acct]) await rejects(rpc(uid, 'reset_password', C.id, C.c1, 'password123'), DENIED);
  await rejects(rpc(C.owner, 'reset_password', C.id, C.c1, 'short'), /至少 8/);
  /* 在別家是員工的顧客：這家客服不能動；別家老闆身分也保護 */
  await rpc(F.B.p2u, 'join_club', C.slug, '別家打手', null, null);
  await rejects(rpc(C.cs, 'reset_password', C.id, F.B.p2u, 'password123'), DENIED);
  await rejects(rpc(C.owner, 'reset_password', C.id, F.B.p2u, 'password123'), DENIED, '別家員工');
  /* 待審的應徵者也不給客服重設 */
  const u = await member(C, 'customer', '應徵');
  await rpc(u, 'apply_staff', C.id, ['cs'], '');
  await rejects(rpc(C.cs, 'reset_password', C.id, u, 'password123'), DENIED);
  const rows = await as(C.owner, "select actor_id, target_id from account_audit where club_id = $1 and action = 'reset_password' order by id", [C.id]);
  assert.equal(rows.length, 5);
  assert.deepEqual([rows[0].actor_id, rows[0].target_id], [C.cs, C.c1]);
  assert.equal((await as(C.cs, 'select * from account_audit')).length, 0);
});

test('2+ 帳號自己的電話由伺服器決定，前端改不了', async () => {
  const C = await newClub('phones');
  const u = await user('0987654321');
  await rpc(u, 'join_club', C.slug, '0900-111-111', null, null);
  assert.equal((await one('select phone from customers where user_id = $1 and club_id = $2', [u, C.id])).phone, '0987654321');
  await rejects(as(u, "update customers set phone = '0911' where user_id = $1", [u]), DENIED);
  const u2 = (await one("insert into auth.users (phone) values ('886955000111') returning id")).id;
  await rpc(u2, 'join_club', C.slug, 'x', null, null);
  assert.equal((await one('select phone from customers where user_id = $1', [u2])).phone, '0955000111');
});

test('6a 免費指定、完成條件、回報的結構化成果', async () => {
  const C = await newClub('rules');
  C.free = await newSub(C, '免費指定', { free_designate: true, rules: '保底 700W', price: 400 });
  const o = await order(C, { players: ['p1'], extra: { sub_plan_id: C.free, rules: '亂改' } });
  assert.equal(o.due, 400);
  assert.equal((await slots(o.id))[0].designate_fee, 0);
  assert.equal((await O(o.id)).rules, '保底 700W');
  await rpc(C.acct, 'confirm_payment', o.id);
  await rpc(C.p1u, 'start_order', o.id);
  await rejects(rpc(C.p1u, 'report_done', o.id, '1', '', [shot(C, o.id)], '[1]'), /格式不正確/);
  await rpc(C.p1u, 'report_done', o.id, '1', '', [shot(C, o.id)], { actual_value: '750W', big_red: 1 });
  assert.deepEqual((await as(C.c1, 'select report_result from orders where id = $1', [o.id]))[0].report_result, { actual_value: '750W', big_red: 1 });
});

test('7+ 抽成預設 18', async () => {
  const id = (await one("insert into clubs (slug, name) values ('fresh', 'x') returning id")).id;
  assert.equal((await one('select commission_pct::float p from club_private where club_id = $1', [id])).p, 18);
});

test('8 未付款上限 3 筆（客服代建不受限；付款確認、取消、結單後釋出）', async () => {
  const C = await newClub('spam');
  const three = [];
  for (let i = 0; i < 3; i++) three.push(await rawOrder(C, C.c1));
  await rejects(rawOrder(C, C.c1), /3 筆尚未完成付款/);
  await rpc(C.c1, 'report_payment', three[0].id, '亂填', []);
  await rejects(rawOrder(C, C.c1), /3 筆/, '只回報、會計還沒確認，仍算未付款');
  const cid = (await one('select customer_id c from orders where id = $1', [three[0].id])).c;
  await rpc(C.cs, 'create_order', C.id, { ...input(C, { date: await freshDay() }), customer_id: cid });
  await rpc(C.acct, 'confirm_payment', three[0].id);
  await rawOrder(C, C.c1);
  await rejects(rawOrder(C, C.c1), /3 筆/);
  await rpc(C.c1, 'cancel_order', three[1].id);
  await rawOrder(C, C.c1);
  await rpc(C.owner, 'assign_slot', three[2].id, 0, C.p1);
  await rpc(C.owner, 'set_order_status', three[2].id, '已結單');
  await rawOrder(C, C.c1);
});

test('9 種子菜單：兩家各 20 個子方案、價目完全相同、可重複執行', async () => {
  const list = async slug => su(`select p.name plan, s.name, s.price, s.price_duo, s.allow_duo, s.limit_count, s.limit_period, s.new_only, s.limit_group, s.free_designate, s.rules, s.description
    from clubs c join plans p on p.club_id = c.id join sub_plans s on s.plan_id = p.id where c.slug = $1 order by p.sort, s.sort`, [slug]);
  const lc = await list('lc'), mami = await list('mami');
  assert.equal(lc.length, 20);
  assert.deepEqual(mami, lc);
  assert.deepEqual(lc.map(x => x.price), [800, 300, 900, 400, 600, 800, 2000, 3800, 1000, 2500, 8000, 1300, 3200, 10000, 1600, 1000, 1788, 1888, 500, 1788]);
  assert.deepEqual(lc.map((x, i) => (x.free_designate ? i + 1 : 0)).filter(Boolean), [4, 5]);
  assert.deepEqual(lc.slice(0, 3).map(x => [x.limit_count, x.limit_period, x.new_only, x.limit_group]), [[1, 'forever', false, ''], [1, 'month', false, 'trial'], [1, 'month', false, 'trial']]);
  assert.ok(lc.every(x => x.price_duo === x.price && x.allow_duo), '每一項都能雙人，總價同單人（兩位平分）');
  const hrs = await su(`select s.hours::float h, s.hours_is_minimum m from sub_plans s join plans p on p.id = s.plan_id join clubs c on c.id = s.club_id where c.slug = 'lc' order by p.sort, s.sort`);
  assert.deepEqual(hrs.map(x => x.h), [1, 0.5, 1.5, 0.5, 1, 1.5, 3, 6.5, 2, 4.5, 14.5, 1.5, 2.5, 8, 2, 1, 2, 1.5, 1, 3]);
  assert.deepEqual(hrs.map((x, i) => (x.m ? i + 1 : 0)).filter(Boolean), [12, 13, 14]);
  assert.doesNotMatch(JSON.stringify(lc), /LC/i);
  assert.deepEqual((await su("select name from clubs where slug in ('lc','mami') order by slug")).map(x => x.name), ['LC工作室', '媽咪純女電競']);
  await su("update sub_plans set price = 850 where id = md5('lc:item:01')::uuid");
  await db.query(fs.readFileSync(path.join(__dirname, '..', 'seeds', 'clubs.sql'), 'utf8'));
  assert.equal((await list('lc')).length, 20);
  assert.equal((await list('lc'))[0].price, 850, '重跑不可蓋掉老闆改過的價格');
  assert.equal((await one("select count(*)::int n from plans p join clubs c on c.id = p.club_id where c.slug in ('lc','mami')")).n, 10);
});

test('12 前端用：版本號隨資料變動、帳號清單依身分裁切', async () => {
  const C = {};
  await setupClub(C, 'ver', '版本測試');
  const mk = async (roles, nick) => {
    const id = await user();
    await rpc(id, 'join_club', 'ver', nick, null, null);
    if (roles) await rpc(C.owner, 'set_member_roles', C.id, id, roles);
    return id;
  };
  const cust = await mk(null, '純顧客'), cs = await mk(['cs'], '客服'), acc = await mk(['accountant'], '會計');
  const outsider = await user();
  const ver = async uid => Number(await rpc(uid, 'club_version', C.id));
  assert.equal(await ver(outsider), -1);
  await rejects(as(null, 'select public.club_version($1)', [C.id]), DENIED, 'anon 不可呼叫 club_version');
  await rejects(as(C.owner, 'select * from club_versions'), DENIED, '版本表不可直接讀');
  const v1 = await ver(cust);
  await as(C.owner, "update club_settings set tagline = '改了' where club_id = $1", [C.id]);
  assert.ok(await ver(cust) > v1, '改設定後版本要變');
  const list = async uid => as(uid, 'select * from public.account_list($1)', [C.id]);
  assert.equal((await list(C.owner)).length, 4);
  assert.deepEqual((await list(cs)).map(x => x.user_id), [cust]);
  const staff = await list(acc);
  assert.deepEqual(staff.map(x => x.user_id).sort(), [C.owner, cs, acc].sort());
  assert.ok(staff.every(x => x.phone === null), '會計拿不到電話');
  await rejects(list(cust), DENIED, '顧客不可列帳號');
  await rejects(list(outsider), DENIED, '外人不可列帳號');
});

test('13 陪陪評分表：驗證、每單每人一份、誰看得到什麼、跨店隔離、平均正確', async () => {
  const C = {};
  await setupClub(C, 'rate', '評分測試');
  await player(C, 'p1', '紅狼', 450, 150, 15);
  await player(C, 'p9', '深藍', 480, 180, 20);
  C.cs = await member(C, 'cs', '客服');
  C.acct = await member(C, 'accountant', '會計');
  C.c1 = await member(C, 'customer', '顧客甲');
  C.c2 = await member(C, 'customer', '顧客乙');
  const finish = async (o, by) => { await toReported(C, o.id, by); await rpc(C.c1, 'confirm_done', o.id); };
  const duo = await order(C, { team: 2, players: ['p1', 'p9'] });
  const score = (k, a, b, c, d, comment) => ({ player_id: C[k], skill: a, voice: b, emotion: c, overall: d, ...(comment === undefined ? {} : { comment }) });
  const send = (uid, id, list) => rpc(uid, 'add_ratings', id, JSON.stringify(list));

  await rejects(send(C.c1, duo.id, [score('p1', 5, 5, 5, 5)]), /訂單完成後/, '未完成不能評');
  await finish(duo, 'p1');
  for (const bad of [0, 6, 2.5, '5', null, undefined]) await rejects(send(C.c1, duo.id, [score('p1', bad, 5, 5, 5)]), /1 到 5/, `分數 ${bad}`);
  await rejects(send(C.c1, duo.id, []), /請填寫評分/);
  await rejects(send(C.c1, duo.id, [{ ...score('p1', 5, 5, 5, 5), player_id: F.A.p1 }]), /不在這張單/);
  await rejects(send(C.c1, duo.id, [{ ...score('p1', 5, 5, 5, 5), player_id: null }]), /不在這張單/);
  await rejects(send(C.c1, duo.id, [score('p1', 5, 5, 5, 5), score('p1', 1, 1, 1, 1)]), /已經評過/, '同一次送兩份');
  assert.equal((await one('select count(*)::int n from reviews where order_id = $1', [duo.id])).n, 0, '失敗時整批不寫入');
  for (const [who, uid] of [['別的顧客', C.c2], ['客服', C.cs], ['老闆', C.owner], ['打手', C.p1u]]) await rejects(send(uid, duo.id, [score('p1', 5, 5, 5, 5)]), DENIED, who + '不能代填');
  await rejects(as(null, 'select public.add_ratings($1, $2)', [duo.id, '[]']), DENIED);
  await rejects(as(C.c1, 'insert into reviews (club_id, order_id, nickname, player_id, skill, voice, emotion, overall) values ($1,$2,$3,$4,5,5,5,5)', [C.id, duo.id, 'x', C.p1]), DENIED, '直接寫表');

  /* 只評一位，另一位之後才補 */
  await send(C.c1, duo.id, [score('p1', 5, 4, 3, 2, '私密意見甲')]);
  await rejects(send(C.c1, duo.id, [score('p1', 5, 5, 5, 5)]), /已經評過/);
  await send(C.c1, duo.id, [score('p9', 1, 2, 3, 4)]);
  const second = await order(C, { players: ['p1'] });
  await finish(second, 'p1');
  await send(C.c1, second.id, [score('p1', 4, 4, 4, 5)]);

  const rows = uid => as(uid, 'select * from reviews where club_id = $1', [C.id]);
  await rejects(rows(null), DENIED, '未登入');
  for (const [who, uid, n] of [['填寫的顧客', C.c1, 3], ['客服', C.cs, 3], ['老闆', C.owner, 3], ['別的顧客', C.c2, 0], ['打手', C.p1u, 0], ['另一位打手', C.p9u, 0], ['會計', C.acct, 0], ['別店老闆', F.A.owner, 0], ['別店客服', F.A.cs, 0]]) {
    assert.equal((await rows(uid)).length, n, `${who}應讀到 ${n} 筆`);
  }
  for (const uid of [null, C.c2, C.p1u, C.acct]) {
    const sum = await as(uid, 'select * from rating_summary($1)', [C.id]);
    assert.ok(!JSON.stringify(sum).includes('私密意見'), '平均不可帶意見');
    const p1 = sum.find(x => x.player_id === C.p1);
    assert.deepEqual([p1.rating_count, +p1.skill, +p1.voice, +p1.emotion, +p1.overall, +p1.average], [2, 4.5, 4, 3.5, 3.5, 3.88]);
    const p9 = sum.find(x => x.player_id === C.p9);
    assert.deepEqual([p9.rating_count, +p9.skill, +p9.voice, +p9.emotion, +p9.overall, +p9.average], [1, 1, 2, 3, 4, 2.5]);
    assert.equal(sum.length, 2);
  }
  assert.ok(!(await as(null, 'select * from rating_summary($1)', [F.A.id])).some(x => [C.p1, C.p9].includes(x.player_id)), '別店的平均不混入');
  /* 客服不能藏或刪 */
  await rejects(as(C.cs, 'delete from reviews returning id').then(r => { if (!r.length) throw new Error('0 列'); }), /0 列/);
  await as(C.owner, 'update players set active = false where id = $1', [C.p9]);
  assert.equal((await as(null, 'select * from rating_summary($1)', [C.id])).length, 1, '下架打手不公開');
});

/* ================= 儲值與顧客頁 ================= */
const wallet = async (C, uid) => one(`select w.principal, w.bonus from customers c left join wallets w on w.customer_id = c.id and w.club_id = c.club_id where c.club_id = $1 and c.user_id = $2`, [C.id, uid]);
const cid = async (C, uid) => (await one('select id from customers where club_id = $1 and user_id = $2', [C.id, uid])).id;
const walletPlan = async (C, pay, bonus, name = '儲值 ' + pay) => (await as(C.owner, 'insert into wallet_plans (club_id, name, pay_amount, bonus_amount) values ($1,$2,$3,$4) returning id', [C.id, name, pay, bonus]))[0].id;
async function topup(C, uid, pay, bonus) {
  const plan = await walletPlan(C, pay, bonus);
  const id = await rpc(uid, 'request_topup', C.id, plan, C.method, '末五碼 12345', []);
  await rpc(C.acct || C.owner, 'confirm_topup', id);
  return id;
}
const walletOrder = async (C, o = {}) => rpc(o.by || C.c1, 'create_order', C.id, input(C, { ...o, date: o.date || await freshDay(), extra: { pay_with_wallet: true, pay_method_id: null, ...(o.extra || {}) } }));
/* 兩條連線同時做：第一個交易先不 commit，第二個一定撞上鎖 */
async function overlap(first, second) {
  const c1 = await conn(), c2 = await conn();
  try {
    await begin(c1, first[0]); await begin(c2, second[0]);
    await c1.query(first[1], first[2]);
    const later = c2.query(second[1], second[2]).then(() => c2.query('commit').then(() => null), e => c2.query('rollback').then(() => e));
    await new Promise(r => setTimeout(r, 300));
    await c1.query('commit');
    return await later;
  } finally { await c1.end(); await c2.end(); }
}
/* 流水帳加總 = 餘額，且每一列的結餘接得起來 */
async function ledgerConsistent() {
  assert.deepEqual(await su(`select w.customer_id from wallets w left join (select customer_id, club_id, sum(principal_delta) p, sum(bonus_delta) b from wallet_txns group by 1, 2) t using (customer_id, club_id)
    where w.principal <> coalesce(t.p,0) or w.bonus <> coalesce(t.b,0)`), [], '餘額與流水帳不一致');
  assert.deepEqual(await su('select id from wallet_txns where principal_after < 0 or bonus_after < 0'), []);
}

test('14a 儲值申請與確認：只入帳一次；退回要寫原因；顧客、客服、打手不能加值', async () => {
  const A = F.A, u = await member(A, 'customer', '儲值一'), c = await cid(A, u);
  const plan = await walletPlan(A, 1000, 100);
  await rejects(as(u, "insert into wallet_plans (club_id, name, pay_amount) values ($1,'x',1)", [A.id]), DENIED, '顧客建方案');
  await rejects(as(A.acct, "insert into wallet_plans (club_id, name, pay_amount) values ($1,'x',1)", [A.id]), DENIED, '會計建方案');
  const id = await rpc(u, 'request_topup', A.id, plan, A.method, '末五碼', []);
  await rejects(rpc(u, 'request_topup', A.id, plan, A.method, '  ', []), /末五碼/);
  await rejects(rpc(u, 'request_topup', A.id, plan, A.method, 'x', [`${A.id}/topups/${await cid(A, A.c2)}/a.jpg`]), /路徑/, '不能用別人的資料夾');
  assert.equal((await as(A.acct, "select * from wallet_topups where id = $1 and status = '已回報'", [id])).length, 1);
  for (const uid of [u, A.cs, A.p9u]) {
    await rejects(rpc(uid, 'confirm_topup', id), DENIED, 'confirm_topup');
    await rejects(rpc(uid, 'reject_topup', id, 'x'), DENIED, 'reject_topup');
    await rejects(rpc(uid, 'staff_topup', A.id, c, plan), DENIED, 'staff_topup');
    await rejects(rpc(uid, 'wallet_adjust', A.id, c, 100, 0, 'x'), DENIED, 'wallet_adjust');
    await rejects(rpc(uid, 'wallet_cash_refund', A.id, c, 1), DENIED, 'wallet_cash_refund');
  }
  for (const uid of [u, A.cs, A.acct, A.owner]) {
    await rejects(as(uid, 'insert into wallets (club_id, customer_id, principal) values ($1,$2,999)', [A.id, c]), DENIED, '直接寫錢包');
    await rejects(as(uid, 'update wallet_topups set status = $1', ['已入帳']), DENIED, '直接改申請');
    await rejects(as(uid, 'delete from wallet_txns'), DENIED, '刪流水帳');
  }
  const err = await overlap([A.acct, 'select confirm_topup($1)', [id]], [A.owner, 'select confirm_topup($1)', [id]]);
  assert.match(err.message, /已經處理過了/);
  await rejects(rpc(A.acct, 'confirm_topup', id), /已經處理過了/);
  assert.deepEqual(await wallet(A, u), { principal: 1000, bonus: 100 });
  assert.equal((await su('select * from wallet_txns where topup_id = $1', [id])).length, 2);
  const no = await rpc(u, 'request_topup', A.id, plan, A.method, 'y', []);
  await rejects(rpc(A.acct, 'reject_topup', no, ''), /原因/);
  await rpc(A.acct, 'reject_topup', no, '查無款項');
  await rejects(rpc(A.acct, 'confirm_topup', no), /已經處理過了/);
  assert.deepEqual(await wallet(A, u), { principal: 1000, bonus: 100 });
  assert.equal((await as(u, "select * from notifications where text like '%查無款項%'")).length, 1);
  await as(A.owner, 'update wallet_plans set active = false where id = $1', [plan]);
  await rejects(rpc(u, 'request_topup', A.id, plan, A.method, 'z', []), /找不到/);
});

test('14b 讀取權限：本人與客服／會計／老闆看得到，別的顧客、打手、別家看不到', async () => {
  const A = F.A, B = F.B, u = await member(A, 'customer', '儲值二'), c = await cid(A, u);
  await topup(A, u, 500, 50);
  for (const t of ['wallets', 'wallet_txns', 'wallet_topups']) {
    for (const uid of [u, A.cs, A.acct, A.owner]) assert.ok((await as(uid, `select * from ${t} where customer_id = $1`, [c])).length, t);
    for (const uid of [A.c2, A.p9u, B.owner, B.cs, B.c1]) assert.equal((await as(uid, `select * from ${t} where customer_id = $1`, [c])).length, 0, t);
    await rejects(as(null, `select * from ${t}`), DENIED, '未登入 ' + t);
  }
  await rejects(rpc(B.owner, 'staff_topup', B.id, c, null, 100), /找不到顧客/, '不能把 A 的顧客儲到 B');
  await rejects(rpc(B.owner, 'staff_topup', A.id, c, null, 100), DENIED);
  await rejects(as(u, 'select app.wallet_apply($1,$2,\'adjust\',1,0,null,null,\'\',\'x\')', [A.id, c]), DENIED, '內部函式');
  /* 同一支電話在兩家：餘額各算各的 */
  await rpc(u, 'join_club', B.slug, '儲值二', null, null);
  await rejects(walletOrder(B, { by: u }), /儲值餘額不足/);
});

test('14c 用儲值付款：先扣本金、直接確認收款；不足整筆不成立；不占未付款上限', async () => {
  const A = F.A, u = await member(A, 'customer', '儲值三');
  await topup(A, u, 700, 600);
  await relaxQuota();
  for (let i = 0; i < 3; i++) await rpc(u, 'create_order', A.id, input(A, { date: await freshDay() }));
  await rejects(rpc(u, 'create_order', A.id, input(A, { date: await freshDay() })), /尚未完成付款/);
  const o = await walletOrder(A, { by: u, players: ['p9'], extra: { due: 1, amount: 1 } });
  const row = await one('select * from order_bills where order_id = $1', [o.id]);
  assert.deepEqual([row.due, row.wallet, row.wallet_principal, row.wallet_bonus, row.pay_status, row.pay_method_id], [780, true, 700, 80, '已收款', null]);
  const full = await O(o.id);
  assert.equal(full.received, 780); assert.equal(full.status, '已排定');
  assert.deepEqual(await wallet(A, u), { principal: 0, bonus: 520 });
  const before = (await one('select count(*)::int n from orders')).n;
  await rejects(walletOrder(A, { by: u, qty: 2 }), /儲值餘額不足/);
  assert.equal((await one('select count(*)::int n from orders')).n, before);
  assert.deepEqual(await wallet(A, u), { principal: 0, bonus: 520 });
  await rejects(rpc(u, 'report_payment', o.id, 'x', []), /./);
  await rejects(rpc(A.acct, 'confirm_payment', o.id), /./);
  await rejects(rpc(A.cs, 'create_order', A.id, input(A, { date: await freshDay(), extra: { customer_id: await cid(A, u), pay_with_wallet: true } })), /代客下單/);
  /* 打手抽成與現金單相同 */
  const cash = await order(A, { by: A.c2, players: ['p9'] });
  await rpc(A.acct, 'confirm_payment', cash.id);
  const pick = async id => (await slots(id)).map(s => [s.got, s.club_cut, s.player_share]);
  assert.deepEqual(await pick(o.id), await pick(cash.id));
  await ledgerConsistent();
});

test('14d 併發：兩張合計超過餘額的單只成立一張；下單與現金退款不會重複花', async () => {
  const A = F.A, u = await member(A, 'customer', '儲值四'), c = await cid(A, u);
  await topup(A, u, 1000, 0);
  const sql = 'select public.create_order($1,$2)';
  const two = async () => JSON.stringify(input(A, { date: await freshDay(), extra: { pay_with_wallet: true } }));
  const err = await overlap([u, sql, [A.id, await two()]], [u, sql, [A.id, await two()]]);
  assert.match(err.message, /儲值餘額不足/);
  assert.deepEqual(await wallet(A, u), { principal: 400, bonus: 0 });
  await rpc(A.acct, 'wallet_adjust', A.id, c, 600, 0, '測試');
  const err2 = await overlap([A.acct, 'select wallet_cash_refund($1,$2,1000)', [A.id, c]], [u, sql, [A.id, await two()]]);
  assert.match(err2.message, /儲值餘額不足/);
  assert.deepEqual(await wallet(A, u), { principal: 0, bonus: 0 });
  await ledgerConsistent();
});

test('14e 取消與退款：原拆分退回，任何路徑都只退一次；退過的單不能復活', async () => {
  const A = F.A, u = await member(A, 'customer', '儲值五');
  await topup(A, u, 500, 500);
  const refunds = async id => (await su("select principal_delta p, bonus_delta b from wallet_txns where order_id = $1 and type = 'refund_to_wallet'", [id]));
  /* 取消：儲值付款的單顧客不能自己取消，由客服取消 */
  let o = await walletOrder(A, { by: u });
  assert.deepEqual(await wallet(A, u), { principal: 0, bonus: 400 });
  await rejects(rpc(u, 'cancel_order', o.id), /已付款的訂單不能自行取消/);
  await rpc(A.cs, 'cancel_order', o.id);
  assert.deepEqual(await wallet(A, u), { principal: 500, bonus: 500 });
  assert.deepEqual(await refunds(o.id), [{ p: 500, b: 100 }]);
  await rejects(rpc(A.cs, 'cancel_order', o.id), /已經取消/);
  await rejects(rpc(A.cs, 'set_order_status', o.id, '待確認'), /不能恢復/);
  await rpc(A.acct, 'update_order_finance', o.id, JSON.stringify({ note: '備註可以改' }));
  assert.equal((await refunds(o.id)).length, 1);
  assert.equal((await O(o.id)).received, 0);
  /* 兩個人同時取消 */
  o = await walletOrder(A, { by: u });
  const err = await overlap([A.cs, 'select cancel_order($1)', [o.id]], [A.owner, 'select cancel_order($1)', [o.id]]);
  assert.match(err.message, /已經取消/);
  assert.deepEqual(await wallet(A, u), { principal: 500, bonus: 500 });
  /* set_order_status 取消 */
  o = await walletOrder(A, { by: u });
  await rpc(A.owner, 'set_order_status', o.id, '已取消');
  assert.deepEqual(await wallet(A, u), { principal: 500, bonus: 500 });
  /* 爭議裁定 */
  o = await walletOrder(A, { by: u, players: ['p9'] });
  await rpc(A.p9u, 'start_order', o.id);
  await rpc(A.p9u, 'report_done', o.id, '1 單', '', [shot(A, o.id)]);
  await rpc(u, 'raise_dispute', o.id, '沒打完');
  await rpc(A.cs, 'resolve_dispute', o.id, '取消／退款', '退');
  assert.deepEqual(await wallet(A, u), { principal: 500, bonus: 500 });
  assert.equal((await refunds(o.id)).length, 1);
  /* 會計標記已退款，之後再取消也不會退第二次 */
  o = await walletOrder(A, { by: u });
  await rpc(A.acct, 'update_order_finance', o.id, JSON.stringify({ pay_status: '已退款' }));
  assert.deepEqual(await wallet(A, u), { principal: 500, bonus: 500 });
  await rpc(A.cs, 'cancel_order', o.id);
  assert.equal((await refunds(o.id)).length, 1);
  assert.deepEqual(await wallet(A, u), { principal: 500, bonus: 500 });
  await ledgerConsistent();
});

test('14f 儲值單不能手改金額與付款狀態；指定費取消時差額自動退回餘額', async () => {
  const A = F.A, u = await member(A, 'customer', '儲值六');
  await topup(A, u, 700, 600);
  const o = await walletOrder(A, { by: u, players: ['p9'] });   // 600 + 指定費 180
  await rejects(rpc(A.acct, 'update_order_finance', o.id, JSON.stringify({ received: 100 })), /不能改實收金額/);
  await rejects(rpc(A.acct, 'update_order_finance', o.id, JSON.stringify({ pay_status: '未付款' })), /儲值付款的訂單/);
  await rejects(rpc(A.acct, 'update_order_finance', o.id, JSON.stringify({ pay_method_id: A.method })), /儲值付款的訂單/);
  await rpc(A.cs, 'assign_slot', o.id, 0, A.p4);
  const b = await one('select b.*, f.received from order_bills b join order_finance f using (order_id) where order_id = $1', [o.id]);
  assert.deepEqual([b.due, b.received, b.wallet_principal, b.wallet_bonus, b.note], [600, 600, 600, 0, '']);
  assert.deepEqual(await wallet(A, u), { principal: 100, bonus: 600 });   // 後扣的贈送金先退
  await rpc(A.cs, 'cancel_order', o.id);
  assert.deepEqual(await wallet(A, u), { principal: 700, bonus: 600 });
  await ledgerConsistent();
});

test('14g 現金退款只退本金；贈送金勾了才收回；調整要寫原因且不能變負數', async () => {
  const A = F.A, u = await member(A, 'customer', '儲值七'), c = await cid(A, u);
  await rpc(A.acct, 'staff_topup', A.id, c, null, 300, 30, A.method, '現場');
  await rejects(rpc(A.acct, 'wallet_cash_refund', A.id, c, 301), /本金/);
  await rejects(rpc(A.acct, 'wallet_cash_refund', A.id, c, 0), /本金/);
  await rpc(A.acct, 'wallet_cash_refund', A.id, c, 100);
  assert.deepEqual(await wallet(A, u), { principal: 200, bonus: 30 });
  await rpc(A.owner, 'wallet_cash_refund', A.id, c, 200, true, '退卡');
  assert.deepEqual(await wallet(A, u), { principal: 0, bonus: 0 });
  await rejects(rpc(A.owner, 'wallet_adjust', A.id, c, 10, 0, ' '), /原因/);
  await rejects(rpc(A.owner, 'wallet_adjust', A.id, c, -1, 0, 'x'), /餘額不足/);
  await rpc(A.owner, 'wallet_adjust', A.id, c, 0, 5, '補償');
  assert.deepEqual(await wallet(A, u), { principal: 0, bonus: 5 });
  await ledgerConsistent();
});

test('15 帳務兩種看法不重複計算；未使用餘額 = 各人餘額加總；顧客頁合計 = 訂單加總', async () => {
  const C = {};
  await setupClub(C, 'cat', '貓貓護航俱樂部');
  await player(C, 'p1', '貓打手', 300, 0, null);
  C.cs = await member(C, 'cs', '貓客服'); C.acct = await member(C, 'accountant', '貓會計');
  C.c1 = await member(C, 'customer', '貓顧客'); C.c2 = await member(C, 'customer', '貓顧客二');
  const c1 = await cid(C, C.c1), c2 = await cid(C, C.c2);
  const M = async () => rpc(C.acct, 'money_summary', C.id, await month());
  await topup(C, C.c1, 2000, 200);                                  // 現金 +2000
  const w1 = await walletOrder(C);                                  // 營業 600（全本金）
  await topup(C, C.c2, 100, 500);                                   // 現金 +100
  const w2 = await walletOrder(C, { by: C.c2 });                    // 營業 600，贈送金 500
  const cash = await order(C, { by: C.c1 });                        // 現金 600、營業 600
  await rpc(C.acct, 'confirm_payment', cash.id);
  await order(C, { by: C.c1 });                                     // 未付款：都不算
  const gone = await walletOrder(C); await rpc(C.cs, 'cancel_order', gone.id);   // 取消：都不算
  await rpc(C.acct, 'wallet_cash_refund', C.id, c1, 400);           // 現金 -400
  assert.deepEqual(await M(), { cash_orders: 600, cash_topups: 2100, cash_refunds: 400, cash_income: 2300,
    sales: 1800, sales_wallet: 1200, sales_bonus: 500, owed_principal: 1000, owed_bonus: 200, owed_expired: 0 });
  const owed = await one('select sum(principal)::int p, sum(bonus)::int b from wallets where club_id = $1', [C.id]);
  assert.deepEqual([owed.p, owed.b], [1000, 200]);
  const rows = await as(C.acct, 'select * from cash_rows($1,$2)', [C.id, await month()]);
  assert.equal(rows.reduce((s, r) => s + r.amount, 0), 2300);
  const led = await as(C.acct, "select * from ledger($1, current_date - 2, current_date + 2)", [C.id]);
  assert.equal(led.find(r => r.order_id === w2.id).pay_method, '儲值（本金 100／贈 500）');

  const list = await as(C.cs, 'select * from customer_list($1)', [C.id]);
  const mine = list.find(r => r.customer_id === c1);
  assert.deepEqual([mine.spent, mine.order_count, mine.principal, mine.bonus, mine.tips], [1200, 2, 1000, 200, 0]);
  const det = await as(C.cs, 'select * from customer_orders($1,$2)', [C.id, c1]);
  assert.equal(det.length, 4);
  for (const r of list) {
    const d = await as(C.acct, 'select * from customer_orders($1,$2)', [C.id, r.customer_id]);
    assert.equal(r.spent, d.reduce((s, x) => s + x.spent, 0));
    assert.equal(r.order_count, d.filter(x => x.status !== '已取消' && x.pay_status === '已收款').length);
  }
  assert.ok(det.find(x => x.order_id === w1.id).pay_method === '儲值');
  /* 小費另列，不進累計消費 */
  await rpc(C.owner, 'assign_slot', cash.id, 0, C.p1);
  await rpc(C.p1u, 'start_order', cash.id);
  await rpc(C.p1u, 'report_done', cash.id, '1 單', '', [shot(C, cash.id)]);
  await rpc(C.c1, 'confirm_done', cash.id);
  await rpc(C.c1, 'add_tip', cash.id, [50], C.method, 'x');
  await rpc(C.acct, 'confirm_tip', (await one('select id from tips where order_id = $1', [cash.id])).id);
  const after = (await as(C.owner, 'select * from customer_list($1)', [C.id])).find(r => r.customer_id === c1);
  assert.deepEqual([after.spent, after.tips], [1200, 50]);
  /* LINE 來客（沒有帳號）也在名單裡 */
  const walk = await rpc(C.cs, 'create_order', C.id, input(C, { date: await freshDay(), extra: { customer_nick: '來客阿強' } }));
  const w = (await as(C.cs, 'select * from customer_list($1)', [C.id])).find(r => r.nick === '來客阿強');
  assert.equal(w.user_id, null); assert.deepEqual([w.spent, w.order_count], [0, 0]);
  await rpc(C.acct, 'update_order_finance', walk.id, JSON.stringify({ pay_status: '已收款' }));
  const paid = (await as(C.cs, 'select * from customer_list($1)', [C.id])).find(r => r.nick === '來客阿強');
  assert.deepEqual([paid.spent, paid.order_count], [600, 1]);
  /* 合併來客時儲值一起併過去 */
  await rpc(C.acct, 'staff_topup', C.id, paid.customer_id, null, 300, 30);
  await rpc(C.cs, 'link_walkin', C.id, paid.customer_id, C.c1);
  assert.deepEqual(await wallet(C, C.c1), { principal: 1300, bonus: 230 });
  for (const uid of [C.p1u, C.c1]) {
    await rejects(rpc(uid, 'customer_list', C.id), DENIED, 'customer_list');
    await rejects(rpc(uid, 'customer_orders', C.id, c2), DENIED, 'customer_orders');
  }
  await rejects(rpc(F.A.owner, 'customer_list', C.id), DENIED, '別家老闆');
  for (const uid of [C.cs, C.p1u, C.c1]) {
    await rejects(rpc(uid, 'money_summary', C.id, await month()), DENIED, 'money_summary');
    await rejects(rpc(uid, 'cash_rows', C.id, await month()), DENIED, 'cash_rows');
  }
  await rpc(C.owner, 'set_member_active', C.id, C.cs, false);
  await rejects(rpc(C.cs, 'customer_list', C.id), DENIED, '停用員工');
  await ledgerConsistent();
});

test('16 雙人平分：兩位各一半、奇數的 1 元給位置 1、指定費歸被指定的位置；帳務與薪資加總一致', async () => {
  const C = { id: (await one("select id from clubs where slug = 'lc'")).id, slug: 'lc' };
  C.owner = await user();
  await su("insert into memberships (club_id, user_id, roles) values ($1, $2, '{customer,owner}')", [C.id, C.owner]);
  await rpc(C.owner, 'join_club', 'lc', 'LC老闆', null, null);
  await su('update club_settings set customer_confirm_required = true, default_duo = false where club_id = $1', [C.id]);
  C.method = (await as(C.owner, "insert into payment_methods (club_id, name, account) values ($1, '轉帳', 'x') returning id", [C.id]))[0].id;
  await player(C, 'p1', '阿一', 400, 150, 20);
  await player(C, 'p2', '阿二', 400, 100, 10);
  C.c1 = await member(C, 'customer', 'LC顧客');
  const seeded = (await one("select md5('lc:item:17')::uuid s, md5('lc:plan:fun')::uuid p"));
  C.planF = seeded.p; C.cup = seeded.s;
  C.planT = (await as(C.owner, "insert into plans (club_id, name, billing) values ($1,'奇數測試','flat') returning id", [C.id]))[0].id;
  C.odd = (await as(C.owner, "insert into sub_plans (club_id, plan_id, name, price, price_duo, allow_duo, hours) values ($1,$2,'奇數', 1001, 1001, true, 1) returning id", [C.id, C.planT]))[0].id;
  const a = await order(C, { plan: 'planF', sub: 'cup', team: 2, players: ['p1', 'p2'], extra: { designate: [true, false] } });
  const b = await order(C, { plan: 'planT', sub: 'odd', team: 2 });
  const amounts = async o => (await slots(o.id)).map(x => [x.amount, x.designate_fee]);
  assert.deepEqual(await amounts(a), [[894 + 150, 150], [894 + 100, 100]], '顧客自己選的兩位都算指定');
  assert.equal((await O(a.id)).due, 1788 + 250);
  assert.deepEqual(await amounts(b), [[501, 0], [500, 0]]);
  assert.equal((await O(b.id)).due, 1001);
  await rpc(C.owner, 'assign_slot', b.id, 0, C.p1);
  await rpc(C.owner, 'assign_slot', b.id, 1, C.p2);
  for (const o of [a, b]) {
    await toReported(C, o.id, 'p1');
    await rpc(C.c1, 'confirm_done', o.id);
    const row = await O(o.id), sl = await slots(o.id);
    assert.equal(sl.reduce((n, x) => n + x.got, 0), row.due);
    assert.equal(sl.reduce((n, x) => n + x.club_cut + x.player_share, 0), row.due);
    assert.equal(row.cut + row.share, row.due);
  }
  const led = await as(C.owner, 'select * from ledger($1, current_date - 2, current_date + 400)', [C.id]);
  const sum = k => led.reduce((n, r) => n + r[k], 0);
  const pay = (await as(C.owner, 'select * from payroll($1, $2)', [C.id, await month()])).filter(r => r.player_id);
  assert.equal(sum('received'), 1788 + 250 + 1001);
  assert.equal(pay.reduce((n, r) => n + r.received, 0), sum('received'));
  assert.equal(pay.reduce((n, r) => n + r.share, 0), sum('share'));
  assert.equal(pay.reduce((n, r) => n + r.cut, 0), sum('cut'));
  await su('update club_settings set customer_confirm_required = false where club_id = $1', [C.id]);  // 還原種子俱樂部的預設
});

test('17 半小時單位：開始時間 :00／:30、相接不算衝突、半小時班表與營業時間、預估時數進位', async () => {
  const A = F.A, date = await freshDay();
  const half = await newSub(A, '半小時單', { hours: 0.5 }), long = await newSub(A, '一小時半單', { hours: 1.5 });
  A.half = half; A.h15 = long;
  const mk = (sub, start, o = {}) => order(A, { sub, start, date, players: ['p7'], ...o });
  await rejects(newSub(A, '怪時數', { hours: 1.3 }), /sub_plans_half_hours|check/);
  await rejects(mk('half', '13:15'), /日期與時間/);
  const a = await mk('half', '13:00');                       // 13:00–13:30
  await mk('half', '13:30');                                 // 相接
  await rejects(mk('half', '13:00'), /已滿/);
  await mk('h15', '15:00');                                  // 15:00–16:30
  await rejects(mk('half', '16:00'), /已滿/);
  await rejects(mk('h15', '14:00'), /時間不足/);
  await mk('half', '16:30');
  const day2 = await freshDay();
  await order(A, { sub: 'h15', start: '13:00', date: day2, players: ['p7'] });          // 13:00–14:30
  await rejects(order(A, { sub: 'half', start: '14:00', date: day2, players: ['p7'] }), /已滿/);
  await order(A, { sub: 'half', start: '14:30', date: day2, players: ['p7'] });
  const busy = await as(null, 'select * from busy_hours($1,$2) where player_id = $3 and from_hour < 28 order by from_hour', [A.id, date, A.p7]);   // 視窗含隔天凌晨
  assert.deepEqual(busy.map(x => [x.from_hour, x.to_hour]), [[13, 13.5], [13.5, 14], [15, 16.5], [16.5, 17]]);
  const row = await one('select hours, start_hour, reserved_hours, is_long from orders where id = $1', [a.id]);
  assert.deepEqual(row, { hours: 0.5, start_hour: 13, reserved_hours: 0.5, is_long: false });
  const q = await rpc(null, 'quote_order', A.id, { plan_id: A.planB, sub_plan_id: half, qty: 3 });
  assert.deepEqual([q.hours, q.reserved_hours, q.long, q.hours_min], [1.5, 1.5, false, false]);
  /* 打手班表與營業時間可以是半點 */
  const day3 = await freshDay(), wk = JSON.stringify(Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(d => [d, { s: '12:30', e: '18:30' }])));
  await rpc(A.p8u, 'update_my_profile', A.id, null, null, wk, null);
  await rejects(rpc(A.p8u, 'update_my_profile', A.id, null, null, JSON.stringify({ 1: { s: '12:15', e: '18:00' } }), null), /班表格式/);
  const p8 = (sub, start) => order(A, { sub, start, date: day3, players: ['p8'] });
  await rejects(p8('half', '12:00'), /沒上班/);
  await p8('half', '12:30');
  await rejects(p8('h15', '17:30'), /時間不足/);
  await p8('half', '18:00');
  await rejects(as(A.owner, "update club_settings set open_time = '12:15' where club_id = $1", [A.id]), /check/);
  await as(A.owner, "update club_settings set close_time = '03:30' where club_id = $1", [A.id]);
  await order(A, { sub: 'half', start: '03:00', players: ['p7'] });
  await rejects(order(A, { sub: 'h15', start: '03:00', players: ['p7'] }), /時間不足/);
  await as(A.owner, "update club_settings set close_time = '04:00' where club_id = $1", [A.id]);
  await as(A.owner, 'update players set shifts = $2 where id = $1', [A.p8, ALL_WEEK]);
});

test('18 長單：超過門檻只卡第一段；數量乘起來超過也算；門檻由老闆設定', async () => {
  const A = F.A, date = await freshDay();
  A.marathon = await newSub(A, '長單', { hours: 14.5, hours_is_minimum: true }); A.three = await newSub(A, '三小時', { hours: 3 });
  const q = await rpc(null, 'quote_order', A.id, { plan_id: A.planB, sub_plan_id: A.marathon });
  assert.deepEqual([q.hours, q.reserved_hours, q.long, q.hours_min], [14.5, 8, true, true]);
  const o = await order(A, { sub: 'marathon', start: '12:00', date, players: ['p7'] });
  const row = await one('select hours, reserved_hours, is_long, hours_min, extract(epoch from ends_at - starts_at)/3600 len from orders where id = $1', [o.id]);
  assert.deepEqual([row.hours, row.reserved_hours, row.is_long, row.hours_min, Number(row.len)], [14.5, 8, true, true, 8]);
  await rejects(order(A, { sub: 'half', start: '19:30', date, players: ['p7'] }), /已滿/);
  await order(A, { sub: 'half', start: '20:00', date, players: ['p7'] });
  const three = await order(A, { sub: 'three', qty: 3, date: await freshDay() });
  assert.deepEqual(await one('select hours, reserved_hours, is_long from orders where id = $1', [three.id]), { hours: 9, reserved_hours: 8, is_long: true });
  const exact = await rpc(null, 'quote_order', A.id, { plan_id: A.planB, sub_plan_id: A.half, qty: 8 });
  assert.equal(exact.long, false);
  await rejects(as(A.cs, 'update club_settings set long_order_hours = 4 where club_id = $1 returning club_id', [A.id]).then(r => { if (!r.length) throw new Error('0 列'); }), /0 列/);
  await as(A.owner, 'update club_settings set long_order_hours = 2.5 where club_id = $1', [A.id]);
  const q2 = await rpc(null, 'quote_order', A.id, { plan_id: A.planB, sub_plan_id: A.three });
  assert.deepEqual([q2.long, q2.reserved_hours], [true, 2.5]);
  const hall = await order(A, { sub: 'three', date: await freshDay() });
  await rpc(A.cs, 'post_to_hall', hall.id, 0, '', false);
  const card = (await as(A.p7u, 'select * from hall_list($1)', [A.id])).find(x => x.order_id === hall.id);
  assert.deepEqual([card.hours, card.reserved_hours, card.is_long], [3, 2.5, true]);
  await as(A.owner, 'update club_settings set long_order_hours = 8 where club_id = $1', [A.id]);
});

/* ================= 儲值期限與指定費抽成 ================= */
const expiryOf = async (C, uid) => (await one(`select to_char((w.expires_at - interval '1 second') at time zone 'Asia/Taipei', 'YYYY-MM-DD') d from customers c left join wallets w on w.customer_id = c.id and w.club_id = c.club_id where c.club_id = $1 and c.user_id = $2`, [C.id, uid])).d;

test('19 儲值期限：只延長不縮短；過期不能付款但餘額保留；退款照樣退回；延長只有會計／老闆且有紀錄', async () => {
  const A = F.A, u = await member(A, 'customer', '期限一'), c = await cid(A, u);
  const give = (amount, days) => rpc(A.acct, 'staff_topup', A.id, c, null, amount, 0, null, '', days);
  const expire = () => su("update wallets set expires_at = now() - interval '1 minute' where customer_id = $1", [c]);
  await rejects(give(100, 0), /有效天數/);
  await give(1000, 30);
  assert.equal(await expiryOf(A, u), await day(30));
  await give(100, 10);
  assert.equal(await expiryOf(A, u), await day(30), '較短的不會縮短');
  await give(100, 60);
  assert.equal(await expiryOf(A, u), await day(60), '較長的會延長');
  await give(100, null);
  assert.equal(await expiryOf(A, u), null, '無期限的儲值 → 無期限');
  await give(100, 5);
  assert.equal(await expiryOf(A, u), null, '有餘額且無期限的維持無期限');
  await rpc(A.acct, 'wallet_adjust', A.id, c, -1400, 0, '清空');
  await give(1000, 5);
  assert.equal(await expiryOf(A, u), await day(5), '沒有餘額時用新的期限');
  /* 方案的天數：顧客申請當下記住 */
  const plan = (await as(A.owner, "insert into wallet_plans (club_id, name, pay_amount, valid_days) values ($1,'九十天',500,90) returning id", [A.id]))[0].id;
  const req = await rpc(u, 'request_topup', A.id, plan, A.method, 'x', []);
  await as(A.owner, 'update wallet_plans set valid_days = 1 where id = $1', [plan]);
  await rpc(A.acct, 'confirm_topup', req);
  assert.equal(await expiryOf(A, u), await day(90));

  const paid = await walletOrder(A, { by: u });                       // 600
  await expire();
  const before = await wallet(A, u);
  await rejects(walletOrder(A, { by: u }), /儲值已過期，請聯絡客服/);
  assert.deepEqual(await wallet(A, u), before, '餘額原封不動');
  const row = (await as(A.cs, 'select * from customer_list($1)', [A.id])).find(x => x.customer_id === c);
  assert.equal(row.expired, true);
  const month = (await one("select to_char(now() at time zone 'Asia/Taipei','YYYY-MM') m")).m;
  const sum = await rpc(A.acct, 'money_summary', A.id, month);
  const owed = await one("select coalesce(sum(principal + bonus),0)::int n from wallets where club_id = $1 and expires_at <= now()", [A.id]);
  assert.equal(sum.owed_expired, owed.n);
  assert.ok(owed.n >= before.principal + before.bonus && sum.owed_principal + sum.owed_bonus >= owed.n);
  await rpc(A.cs, 'cancel_order', paid.id);                            // 退回過期的錢包
  assert.deepEqual(await wallet(A, u), { principal: before.principal + 600, bonus: before.bonus });
  await rejects(walletOrder(A, { by: u }), /過期/);

  for (const uid of [u, A.cs, A.p9u]) await rejects(rpc(uid, 'wallet_set_expiry', A.id, c, await day(30)), DENIED, '延長期限');
  await rejects(rpc(F.B.owner, 'wallet_set_expiry', A.id, c, await day(30)), DENIED);
  await rejects(rpc(A.acct, 'wallet_set_expiry', A.id, c, await day(-1)), /今天以後/);
  await rpc(A.acct, 'wallet_set_expiry', A.id, c, await day(30), '客人反映');
  assert.equal(await expiryOf(A, u), await day(30));
  await walletOrder(A, { by: u });
  await rpc(A.owner, 'wallet_set_expiry', A.id, c, null);
  assert.equal(await expiryOf(A, u), null);
  const logs = await su("select note, actor_id from wallet_txns where customer_id = $1 and note like '使用期限%' order by id", [c]);
  assert.equal(logs.length, 2);
  assert.equal(logs[0].actor_id, A.acct);
  assert.match(logs[0].note, /客人反映/);
  assert.equal((await su("select * from account_audit where target_id = $1 and action = 'wallet_expiry'", [u])).length, 2);
  /* 過期的錢包再儲值：舊餘額跟著新期限恢復可用 */
  await rpc(A.acct, 'wallet_set_expiry', A.id, c, await day(1));
  await expire();
  await give(100, 7);
  assert.equal(await expiryOf(A, u), await day(7));
  await ledgerConsistent();
});

test('20 指定費抽成設定：兩種算法、雙人只指定一位、進位、舊單不受影響', async () => {
  const C = {};
  await setupClub(C, 'fee', '指定費測試');
  await player(C, 'p1', '指定手', 300, 155, 33);      // 故意用除不盡的數字
  await player(C, 'p2', '一般手', 300, 100, 18);
  C.acct = await member(C, 'accountant', '會計'); C.cs = await member(C, 'cs', '客服');
  C.c1 = await member(C, 'customer', '顧客');
  const flip = v => as(C.owner, 'update club_private set fee_commissioned = $2 where club_id = $1', [C.id, v]);
  const round = x => Math.floor(x + 0.5);
  const sf = async id => su('select s.idx, s.amount, s.designate_fee, f.got, f.club_cut, f.player_share, f.fee_exempt, f.fee_commissioned, f.commission_pct::float pct from order_slots s join slot_finance f using (order_id, idx) where s.order_id = $1 order by s.idx', [id]);
  const paidOrder = async o => { const r = await order(C, { ...o }); await rpc(C.acct, 'confirm_payment', r.id); return r.id; };
  const duo = { team: 2, players: ['p1', 'p2'], extra: { customer_id: await cid(C, C.c1), designate: [true, false] }, by: C.cs };
  const solo = { players: ['p1'] };
  assert.equal((await one('select fee_commissioned f from club_private where club_id = $1', [C.id])).f, true, '預設抽成');
  const oldIds = [await paidOrder(solo), await paidOrder(duo)];
  const snapshot = async () => JSON.stringify([await sf(oldIds[0]), await sf(oldIds[1])]);
  for (const id of oldIds) for (const x of await sf(id)) {
    assert.deepEqual([x.fee_exempt, x.fee_commissioned, x.club_cut], [0, true, round(x.got * x.pct / 100)]);
  }
  const before = await snapshot();
  for (const uid of [C.acct, C.cs, C.c1]) await as(uid, 'update club_private set fee_commissioned = false where club_id = $1', [C.id]);
  assert.equal((await one('select fee_commissioned f from club_private where club_id = $1', [C.id])).f, true, '只有老闆改得動');
  await flip(false);
  const ids = [await paidOrder(solo), await paidOrder(duo)];
  const a = await sf(ids[0]);
  assert.deepEqual([a[0].amount, a[0].got, a[0].fee_exempt, a[0].club_cut, a[0].player_share], [755, 755, 155, round(600 * 0.33), 755 - round(600 * 0.33)]);
  const b = await sf(ids[1]);
  assert.deepEqual(b.map(x => [x.amount, x.fee_exempt]), [[695, 155], [540, 0]]);
  assert.deepEqual(b.map(x => x.club_cut), [round(540 * 0.33), round(540 * 0.18)]);
  for (const id of ids) {
    const rows = await sf(id), o = await O(id);
    for (const x of rows) assert.equal(x.club_cut + x.player_share, x.got);
    assert.equal(o.cut, rows.reduce((n, x) => n + x.club_cut, 0));
    assert.equal(o.share, rows.reduce((n, x) => n + x.player_share, 0));
    assert.equal(o.cut + o.share, o.due);
  }
  /* 只收到一部分時，指定費按比例 */
  await rpc(C.acct, 'update_order_finance', ids[0], JSON.stringify({ received: 301 }));
  const part = (await sf(ids[0]))[0];
  assert.deepEqual([part.fee_exempt, part.club_cut], [round(155 * 301 / 755), round((301 - round(155 * 301 / 755)) * 0.33)]);
  assert.equal(part.club_cut + part.player_share, 301);
  await rpc(C.acct, 'update_order_finance', ids[0], JSON.stringify({ received: 755 }));
  /* 換掉指定的人：指定費取消，整個位置照抽 */
  await rpc(C.owner, 'assign_slot', ids[1], 0, null);
  assert.deepEqual((await sf(ids[1]))[0].fee_exempt, 0);
  /* 改回去也不影響任何已成立的單 */
  assert.equal(await snapshot(), before);
  await flip(true);
  await rpc(C.acct, 'update_order_finance', ids[0], JSON.stringify({ note: '重算' }));
  assert.equal((await sf(ids[0]))[0].fee_exempt, 155);
  assert.equal(await snapshot(), before);
  /* 帳務表與薪資跟著一致 */
  const led = await as(C.owner, 'select * from ledger($1, current_date - 2, current_date + 400)', [C.id]);
  const row = led.find(r => r.order_id === ids[0]);
  assert.deepEqual([row.cut, row.share], [round(600 * 0.33), 755 - round(600 * 0.33)]);
});

test('21a 手動加扣：合計與未發放跟著變、作廢不算、只有加扣的人也有一列、淨利一致、看得到誰建立與作廢', async () => {
  const C = F.A, m = await month();
  const row = async uid => (await as(C.owner, 'select * from payroll($1,$2)', [C.id, m])).find(r => r.user_id === uid);
  const net = async () => (await rpc(C.owner, 'revenue_summary', C.id, m));
  const add = (by, player, uid, amount, reason = '測試') => rpc(by, 'add_pay_adjustment', C.id, player, uid, m, amount, reason);
  const before = await row(C.p9u), sum0 = await net();
  const plus = await add(C.owner, C.p9, null, 500, '  全勤獎金  ');
  await add(C.acct, null, C.p9u, -200, '遲到');          // 傳帳號也記在打手資料上
  let r = await row(C.p9u);
  assert.deepEqual([r.adjust - before.adjust, r.total - before.total, r.remain - before.remain], [300, 300, 300]);
  assert.equal(r.total, r.share + r.fixed_pay + r.adjust);
  const sum1 = await net();
  assert.deepEqual([sum1.adjust - sum0.adjust, sum1.net_after_pay - sum0.net_after_pay, sum1.fixed_pay], [300, -300, sum0.fixed_pay]);
  assert.equal(await rpc(C.owner, 'mark_paid', C.id, m, C.p9, null), r.total);
  await rpc(C.owner, 'void_pay_adjustment', plus);
  r = await row(C.p9u);
  assert.deepEqual([r.adjust - before.adjust, r.total - before.total, r.remain], [-200, -200, -500]);
  await rejects(rpc(C.owner, 'void_pay_adjustment', plus), /已經作廢/);
  const list = await as(C.acct, 'select * from pay_adjustments_list($1,$2)', [C.id, m]);
  const a = list.find(x => x.id === plus);
  assert.deepEqual([a.reason, a.amount, a.created_by_name, a.voided_by_name, a.player_id, a.user_id], ['全勤獎金', 500, '老闆', '老闆', C.p9, C.p9u]);
  /* 沒有固定薪資的非打手員工：只有加扣也要出現 */
  const cs2 = await member(C, 'cs', '新客服');
  assert.equal(await row(cs2), undefined);
  await add(C.owner, null, cs2, 800);
  r = await row(cs2);
  assert.deepEqual([r.player_id, r.order_count, r.fixed_pay, r.adjust, r.total], [null, 0, 0, 800, 800]);
  assert.deepEqual((await as(cs2, 'select adjust, total from payroll($1,$2)', [C.id, m])), [{ adjust: 800, total: 800 }]);
  assert.equal((await as(C.owner, "select * from payroll($1,'2001-01')", [C.id])).find(x => x.user_id === cs2), undefined);
  /* 版本號跟著變 */
  const v = await rpc(C.owner, 'club_version', C.id);
  await add(C.owner, null, cs2, -1);
  assert.notEqual(await rpc(C.owner, 'club_version', C.id), v);
});

test('21b 手動加扣的防呆與權限：原因必填、不能 0、會計不能加扣自己、其他身分不行、跨店隔離、員工只看自己的', async () => {
  const C = F.A, B = F.B, m = await month();
  const args = (o = {}) => [o.club || C.id, o.player === undefined ? C.p9 : o.player, o.user || null, o.month || m, o.amount === undefined ? 100 : o.amount, o.reason === undefined ? '原因' : o.reason];
  const add = (by, o) => rpc(by, 'add_pay_adjustment', ...args(o));
  await rejects(add(C.owner, { reason: '   ' }), /請填寫原因/);
  await rejects(add(C.owner, { reason: null }), /請填寫原因/);
  await rejects(add(C.owner, { reason: '字'.repeat(101) }), /最多 100/);
  await rejects(add(C.owner, { amount: 0 }), /不能是 0/);
  await rejects(add(C.owner, { amount: 1000001 }), /最多 1,000,000/);
  await rejects(add(C.owner, { amount: -1000001 }), /最多 1,000,000/);
  await rejects(add(C.owner, { month: '2026-13' }), /月份不正確/);
  await rejects(add(C.owner, { player: B.p2 }), /不屬於這家/);
  await rejects(add(C.owner, { player: null, user: C.c1 }), /不屬於這家/);
  await rejects(add(C.owner, { player: null, user: B.cs }), /不屬於這家/);
  /* 會計不能動自己的，老闆可以（含自己） */
  await rejects(add(C.acct, { player: null, user: C.acct }), /不能替自己/);
  const forAcct = await add(C.owner, { player: null, user: C.acct, reason: '給會計' });
  await rejects(rpc(C.acct, 'void_pay_adjustment', forAcct), /不能作廢自己/);
  await add(C.owner, { player: null, user: C.owner });
  const p9row = await add(C.owner, { reason: '給深藍' });
  for (const [name, uid] of [['客服', C.cs], ['打手', C.p9u], ['顧客', C.c1], ['別家老闆', B.owner], ['未登入', null]]) {
    await rejects(add(uid, {}), DENIED, name + ' add');
    await rejects(rpc(uid, 'void_pay_adjustment', p9row), DENIED, name + ' void');
    await rejects(as(uid, 'select * from pay_adjustments_list($1,$2)', [C.id, m]), DENIED, name + ' list');
  }
  /* 直接讀寫資料表 */
  for (const uid of [C.cs, C.p9u, C.c1, B.owner]) assert.equal((await as(uid, 'select * from pay_adjustments where club_id = $1', [C.id])).length, 0);
  for (const uid of [C.owner, C.acct]) {
    await rejects(as(uid, 'update pay_adjustments set amount = 1'), DENIED, 'update');
    await rejects(as(uid, 'delete from pay_adjustments'), DENIED, 'delete');
    await rejects(as(uid, 'insert into pay_adjustments (club_id, user_id, month, amount, reason, created_by) values ($1,$2,$3,1,$4,$2)', [C.id, uid, m, 'x']), DENIED, 'insert');
  }
  /* 員工只看得到自己的 */
  const mine = async uid => (await as(uid, 'select * from my_pay_adjustments($1,$2)', [C.id, m])).map(x => x.reason);
  assert.ok((await mine(C.p9u)).includes('給深藍') && !(await mine(C.p9u)).includes('給會計'));
  assert.deepEqual(await mine(C.acct), ['給會計']);
  assert.deepEqual(await mine(C.p1u), []);
  await rejects(as(C.c1, 'select * from my_pay_adjustments($1)', [C.id]), DENIED);
  await rejects(as(B.owner, 'select * from my_pay_adjustments($1)', [C.id]), DENIED);
  assert.equal((await as(C.p1u, 'select * from payroll($1,$2)', [B.id, m])).reduce((n, x) => n + x.adjust, 0), 0, '加扣跑到別家');
  assert.equal((await as(B.owner, 'select * from pay_adjustments_list($1,$2)', [B.id, m])).length, 0);
});

/* ================= 20：修改顧客資料、暱稱≠密碼、刪除訂單 ================= */
/* 測試帳號預設的 encrypted_password 是 'x'；要比對密碼的帳號換成和正式版一樣的 bcrypt */
const setPassword = (uid, pw) => su("update auth.users set encrypted_password = extensions.crypt($2, extensions.gen_salt('bf', 4)) where id = $1", [uid, pw]);
const custOf = async (C, uid) => one('select * from customers where club_id = $1 and user_id = $2', [C.id, uid]);
const upd = (uid, id, nick = null, game = null, line = null) => rpc(uid, 'update_customer', id, nick, game, line);
const SAME = /不能和密碼一樣/;

test('20a update_customer：老闆、客服可改；打手、會計、顧客、別家員工不行', async () => {
  const A = F.A, B = F.B;
  const uid = await member(A, 'customer', '改名前');
  const c = await custOf(A, uid);
  await upd(A.owner, c.id, '  老闆改的  ', 'G-owner', 'L-owner');
  let row = await custOf(A, uid);
  assert.deepEqual([row.nick, row.game_id, row.line_id], ['老闆改的', 'G-owner', 'L-owner']);
  await upd(A.cs, c.id, '客服改的');
  row = await custOf(A, uid);
  assert.deepEqual([row.nick, row.game_id, row.line_id], ['客服改的', 'G-owner', 'L-owner'], 'null = 不改');
  await upd(A.cs, c.id, null, '', '');
  row = await custOf(A, uid);
  assert.deepEqual([row.nick, row.game_id, row.line_id], ['客服改的', '', '']);
  for (const [who, id] of Object.entries({ 打手: A.p1u, 會計: A.acct, 顧客本人: uid, 別的顧客: A.c1, B老闆: B.owner, B客服: B.cs, 未登入: null }))
    await rejects(upd(id, c.id, '亂改'), DENIED, who);
  await rejects(upd(A.owner, (await custOf(B, B.c1)).id, '跨店'), DENIED, 'A 老闆改 B 顧客');
  await rejects(upd(A.owner, c.id, '   '), /請填暱稱/);
  await rejects(upd(A.owner, c.id, '長'.repeat(31)), /30/);
  await rejects(upd(A.owner, c.id, null, 'g'.repeat(41)), /40/);
  await rejects(upd(A.owner, c.id, null, null, 'l'.repeat(41)), /40/);
  assert.equal((await custOf(A, uid)).nick, '客服改的');
});

test('20b 改暱稱會換掉所有抄過舊暱稱的地方；稽核紀錄沒有任何暱稱文字', async () => {
  const A = F.A;
  const uid = await member(A, 'customer', '漏出去的字串1');
  const o = await order(A, { by: uid, players: ['p1'] });
  await rpc(uid, 'join_club', A.slug, '漏出去的字串2', null, null);   // 顧客自己改過一次：舊副本是更早的字串
  await rpc(uid, 'report_payment', o.id, '12345', []);
  await rpc(A.acct, 'confirm_payment', o.id);
  await rpc(A.p1u, 'start_order', o.id);
  await rpc(A.p1u, 'report_done', o.id, '1 單', '', [shot(A, o.id)]);
  await rpc(uid, 'confirm_done', o.id);
  await rpc(uid, 'add_ratings', o.id, JSON.stringify([{ player_id: A.p1, skill: 5, voice: 5, emotion: 5, overall: 5 }]));
  const c = await custOf(A, uid);
  await rpc(A.acct, 'staff_topup', A.id, c.id, null, 2000, 0, null, '');
  await rpc(uid, 'create_order', A.id, { ...input(A, { date: await freshDay() }), pay_with_wallet: true });
  const before = await su('select e.actor from order_events e join orders o on o.id = e.order_id where o.customer_id = $1', [c.id]);
  assert.ok(before.some(r => r.actor === '漏出去的字串1') && before.some(r => r.actor === '漏出去的字串2'), '測試前提：時間軸要有兩個舊暱稱');

  await upd(A.cs, c.id, '乾淨暱稱', 'NEW-GAME');
  const leaked = await su(`select 'events' t from order_events e join orders o on o.id = e.order_id where o.customer_id = $1 and e.actor like '漏出去%'
    union all select 'reviews' from reviews where customer_id = $1 and nickname like '漏出去%'
    union all select 'wallet' from wallet_txns where customer_id = $1 and actor like '漏出去%'
    union all select 'customers' from customers where id = $1 and nick like '漏出去%'`, [c.id]);
  assert.deepEqual(leaked, []);
  assert.equal((await one('select nickname from reviews where customer_id = $1', [c.id])).nickname, '乾淨暱稱');
  assert.ok((await su("select 1 from wallet_txns where customer_id = $1 and actor = '乾淨暱稱'", [c.id])).length);
  const actors = (await su('select distinct e.actor from order_events e join orders o on o.id = e.order_id where o.customer_id = $1', [c.id])).map(r => r.actor);
  assert.ok(actors.includes('紅狼') && actors.includes('會計'), '打手與員工的署名不能動：' + actors);
  /* 別人的單不受影響 */
  assert.equal((await su("select 1 from order_events e join orders o on o.id = e.order_id where o.customer_id <> $1 and e.actor = '乾淨暱稱'", [c.id])).length, 0);

  const audit = await su("select * from account_audit where target_id = $1 and action = 'update_customer'", [uid]);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor_id, A.cs);
  assert.equal(audit[0].detail, '暱稱、遊戲 ID');
  assert.ok(!/漏出去|乾淨暱稱|NEW-GAME/.test(JSON.stringify(audit)), '稽核紀錄不能有內容');
  assert.ok((await as(A.owner, "select 1 from account_audit where action = 'update_customer'")).length);
  /* LINE 來客（沒有帳號）也能改，紀錄記顧客資料 id */
  const w = (await one("insert into customers (club_id, nick) values ($1, '來客') returning id", [A.id])).id;
  await upd(A.owner, w, '來客改名');
  assert.equal((await one("select target_id from account_audit where action = 'update_customer' order by id desc limit 1")).target_id, w);
});

test('20c 由暱稱帶出來的打手名稱一起改', async () => {
  const A = F.A;
  const uid = await member(A, 'customer', '誤填成名字');
  const pid = await rpc(A.owner, 'set_member_roles', A.id, uid, ['customer', 'player'], null);
  assert.equal((await one('select name from players where id = $1', [pid])).name, '誤填成名字');
  await upd(A.owner, (await custOf(A, uid)).id, '新藝名');
  assert.equal((await one('select name from players where id = $1', [pid])).name, '新藝名');
});

test('20d 暱稱、遊戲 ID、LINE ID 不能和密碼一樣（join_club 與 update_customer）', async () => {
  const A = F.A, pw = 'Secret-pass-9';
  const uid = await user();
  await setPassword(uid, pw);
  for (const args of [[pw, 'g', 'l'], ['n', pw, 'l'], ['n', 'g', pw], ['  ' + pw + ' ', null, null]])
    await rejects(rpc(uid, 'join_club', A.slug, ...args), SAME, JSON.stringify(args));
  assert.equal((await su('select 1 from customers where user_id = $1', [uid])).length, 0, '被擋下時不該寫入');
  await rpc(uid, 'join_club', A.slug, '正常暱稱', 'G1', 'L1');
  await rpc(uid, 'join_club', A.slug, null, null, null);
  await rejects(rpc(uid, 'join_club', A.slug, pw, null, null), SAME, '之後自己改資料');
  const c = await custOf(A, uid);
  for (const who of [A.owner, A.cs]) {
    await rejects(upd(who, c.id, pw), SAME);
    await rejects(upd(who, c.id, null, pw), SAME);
    await rejects(upd(who, c.id, null, null, pw), SAME);
  }
  assert.equal((await custOf(A, uid)).nick, '正常暱稱');
  /* $2b$ 開頭的雜湊（有些 bcrypt 套件）也認得 */
  await su("update auth.users set encrypted_password = regexp_replace(encrypted_password, '^\\$2a\\$', '$2b$') where id = $1", [uid]);
  await rejects(upd(A.owner, c.id, pw), SAME, '2b');
  /* 客服改不了密碼的帳號（員工）：照改、但不比對，不能拿來猜密碼 */
  await setPassword(A.acct, pw);
  const staff = await custOf(A, A.acct);
  await rejects(upd(A.owner, staff.id, pw), SAME, '老闆本來就能重設員工密碼');
  await upd(A.cs, staff.id, pw);
  await upd(A.owner, staff.id, '會計');
  /* 用戶端不能直接呼叫比對函式 */
  await rejects(as(A.owner, 'select app.nick_is_password($1, $2)', [uid, pw]), DENIED, 'nick_is_password');
});

const del = (uid, id, reason) => (reason === undefined ? rpc(uid, 'delete_order', id) : rpc(uid, 'delete_order', id, reason));
const NOPE = /只有未付款且已取消的訂單可以刪除/;

test('20e delete_order：老闆可刪沒收過錢的已取消單，留下刪除紀錄；其他人與別家不行', async () => {
  const A = F.A, B = F.B;
  const uid = await member(A, 'customer', '刪單客');
  const o = await order(A, { by: uid, players: ['p1'] });
  const before = await O(o.id);
  await rejects(del(A.owner, o.id), NOPE, '還沒取消');
  await rpc(A.cs, 'cancel_order', o.id);
  for (const [who, id] of Object.entries({ 客服: A.cs, 會計: A.acct, 打手: A.p1u, 顧客本人: uid, B老闆: B.owner, 未登入: null }))
    await rejects(del(id, o.id), DENIED, who);
  await rejects(del(A.owner, o.id, '字'.repeat(101)), /100/);
  await del(A.owner, o.id, ' 測試單 ');
  for (const t of ['orders', 'order_bills', 'order_finance', 'order_slots', 'slot_finance', 'order_events', 'notifications'])
    assert.equal((await su(`select 1 from ${t} where ${t === 'orders' ? 'id' : 'order_id'} = $1`, [o.id])).length, 0, t + ' 沒清掉');
  const log = (await as(A.owner, 'select * from order_deletions where order_no = $1', [before.order_no]))[0];
  assert.deepEqual([log.club_id, log.amount, log.customer_id, log.deleted_by, log.reason], [A.id, before.due, before.customer_id, A.owner, '測試單']);
  assert.equal(+log.order_created_at, +before.created_at);
  assert.ok(!JSON.stringify(log).includes('刪單客'), '刪除紀錄不能有暱稱');
  assert.equal((await as(A.acct, 'select 1 from order_deletions')).length, 1);
  for (const who of [A.cs, A.p1u, uid, B.owner, B.cs]) assert.equal((await as(who, 'select * from order_deletions where club_id = $1', [A.id])).length, 0);
  for (const sql of ['delete from order_deletions', "update order_deletions set reason = 'x'", `insert into order_deletions (club_id, order_no, order_created_at, amount, deleted_by) values ('${A.id}','x',now(),1,'${A.owner}')`])
    await rejects(as(A.owner, sql), DENIED, sql);
});

test('20f delete_order：只要跟錢沾過邊就不能刪', async () => {
  const A = F.A;
  const cancelled = async (label, before, opts = {}) => {
    const uid = await member(A, 'customer', label);
    const o = await order(A, { by: uid, ...opts });
    await before(o, uid);
    if ((await O(o.id)).status !== '已取消') await rpc(A.owner, 'cancel_order', o.id);
    await rejects(del(A.owner, o.id), NOPE, label);
    assert.ok(await O(o.id), label);
  };
  await cancelled('回報過付款', (o, uid) => rpc(uid, 'report_payment', o.id, '12345', []));
  await cancelled('收過款', o => rpc(A.acct, 'confirm_payment', o.id));
  await cancelled('收款後退款', async o => { await rpc(A.acct, 'confirm_payment', o.id); await rpc(A.acct, 'update_order_finance', o.id, { pay_status: '已退款' }); });
  await cancelled('回報後改回未付款', async (o, uid) => { await rpc(uid, 'report_payment', o.id, '1', []); await rpc(A.acct, 'update_order_finance', o.id, { pay_status: '未付款' }); });
  await cancelled('只填了實收', o => rpc(A.acct, 'update_order_finance', o.id, { received: 100 }));
  /* 儲值付款、取消後已退回：流水帳要解釋得通 */
  const uid = await member(A, 'customer', '儲值刪單');
  await rpc(A.acct, 'staff_topup', A.id, (await custOf(A, uid)).id, null, 5000, 0, null, '');
  const o = await rpc(uid, 'create_order', A.id, { ...input(A, { date: await freshDay() }), pay_with_wallet: true });
  await rpc(A.cs, 'cancel_order', o.id);
  assert.equal((await O(o.id)).pay_status, '已退款');
  await rejects(del(A.owner, o.id), NOPE, '儲值付款已退回');
  assert.equal((await su('select 1 from wallet_txns where order_id = $1', [o.id])).length, 2);
});

test('22 會計的薪水只有老闆能動：固定薪資、時數、加扣、標記已發放', async () => {
  const C = F.A, m = await month();
  const setPay = (by, uid) => as(by, `insert into member_pay (club_id,user_id,pay_type,amount) values ($1,$2,'monthly',30000)
    on conflict (club_id,user_id) do update set amount = 30000`, [C.id, uid]);
  await rejects(setPay(C.acct, C.acct), /只有老闆/);
  await rejects(as(C.acct, `insert into pay_entries (club_id,user_id,month,units) values ($1,$2,$3,5)`, [C.id, C.acct, m]), /只有老闆/);
  await setPay(C.owner, C.acct);
  await rejects(as(C.acct, `update member_pay set amount = 99999 where club_id=$1 and user_id=$2`, [C.id, C.acct]), /只有老闆/);
  await rejects(as(C.acct, `delete from member_pay where club_id=$1 and user_id=$2`, [C.id, C.acct]), /只有老闆/);
  await rejects(rpc(C.acct, 'mark_paid', C.id, m, null, C.acct), /只有老闆/);
  await rpc(C.owner, 'mark_paid', C.id, m, null, C.acct);
  /* 會計仍可處理別人的 */
  await setPay(C.acct, C.cs);
  await rpc(C.acct, 'add_pay_adjustment', C.id, C.p9, null, m, 50, '會計替打手加');
});

/* ---------- 限時特價 ---------- */
let flashSeq = 0;
const hoursFromNow = h => new Date(Date.now() + h * 3600000).toISOString();
async function flashSub(C, price = 600, duo = price, planKey = 'planB') {
  const key = 'fs' + (++flashSeq);
  C[key] = (await as(C.owner, 'insert into sub_plans (club_id, plan_id, name, price, price_duo, allow_duo) values ($1,$2,$3,$4,$5,true) returning id',
    [C.id, C[planKey], '特價測試' + flashSeq, price, duo]))[0].id;
  return key;
}
const saveFlash = (C, sub, o = {}) => rpc('by' in o ? o.by : C.owner, 'save_flash_sale', C.id, o.id || null, sub ? C[sub] : null,
  o.price ?? 400, o.starts || hoursFromNow(-1), o.ends || hoursFromNow(5), o.quota ?? null, o.label ?? '', o.active ?? true);
const bill = id => one('select due, flash_sale_id, flash_label, flash_price, flash_list_price from order_bills where order_id = $1', [id]);
const flashRow = async (uid, C, id) => (await as(uid, 'select * from flash_sale_list($1) where id = $2', [C.id, id]))[0];
const quoteOf = (C, sub, o = {}) => rpc(null, 'quote_order', C.id, { plan_id: C.planB, sub_plan_id: C[sub], qty: o.qty || 1, team_size: o.team || 1 });

test('23a 限時特價：只有老闆能寫、公開可讀、別家隔離、欄位驗證、同一子方案只能有一個未結束的', async () => {
  const A = F.A, B = F.B, sub = await flashSub(A);
  for (const uid of [A.c1, A.cs, A.acct, A.p1u, B.owner, null]) await rejects(saveFlash(A, sub, { by: uid }), uid ? DENIED : /permission denied/, '非老闆新增');
  await rejects(as(A.owner, 'insert into flash_sales (club_id, sub_plan_id, price, starts_at, ends_at) values ($1,$2,1,now(),now() + interval \'1 hour\')', [A.id, A[sub]]), DENIED, '直接寫表');
  await rejects(saveFlash(A, sub, { price: 600 }), /比原價/);
  await rejects(saveFlash(A, sub, { price: 0 }), /大於 0/);
  await rejects(saveFlash(A, sub, { starts: hoursFromNow(2), ends: hoursFromNow(1) }), /晚於開始/);
  await rejects(saveFlash(A, sub, { starts: hoursFromNow(-3), ends: hoursFromNow(-1) }), /已經過了/);
  await rejects(saveFlash(A, sub, { quota: 0 }), /至少 1/);
  await rejects(saveFlash(A, sub, { label: '字'.repeat(21) }), /20 個字/);
  await rejects(rpc(A.owner, 'save_flash_sale', A.id, null, B.subB, 100, hoursFromNow(-1), hoursFromNow(1), null, '', true), /找不到子方案/, '別家的子方案');
  await rejects(rpc(A.owner, 'save_flash_sale', A.id, null, A.subC, 100, hoursFromNow(-1), hoursFromNow(1), null, '', true), /計時單/, '計時單');
  const id = await saveFlash(A, sub, { quota: 3 });
  await rejects(saveFlash(A, sub, { price: 300 }), /還沒結束的特價/);
  await rejects(saveFlash(A, sub, { price: 300, starts: hoursFromNow(10), ends: hoursFromNow(12) }), /還沒結束的特價/, '之後的期間也算');
  for (const uid of [null, A.c1, B.owner]) {
    assert.equal((await as(uid, 'select * from flash_sales where id = $1', [id])).length, 1, '公開可讀');
    const r = await flashRow(uid, A, id);
    assert.deepEqual([r.label, r.price, r.list_price, r.quota, r.remaining], ['限時特價', 400, 600, 3, 3]);
  }
  assert.equal((await as(null, 'select * from flash_sale_list($1) where id = $2', [B.id, id])).length, 0, '別家清單沒有');
  await rejects(rpc(B.owner, 'set_flash_sale_active', id, false), DENIED);
  await rejects(rpc(B.owner, 'delete_flash_sale', id), DENIED);
  await rejects(rpc(B.owner, 'save_flash_sale', B.id, id, null, 1, hoursFromNow(-1), hoursFromNow(1), null, '', true), /找不到這個特價/);
  await rejects(rpc(A.cs, 'set_flash_sale_active', id, false), DENIED);
  await rpc(A.owner, 'set_flash_sale_active', id, false);
  for (const uid of [null, A.c1]) {
    assert.equal((await as(uid, 'select * from flash_sales where id = $1', [id])).length, 0, '停用的不公開');
    assert.equal(await flashRow(uid, A, id), undefined);
  }
  assert.equal((await flashRow(A.owner, A, id)).active, false);
  const next = await saveFlash(A, sub, { price: 300 });   // 停用後可以開新的
  await rejects(rpc(A.owner, 'set_flash_sale_active', id, true), /還沒結束的特價/);
  await rpc(A.owner, 'delete_flash_sale', next);
  await rpc(A.owner, 'delete_flash_sale', id);
  assert.equal((await su('select 1 from flash_sales where sub_plan_id = $1', [A[sub]])).length, 0);
});

test('23b 限時特價：期間內用特價、之前之後用原價；名額用完回原價；取消還名額；舊單金額不受修改影響', async () => {
  const A = F.A, sub = await flashSub(A);
  const price = async () => (await quoteOf(A, sub)).due;
  const id = await saveFlash(A, sub, { starts: hoursFromNow(2), ends: hoursFromNow(5), quota: 2, label: '週末快閃' });
  assert.equal(await price(), 600, '還沒開始');
  const before = await order(A, { sub });
  assert.deepEqual(await bill(before.id), { due: 600, flash_sale_id: null, flash_label: null, flash_price: null, flash_list_price: null });
  await su("update flash_sales set starts_at = now() - interval '1 hour' where id = $1", [id]);
  assert.equal(await price(), 400);
  const x = await order(A, { sub, qty: 3, addons: [A.addon], players: ['p1'] });   // 一張單占一個名額；指定費、加購照舊
  assert.equal(x.due, 400 * 3 + 150 + 50);
  assert.deepEqual(await bill(x.id), { due: 1400, flash_sale_id: id, flash_label: '週末快閃', flash_price: 400, flash_list_price: 600 });
  const y = await order(A, { sub, by: A.c2 });
  assert.equal(y.due, 400);
  assert.deepEqual([(await flashRow(null, A, id)).remaining, await price()], [0, 600], '名額用完');
  assert.equal((await order(A, { sub })).due, 600, '名額用完仍可下單');
  await rpc(A.cs, 'cancel_order', y.id);
  assert.deepEqual([(await flashRow(null, A, id)).remaining, await price()], [1, 400], '取消還名額');
  assert.equal((await order(A, { sub, by: A.c2 })).due, 400);
  await rejects(rpc(A.owner, 'delete_flash_sale', id), /不能刪除/);
  await saveFlash(A, null, { id, price: 100, quota: 9 });
  await as(A.owner, 'update sub_plans set price = 999 where id = $1', [A[sub]]);
  await rpc(A.owner, 'set_flash_sale_active', id, false);
  await rpc(A.acct, 'confirm_payment', x.id);
  const o = await O(x.id);
  assert.deepEqual([o.due, o.received, o.share + o.cut], [1400, 1400, 1400], '舊單金額不變');
  assert.equal((await bill(x.id)).flash_price, 400);
  await rpc(A.owner, 'set_flash_sale_active', id, true);
  await su("update flash_sales set starts_at = now() - interval '3 hour', ends_at = now() - interval '1 second' where id = $1", [id]);
  assert.equal(await price(), 999, '結束後原價');
  assert.equal(await flashRow(null, A, id), undefined);
  /* 原價調到不高於特價：不套用，不會收比原價貴 */
  const sub2 = await flashSub(A);
  await saveFlash(A, sub2);
  await as(A.owner, 'update sub_plans set price = 300 where id = $1', [A[sub2]]);
  assert.equal((await quoteOf(A, sub2)).due, 300);
  /* 子方案刪掉：舊單與特價紀錄都留著 */
  await as(A.owner, 'delete from sub_plans where id = $1', [A[sub]]);
  assert.equal((await O(x.id)).due, 1400);
  assert.match((await flashRow(A.owner, A, id)).item_name, /特價測試/);
});

test('23c 限時特價併發：兩人同時搶最後一個名額，一個特價、一個原價', async () => {
  const A = F.A, sql = 'select public.create_order($1,$2) r';
  const args = async (sub) => [A.id, JSON.stringify(input(A, { sub, date: await freshDay() }))];
  await relaxQuota();
  let sub = await flashSub(A), id = await saveFlash(A, sub, { quota: 1 });
  /* 第一條連線下單後不提交，第二條必須被擋住，提交後拿到原價 */
  const a = await conn(), b = await conn();
  try {
    await begin(a, A.c1); await begin(b, A.c2);
    const ra = (await a.query(sql, await args(sub))).rows[0].r;
    let settled = false;
    const pb = b.query(sql, await args(sub)).finally(() => { settled = true; });
    await new Promise(r => setTimeout(r, 400));
    assert.equal(settled, false, '第二張單應該在等');
    await a.query('commit');
    const rb = (await pb).rows[0].r;
    await b.query('commit');
    assert.deepEqual([ra.due, rb.due], [400, 600]);
    /* 不安排先後、同時送出，多跑幾輪 */
    for (let i = 0; i < 8; i++) {
      await relaxQuota();
      sub = await flashSub(A); id = await saveFlash(A, sub, { quota: 1 });
      const one_ = async (c, uid, p) => { await begin(c, uid); const r = (await c.query(sql, p)).rows[0].r; await c.query('commit'); return r.due; };
      const dues = await Promise.all([one_(a, A.c1, await args(sub)), one_(b, A.c2, await args(sub))]);
      assert.deepEqual(dues.sort((x, y) => x - y), [400, 600], '第 ' + i + ' 輪');
      assert.equal((await flashRow(A.owner, A, id)).used, 1);
    }
    /* 兩邊畫面都看到特價（帶 expected_total）：晚到的那一個收到錯誤，不會默默收原價 */
    await relaxQuota();
    sub = await flashSub(A); id = await saveFlash(A, sub, { quota: 1 });
    const exp = async () => JSON.stringify(input(A, { sub, date: await freshDay(), extra: { expected_total: 400 } }));
    const err = await overlap([A.c1, sql, [A.id, await exp()]], [A.c2, sql, [A.id, await exp()]]);
    assert.match(err && err.message, /特價已結束或名額已滿，價格已更新，請再確認一次/);
    assert.equal((await flashRow(A.owner, A, id)).used, 1);
  } finally { await a.end(); await b.end(); }
});

test('23d 限時特價：expected_total 不符就不成立；雙護分攤；儲值付款收特價；員工改應收不占名額', async () => {
  const A = F.A, sub = await flashSub(A), count = async () => (await one('select count(*)::int n from orders')).n;
  const id = await saveFlash(A, sub, { price: 401, quota: 5 });
  const n = await count();
  await rejects(order(A, { sub, extra: { expected_total: 600 } }), /價格已更新/);
  await rpc(A.owner, 'set_flash_sale_active', id, false);
  await rejects(order(A, { sub, extra: { expected_total: 401 } }), /特價已結束或名額已滿，價格已更新，請再確認一次/);
  assert.equal(await count(), n, '沒有留下訂單');
  assert.equal((await order(A, { sub, extra: { expected_total: 600 } })).due, 600);
  await rpc(A.owner, 'set_flash_sale_active', id, true);
  /* 雙護＝單人價：特價平分，奇數的 1 元給位置 1 */
  const duo = await order(A, { sub, team: 2, players: ['p1', 'p9'], extra: { expected_total: 401 + 150 + 180 } });
  assert.deepEqual((await slots(duo.id)).map(s => s.amount - s.designate_fee), [201, 200]);
  assert.deepEqual([(await bill(duo.id)).flash_price, (await bill(duo.id)).flash_list_price], [401, 600]);
  /* 雙護總價比單人價高：折掉和單人一樣的金額 */
  const sub2 = await flashSub(A, 600, 1080);
  await saveFlash(A, sub2, { price: 400 });
  assert.equal((await quoteOf(A, sub2)).due, 400);
  const q2 = await quoteOf(A, sub2, { team: 2, qty: 2 });
  assert.deepEqual([q2.due, q2.amounts, q2.flash.unit_price, q2.flash.list_total], [1760, [880, 880], 880, 2160]);
  /* 儲值付款 */
  const u = await member(A, 'customer', '特價儲值'), c = await cid(A, u);
  await topup(A, u, 1000, 0);
  const w = await order(A, { sub, by: u, extra: { pay_with_wallet: true, expected_total: 401 } });
  assert.deepEqual(await wallet(A, u), { principal: 599, bonus: 0 });
  assert.equal((await O(w.id)).received, 401);
  await rpc(A.cs, 'cancel_order', w.id);
  assert.deepEqual(await wallet(A, u), { principal: 1000, bonus: 0 });
  await ledgerConsistent();
  /* 代客下單：照樣用特價；員工自己改了應收就不算用特價 */
  const used = async () => (await flashRow(A.owner, A, id)).used;
  const u0 = await used();
  const manual = await rpc(A.cs, 'create_order', A.id, input(A, { sub, date: await freshDay(), extra: { customer_id: c, expected_total: 401 } }));
  assert.equal(manual.due, 401);
  const custom = await rpc(A.cs, 'create_order', A.id, input(A, { sub, date: await freshDay(), extra: { customer_id: c, expected_total: 401, due_override: 500 } }));
  assert.equal(custom.due, 500);
  assert.equal((await bill(custom.id)).flash_sale_id, null);
  assert.equal(await used(), u0 + 1);
});

test('26 客人匯款回報開關：預設開、只有老闆能改；關閉後顧客回報全被擋、會計直接確認入帳；別家不受影響；再開恢復', async () => {
  const A = F.A, B = F.B, MSG = /本店不需在網站回報匯款，請將明細傳至官方 LINE/;
  const flag = async C => (await one('select payment_report_enabled v from club_settings where club_id = $1', [C.id])).v;
  const set = (uid, C, v) => as(uid, 'update club_settings set payment_report_enabled = $2 where club_id = $1 returning 1', [C.id, v]);
  const plan = (await as(A.owner, "insert into wallet_plans (club_id, name, pay_amount) values ($1, '開關測試', 500) returning id", [A.id]))[0].id;
  const planB = (await as(B.owner, "insert into wallet_plans (club_id, name, pay_amount) values ($1, '開關測試', 500) returning id", [B.id]))[0].id;
  const u = await member(A, 'customer', '開關顧客'), c = await cid(A, u);
  assert.deepEqual([await flag(A), await flag(B)], [true, true], '預設開啟');
  for (const uid of [A.cs, A.acct, A.p1u, u, B.owner]) assert.equal((await set(uid, A, false)).length, 0, '只有本店老闆能改');
  await rejects(set(null, A, false), DENIED, '未登入');
  assert.equal(await flag(A), true);

  /* 開著的時候先回報一張、申請一筆儲值：關掉之後狀態保留、員工照樣處理 */
  const early = await order(A, { by: u });
  await rpc(u, 'report_payment', early.id, '末五碼 11111', []);
  const earlyTop = await rpc(u, 'request_topup', A.id, plan, A.method, '末五碼 22222', []);
  const done = await order(A, { by: u, players: ['p1'] });
  await toReported(A, done.id, 'p1');
  await rpc(u, 'confirm_done', done.id);

  assert.equal((await set(A.owner, A, false)).length, 1);
  assert.deepEqual([await flag(A), await flag(B)], [false, true]);
  const o = await order(A, { by: u, players: ['p9'] });
  await rejects(rpc(u, 'report_payment', o.id, '末五碼 33333', []), MSG, '訂單回報');
  await rejects(rpc(u, 'request_topup', A.id, plan, A.method, '末五碼 33333', []), MSG, '儲值回報');
  await rejects(rpc(u, 'add_tip', done.id, [50], A.method, '已匯款，明細傳至官方 LINE'), MSG, '小費回報（舊網頁一定帶回報內容）');
  await rejects(rpc(A.c2, 'report_payment', o.id, 'x', []), DENIED, '別人的單仍是權限錯誤');
  assert.equal((await O(o.id)).pay_status, '未付款');
  assert.equal((await O(early.id)).pay_status, '已回報', '回報過的保留');

  /* 小費：顧客只登記金額，會計確認後記到打手 */
  const tip = await rpc(u, 'add_tip', done.id, [50], A.method, '');
  await rejects(rpc(u, 'confirm_tip', tip), DENIED, '顧客不能自己確認');
  await rpc(A.acct, 'confirm_tip', tip);
  assert.equal((await slots(done.id))[0].tip_share, 50);

  /* 會計直接從未付款確認：實收、分帳、現金收入、指定打手的單排定 */
  const sum = async () => rpc(A.acct, 'money_summary', A.id, await month());
  const before = await sum();
  await rejects(rpc(u, 'confirm_payment', o.id), DENIED, '顧客不能確認');
  assert.equal(await rpc(A.acct, 'confirm_payment', o.id), o.due);
  const x = await O(o.id);
  assert.deepEqual([x.pay_status, x.status, x.received, x.cut + x.share], ['已收款', '已排定', o.due, o.due]);
  const after = await sum();
  assert.deepEqual([after.cash_orders - before.cash_orders, after.sales - before.sales], [o.due, o.due]);
  await rejects(rpc(A.acct, 'confirm_payment', o.id), /已經處理過/);
  await rpc(A.acct, 'confirm_payment', early.id);
  await rpc(A.acct, 'confirm_topup', earlyTop);
  await rpc(A.acct, 'staff_topup', A.id, c, plan);
  assert.deepEqual(await wallet(A, u), { principal: 1000, bonus: 0 });
  await ledgerConsistent();

  /* 另一家照舊 */
  const ob = await order(B, { by: B.c1 });
  await rpc(B.c1, 'report_payment', ob.id, '末五碼', []);
  await rpc(B.c1, 'request_topup', B.id, planB, B.method, '末五碼', []);

  /* 打開就恢復原本行為 */
  await set(A.owner, A, true);
  const again = await order(A, { by: u });
  await rpc(u, 'report_payment', again.id, '末五碼 44444', []);
  assert.equal((await O(again.id)).pay_status, '已回報');
  await rpc(u, 'request_topup', A.id, plan, A.method, '末五碼 44444', []);
  await rejects(rpc(u, 'add_tip', done.id, [10], A.method, ''), /請填小費的付款末五碼或說明/);
  await rpc(u, 'add_tip', done.id, [10], A.method, '末五碼');
});

/* ================= 27「結單要顧客確認」開關 ================= */
const setConfirm = (C, on) => as(C.owner, 'update club_settings set customer_confirm_required = $2 where club_id = $1', [C.id, on]);
const confirmFlag = async id => (await one('select customer_confirm_required v from club_settings where club_id = $1', [id])).v;
async function offClub(slug) {
  const C = await newClub(slug);
  C.c2 = await member(C, 'customer', '顧客乙');
  await setConfirm(C, false);
  return C;
}
/* 收款 → 開始 → 打手回報 */
const finish = async (C, id, who = 'p1') => toReported(C, id, who);
const money27 = async id => ({ o: await O(id).then(x => [x.status, x.due, x.received, x.cut, x.share, x.tip, x.bonus, x.cust_tip]),
  s: (await slots(id)).map(x => [x.amount, x.got, x.club_cut, x.player_share, x.pct]) });
const events = async id => su('select actor, text from order_events where order_id = $1 order by id', [id]);
const noticesOf = async (uid, id) => (await su('select text from notifications where user_id = $1 and order_id = $2', [uid, id])).map(n => n.text);

test('27a 開關：預設關閉（含種子的兩家）、只有該店老闆能改', async () => {
  const fresh = (await one("insert into clubs (slug, name) values ('sw-default', 'x') returning id")).id;
  assert.equal(await confirmFlag(fresh), false);
  const seeded = await su("select s.customer_confirm_required v from club_settings s join clubs c on c.id = s.club_id where c.slug in ('lc','mami')");
  assert.deepEqual(seeded.map(x => x.v), [false, false]);
  const A = F.A, B = F.B;
  for (const uid of [A.cs, A.acct, A.p1u, A.c1, B.owner])
    assert.equal((await as(uid, 'update club_settings set customer_confirm_required = false where club_id = $1 returning 1', [A.id])).length, 0, '只有該店老闆能改');
  await rejects(as(null, 'update club_settings set customer_confirm_required = false where club_id = $1', [A.id]), DENIED, 'anon');
  assert.equal(await confirmFlag(A.id), true);
  await rejects(rpc(A.c1, 'report_issue', '00000000-0000-0000-0000-000000000000', 'x'), DENIED);
});

test('27b 關閉：回報即結單，帳務與「顧客確認」的同一張單完全相同；通知、紀錄、之後的確認／評分／小費', async () => {
  const C = await offClub('sw-off');
  const make = async () => {
    const o = await order(C, { team: 2, players: ['p1', 'p9'] });
    await finish(C, o.id);
    return o.id;
  };
  await setConfirm(C, true);
  const viaConfirm = await make();
  await rpc(C.c1, 'confirm_done', viaConfirm);
  await setConfirm(C, false);
  const viaReport = await make();
  const x = await O(viaReport);
  assert.equal(x.status, '已結單');
  assert.ok(x.closed_at && x.report_at && x.report_images.length === 1);
  assert.equal(x.report_by, C.p1);
  assert.deepEqual(await money27(viaReport), await money27(viaConfirm), '兩條路的帳不一樣');
  assert.ok((await money27(viaReport)).o[4] > 0, '分潤要算出來');
  const ev = await events(viaReport);
  assert.ok(ev.some(e => e.actor === '紅狼' && e.text.includes('直接結單')));
  assert.ok(!ev.some(e => e.text === '確認完成，訂單結單'));
  assert.ok((await noticesOf(C.c1, viaReport)).some(t => t.includes('歡迎留下評分')));
  for (const uid of [C.c1, C.p9u, C.cs]) assert.ok(!(await noticesOf(uid, viaReport)).some(t => t.includes('等顧客確認')));
  assert.equal((await noticesOf(C.p9u, viaReport)).filter(t => t.includes('已結單')).length, 1);
  /* 雙人單：和原本一樣，一位回報就算數；另一位不能再回報，帳不會算兩次 */
  await rejects(rpc(C.p9u, 'report_done', viaReport, '1 單', '', [shot(C, viaReport)]), /目前不能回報/);
  await rejects(rpc(C.c1, 'confirm_done', viaReport), /目前不能確認/);
  await rejects(rpc(C.c1, 'raise_dispute', viaReport, 'x', []), /目前不能提出爭議/);
  assert.deepEqual(await money27(viaReport), await money27(viaConfirm));
  await rpc(C.c1, 'add_ratings', viaReport, JSON.stringify([{ player_id: C.p1, skill: 5, voice: 5, emotion: 5, overall: 5 }]));
  const tip = await rpc(C.c1, 'add_tip', viaReport, [70, 30], C.method, '末五碼');
  await rpc(C.acct, 'confirm_tip', tip);
  assert.equal((await O(viaReport)).cust_tip, 100);
  const pay = await as(C.acct, 'select * from payroll($1,$2)', [C.id, await month()]);
  const want = (await one('select sum(f.player_share)::int v from slot_finance f join order_slots s using (order_id, idx) where s.player_id = $1', [C.p1])).v;
  assert.equal(pay.find(r => r.player_id === C.p1).total, want);
});

test('27c 關閉：接力只有接手者能回報，分帳照比例；逾時鎖定隨回報解除；未付款也能結單、收款後才算分潤', async () => {
  const C = await offClub('sw-relay');
  await player(C, 'p4', '蜂醫', 600, 300, null);
  const o = await order(C, { players: ['p1'] });
  await rpc(C.acct, 'confirm_payment', o.id);
  await rpc(C.p1u, 'start_order', o.id);
  await rpc(C.cs, 'add_relay', o.id, 0, C.p4, '');
  await rpc(C.p1u, 'set_contribution', o.id, 0, C.p1, 1000);
  await rpc(C.p4u, 'set_contribution', o.id, 0, C.p4, 2000);
  await rejects(rpc(C.p1u, 'report_done', o.id, '1 單', '', [shot(C, o.id)]), DENIED, '交棒的人不能回報');
  await endedAgo(o.id, 120);
  assert.ok((await overdueIds(C.owner, C)).includes(o.id));
  await rpc(C.p4u, 'report_done', o.id, '1 單', '', [shot(C, o.id)]);
  assert.equal((await O(o.id)).status, '已結單');
  assert.ok(!(await overdueIds(C.owner, C)).includes(o.id));
  assert.ok(await one("select 1 from order_events where order_id = $1 and internal and text like '逾時未回報%'", [o.id]), '逾時紀錄留著');
  const m = await members(o.id);
  assert.deepEqual(m.map(r => r.got), [350, 400], '指定費 150 給原打手，其餘 600 照 1：2');
  assert.equal(m.reduce((n, r) => n + r.player_share + r.club_cut, 0), 750);
  await rejects(rpc(C.p1u, 'set_contribution', o.id, 0, C.p1, 5), /./, '結單後打手不能改');

  /* 懸賞搶單可以還沒付款就開打：和原本確認時一樣，不擋結單；實收 0、分潤 0，之後收款才算 */
  const u = await order(C);
  await rpc(C.owner, 'post_to_hall', u.id, 0, '', false);
  await rpc(C.p9u, 'claim_slot', u.id);
  await rpc(C.p9u, 'start_order', u.id);
  await rpc(C.p9u, 'report_done', u.id, '1 單', '', [shot(C, u.id)]);
  let x = await O(u.id);
  assert.deepEqual([x.status, x.pay_status, x.received, x.share], ['已結單', '未付款', 0, 0]);
  await rpc(C.acct, 'confirm_payment', u.id);
  x = await O(u.id);
  assert.deepEqual([x.status, x.received, x.cut, x.share], ['已結單', 600, 108, 492]);
});

test('27d 回報問題：通知客服與老闆、不動狀態與金額；限該單顧客、結單 72 小時內、開關關閉時', async () => {
  const C = await offClub('sw-issue');
  const o = await order(C, { players: ['p1'] });
  await rejects(rpc(C.c1, 'report_issue', o.id, '太早'), /目前不能回報問題/);
  await finish(C, o.id);
  const before = await money27(o.id);
  for (const uid of [C.c2, C.p1u, C.cs, C.owner, F.A.c1, null]) await rejects(rpc(uid, 'report_issue', o.id, '不是我的單'), DENIED);
  await rejects(rpc(C.c1, 'report_issue', o.id, '  '), /請寫下問題/);
  await rpc(C.c1, 'report_issue', o.id, '少打一局');
  assert.deepEqual(await money27(o.id), before);
  for (const uid of [C.cs, C.owner]) assert.ok((await noticesOf(uid, o.id)).some(t => t.includes('回報問題：少打一局')));
  for (const uid of [C.p1u, C.acct]) assert.ok(!(await noticesOf(uid, o.id)).some(t => t.includes('回報問題')));
  assert.ok((await events(o.id)).some(e => e.text === '回報問題：少打一局'));
  await setConfirm(C, true);
  await rejects(rpc(C.c1, 'report_issue', o.id, 'x'), /目前不能回報問題/);
  await setConfirm(C, false);
  await su("update orders set closed_at = now() - interval '71 hours' where id = $1", [o.id]);
  await rpc(C.c1, 'report_issue', o.id, '第二次');
  await rpc(C.c1, 'report_issue', o.id, '第三次');
  await rejects(rpc(C.c1, 'report_issue', o.id, '第四次'), /聯絡客服/);
  await su("update orders set closed_at = now() - interval '73 hours' where id = $1", [o.id]);
  await rejects(rpc(C.c1, 'report_issue', o.id, '太晚'), /超過 72 小時/);
  assert.equal((await O(o.id)).status, '已結單');
});

test('27e 關閉前已在待顧客確認／有爭議的單照原流程走完；別家不受影響', async () => {
  const C = await offClub('sw-pending');
  await setConfirm(C, true);
  const ids = [];
  for (let i = 0; i < 3; i++) { const o = await order(C, { players: ['p1'] }); await finish(C, o.id); ids.push(o.id); }
  const [confirm, auto, dispute] = ids;
  await rpc(C.c1, 'raise_dispute', dispute, '有問題', []);
  await setConfirm(C, false);
  await rpc(C.c1, 'confirm_done', confirm);
  await su("update orders set report_at = now() - interval '25 hours' where id = $1", [auto]);
  await db.query('select auto_complete_due()');
  await rpc(C.cs, 'resolve_dispute', dispute, '完成', '查過了');
  for (const id of ids) assert.equal((await O(id)).status, '已結單');
  /* A 店維持開啟：回報後仍是待顧客確認 */
  const a = await order(F.A, { players: ['p7'] });
  await toReported(F.A, a.id, 'p7');
  assert.equal((await O(a.id)).status, '待顧客確認');
  await rpc(F.A.c1, 'confirm_done', a.id);
});

/* ================= 28 官方 LINE 連結與功能開關 ================= */
const FEATS = ['hall', 'wallet', 'tips', 'ratings', 'flash', 'relay', 'overdue', 'designate', 'self_cancel', 'duo', 'featured'];
const setF = (C, key, on) => as(C.owner, `update club_settings set feat_${key} = $2 where club_id = $1 returning 1`, [C.id, on]);
/* 兩家各自獨立的俱樂部：C 會被關掉開關，D 維持全開 */
const pair = async key => [await newClub(`f-${key}`), await newClub(`f-${key}-other`)];
const posted = async (C, o = {}, solo = false) => { const r = await order(C, o); await rpc(C.owner, 'post_to_hall', r.id, 0, '', solo); return r.id; };
const finishOrder = async C => { const o = await order(C, { players: ['p1'] }); await toReported(C, o.id, 'p1'); await rpc(C.c1, 'confirm_done', o.id); return o.id; };
const rating = C => JSON.stringify([{ player_id: C.p1, skill: 5, voice: 5, emotion: 5, overall: 5 }]);

test('28a 功能開關：預設全開（含種子的兩家）、只有該店老闆能改；官方 LINE 連結只收 line.me／lin.ee', async () => {
  const cols = (await su("select column_name c from information_schema.columns where table_name = 'club_settings' and column_name like 'feat\\_%'")).map(x => x.c.slice(5));
  assert.deepEqual(cols.sort(), [...FEATS].sort());
  const seeded = await su("select to_jsonb(s) j from club_settings s join clubs c on c.id = s.club_id where c.slug in ('lc','mami')");
  assert.equal(seeded.length, 2);
  for (const { j } of seeded) { assert.ok(FEATS.every(k => j['feat_' + k] === true), '種子俱樂部要全開'); assert.equal(j.line_url, ''); }
  const [C, D] = await pair('perm');
  for (const k of FEATS) {
    for (const uid of [C.cs, C.acct, C.p1u, C.c1, D.owner])
      assert.equal((await as(uid, `update club_settings set feat_${k} = false where club_id = $1 returning 1`, [C.id])).length, 0, `${k} 只有本店老闆能改`);
    await rejects(as(null, `update club_settings set feat_${k} = false where club_id = $1`, [C.id]), DENIED, 'anon ' + k);
    assert.equal((await setF(C, k, false)).length, 1, k);
    assert.equal((await one(`select feat_${k} v from club_settings where club_id = $1`, [D.id])).v, true, '別家不受影響');
    await setF(C, k, true);
  }
  const url = (uid, v) => as(uid, 'update club_settings set line_url = $2 where club_id = $1 returning 1', [C.id, v]);
  for (const v of ['https://line.me/R/ti/p/@847pdweo', 'https://lin.ee/abc123', '']) assert.equal((await url(C.owner, v)).length, 1, v);
  for (const v of ['http://line.me/x', 'https://line.me.evil.tw/x', 'https://evil.tw/https://lin.ee/', 'javascript:alert(1)', 'https://lin.ee/a b', 'https://lin.ee/"><x', 'https://lin.ee/' + 'a'.repeat(200)])
    await rejects(url(C.owner, v), /check constraint/, v.slice(0, 40));
  assert.equal((await url(C.c1, 'https://lin.ee/x')).length, 0);
});

test('28b 搶單大廳關閉：不能發懸賞、搶單、帶隊友、接受邀請、看大廳；可收回、指派、退單回待確認；重開恢復', async () => {
  const [C, D] = await pair('hall'), MSG = /本店目前未開放搶單大廳/;
  const single = await posted(C), duo = await posted(C, { team: 2 }, true), half = await posted(C, { team: 2 }), invited = await posted(C, { team: 2 }), back = await posted(C);
  await rpc(C.p1u, 'claim_slot', half);
  await rpc(C.p1u, 'invite_teammate', invited, C.p9);
  const mine = await order(C, { players: ['p1'] });
  await setF(C, 'hall', false);
  const fresh = await order(C);
  await rejects(rpc(C.owner, 'post_to_hall', fresh.id, 0, '', false), MSG, '發懸賞');
  await rejects(rpc(C.p9u, 'claim_slot', single), MSG, 'claim_slot');
  await rejects(rpc(C.p9u, 'claim_and_wait', duo), MSG, 'claim_and_wait');
  await rejects(rpc(C.p9u, 'claim_solo', duo), MSG, 'claim_solo');
  await rejects(rpc(C.p9u, 'invite_teammate', duo, C.p1), MSG, 'invite_teammate');
  await rejects(rpc(C.p9u, 'fill_slot', half), MSG, 'fill_slot');
  await rejects(rpc(C.p9u, 'respond_invite', invited, true), MSG, '接受邀請');
  await rejects(as(C.p9u, 'select * from hall_list($1)', [C.id]), MSG, 'hall_list');
  await rpc(C.p9u, 'respond_invite', invited, false);
  await rpc(C.cs, 'recall_from_hall', back);
  await rpc(C.cs, 'assign_slot', single, 0, C.p9);
  assert.equal((await slots(single))[0].player_id, C.p9);
  await rpc(C.p1u, 'withdraw_slot', mine.id);
  assert.equal((await O(mine.id)).status, '待確認');
  assert.equal((await su('select 1 from bounties where order_id = $1', [mine.id])).length, 0, '關閉時退單不能掛回大廳');
  await rpc(C.p1u, 'withdraw_slot', half);
  await posted(D); assert.ok((await as(D.p9u, 'select * from hall_list($1)', [D.id])).length);
  await setF(C, 'hall', true);
  await rpc(C.owner, 'post_to_hall', fresh.id, 0, '', false);
  await rpc(C.p9u, 'claim_slot', fresh.id);
  assert.equal((await slots(fresh.id))[0].player_id, C.p9);
});

test('28c 儲值關閉：不能申請或代客儲值；已送出的申請可確認、餘額可付款；重開恢復', async () => {
  const [C, D] = await pair('wallet'), MSG = /本店目前未開放儲值/;
  const plan = await walletPlan(C, 1000, 0), planD = await walletPlan(D, 1000, 0), c = await cid(C, C.c1);
  const pending = await rpc(C.c1, 'request_topup', C.id, plan, C.method, '末五碼', []);
  await setF(C, 'wallet', false);
  await rejects(rpc(C.c1, 'request_topup', C.id, plan, C.method, '末五碼', []), MSG, '申請');
  await rejects(rpc(C.acct, 'staff_topup', C.id, c, plan), MSG, '代客儲值');
  await rejects(rpc(C.owner, 'staff_topup', C.id, c, null, 100), MSG, '自訂代客儲值');
  await rpc(C.acct, 'confirm_topup', pending);
  const paidOrder = await order(C, { extra: { pay_with_wallet: true } });
  assert.equal((await O(paidOrder.id)).pay_status, '已收款', '餘額照樣可以付款');
  assert.deepEqual(await wallet(C, C.c1), { principal: 400, bonus: 0 });
  await rpc(D.c1, 'request_topup', D.id, planD, D.method, '末五碼', []);
  await setF(C, 'wallet', true);
  await rpc(C.c1, 'request_topup', C.id, plan, C.method, '末五碼', []);
});

test('28d 小費關閉：不能新增；已送出的照常確認；重開恢復', async () => {
  const [C, D] = await pair('tips');
  const id = await finishOrder(C), idD = await finishOrder(D);
  const early = await rpc(C.c1, 'add_tip', id, [50], C.method, '末五碼');
  await setF(C, 'tips', false);
  await rejects(rpc(C.c1, 'add_tip', id, [50], C.method, '末五碼'), /本店目前未開放小費/);
  await rpc(C.acct, 'confirm_tip', early);
  assert.equal((await slots(id))[0].tip_share, 50);
  await rpc(D.c1, 'add_tip', idD, [10], D.method, '末五碼');
  await setF(C, 'tips', true);
  await rpc(C.c1, 'add_tip', id, [10], C.method, '末五碼');
});

test('28e 評分關閉：不能評分、公開平均不給、結單通知不邀請評分；員工仍看得到舊分數；重開恢復', async () => {
  const [C, D] = await pair('ratings');
  const rated = await finishOrder(C), other = await finishOrder(C), idD = await finishOrder(D);
  await rpc(C.c1, 'add_ratings', rated, rating(C));
  const summary = uid => as(uid, 'select * from rating_summary($1)', [C.id]);
  assert.equal((await summary(null)).length, 1);
  await setF(C, 'ratings', false);
  await rejects(rpc(C.c1, 'add_ratings', other, rating(C)), /本店目前未開放評分/);
  for (const uid of [null, C.c1]) assert.equal((await summary(uid)).length, 0);
  assert.equal((await summary(C.owner)).length, 1);
  await su('update club_settings set customer_confirm_required = false where club_id = $1', [C.id]);
  const o = await order(C, { players: ['p1'] });
  await toReported(C, o.id, 'p1');
  const texts = await noticesOf(C.c1, o.id);
  assert.ok(texts.some(t => t.includes('訂單已結單')) && !texts.some(t => t.includes('評分')), texts.join());
  await rpc(D.c1, 'add_ratings', idD, rating(D));
  await setF(C, 'ratings', true);
  await rpc(C.c1, 'add_ratings', other, rating(C));
  assert.equal((await summary(null)).length, 1);
});

test('28f 限時特價關閉：下單原價、公開清單空、不能新增或啟用、可停用；別家照特價；重開恢復', async () => {
  const [C, D] = await pair('flash'), MSG = /本店目前未開放限時特價/;
  const sub = await flashSub(C), subD = await flashSub(D), spare = await flashSub(C);
  const id = await saveFlash(C, sub);
  await saveFlash(D, subD);
  const list = uid => as(uid, 'select * from flash_sale_list($1)', [C.id]);
  assert.equal((await quoteOf(C, sub)).due, 400);
  await setF(C, 'flash', false);
  assert.equal((await quoteOf(C, sub)).due, 600);
  assert.equal((await quoteOf(C, sub)).flash, null);
  const o = await order(C, { sub, extra: { expected_total: 600 } });
  assert.equal((await bill(o.id)).due, 600); assert.equal((await bill(o.id)).flash_sale_id, null);
  for (const uid of [null, C.c1, C.cs]) assert.equal((await list(uid)).length, 0);
  assert.equal((await list(C.owner)).length, 1, '老闆仍看得到（畫面標示暫停）');
  await rejects(saveFlash(C, spare), MSG, '新增');
  await rpc(C.owner, 'set_flash_sale_active', id, false);
  await rejects(rpc(C.owner, 'set_flash_sale_active', id, true), MSG, '啟用');
  assert.equal((await quoteOf(D, subD)).due, 400);
  await setF(C, 'flash', true);
  await rpc(C.owner, 'set_flash_sale_active', id, true);
  assert.equal((await quoteOf(C, sub)).due, 400);
});

test('28g 中途換打手關閉：不能加接手打手；既有接力照常填比例、移除、結單；重開恢復', async () => {
  const [C] = await pair('relay');
  await player(C, 'p4', '蜂醫', 600, 300, null);
  const start = async () => { const o = await order(C, { players: ['p1'] }); await rpc(C.acct, 'confirm_payment', o.id); await rpc(C.p1u, 'start_order', o.id); return o.id; };
  const a = await start(), b = await start();
  await rpc(C.cs, 'add_relay', a, 0, C.p4, '');
  await setF(C, 'relay', false);
  await rejects(rpc(C.cs, 'add_relay', a, 0, C.p9, ''), /本店目前未開放中途換打手/);
  await rejects(rpc(C.owner, 'add_relay', b, 0, C.p9, ''), /本店目前未開放中途換打手/);
  await rpc(C.p1u, 'set_contribution', a, 0, C.p1, 100);
  await rpc(C.p4u, 'set_contribution', a, 0, C.p4, 100);
  await rpc(C.p4u, 'report_done', a, '1 單', '', [shot(C, a)]);
  await rpc(C.c1, 'confirm_done', a);
  assert.equal((await O(a)).status, '已結單');
  await setF(C, 'relay', true);
  await rpc(C.cs, 'add_relay', b, 0, C.p9, '');
  await setF(C, 'relay', false);
  await rpc(C.cs, 'remove_relay', b, 0);
  await setF(C, 'relay', true);
});

test('28h 逾時警示關閉：不列逾時、不鎖、不通知、不能延長或解鎖；重開後立刻又算逾時', async () => {
  const [C, D] = await pair('overdue'), MSG = /本店目前未開放逾時警示/;
  const late = async Club => { const o = await order(Club, { players: ['p1'] }); await rpc(Club.acct, 'confirm_payment', o.id); await endedAgo(o.id, 120); return o.id; };
  const id = await late(C), idD = await late(D);
  assert.deepEqual(await overdueIds(C.owner, C), [id]);
  await setF(C, 'overdue', false);
  assert.deepEqual(await overdueIds(C.owner, C), []);
  assert.equal((await as(C.p1u, 'select * from my_due_slots($1)', [C.id])).length, 0);
  await rejects(rpc(C.p1u, 'extend_slot', id, 0, 30), MSG, '延長');
  await rejects(rpc(C.cs, 'unlock_overdue', id, 0, 30), MSG, '解鎖');
  const next = await order(C);
  await rpc(C.cs, 'assign_slot', next.id, 0, C.p1);   // 沒有鎖
  await db.query('select flag_overdue()');
  assert.ok(!(await noticesOf(C.owner, id)).some(t => t.includes('超過預計結束時間')));
  assert.deepEqual(await overdueIds(D.owner, D), [idD]);
  await rpc(C.p1u, 'withdraw_slot', id);   // 關閉時，過了時間的已排定單可以照一般規則退單
  assert.equal((await O(id)).status, '待確認');
  const again = await late(C);
  await setF(C, 'overdue', true);
  assert.deepEqual(await overdueIds(C.owner, C), [again]);
  await rejects(rpc(C.cs, 'assign_slot', (await order(C)).id, 0, C.p1), /逾時/, '重開後鎖定恢復');
});

test('28i 指定打手關閉：顧客不能指定；客服代客下單與指派照常；重開恢復', async () => {
  const [C, D] = await pair('designate'), MSG = /本店目前不開放指定打手/;
  await setF(C, 'designate', false);
  await rejects(order(C, { players: ['p1'] }), MSG);
  await rejects(order(C, { team: 2, players: [null, 'p9'] }), MSG);
  const free = await order(C, { team: 2, players: [null, null] });
  await rpc(C.cs, 'assign_slot', free.id, 0, C.p1);
  const c = await cid(C, C.c1);
  const manual = await order(C, { by: C.cs, players: ['p9'], extra: { customer_id: c, designate: [true] } });
  assert.equal((await slots(manual.id))[0].player_id, C.p9);
  await order(D, { players: ['p1'] });
  await setF(C, 'designate', true);
  await order(C, { players: ['p1'] });
});

test('28j 顧客自行取消關閉：顧客被擋、客服老闆照常；重開恢復', async () => {
  const [C, D] = await pair('selfcancel');
  const a = await order(C), d = await order(D);
  await setF(C, 'self_cancel', false);
  await rejects(rpc(C.c1, 'cancel_order', a.id), /本店不開放自行取消訂單/);
  assert.equal((await O(a.id)).status, '待確認');
  await rpc(C.cs, 'cancel_order', a.id);
  await rpc(D.c1, 'cancel_order', d.id);
  await setF(C, 'self_cancel', true);
  await rpc(C.c1, 'cancel_order', (await order(C)).id);
});

test('28k 雙人單關閉：顧客與代客下單都不能開雙人；單人照常；既有雙人單照常完成；重開恢復', async () => {
  const [C, D] = await pair('duo'), MSG = /本店目前不開放雙人單/;
  const old = await order(C, { team: 2, players: ['p1', 'p9'] });
  await setF(C, 'duo', false);
  await rejects(order(C, { team: 2 }), MSG);
  await rejects(order(C, { by: C.owner, team: 2, extra: { customer_id: await cid(C, C.c1) } }), MSG);
  await order(C);
  await toReported(C, old.id, 'p1');
  await rpc(C.c1, 'confirm_done', old.id);
  await order(D, { team: 2 });
  await setF(C, 'duo', true);
  await order(C, { team: 2 });
});

/* ---------- 29 已付款不能自行取消、老闆退款並取消 ---------- */
const PAID_MSG = /已付款的訂單不能自行取消，請聯絡客服/;
const notes = async (C, uid, id) => (await su("select text from notifications where user_id = $1 and order_id = $2 order by id", [uid, id])).map(r => r.text);
const refundEvents = async id => su('select actor, text from order_events where order_id = $1 order by id', [id]);
const revenue = async C => (await rpc(C.owner, 'revenue_summary', C.id, await month()));

test('29a 顧客只能取消完全沒付款的單；已回報、已收款、儲值、部分收款都擋；客服老闆照舊', async () => {
  const [C] = await pair('paidcancel');
  const unpaid = await order(C);
  await rpc(C.c1, 'cancel_order', unpaid.id);
  const reported = await order(C);
  await rpc(C.c1, 'report_payment', reported.id, '12345', []);
  const confirmed = await order(C);
  await rpc(C.acct, 'confirm_payment', confirmed.id);
  const assigned = await order(C, { players: ['p1'] });
  await rpc(C.acct, 'confirm_payment', assigned.id);
  await topup(C, C.c1, 2000, 0);
  const byWallet = await walletOrder(C);
  const partial = await order(C);
  await rpc(C.acct, 'update_order_finance', partial.id, { received: 100 });
  assert.equal((await O(partial.id)).pay_status, '未付款');
  assert.equal((await as(C.c1, 'select money_received from order_bills where order_id = $1', [partial.id]))[0].money_received, true, '顧客看得到有收款');
  for (const [o, what] of [[reported, '已回報'], [confirmed, '已收款'], [assigned, '已排定'], [byWallet, '儲值'], [partial, '部分收款']]) {
    await rejects(rpc(C.c1, 'cancel_order', o.id), PAID_MSG, what);
    assert.notEqual((await O(o.id)).status, '已取消', what);
  }
  await rpc(C.acct, 'update_order_finance', partial.id, { received: 0 });
  await rpc(C.c1, 'cancel_order', partial.id);
  await rpc(C.cs, 'cancel_order', reported.id);
  await rpc(C.cs, 'cancel_order', confirmed.id);
  await rpc(C.owner, 'cancel_order', assigned.id);
  await rpc(C.owner, 'cancel_order', byWallet.id);
});

test('29b 退款並取消只限該店老闆；沒收款、已取消、原因過長都擋；匯款單取消＋已退款、營收歸零、有事件與通知', async () => {
  const [C, D] = await pair('refund');
  const o = await order(C, { players: ['p1'] });
  await rpc(C.acct, 'confirm_payment', o.id);
  assert.equal((await revenue(C)).revenue, 750);
  for (const [uid, who] of [[C.cs, '客服'], [C.acct, '會計'], [C.p1u, '打手'], [C.c1, '顧客'], [D.owner, '別家老闆']]) {
    await rejects(rpc(uid, 'refund_and_cancel', o.id, ''), DENIED, who);
    await rejects(rpc(uid, 'refund_preview', o.id), DENIED, who + ' preview');
  }
  await rejects(rpc(null, 'refund_and_cancel', o.id, ''), /permission denied|沒有權限/, '未登入');
  await rejects(rpc(C.owner, 'refund_and_cancel', o.id, '長'.repeat(101)), /最多 100/);
  assert.equal((await O(o.id)).status, '已排定');
  assert.deepEqual(await rpc(C.owner, 'refund_and_cancel', o.id, ' 打手臨時有事 '), { paid: [] });
  const r = await O(o.id);
  assert.deepEqual([r.status, r.pay_status, r.received, r.cut, r.share], ['已取消', '已退款', 0, 0, 0]);
  assert.match(r.note, /已退款，原收 \$750/);
  const sum = await revenue(C);
  assert.deepEqual([sum.revenue, sum.cut, sum.share, sum.unpaid], [0, 0, 0, 0]);
  assert.ok((await refundEvents(o.id)).some(e => e.actor === '老闆' && e.text === '退款並取消（原因：打手臨時有事）'));
  assert.ok((await notes(C, C.c1, o.id)).some(t => /已退款並取消.*打手臨時有事/.test(t)));
  await rejects(rpc(C.owner, 'refund_and_cancel', o.id, ''), /已經取消/);
  const unpaid = await order(C);
  await rejects(rpc(C.owner, 'refund_and_cancel', unpaid.id, ''), /沒有收款紀錄/);
  /* 只有回報、部分收款：同樣可以 */
  await rpc(C.c1, 'report_payment', unpaid.id, '12345', []);
  await rpc(C.owner, 'refund_and_cancel', unpaid.id, '');
  assert.equal((await O(unpaid.id)).pay_status, '已退款');
  const partial = await order(C);
  await rpc(C.acct, 'update_order_finance', partial.id, { received: 100 });
  await rpc(C.owner, 'refund_and_cancel', partial.id, '');
  assert.deepEqual([(await O(partial.id)).received, (await O(partial.id)).pay_status], [0, '已退款']);
});

test('29c 儲值單退款並取消：餘額只退一次', async () => {
  const [C] = await pair('refundwallet');
  await topup(C, C.c1, 1000, 100);
  const o = await walletOrder(C);
  assert.deepEqual(await wallet(C, C.c1), { principal: 400, bonus: 100 });
  await rpc(C.owner, 'refund_and_cancel', o.id, '');
  await rejects(rpc(C.owner, 'refund_and_cancel', o.id, ''), /已經取消/);
  assert.deepEqual(await wallet(C, C.c1), { principal: 1000, bonus: 100 });
  assert.equal((await su("select 1 from wallet_txns where order_id = $1 and type = 'refund_to_wallet'", [o.id])).length, 1);
  const r = await O(o.id);
  assert.deepEqual([r.status, r.pay_status, r.received], ['已取消', '已退款', 0]);
  assert.ok((await notes(C, C.c1, o.id)).some(t => /退回儲值餘額/.test(t)));
  await ledgerConsistent();
});

test('29d 已結單退款並取消：分潤從薪資移除、已發薪會提醒且發薪紀錄不改；特價名額退回', async () => {
  const [C] = await pair('refundclosed');
  const f = await rpc(C.owner, 'save_flash_sale', C.id, null, C.subB, 500, new Date(Date.now() - 60000), new Date(Date.now() + 3600000), 1);
  const o = await order(C, { players: ['p1'] });
  const used = async () => (await one('select app.flash_used($1) n', [f])).n;
  assert.equal(await used(), 1);
  await toReported(C, o.id, 'p1');
  await rpc(C.c1, 'confirm_done', o.id);
  const before = await payrollOf(C, C.p1);
  assert.ok(before.share > 0 && before.order_count === 1);
  await rpc(C.owner, 'mark_paid', C.id, await month(), C.p1, null);
  assert.deepEqual(await rpc(C.owner, 'refund_preview', o.id), { paid: ['紅狼'] });
  await rejects(rpc(C.cs, 'cancel_order', o.id), DENIED, '已結單客服不能取消');
  assert.deepEqual(await rpc(C.owner, 'refund_and_cancel', o.id, ''), { paid: ['紅狼'] });
  const after = await payrollOf(C, C.p1);
  assert.deepEqual([after.share, after.order_count, after.total, after.paid, after.remain], [0, 0, 0, before.share, -before.share]);
  assert.equal(await used(), 0, '特價名額退回');
});

/* ---------- 30 預設雙護 ---------- */
const SOLO_MSG = /只開放雙護/;
const setDef = (C, on) => as(C.owner, 'update club_settings set default_duo = $2 where club_id = $1', [C.id, on]);
const allowSolo = (C, key, price, on = true) => as(C.owner, 'update sub_plans set allow_solo = $2, price_solo = $3 where id = $1', [C[key], on, price]);
const q30 = (C, o = {}) => rpc(null, 'quote_order', C.id, { plan_id: C[o.plan || 'planB'], sub_plan_id: C[o.sub || (o.plan === 'planC' ? 'subC' : 'subB')], qty: o.qty || 1,
  ...(o.team ? { team_size: o.team } : {}), player_ids: (o.players || []).map(k => (k ? C[k] : null)) });
async function duoClub(slug) {
  const C = await newClub(slug);
  await setDef(C, true);
  return C;
}
/* 不帶 team_size 下單 */
const bare = async (C, o = {}) => { const i = input(C, { ...o, date: await freshDay() }); delete i.team_size; await relaxQuota(); return rpc(o.by || C.c1, 'create_order', C.id, i); };

test('30a 升級既有資料：菜單價原封不動成為雙護價、單護未開放也沒有價錢、既有訂單一個欄位都沒變', async () => {
  await su('create database mig30');
  const c = new Client({ user: 'postgres', database: 'mig30' });
  await c.connect();
  try {
    const root = path.join(__dirname, '..'), read = f => fs.readFileSync(path.join(root, f), 'utf8');
    await c.query(read('local/00_local_shim.sql').replace(/^create role .*$/gm, ''));
    const files = fs.readdirSync(path.join(root, 'migrations')).sort();
    for (const f of files.filter(f => f < '30')) await c.query(read('migrations/' + f));
    await c.query(read('seeds/clubs.sql'));
    const uid = (await c.query("insert into auth.users (email) values ('0911999999@phone.invalid') returning id")).rows[0].id;
    await c.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: uid, role: 'authenticated' })]);
    await c.query("select join_club('lc', '舊客', null, null)");
    const lc = (await c.query("select id from clubs where slug = 'lc'")).rows[0].id;
    const method = (await c.query("insert into payment_methods (club_id, name) values ($1, '轉帳') returning id", [lc])).rows[0].id;
    const it = (await c.query("select id, plan_id from sub_plans where id = md5('lc:item:05')::uuid")).rows[0];
    for (const team of [1, 2]) await c.query('select create_order($1, $2)', [lc, { plan_id: it.plan_id, sub_plan_id: it.id, qty: 1, team_size: team, player_ids: [], date: await day(2 + team), start: '18:00', pay_method_id: method }]);
    const snap = async () => {
      const out = {};
      for (const [t, order] of [['orders', 'id'], ['order_bills', 'order_id'], ['order_slots', 'order_id, idx'], ['order_finance', 'order_id'], ['slot_finance', 'order_id, idx']]) out[t] = (await c.query(`select * from ${t} order by ${order}`)).rows;
      out.subs = (await c.query('select id, price, price_duo, allow_duo from sub_plans order by id')).rows;
      out.orders.forEach(o => { delete o.quota_sub; delete o.quota_group; delete o.tier_count; });   // 33（回填限購用）、37（體驗單旗標）新增的欄位，舊欄位不能變
      return out;
    };
    const before = await snap();
    assert.equal(before.orders.length, 2);
    for (const f of files.filter(f => f >= '30')) await c.query(read('migrations/' + f));
    assert.deepEqual(await snap(), before);
    assert.deepEqual((await c.query('select distinct allow_solo, price_solo from sub_plans')).rows, [{ allow_solo: false, price_solo: null }]);
    assert.deepEqual((await c.query('select distinct default_duo from club_settings')).rows, [{ default_duo: true }]);
    const quote = async team => (await c.query('select quote_order($1, $2) q', [lc, { plan_id: it.plan_id, sub_plan_id: it.id, ...(team ? { team_size: team } : {}) }])).rows[0].q;
    const q = await quote();
    assert.deepEqual([q.team_size, q.amounts, q.due], [2, [300, 300], 600], '原菜單價 $600 就是雙護價');
    await assert.rejects(quote(1), SOLO_MSG);
  } finally { await c.end(); }
});

test('30b 預設雙護：沒勾可單護的下不了單護（顧客、客服、老闆都一樣）；勾了照單護價；雙護分法不變', async () => {
  const C = await duoClub('duo-b'), count = async () => (await one('select count(*)::int n from orders where club_id = $1', [C.id])).n;
  const cust = await cid(C, C.c1);
  /* subB：price 600 是雙護價；原本的 price_duo 1080 不再使用 */
  for (const sub of ['subB', 'subSolo']) {
    await rejects(order(C, { sub, team: 1 }), SOLO_MSG, sub + ' 顧客');
    for (const by of [C.cs, C.owner]) await rejects(order(C, { sub, team: 1, by, extra: { customer_id: cust } }), SOLO_MSG, sub + ' 員工');
    await rejects(q30(C, { sub, team: 1 }), SOLO_MSG, sub + ' 試算');
  }
  assert.equal(await count(), 0);
  const a = await bare(C, { players: ['p1'] });
  assert.deepEqual([(await O(a.id)).team_size, (await slots(a.id)).map(s => [s.amount, s.designate_fee]), a.due], [2, [[450, 150], [300, 0]], 750], '指定費照舊');
  const odd = await newSub(C, '奇數', { price: 1001 });
  C.odd = odd;
  assert.deepEqual((await q30(C, { sub: 'odd' })).amounts, [501, 500]);
  assert.equal((await q30(C, { qty: 2 })).due, 1200);

  await rejects(as(C.owner, 'update sub_plans set allow_solo = true where id = $1', [C.subB]), /請填單護價/);
  await rejects(as(C.owner, 'update sub_plans set price_solo = 0 where id = $1', [C.subB]), /price_solo/);
  for (const uid of [C.cs, C.acct, C.c1, C.p1u]) await as(uid, 'update sub_plans set allow_solo = true, price_solo = 1 where id = $1', [C.subB]).catch(() => {});
  assert.equal((await one('select allow_solo a from sub_plans where id = $1', [C.subB])).a, false, '只有老闆能改');
  await allowSolo(C, 'subB', 420);
  const solo = await order(C, { team: 1, players: ['p1'], addons: [C.addon], extra: { expected_total: 420 + 150 + 50 } });
  assert.deepEqual([(await O(solo.id)).team_size, (await slots(solo.id)).map(s => s.amount), solo.due], [1, [570], 620]);
  assert.equal((await order(C, { team: 1, by: C.cs, extra: { customer_id: cust } })).due, 420);
  assert.equal((await q30(C, { team: 1, qty: 3 })).due, 1260);
  assert.equal((await q30(C)).due, 600, '沒帶人數仍是雙護');
  assert.equal((await bare(C)).due, 600);
  /* 儲值付款、搶單大廳兩個空位照常 */
  const u = await member(C, 'customer', '儲值客');
  await topup(C, u, 1000, 0);
  const w = await order(C, { team: 2, by: u, extra: { pay_with_wallet: true } });
  assert.equal((await O(w.id)).received, 600);
  const hall = await order(C, { team: 2 });
  await rpc(C.owner, 'post_to_hall', hall.id, 0, '', false);
  assert.deepEqual((await slots(hall.id)).map(s => s.amount), [300, 300]);
  await allowSolo(C, 'subB', 420, false);
  await rejects(order(C, { team: 1 }), SOLO_MSG, '取消勾選後又擋下');
  assert.equal((await O(solo.id)).due, 620, '舊單不變');
});

test('30c 計時單：預設兩位＝兩人時薪相加 × 時數；勾了可單護才能一位，不需要單護價', async () => {
  const C = await duoClub('duo-c');
  await as(C.owner, 'update sub_plans set allow_duo = false where id = $1', [C.subC]);   // 原本沒開雙護的計時單也一樣預設兩位
  const q = await q30(C, { plan: 'planC', qty: 2, players: ['p1'] });
  assert.deepEqual([q.team_size, q.amounts, q.due], [2, [900, 600], 1500]);
  assert.deepEqual((await q30(C, { plan: 'planC', qty: 2, players: ['p1', 'p9'] })).amounts, [900, 960]);
  await rejects(order(C, { plan: 'planC', team: 1 }), SOLO_MSG);
  await allowSolo(C, 'subC', null);
  assert.equal((await order(C, { plan: 'planC', team: 1, players: ['p1'], qty: 2 })).due, 900);
  assert.equal((await order(C, { plan: 'planC', team: 2 })).due, 600);
});

test('30d default_duo 關閉＝原本行為；雙人單功能關閉時一律單人且不看 default_duo；別家不受影響', async () => {
  const C = await duoClub('duo-d'), D = await duoClub('duo-d-other');
  await allowSolo(C, 'subB', 420);
  await setDef(C, false);
  const legacy = async () => {
    const one_ = await q30(C), two = await q30(C, { team: 2 }), no = await q30(C, { sub: 'subSolo', team: 2 });
    return [one_.team_size, one_.due, two.team_size, two.amounts, no.team_size, no.due];
  };
  assert.deepEqual(await legacy(), [1, 600, 2, [540, 540], 1, 199], '預設單人、雙護收雙護總價、不開放雙人的照舊');
  assert.equal((await bare(C)).due, 600);
  assert.equal((await order(D, { team: 2 })).due, 600);
  await rejects(order(D, { team: 1 }), SOLO_MSG, '別家仍是預設雙護');
  await setDef(C, true);
  await setF(C, 'duo', false);
  for (const o of [await q30(C), await q30(C, { team: 1 })]) assert.deepEqual([o.team_size, o.due], [1, 600]);
  assert.equal((await bare(C)).due, 600);
  assert.equal((await order(C, { team: 1 })).due, 600);
  await rejects(order(C, { team: 2 }), /本店目前不開放雙人單/);
  await setF(C, 'duo', true);
  await rejects(order(C, { sub: 'subSolo', team: 1 }), SOLO_MSG);
  assert.equal((await q30(D)).team_size, 2);
  /* 只有該店老闆能改 */
  for (const uid of [C.cs, C.acct, C.c1, D.owner]) await as(uid, 'update club_settings set default_duo = false where club_id = $1', [C.id]).catch(() => {});
  assert.equal((await one('select default_duo v from club_settings where club_id = $1', [C.id])).v, true);
});

test('30e 限時特價：只換雙護價；單護收單護價、不占名額', async () => {
  const C = await duoClub('duo-e');
  await allowSolo(C, 'subB', 420);
  await rejects(saveFlash(C, 'subB', { price: 600 }), /要比原價/);
  const id = await saveFlash(C, 'subB', { price: 500, quota: 1 });
  const solo = await order(C, { team: 1, extra: { expected_total: 420 } });
  assert.deepEqual([solo.due, (await bill(solo.id)).flash_sale_id], [420, null]);
  assert.equal((await q30(C, { team: 1 })).flash, null);
  const q = await q30(C);
  assert.deepEqual([q.due, q.amounts, q.flash.unit_price, q.flash.list_unit_price], [500, [250, 250], 500, 600]);
  const duo = await order(C, { team: 2, extra: { expected_total: 500 } });
  assert.deepEqual([duo.due, (await bill(duo.id)).flash_sale_id], [500, id]);
  assert.equal((await q30(C)).due, 600, '名額用完回雙護原價');
});

/* ================= 31 開放給老闆調整的規則 ================= */
const setRules = (C, r, by) => as(by || C.owner, 'update club_settings set rules = $2 where club_id = $1 returning 1', [C.id, JSON.stringify(r)]);
const rulesPair = async slug => [await newClub(slug), await newClub(slug + '-other')];
/* 走真實的下單流程（不改 by_staff），日期可指定 */
const place = async (C, o = {}, by) => rpc(by || C.c1, 'create_order', C.id, input(C, { ...o, date: o.date || await freshDay() }));
const staffExtra = { extra: { customer_nick: '來客', customer_phone: '0933000222' } };
const paidUp = (C, id) => rpc(C.acct, 'confirm_payment', id);

test('31a 規則設定：預設空白、只有該店老闆能改、型別與範圍由資料庫檢查', async () => {
  const [C, D] = await rulesPair('r31a');
  assert.deepEqual((await one('select rules from club_settings where club_id = $1', [C.id])).rules, {});
  for (const uid of [C.cs, C.acct, C.p1u, C.c1, D.owner]) assert.equal((await setRules(C, { unpaid_max: 1 }, uid)).length, 0);
  await rejects(as(null, "update club_settings set rules = '{}' where club_id = $1", [C.id]), DENIED, 'anon');
  for (const bad of [{ nope: 1 }, { qty_max_customer: 0 }, { qty_max_customer: 51 }, { qty_max_customer: '8' }, { qty_max_customer: 2.5 }, { unpaid_max: -1 },
    { relay_max: 5 }, { relay_max: 1 }, { cs_refund: 'true' }, { order_prefix: 'ABCDE' }, { order_prefix: '<b>' }, { notify_new_order: [] }, { notify_payment: ['player'] },
    { extend_choices: [] }, { extend_choices: [481] }, { tip_choices: [0] }, { tip_min: 500, tip_max: 100 }, { issue_hours: 0 }, { self_cancel_hours: 169 }, []])
    await rejects(setRules(C, bad), /規則/, JSON.stringify(bad));
  assert.equal((await setRules(C, { unpaid_max: 0, order_prefix: '', tip_max: 0 })).length, 1);
  for (const fn of ['rule', 'rule_int']) await rejects(as(C.owner, `select app.${fn}($1, 'unpaid_max')`, [C.id]), DENIED, fn);
});

test('31b 一張單最多幾單／小時：顧客與員工代建分開；預設 8／12；別家不受影響', async () => {
  const [C, D] = await rulesPair('r31b');
  await rejects(place(C, { qty: 9 }), /最多 8/);
  await rejects(place(C, { qty: 13, ...staffExtra }, C.cs), /最多 12/);
  assert.ok((await place(C, { qty: 8 })).id);
  await setRules(C, { qty_max_customer: 2, qty_max_staff: 20 });
  await rejects(place(C, { qty: 3 }), /一張單最多 2/);
  assert.ok((await place(C, { qty: 2 })).id);
  assert.ok((await place(C, { qty: 20, ...staffExtra }, C.cs)).id);
  assert.ok((await place(D, { qty: 8 })).id);
  await rejects(place(D, { qty: 13, ...staffExtra }, D.cs), /最多 12/);
});

test('31c 未付款訂單上限：預設 3、可改、0＝不限；別家不受影響', async () => {
  const [C, D] = await rulesPair('r31c');
  for (let i = 0; i < 3; i++) await place(C);
  await rejects(place(C), /已經有 3 筆尚未完成付款/);
  await setRules(C, { unpaid_max: 4 });
  await place(C);
  await rejects(place(C), /已經有 4 筆/);
  await setRules(C, { unpaid_max: 0 });
  await place(C); await place(C);
  for (let i = 0; i < 3; i++) await place(D);
  await rejects(place(D), /已經有 3 筆/);
});

test('31d 可預約天數與最少提前時間：只限顧客自己下單；預設不限；別家不受影響', async () => {
  const [C, D] = await rulesPair('r31d');
  const far = await day(40), near = await day(3);
  assert.ok((await place(C, { date: far })).id, '預設不限天數');
  await setRules(C, { booking_days: 5 });
  await rejects(place(C, { date: await day(5) }), /只開放預約 5 天內/);
  assert.ok((await place(C, { date: await day(4) })).id);
  assert.ok((await place(C, { date: far, ...staffExtra }, C.cs)).id, '客服代客下單不受限');
  assert.ok((await place(D, { date: far })).id);
  await relaxQuota();
  await setRules(C, { min_lead_minutes: 10080 });
  await rejects(place(C, { date: near, start: '19:00' }), /至少要提前 10080 分鐘/);
  assert.ok((await place(C, { date: await day(9) })).id);
  assert.ok((await place(C, { date: near, start: '20:00', ...staffExtra }, C.cs)).id);
  assert.ok((await place(D, { date: near, start: '19:00' })).id);
});

test('31e 訂單編號開頭與通知對象：預設 A、新訂單通知客服與老闆、付款回報通知會計與老闆', async () => {
  const [C, D] = await rulesPair('r31e');
  const got = async (X, id, has) => {
    const out = [];
    for (const k of ['cs', 'acct', 'owner']) if ((await noticesOf(X[k], id)).some(t => t.includes(has))) out.push(k);
    return out;
  };
  const a = await place(C);
  assert.match(a.order_no, /^A\d{8}-/);
  assert.deepEqual(await got(C, a.id, '新訂單'), ['cs', 'owner']);
  await rpc(C.c1, 'report_payment', a.id, '末五碼 12345');
  assert.deepEqual(await got(C, a.id, '回報'), ['acct', 'owner']);
  await setRules(C, { order_prefix: 'LC', notify_new_order: ['accountant'], notify_payment: ['cs'] });
  const b = await place(C);
  assert.match(b.order_no, /^LC\d{8}-/);
  assert.deepEqual(await got(C, b.id, '新訂單'), ['acct']);
  await rpc(C.c1, 'report_payment', b.id, '末五碼 12345');
  assert.deepEqual(await got(C, b.id, '回報'), ['cs']);
  const d = await place(D);
  assert.match(d.order_no, /^A\d{8}-/);
  assert.deepEqual(await got(D, d.id, '新訂單'), ['cs', 'owner']);
});

test('31f 結單後回報問題的時限與次數：預設 72 小時、3 次', async () => {
  const [C, D] = await rulesPair('r31f');
  await su('update club_settings set customer_confirm_required = false where club_id in ($1, $2)', [C.id, D.id]);   // 回報問題只在「回報即結單」時有
  const closed = async (X, hoursAgo) => {
    const o = await order(X);
    await rpc(X.cs, 'assign_slot', o.id, 0, X.p1);
    await rpc(X.cs, 'set_order_status', o.id, '已結單');
    await su('update orders set closed_at = now() - make_interval(hours => $2) where id = $1', [o.id, hoursAgo]);
    return o.id;
  };
  const late = await closed(C, 73);
  await rejects(rpc(C.c1, 'report_issue', late, 'x'), /超過 72 小時/);
  await setRules(C, { issue_hours: 100, issue_max: 1 });
  await rpc(C.c1, 'report_issue', late, '少打一局');
  await rejects(rpc(C.c1, 'report_issue', late, '再一次'), /已經回報過了/);
  const other = await closed(D, 73);
  await rejects(rpc(D.c1, 'report_issue', other, 'x'), /超過 72 小時/);
  const fresh = await closed(D, 1);
  for (let i = 0; i < 3; i++) await rpc(D.c1, 'report_issue', fresh, '第' + i);
  await rejects(rpc(D.c1, 'report_issue', fresh, '第 4'), /已經回報過了/);
});

test('31g 顧客自行取消的期限：預設不限；設了之後太接近開始時間要找客服；員工不受限', async () => {
  const [C, D] = await rulesPair('r31g');
  const soon = id => su("update orders set starts_at = now() + interval '2 hours', ends_at = now() + interval '3 hours' where id = $1", [id]);
  const a = await order(C); await soon(a.id);
  await rpc(C.c1, 'cancel_order', a.id);                      // 預設：可以
  await setRules(C, { self_cancel_hours: 24 });
  const b = await order(C); await soon(b.id);
  await rejects(rpc(C.c1, 'cancel_order', b.id), /開始前 24 小時內不能自行取消/);
  await rpc(C.cs, 'cancel_order', b.id);
  const c = await order(C, { date: await day(30) });
  await rpc(C.c1, 'cancel_order', c.id);
  const d = await order(D); await soon(d.id);
  await rpc(D.c1, 'cancel_order', d.id);
});

test('31h 客服取消已結單／退款並取消：預設只有老闆；打開後客服可以，但不能處理自己接的單', async () => {
  const [C, D] = await rulesPair('r31h');
  const make = async (X, key, close) => {
    const o = await order(X);
    await paidUp(X, o.id);
    await rpc(X.owner, 'assign_slot', o.id, 0, X[key]);
    if (close) await rpc(X.cs, 'set_order_status', o.id, '已結單');
    return o.id;
  };
  const open = await make(C, 'p1'), closed = await make(C, 'p9', true);
  await rejects(rpc(C.cs, 'cancel_order', closed), DENIED, '預設客服不能取消已結單');
  for (const fn of ['refund_preview', 'refund_and_cancel']) await rejects(rpc(C.cs, fn, open), DENIED, fn);
  await setRules(C, { cs_refund: true });
  await rejects(rpc(C.cs, 'refund_and_cancel', closed, ''), DENIED, '只開退款：已結單仍要 cs_cancel_closed');
  assert.equal((await O(closed)).status, '已結單', '整筆退回，什麼都沒改');
  assert.equal((await O(closed)).pay_status, '已收款');
  await rpc(C.cs, 'refund_preview', open);
  await rpc(C.cs, 'refund_and_cancel', open, '顧客不打了');
  const r = await O(open);
  assert.deepEqual([r.status, r.pay_status, r.received], ['已取消', '已退款', 0]);
  assert.match(r.note, /已退款，原收/);
  for (const uid of [C.acct, C.p1u, C.c1, D.cs]) await rejects(rpc(uid, 'refund_and_cancel', closed, ''), DENIED);
  await setRules(C, { cs_refund: true, cs_cancel_closed: true });
  await rpc(C.cs, 'refund_and_cancel', closed, '');
  assert.deepEqual([(await O(closed)).status, (await O(closed)).pay_status], ['已取消', '已退款']);
  /* 客服自己接的單仍不能自己處理 */
  const both = await member(C, 'customer', '兼任客服');
  await player(C, 'p4', '蜂醫', 600, 300, null, both);
  await rpc(C.owner, 'set_member_roles', C.id, both, ['customer', 'cs', 'player'], C.p4);
  const mine = await make(C, 'p4', false);
  await rpc(C.owner, 'set_order_status', mine, '已結單');
  await rejects(rpc(both, 'cancel_order', mine), /自己/);
  await rejects(rpc(both, 'refund_and_cancel', mine, ''), /自己/);
  const d = await make(D, 'p1', true);
  await rejects(rpc(D.cs, 'cancel_order', d), DENIED, '別家不受影響');
  await rejects(rpc(D.cs, 'refund_and_cancel', d, ''), DENIED);
});

test('31i 接力人數上限：預設 4；別家不受影響', async () => {
  const [C, D] = await rulesPair('r31i');
  const go = async X => {
    await player(X, 'p4', '蜂醫', 600, 300, null);
    const o = await order(X, { players: ['p1'] });
    await paidUp(X, o.id);
    return o.id;
  };
  const a = await go(C), b = await go(D);
  await setRules(C, { relay_max: 2 });
  await rpc(C.cs, 'add_relay', a, 0, C.p9, '');
  await rejects(rpc(C.cs, 'add_relay', a, 0, C.p4, ''), /最多 2 位打手接力/);
  await rpc(D.cs, 'add_relay', b, 0, D.p9, '');
  await rpc(D.cs, 'add_relay', b, 0, D.p4, '');
});

test('31j 打手能不能退單、看不看得到顧客聯絡方式、回報要不要截圖', async () => {
  const [C, D] = await rulesPair('r31j');
  const go = async X => {
    const o = await order(X, { players: ['p1'] });
    await paidUp(X, o.id);
    return o.id;
  };
  const contact = async (X, id) => (await as(X.p1u, 'select * from order_contact($1)', [id]))[0];
  const a = await go(C), a2 = await go(D);
  assert.ok((await contact(C, a)).game_id && (await contact(C, a)).line_id);
  await rpc(C.p1u, 'start_order', a);
  await rejects(rpc(C.p1u, 'report_done', a, '1 單', '', []), /至少上傳 1 張/);
  await setRules(C, { player_can_quit: false, player_sees_contact: false, report_shot_required: false });
  assert.deepEqual([(await contact(C, a)).game_id, (await contact(C, a)).line_id], [null, null]);
  assert.ok((await as(C.cs, 'select * from order_contact($1)', [a]))[0].game_id, '客服照舊看得到');
  await rejects(rpc(C.p1u, 'report_done', a, '1 單', '', ['../x']), /截圖路徑/);
  await rpc(C.p1u, 'report_done', a, '1 單', '', []);
  const q = await go(C);
  await rejects(rpc(C.p1u, 'withdraw_slot', q), /不開放打手自行退單/);
  assert.ok((await contact(D, a2)).game_id);
  await rpc(D.p1u, 'start_order', a2);
  await rejects(rpc(D.p1u, 'report_done', a2, '1 單', '', []), /至少上傳 1 張/);
  const q2 = await go(D);
  await rpc(D.p1u, 'withdraw_slot', q2);
});

test('31k 逾時鎖定的打手能不能被顧客指定：預設不行；打開後顧客可以、客服指派照舊擋', async () => {
  const [C, D] = await rulesPair('r31k');
  await cleanDue();
  const lock = async X => { const o = await running(X, 'p1'); await endedAgo(o.id, 45); };
  await lock(C); await lock(D);
  const blocked = /這位打手目前無法預約/, theirs = /這位打手有逾時未回報/;
  await rejects(order(C, { players: ['p1'] }), blocked);
  await setRules(C, { locked_pickable: true });
  assert.ok((await order(C, { players: ['p1'] })).id);
  const spare = await order(C);
  await rejects(rpc(C.cs, 'assign_slot', spare.id, 0, C.p1), theirs);
  await rpc(C.cs, 'post_to_hall', spare.id, 0, '', false);
  await rejects(rpc(C.p1u, 'claim_slot', spare.id), /你有逾時未回報/);
  await rejects(order(D, { players: ['p1'] }), blocked);
  await cleanDue();
});

test('31l 小費上下限：預設不限（照舊）；設了以整筆金額判斷；別家不受影響', async () => {
  const [C, D] = await rulesPair('r31l');
  const closed = async X => {
    const o = await order(X, { players: ['p1'] });
    await paidUp(X, o.id);
    await rpc(X.cs, 'set_order_status', o.id, '已結單');
    return o.id;
  };
  const a = await closed(C), b = await closed(D);
  assert.ok(await rpc(C.c1, 'add_tip', a, [1], C.method, 'x'));
  await setRules(C, { tip_min: 50, tip_max: 500 });
  await rejects(rpc(C.c1, 'add_tip', a, [49], C.method, 'x'), /小費最少 \$50/);
  await rejects(rpc(C.c1, 'add_tip', a, [501], C.method, 'x'), /小費最多 \$500/);
  assert.ok(await rpc(C.c1, 'add_tip', a, [500], C.method, 'x'));
  assert.ok(await rpc(D.c1, 'add_tip', b, [1], D.method, 'x'));
  assert.ok(await rpc(D.c1, 'add_tip', b, [5000], D.method, 'x'));
});

test('31m 最精簡整合（只靠開關）：下單→客服派單→會計收款→客服直接結單（打手不用登入、不用截圖）→薪資有分潤', async () => {
  const C = await newClub('minimal');
  await su(`update club_settings set ${['hall', 'wallet', 'tips', 'ratings', 'flash', 'relay', 'overdue', 'designate', 'self_cancel'].map(k => `feat_${k} = false`).join(', ')},
    payment_report_enabled = false, customer_confirm_required = false, default_duo = false where club_id = $1`, [C.id]);
  const run = async (by, extra, payFirst) => {
    const o = await order(C, { by, extra });
    if (payFirst) await rpc(C.acct, 'confirm_payment', o.id);
    await rejects(rpc(C.cs, 'set_order_status', o.id, '已結單'), /請先指派打手/);
    await rpc(C.cs, 'assign_slot', o.id, 0, C.p1);
    await rejects(rpc(C.acct, 'set_order_status', o.id, '已結單'), DENIED, '會計不能結單');
    await rpc(C.cs, 'set_order_status', o.id, '已結單');
    if (!payFirst) await rpc(C.acct, 'confirm_payment', o.id);   // 先結單、後收款也算得到分潤
    assert.equal((await O(o.id)).status, '已結單');
    return (await slots(o.id))[0].player_share;
  };
  await rejects(rpc(C.c1, 'report_payment', (await order(C)).id, 'x'), /回報/);
  const a = await run(C.c1, undefined, true);
  const b = await run(C.cs, { customer_nick: '來客', customer_phone: '0933000333' }, false);
  assert.ok(a > 0 && b > 0);
  const pay = await as(C.acct, 'select * from payroll($1,$2)', [C.id, await month()]);
  assert.equal(pay.find(r => r.player_id === C.p1).total, a + b);
  /* 打手連帳號都沒有（只建名冊資料）也走得完、算得到薪資 */
  const bare = (await as(C.owner, 'insert into players (club_id, name, hourly_rate, designate_fee, shifts) values ($1,$2,300,0,$3) returning id', [C.id, '沒帳號', ALL_WEEK]))[0].id;
  const o = await order(C);
  await rpc(C.acct, 'confirm_payment', o.id);
  await rpc(C.cs, 'assign_slot', o.id, 0, bare);
  await rpc(C.cs, 'set_order_status', o.id, '已結單');
  const share = (await slots(o.id))[0].player_share;
  assert.ok(share > 0);
  assert.equal((await as(C.acct, 'select * from payroll($1,$2)', [C.id, await month()])).find(r => r.player_id === bare).total, share);
});

test('32a 顧客改自己的資料：只改得到自己、這一家；可清空；不能等於密碼；稽核不含暱稱', async () => {
  const C = await newClub('selfedit'), D = await newClub('selfedit2');
  C.c2 = await member(C, 'customer', '顧客乙');
  await rpc(C.c1, 'join_club', D.slug, '別家暱稱', 'D-GAME', 'D-LINE');
  const row = (club, uid) => one('select nick, game_id, line_id, phone from customers where club_id = $1 and user_id = $2', [club, uid]);
  const before = await row(D.id, C.c1), other = await row(C.id, C.c2);
  await rpc(C.c1, 'update_my_customer', C.id, '  新暱稱 ', 'G-2', 'L-2');
  assert.deepEqual([(await row(C.id, C.c1)).nick, (await row(C.id, C.c1)).game_id], ['新暱稱', 'G-2']);
  await rpc(C.c1, 'update_my_customer', C.id, '新暱稱', '', '');
  const cleared = await row(C.id, C.c1);
  assert.deepEqual([cleared.game_id, cleared.line_id], ['', '']);
  await rpc(C.c1, 'join_club', C.slug);   // 下次登入不會把清掉的欄位填回來
  assert.deepEqual(await row(C.id, C.c1), cleared);
  assert.deepEqual(await row(D.id, C.c1), before, '別家不變');
  assert.deepEqual(await row(C.id, C.c2), other, '別人不變');
  await rejects(rpc(C.c1, 'update_my_customer', C.id, '  ', '', ''), /請填暱稱/);
  await rejects(rpc(C.c1, 'update_my_customer', C.id, null, '', ''), /請填暱稱/);
  await rejects(rpc(C.c1, 'update_my_customer', C.id, 'x'.repeat(31), '', ''), /最多 30/);
  await setPassword(C.c1, 'secret-pass-1');
  for (const args of [['secret-pass-1', '', ''], ['ok', 'secret-pass-1', ''], ['ok', '', ' secret-pass-1 ']])
    await rejects(rpc(C.c1, 'update_my_customer', C.id, ...args), /不能和密碼一樣/);
  const cid = (await one('select id from customers where club_id = $1 and user_id = $2', [C.id, C.c2])).id;
  await rejects(rpc(C.c1, 'update_customer', cid, '駭', '', ''), DENIED, '顧客改別人');
  await rejects(rpc(F.B.c1, 'update_my_customer', C.id, '外人', '', ''), DENIED, '不是成員');
  await rejects(rpc(null, 'update_my_customer', C.id, '外人', '', ''), DENIED, '未登入');
  await rejects(as(C.c1, "select app.update_customer_core($1, 'x', '', '', true)", [cid]), DENIED, '內部函式');
  const log = await su("select actor_id, target_id, detail from account_audit where club_id = $1 and action = 'update_customer'", [C.id]);
  assert.ok(log.length >= 2 && log.every(x => x.actor_id === C.c1 && x.target_id === C.c1 && !x.detail.includes('新暱稱')));
});

test('32b 老闆換顧客手機號碼：只有老闆；重複與員工帳號拒絕；兩家 customers 都換；訂單與餘額不動；稽核只有末三碼', async () => {
  const C = await newClub('phonea'), D = await newClub('phoneb');
  C.c2 = await member(C, 'customer', '顧客乙');
  // 共用的 user() 序號超過兩位數後不是合法手機號碼，這裡換成 10 碼的
  await su("update auth.users set email = '0987111001@phone.invalid' where id = $1", [C.c1]);
  await su("update auth.users set email = '0987111002@phone.invalid' where id = $1", [C.c2]);
  await rpc(C.c1, 'join_club', D.slug, '顧客', 'g', null);
  await su("insert into auth.identities (user_id, provider, provider_id, identity_data) select id, 'email', id::text, jsonb_build_object('sub', id, 'email', email) from auth.users where id = $1", [C.c1]);
  const email = async uid => (await one('select email from auth.users where id = $1', [uid])).email;
  const old = (await email(C.c1)).split('@')[0];
  const o = await order(C);
  await rpc(C.owner, 'staff_topup', C.id, (await one('select id from customers where club_id = $1 and user_id = $2', [C.id, C.c1])).id, null, 500, 0, null, '', null);
  const snap = async () => ({ orders: await su('select id, customer_id from orders where club_id = $1 order by id', [C.id]),
    wallet: await su('select customer_id, principal, bonus from wallets where club_id = $1', [C.id]), pass: (await one('select encrypted_password p from auth.users where id = $1', [C.c1])).p });
  const before = await snap();
  const walkin = (await one("insert into customers (club_id, phone, nick) values ($1, '0987000111', '來客') returning id", [C.id])).id;
  for (const uid of [C.cs, C.acct, C.c1, C.c2, D.owner, C.p1u])
    await rejects(rpc(uid, 'change_account_phone', C.id, C.c1, '0987000111'), DENIED, '非本店老闆');
  await rejects(rpc(C.owner, 'change_account_phone', C.id, D.c1, '0987000111'), DENIED, '不是本店成員');
  await rejects(rpc(C.owner, 'change_account_phone', C.id, C.c1, '12345'), /09 開頭/);
  await rejects(rpc(C.owner, 'change_account_phone', C.id, C.c1, old), /和目前的號碼一樣/);
  await rejects(rpc(C.owner, 'change_account_phone', C.id, C.c1, (await email(C.c2)).split('@')[0]), /已經有人註冊/);
  for (const uid of [C.cs, C.acct, C.owner, C.p1u])
    await rejects(rpc(C.owner, 'change_account_phone', C.id, uid, '0987000111'), /員工帳號/);
  await rpc(D.owner, 'set_member_roles', D.id, C.c1, ['customer', 'cs'], null);
  await rejects(rpc(C.owner, 'change_account_phone', C.id, C.c1, '0987000111'), /員工帳號/, '別家的員工');
  await rpc(D.owner, 'set_member_roles', D.id, C.c1, ['customer'], null);
  assert.equal(await email(C.c1), `${old}@phone.invalid`, '被拒的都沒改到');

  await rpc(C.owner, 'change_account_phone', C.id, C.c1, '+886 987-000-111');
  assert.equal(await email(C.c1), '0987000111@phone.invalid');
  const ident = await one('select email, identity_data ->> \'email\' e, provider_id from auth.identities where user_id = $1', [C.c1]);
  assert.deepEqual([ident.email, ident.e, ident.provider_id], ['0987000111@phone.invalid', '0987000111@phone.invalid', C.c1]);
  assert.deepEqual((await su('select phone from customers where user_id = $1', [C.c1])).map(x => x.phone), ['0987000111', '0987000111']);
  assert.equal((await one('select user_id, phone from customers where id = $1', [walkin])).user_id, null, '來客不自動合併');
  assert.deepEqual(await snap(), before);
  assert.ok((await su('select 1 from orders where id = $1', [o.id])).length);
  await rpc(C.c1, 'join_club', C.slug);
  assert.equal((await one('select phone from customers where club_id = $1 and user_id = $2', [C.id, C.c1])).phone, '0987000111');
  const log = await su("select * from account_audit where club_id = $1 and action = 'change_phone'", [C.id]);
  assert.equal(log.length, 1);
  assert.deepEqual([log[0].actor_id, log[0].target_id, log[0].detail], [C.owner, C.c1, `末三碼 ${old.slice(-3)} → 111`]);
});

/* ================= 33 每個帳號限購、特價每帳號次數、背景音樂儲存 ================= */
const custId = async (C, uid) => (await one('select id from customers where club_id = $1 and user_id = $2', [C.id, uid])).id;
/* 指定「現在」來問能不能買；時間一律寫台北時間 */
const tpe = t => `${t}+08:00`;
const reasonAt = async (C, sub, at, qty = 1, uid = C.c1) => (await one('select app.limit_reason($1, $2, $3, false, $4) r', [await custId(C, uid), sub, qty, tpe(at)])).r;
const statusAt = async (C, sub, at) => (await one('select app.limit_status($1, $2, $3) s', [await custId(C, C.c1), sub, tpe(at)])).s;
const placedAt = (id, at) => su('update orders set created_at = $2 where id = $1', [id, tpe(at)]);
const limitSub = async (C, name, count, period, extra = {}) => newSub(C, name, { limit_count: count, limit_period: period, ...extra });
const buySub = async (C, sub, uid = C.c1, qty = 1, extra = {}) => { await relaxQuota(); return rpc(uid, 'create_order', C.id, input(C, { qty, date: await freshDay(), extra: { sub_plan_id: sub, ...extra } })); };
const quoteSub = (C, sub, uid = C.c1, extra = {}) => rpc(uid, 'quote_order', C.id, { plan_id: C.planB, sub_plan_id: sub, ...extra });

test('33a 升級既有資料：首單體驗＝每帳號 1 次、每月限一單（同組）行為不變；舊訂單其他欄位不動', async () => {
  await su('create database mig33');
  const c = new Client({ user: 'postgres', database: 'mig33' });
  await c.connect();
  try {
    const root = path.join(__dirname, '..'), read = f => fs.readFileSync(path.join(root, f), 'utf8');
    await c.query(read('local/00_local_shim.sql').replace(/^create role .*$/gm, ''));
    const files = fs.readdirSync(path.join(root, 'migrations')).sort();
    for (const f of files.filter(f => f < '33')) await c.query(read('migrations/' + f));
    await c.query(read('seeds/clubs.sql'));
    const lc = (await c.query("select id from clubs where slug = 'lc'")).rows[0].id;
    await c.query('update club_settings set default_duo = false');
    const method = (await c.query("insert into payment_methods (club_id, name) values ($1, '轉帳') returning id", [lc])).rows[0].id;
    const item = async k => (await c.query('select id, plan_id, price from sub_plans where id = md5($1)::uuid', ['lc:item:' + k])).rows[0];
    const [first, m1, m2, plain, later] = [await item('01'), await item('02'), await item('03'), await item('05'), await item('06')];
    /* 和「每月限一單」用了同一個組名的「每人限一單」項目：原本各算各的 */
    const odd = await item('07');
    await c.query("update sub_plans set limit_kind = 'once_per_customer', limit_group = 'trial' where id = $1", [odd.id]);
    const login = async (phone, nick) => {
      const uid = (await c.query('insert into auth.users (email) values ($1) returning id', [phone + '@phone.invalid'])).rows[0].id;
      await c.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: uid, role: 'authenticated' })]);
      await c.query("select join_club('lc', $1, null, null)", [nick]);
      return uid;
    };
    let n = 0;
    const buy = async (it, qty = 1) => (await c.query('update orders set by_staff = true'), await c.query('select create_order($1, $2) r', [lc, { plan_id: it.plan_id, sub_plan_id: it.id, qty, player_ids: [], date: await day(3 + n++), start: '18:00', pay_method_id: method }])).rows[0].r;
    const as33 = uid => c.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: uid, role: 'authenticated' })]);
    const a = await login('0911333001', '甲'), b = await login('0911333002', '乙');
    await as33(a); await buy(first); await buy(m1); await buy(plain);
    await buy(later);                                    // 下單時還沒限購
    await c.query("update sub_plans set limit_kind = 'once_per_customer' where id = $1", [later.id]);
    await as33(b); await buy(odd);
    const old = await buy(m1);                           // 上個月的每月限一單
    await c.query("update orders set created_at = now() - interval '40 days' where id = $1", [old.id]);
    const blocked = async (uid, it) => { await as33(uid); return !(await c.query('select quote_order($1, $2) q', [lc, { plan_id: it.plan_id, sub_plan_id: it.id }])).rows[0].q.limit.available; };
    const table = async () => { const out = []; for (const uid of [a, b]) for (const it of [first, m1, m2, plain, later, odd]) out.push(await blocked(uid, it)); return out; };
    const before = await table();
    assert.deepEqual(before, [true, true, true, false, false, false, false, false, false, false, false, true], '升級前的行為');
    const snap = async () => (await c.query('select o.*, b.due from orders o join order_bills b on b.order_id = o.id order by o.id')).rows;
    const orders = await snap();
    for (const f of files.filter(f => f >= '33')) await c.query(read('migrations/' + f));
    assert.deepEqual(await table(), before, '升級後行為相同');
    assert.deepEqual((await snap()).map(({ quota_sub, quota_group, tier_count, ...rest }) => rest), orders);   // tier_count＝37 新增
    const cfg = async it => (await c.query('select limit_kind, limit_count, limit_period, limit_group, new_only from sub_plans where id = $1', [it.id])).rows[0];
    const row = (count, period, group = '') => ({ limit_kind: 'none', limit_count: count, limit_period: period, limit_group: group, new_only: false });
    assert.deepEqual(await cfg(first), row(1, 'forever'));
    assert.deepEqual(await cfg(m1), row(1, 'month', 'trial'));
    assert.deepEqual(await cfg(odd), row(1, 'forever', 'trial（永久）'));
    assert.deepEqual(await cfg(plain), row(null, 'forever'));
    /* 種子重跑不會蓋掉、也不會把限購弄回來或弄丟 */
    await c.query(read('seeds/clubs.sql'));
    assert.deepEqual(await cfg(m1), row(1, 'month', 'trial'));
    /* 原本就沒限購的項目：老闆現在開限購，之前買過的算得到 */
    await c.query('update sub_plans set limit_count = 1 where id = $1', [plain.id]);
    assert.deepEqual([await blocked(a, plain), await blocked(b, plain)], [true, false]);
  } finally { await c.end(); }
});

test('33b 限購期間：天／週（週一起算）／月／永久的邊界，台北時間；沒用完不累積', async () => {
  const C = await newClub('lim-period');
  const run = async (period, count, placed, stillBlocked, freeAt, next) => {
    const sub = await limitSub(C, period + count + Math.random(), count, period);
    const o = await buySub(C, sub);
    await placedAt(o.id, placed);
    assert.ok(await reasonAt(C, sub, stillBlocked, count), `${period} ${stillBlocked} 還在同一期`);
    assert.equal(await reasonAt(C, sub, freeAt, count), null, `${period} ${freeAt} 新的一期可以買滿 ${count} 次`);
    if (next) assert.equal((await statusAt(C, sub, stillBlocked)).used, 1);
    return sub;
  };
  await run('day', 1, '2026-03-10T00:00:00', '2026-03-10T23:59:59', '2026-03-11T00:00:00');
  await run('week', 1, '2026-03-02T00:00:00', '2026-03-08T23:59:59', '2026-03-09T00:00:00');   // 3/2 是週一、3/8 是週日
  await run('week', 1, '2026-03-08T23:59:00', '2026-03-08T23:59:59', '2026-03-09T00:00:00');
  await run('month', 1, '2026-01-31T23:59:00', '2026-01-31T23:59:59', '2026-02-01T00:00:00');
  await run('month', 1, '2026-02-01T00:00:00', '2026-02-28T23:59:59', '2026-03-01T00:00:00');
  await run('month', 1, '2026-12-15T12:00:00', '2026-12-31T23:59:59', '2027-01-01T00:00:00');
  const life = await limitSub(C, '永久', 1, 'forever');
  await placedAt((await buySub(C, life)).id, '2020-01-01T00:00:00');
  assert.equal(await reasonAt(C, life, '2030-01-01T00:00:00'), '每個帳號限購 1 次，你已經買過了');
  /* 訊息帶下次可以買的日期 */
  const m = await limitSub(C, '訊息', 1, 'month');
  await placedAt((await buySub(C, m)).id, '2026-01-20T10:00:00');
  assert.equal(await reasonAt(C, m, '2026-01-20T11:00:00'), '這個項目每月限購 1 次，你這個月已經買過了，2/1 起可以再買');
  assert.equal((await statusAt(C, m, '2026-01-20T11:00:00')).next, '2026-02-01');
  /* 不累積：上一期只用 1／3，這一期還是 3 次 */
  const three = await limitSub(C, '三次', 3, 'month');
  await placedAt((await buySub(C, three)).id, '2026-01-20T10:00:00');
  assert.equal((await statusAt(C, three, '2026-02-02T00:00:00')).remaining, 3);
  assert.ok(await reasonAt(C, three, '2026-02-02T00:00:00', 4));
  /* 真實下單：舊期間的單不擋現在 */
  const real = await limitSub(C, '實際', 1, 'day');
  const o = await buySub(C, real);
  await rejects(buySub(C, real), /這個項目每天限購 1 次，你今天已經買過了，\d+\/\d+ 起可以再買/);
  await su("update orders set created_at = created_at - interval '1 day' where id = $1", [o.id]);
  await buySub(C, real);
});

test('33c 限購：數量算次數、取消還回來、同組共用、限首次下單的新客、只有老闆能設定、別家不受影響', async () => {
  const C = await newClub('lim-qty'), D = await newClub('lim-qty2');
  const sub = await limitSub(C, '三次', 3, 'month');
  await rejects(buySub(C, sub, C.c1, 4), /這個項目每月限購 3 次，你這個月還能買 3 次，請減少數量/);
  const a = await buySub(C, sub, C.c1, 2);
  let q = (await quoteSub(C, sub, C.c1, { qty: 2 })).limit;
  assert.deepEqual([q.available, q.remaining, q.count, q.period, q.next], [false, 1, 3, 'month', null]);
  await rejects(buySub(C, sub, C.c1, 2), /還能買 1 次/);
  await buySub(C, sub, C.c1, 1);
  await rejects(buySub(C, sub), /已經買過了/);
  const mine = async () => (await rpc(C.c1, 'my_purchase_limits', C.id)).find(x => x.sub_plan_id === sub);
  assert.deepEqual([(await mine()).available, (await mine()).remaining, /^\d{4}-\d\d-01$/.test((await mine()).next)], [false, 0, true]);
  await rpc(C.c1, 'cancel_order', a.id);
  assert.deepEqual([(await mine()).available, (await mine()).remaining], [true, 2], '取消還回來');
  await buySub(C, sub, C.c1, 2);
  /* 同組共用 */
  const g1 = await limitSub(C, '組一', 2, 'forever', { limit_group: 'g' }), g2 = await limitSub(C, '組二', 2, 'forever', { limit_group: 'g' });
  await buySub(C, g1); await buySub(C, g2);
  await rejects(buySub(C, g1), /限購 2 次/);
  /* 新客限定：任何項目下過單就不算新客；取消掉就又是新客 */
  const fresh = await newSub(C, '新客', { new_only: true }), newbie = await member(C, 'customer', '新人');
  assert.equal((await quoteSub(C, fresh, newbie)).limit.available, true);
  const other = await buySub(C, C.subB, newbie);
  await rejects(buySub(C, fresh, newbie), /限首次下單的新客，你已經下過單了/);
  await rpc(newbie, 'cancel_order', other.id);
  await buySub(C, fresh, newbie);
  /* 新客限定不等於「這個項目每帳號一次」 */
  const once = await limitSub(C, '每帳號一次', 1, 'forever');
  await buySub(C, once);
  /* 別家：同一個帳號在 D 有自己的顧客資料，額度分開 */
  const dsub = await limitSub(D, '三次', 1, 'month');
  await rpc(C.c1, 'join_club', D.slug, '顧客甲', 'g', null);
  await buySub(D, dsub, C.c1);
  assert.deepEqual((await rpc(C.c1, 'my_purchase_limits', D.id)).map(x => x.sub_plan_id), [dsub]);
  assert.equal((await rpc(D.c1, 'my_purchase_limits', D.id))[0].available, true);
  /* 只有該店老闆能改；不合法的值擋下 */
  for (const uid of [C.cs, C.acct, C.c1, D.owner]) assert.equal((await as(uid, 'update sub_plans set limit_count = 9 where id = $1 returning id', [sub])).length, 0);
  await rejects(as(C.owner, 'update sub_plans set limit_count = 0 where id = $1', [sub]), /check/);
  await rejects(as(C.owner, "update sub_plans set limit_period = 'year' where id = $1", [sub]), /check/);
  await rejects(as(C.c1, 'select app.limit_status($1, $2)', [await custId(C, C.c1), sub]), DENIED, '內部函式');
});

test('33d 特價每帳號次數：用完改原價並說明原因、取消還回來、換期間重新計算、畫面金額過期要重新確認', async () => {
  const C = await newClub('flash-acct'), c2 = await member(C, 'customer', '顧客乙');
  const sub = await newSub(C, '特價', { price: 600 });
  const id = await rpc(C.owner, 'save_flash_sale', C.id, null, sub, 400, new Date(Date.now() - 3600e3).toISOString(), new Date(Date.now() + 86400e3).toISOString(), null, '', true, 1, 'forever');
  const quote = async uid => { const q = await quoteSub(C, sub, uid); return [q.due, q.flash_used_up, !!q.flash]; };
  assert.deepEqual(await quote(C.c1), [400, false, true]);
  const a = await buySub(C, sub, C.c1, 1, { expected_total: 400 });
  assert.equal(a.due, 400);
  assert.deepEqual(await quote(C.c1), [600, true, false]);
  assert.deepEqual(await quote(c2), [400, false, true], '別人不受影響');
  assert.equal((await quoteSub(C, sub, null)).due, 400, '未登入照顯示特價');
  await rejects(buySub(C, sub, C.c1, 1, { expected_total: 400 }), /你已用過本次特價，價格已更新為原價，請再確認一次/);
  assert.equal((await buySub(C, sub, C.c1, 1, { expected_total: 600 })).due, 600, '仍可下單');
  assert.equal((await buySub(C, sub)).due, 600);
  await rpc(C.c1, 'cancel_order', a.id);
  assert.equal((await buySub(C, sub)).due, 400, '取消還回來');
  /* 改成每天 2 次：昨天用的不算 */
  await rpc(C.owner, 'save_flash_sale', C.id, id, sub, 400, new Date(Date.now() - 2 * 86400e3).toISOString(), new Date(Date.now() + 86400e3).toISOString(), null, '', true, 2, 'day');
  assert.equal((await quoteSub(C, sub)).due, 400);
  await buySub(C, sub);
  assert.equal((await quoteSub(C, sub)).due, 600);
  await su("update orders set created_at = created_at - interval '1 day' where customer_id = $1", [await custId(C, C.c1)]);
  assert.equal((await quoteSub(C, sub)).due, 400);
  const row = (await as(C.owner, 'select * from flash_sale_list($1)', [C.id]))[0];
  assert.deepEqual([row.per_account_count, row.per_account_period], [2, 'day']);
  /* 不給次數＝不限（原本的行為） */
  await rpc(C.owner, 'save_flash_sale', C.id, id, sub, 400, new Date(Date.now() - 2 * 86400e3).toISOString(), new Date(Date.now() + 86400e3).toISOString(), null, '', true);
  await buySub(C, sub); await buySub(C, sub);
  assert.equal((await quoteSub(C, sub)).due, 400);
  await rejects(rpc(C.owner, 'save_flash_sale', C.id, id, sub, 400, new Date().toISOString(), new Date(Date.now() + 86400e3).toISOString(), null, '', true, 0, 'day'), /至少 1 次/);
  await rejects(rpc(C.c1, 'save_flash_sale', C.id, id, sub, 400, new Date().toISOString(), new Date(Date.now() + 86400e3).toISOString(), null, '', true, 9, 'day'), DENIED);
});

test('33e 限購併發：同一帳號兩條連線同時下單，不會超過上限（特價次數也一樣）', async () => {
  const C = await newClub('lim-race'), sql = 'select public.create_order($1,$2) r';
  const args = async sub => [C.id, JSON.stringify(input(C, { date: await freshDay(), extra: { sub_plan_id: sub } }))];
  await relaxQuota();
  const sub = await limitSub(C, '一次', 1, 'month');
  const err = await race(C.c1, sql, await args(sub), C.c1, sql, await args(sub));
  assert.match(err && err.message, /每月限購 1 次/);
  const count = async s => (await one("select count(*)::int n from orders where quota_sub = $1 and status <> '已取消'", [s])).n;
  assert.equal(await count(sub), 1);
  /* 不安排先後、同時送出 */
  const a = await conn(), b = await conn();
  try {
    const send = async (c, s) => { await begin(c, C.c1); try { const r = (await c.query(sql, await args(s))).rows[0].r; await c.query('commit'); return r.due; } catch (e) { await c.query('rollback'); return e.message; } };
    for (let i = 0; i < 6; i++) {
      await relaxQuota();
      const s = await limitSub(C, '輪' + i, 2, 'forever');
      await buySub(C, s);
      const out = await Promise.all([send(a, s), send(b, s)]);
      assert.equal(out.filter(x => x === 300).length, 1, '第 ' + i + ' 輪 ' + out);
      assert.equal(await count(s), 2);
    }
    const f = await newSub(C, '特價', { price: 600 });
    await rpc(C.owner, 'save_flash_sale', C.id, null, f, 400, new Date(Date.now() - 3600e3).toISOString(), new Date(Date.now() + 86400e3).toISOString(), null, '', true, 1, 'forever');
    await relaxQuota();
    const dues = await Promise.all([send(a, f), send(b, f)]);
    assert.deepEqual(dues.sort(), [400, 600]);
  } finally { await a.end(); await b.end(); }
});

test('33f 代客下單：一樣受限購；只有老闆能勾「不受限購限制」，紀錄顧客看不到；新來客用電話認得出來', async () => {
  const C = await newClub('lim-staff');
  const sub = await limitSub(C, '一次', 1, 'forever');
  await buySub(C, sub);
  const cid = await custId(C, C.c1);
  const staff = async (by, extra) => rpc(by, 'create_order', C.id, input(C, { date: await freshDay(), extra: { sub_plan_id: sub, customer_id: cid, ...extra } }));
  await rejects(staff(C.cs), /這位顧客已經買過了/);
  await rejects(staff(C.owner), /這位顧客已經買過了/);
  await rejects(staff(C.cs, { override_limit: true }), /只有老闆/);
  await rejects(buySub(C, sub, C.c1, 1, { override_limit: true }), /只有老闆/);
  await rejects(buySub(C, sub, C.owner, 1, { override_limit: true }), /只有老闆/, '老闆自己下單不是代客下單');
  const made = await staff(C.owner, { override_limit: true });
  const ev = await su("select text, internal from order_events where order_id = $1 and text like '老闆略過%'", [made.id]);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].internal, true);
  assert.match(ev[0].text, /限購 1 次/);
  assert.equal((await as(C.c1, "select 1 from order_events where order_id = $1 and text like '老闆略過%'", [made.id])).length, 0);
  /* 沒超過就勾了也不記 */
  const fine = await rpc(C.owner, 'create_order', C.id, input(C, { date: await freshDay(), extra: { customer_nick: '新來客', customer_phone: '0933111222', sub_plan_id: sub, override_limit: true } }));
  assert.equal((await su("select 1 from order_events where order_id = $1 and text like '老闆略過%'", [fine.id])).length, 0);
  /* 同一支電話的來客：試算與下單都認得 */
  const q = (await quoteSub(C, sub, C.cs, { customer_id: null, customer_phone: '0933-111-222' })).limit;
  assert.deepEqual([q.available, q.reason], [false, '每個帳號限購 1 次，這位顧客已經買過了']);
  assert.equal((await quoteSub(C, sub, C.cs, { customer_id: null, customer_phone: '' })).limit.available, true);
  await rejects(rpc(C.cs, 'create_order', C.id, input(C, { date: await freshDay(), extra: { customer_nick: '又來了', customer_phone: '0933111222', sub_plan_id: sub } })), /已經買過了/);
});

test('33g 背景音樂儲存空間：public-media 只收音檔、8MB、只有該店老闆能寫；和 80_storage.sql 不衝突', async () => {
  await su('create database st33');
  const c = new Client({ user: 'postgres', database: 'st33' });
  await c.connect();
  try {
    const root = path.join(__dirname, '..'), read = f => fs.readFileSync(path.join(root, f), 'utf8');
    await c.query(read('local/00_local_shim.sql').replace(/^create role .*$/gm, ''));
    await c.query(`create schema storage;
      create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      create table storage.objects (bucket_id text, name text);
      alter table storage.objects enable row level security;
      grant usage on schema storage to anon, authenticated; grant select, insert, update, delete on storage.objects to anon, authenticated;`);
    for (const f of fs.readdirSync(path.join(root, 'migrations')).sort()) await c.query(read('migrations/' + f));
    await c.query(read('80_storage.sql'));
    const b = (await c.query("select * from storage.buckets where id = 'public-media'")).rows[0];
    assert.deepEqual([b.public, Number(b.file_size_limit), b.allowed_mime_types], [true, 8388608, ['audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav']]);
    assert.equal(Number((await c.query("select file_size_limit n from storage.buckets where id = 'public-images'")).rows[0].n), 2097152, '圖片空間沒被放寬');
    await c.query(read('seeds/clubs.sql'));
    const club = async s => (await c.query('select id from clubs where slug = $1', [s])).rows[0].id;
    const lc = await club('lc'), mami = await club('mami');
    const mk = async (cid, roles, n) => {
      const uid = (await c.query('insert into auth.users (email) values ($1) returning id', [`091144400${n}@phone.invalid`])).rows[0].id;
      await c.query('insert into memberships (club_id, user_id, roles) values ($1, $2, $3)', [cid, uid, roles]);
      return uid;
    };
    const owner = await mk(lc, '{customer,owner}', 1), cs = await mk(lc, '{customer,cs}', 2), otherOwner = await mk(mami, '{customer,owner}', 3);
    const put = async (uid, bucket, name) => {
      await begin(c, uid);
      try { await c.query('insert into storage.objects values ($1, $2)', [bucket, name]); await c.query('commit'); return true; }
      catch (e) { await c.query('rollback'); assert.equal(e.code, '42501', e.message); return false; }
    };
    assert.equal(await put(owner, 'public-media', `${lc}/music/a.mp3`), true);
    for (const [uid, name] of [[cs, `${lc}/music/b.mp3`], [otherOwner, `${lc}/music/c.mp3`], [null, `${lc}/music/d.mp3`], [owner, `${mami}/music/e.mp3`], [owner, `${lc}/e.mp3`], [owner, 'junk/music/f.mp3']])
      assert.equal(await put(uid, 'public-media', name), false, name);
    await begin(c, null);
    assert.equal((await c.query("select * from storage.objects where bucket_id = 'public-media'")).rows.length, 1, '公開可讀');
    await c.query('commit');
  } finally { await c.end(); }
});

/* ================= 34 打手年齡下限與公開、首頁「現在推薦」 ================= */
const addPlayer = (C, name, age, by) => as(by || C.owner, 'insert into players (club_id, name, age, shifts) values ($1,$2,$3,$4) returning id', [C.id, name, age, ALL_WEEK]);
const setAge = (C, id, age, by) => as(by || C.owner, 'update players set age = $2 where id = $1 returning 1', [id, age]);
const publicAge = async (uid, id) => (await as(uid, 'select age from players where id = $1', [id]))[0].age;

test('34a 打手年齡：預設不限（16 歲可以）、本店設 18 就擋並說明；別家不受影響；只有老闆能改規則；0–99、可不填', async () => {
  const [C, D] = await rulesPair('r34a');
  const kid = (await addPlayer(C, '小十六', 16))[0].id;
  assert.equal(await publicAge(null, kid), 16);
  for (const uid of [C.cs, C.acct, C.p1u, C.c1, D.owner]) assert.equal((await setRules(C, { player_min_age: 18 }, uid)).length, 0);
  await rejects(as(null, "update club_settings set rules = '{\"player_min_age\":18}' where club_id = $1", [C.id]), DENIED, 'anon');
  for (const bad of [{ player_min_age: -1 }, { player_min_age: 100 }, { player_min_age: '18' }, { show_player_age: 'no' }]) await rejects(setRules(C, bad), /規則/, JSON.stringify(bad));
  await setRules(C, { player_min_age: 18 });
  await rejects(addPlayer(C, '又一個', 16), /打手需年滿 18 歲/);
  await rejects(setAge(C, C.p1, 17), /打手需年滿 18 歲/);
  assert.equal((await setAge(C, C.p1, 18)).length, 1);
  assert.equal(await publicAge(null, kid), 16, '既有資料不動');
  assert.equal((await as(C.owner, "update players set name = '改名' where id = $1 returning 1", [kid])).length, 1, '不改年齡的編輯照常');
  assert.equal((await addPlayer(C, '沒填', null)).length, 1);
  await rejects(setAge(C, C.p1, 100), /0–99/);
  assert.ok((await addPlayer(D, '別家十六', 16))[0].id, '別家不受影響');
  assert.equal((await setAge(D, D.p1, 0)).length, 1);
  await rejects(setAge(D, D.p1, -1), /0–99/);
});

test('34b 不公開年齡：訪客與顧客連資料都拿不到；員工與本人看得到實際年齡；打開後恢復；別人改不到', async () => {
  const [C, D] = await rulesPair('r34b');
  await setAge(C, C.p1, 16);
  await setAge(C, C.p9, 30);
  await setAge(D, D.p1, 21);
  const real = async uid => (await as(uid, 'select player_id, age from player_ages where club_id = $1', [C.id])).map(x => x.age).sort();
  await setRules(C, { show_player_age: false });
  for (const uid of [null, C.c1, D.owner, C.owner, C.p1u]) assert.equal(await publicAge(uid, C.p1), null);
  assert.equal(await publicAge(null, D.p1), 21, '別家照舊公開');
  await rejects(as(null, 'select * from player_ages'), DENIED, 'anon');
  assert.deepEqual(await real(C.c1), []);
  assert.deepEqual(await real(D.owner), []);
  assert.deepEqual(await real(C.p1u), [16], '打手只看得到自己的');
  for (const uid of [C.owner, C.cs, C.acct]) assert.deepEqual(await real(uid), [16, 30]);
  await rejects(as(C.owner, 'update player_ages set age = 1'), DENIED, '只能經由 players 改');
  /* 不公開時照樣能改、能清掉 */
  await setAge(C, C.p1, 19);
  const late = (await addPlayer(C, '新人', 17))[0].id;
  assert.equal(await publicAge(null, late), null);
  assert.deepEqual(await real(C.owner), [17, 19, 30]);
  await setAge(C, C.p9, null);
  assert.deepEqual(await real(C.owner), [17, 19]);
  /* 別家老闆拿這位打手的 id 插入，動不到年齡 */
  await as(D.owner, 'insert into players (id, club_id, name, age) values ($1,$2,$3,50) on conflict do nothing returning id', [C.p1, D.id, '冒名']);
  assert.deepEqual(await real(C.owner), [17, 19]);
  await setRules(C, {});
  assert.deepEqual([await publicAge(null, C.p1), await publicAge(null, late), await publicAge(null, C.p9)], [19, 17, null]);
});

const feature = (C, sub, extra = {}, by) => {
  const cols = { club_id: C.id, plan_id: C.planB, sub_plan_id: sub, ...extra }, k = Object.keys(cols);
  return as(by || C.owner, `insert into featured_items (${k}) values (${k.map((_, i) => '$' + (i + 1))}) returning id`, Object.values(cols));
};
const featuredOf = async (C, uid) => (await as(uid, 'select id, sub_plan_id, note from featured_items where club_id = $1 order by sort, created_at, id', [C.id]));

test('34c 現在推薦：只有老闆能寫、別家隔離、備註 30 字、順序照 sort、資料版本跟著變', async () => {
  const [C, D] = await rulesPair('r34c');
  const ver = async () => Number(await rpc(C.c1, 'club_version', C.id));
  const v0 = await ver();
  for (const uid of [C.cs, C.acct, C.p1u, C.c1, D.owner]) await rejects(feature(C, C.subB, {}, uid), DENIED);
  await rejects(as(null, 'insert into featured_items (club_id, plan_id) values ($1,$2)', [C.id, C.planB]), DENIED, 'anon');
  const a = (await feature(C, C.subB, { sort: 2, note: '  今晚主打 ' }))[0].id;
  const b = (await feature(C, null, { sort: 1 }))[0].id;
  assert.ok(await ver() > v0, '其他裝置要重新載入');
  for (const uid of [null, C.c1, C.cs, C.owner, D.c1]) assert.deepEqual((await featuredOf(C, uid)).map(x => x.id), [b, a]);
  assert.equal((await featuredOf(C, null))[1].note, '今晚主打');
  assert.equal((await featuredOf(D, null)).length, 0);
  await rejects(feature(C, C.subB), /duplicate key/);
  await rejects(feature(C, C.subSolo, { note: '字'.repeat(31) }), /最多 30|check constraint/);
  await rejects(feature(D, C.subB), /找不到這個方案/, '別家的方案');
  await rejects(feature(C, D.subB), /找不到這個方案/, '別家的子方案');
  await rejects(feature(C, C.subC), /找不到這個方案/, '子方案不在這個方案裡');
  for (const uid of [C.cs, C.c1, D.owner]) {
    assert.equal((await as(uid, "update featured_items set note = 'x' where id = $1 returning 1", [a])).length, 0);
    assert.equal((await as(uid, 'delete from featured_items where id = $1 returning 1', [a])).length, 0);
  }
  await as(C.owner, 'update featured_items set sort = 0 where id = $1', [a]);
  assert.deepEqual((await featuredOf(C, null)).map(x => x.id), [a, b]);
  await rejects(as(C.owner, 'update featured_items set club_id = $2 where id = $1', [a, D.id]), /找不到|權限|row-level/);
});

test('34d 現在推薦：最多 12 項（併發也一樣）、到期與下架方案顧客讀不到、刪子方案／方案跟著消失、功能開關', async () => {
  const [C, D] = await rulesPair('r34d');
  const subs = [];
  for (let i = 0; i < 13; i++) subs.push(await newSub(C, '推' + i));
  const ids = [];
  for (let i = 0; i < 11; i++) ids.push((await feature(C, subs[i], { sort: i }))[0].id);
  const sql = 'insert into featured_items (club_id, plan_id, sub_plan_id) values ($1,$2,$3)';
  const err = await race(C.owner, sql, [C.id, C.planB, subs[11]], C.owner, sql, [C.id, C.planB, subs[12]]);
  assert.match(err && err.message, /最多 12 項/);
  await rejects(feature(C, subs[12]), /最多 12 項/);
  assert.equal((await featuredOf(C, null)).length, 12);
  await as(C.owner, "update featured_items set ends_at = now() - interval '1 second' where id = $1", [ids[0]]);
  await as(C.owner, "update featured_items set ends_at = now() + interval '1 day' where id = $1", [ids[1]]);
  assert.equal((await featuredOf(C, null)).length, 11, '到期的不回傳');
  assert.equal((await featuredOf(C, C.c1)).length, 11);
  assert.equal((await featuredOf(C, C.owner)).length, 12, '老闆看得到到期的，才能移除');
  await as(C.owner, 'delete from sub_plans where id = $1', [subs[1]]);
  assert.equal((await featuredOf(C, C.owner)).length, 11, '刪子方案跟著消失');
  await as(C.owner, 'update plans set active = false where id = $1', [C.planB]);
  assert.equal((await featuredOf(C, null)).length, 0, '下架方案');
  await as(C.owner, 'update plans set active = true where id = $1', [C.planB]);
  await setF(C, 'featured', false);
  assert.equal((await featuredOf(C, null)).length, 0);
  assert.equal((await featuredOf(C, C.owner)).length, 11, '清單保留');
  await rejects(feature(C, subs[12]), /未開放/);
  assert.ok((await feature(D, D.subB))[0].id, '別家照常');
  await setF(C, 'featured', true);
  assert.equal((await featuredOf(C, null)).length, 10);
  const plan = (await as(C.owner, "insert into plans (club_id, name) values ($1, '臨時') returning id", [C.id]))[0].id;
  await feature(C, null, { plan_id: plan });
  await as(C.owner, 'delete from plans where id = $1', [plan]);
  assert.equal((await featuredOf(C, C.owner)).length, 11, '刪方案跟著消失');
});

test('35 現在推薦排序：一次寫好全部順序；只有該店老闆；清單不完整、重複、混到別家整批不動', async () => {
  const [C, D] = await rulesPair('r35');
  const a = (await feature(C, C.subB, { sort: 1 }))[0].id;
  const b = (await feature(C, null, { sort: 2 }))[0].id;
  const c = (await feature(C, await newSub(C, '排序'), { sort: 3 }))[0].id;
  const other = (await feature(D, D.subB, { sort: 5 }))[0].id;
  const order = async () => (await featuredOf(C, null)).map(x => x.id);
  const ver = async () => Number(await rpc(C.c1, 'club_version', C.id));
  const v0 = await ver();
  await rpc(C.owner, 'reorder_featured', C.id, [c, a, b]);
  assert.deepEqual(await order(), [c, a, b]);
  assert.ok(await ver() > v0, '其他裝置要重新載入');
  for (const uid of [C.cs, C.acct, C.p1u, C.c1, D.owner]) await rejects(rpc(uid, 'reorder_featured', C.id, [a, b, c]), DENIED);
  await rejects(rpc(null, 'reorder_featured', C.id, [a, b, c]), DENIED, 'anon');
  for (const bad of [[a, b], [a, a, b], [a, b, other], [a, b, c, other], [], null]) await rejects(rpc(C.owner, 'reorder_featured', C.id, bad), /剛剛有變動/, JSON.stringify(bad));
  await rejects(rpc(C.owner, 'reorder_featured', D.id, [other]), DENIED, '別家');
  assert.deepEqual(await order(), [c, a, b], '失敗時順序不動');
  assert.equal((await one('select sort from featured_items where id = $1', [other])).sort, 5);
});

/* ================= 38／39 打手管理、方案管理交給會計（原本是兩個規則，39 起改在權限表勾） ================= */
/* 會計在打手管理、方案管理兩頁會用到的每一種寫入。回傳 [名稱, 執行, 事後應該成立的檢查]。
   直接寫表被 RLS 擋下時：insert 丟權限錯誤，update／delete 只是 0 列，所以一律看回傳列數 */
const wrote = async p => { const rows = await p; if (!rows.length) throw Object.assign(new Error('沒有權限（0 列）'), { code: '42501' }); return rows; };
const setPerms = (C, p, by) => as(by || C.owner, 'update club_settings set perms = $2 where club_id = $1 returning 1', [C.id, JSON.stringify(p)]);
const ACCT_PLANS = { accountant: { plans: true } }, ACCT_PLAYERS = { accountant: { players: true } }, ACCT_BOTH = { accountant: { plans: true, players: true } };
const later = h => new Date(Date.now() + h * 36e5).toISOString();
const flashSave38 = (C, uid, id, sub, price) => rpc(uid, 'save_flash_sale', C.id, id, sub, price, later(-1), later(5));
async function manageFixture(slug) {
  const [C, D] = await rulesPair(slug);
  for (const X of [C, D]) {
    X.sub = await newSub(X, '待改');
    X.flash = await flashSave38(X, X.owner, null, X.subB, 500);
    X.f1 = (await as(X.owner, 'insert into featured_items (club_id, plan_id, sort) values ($1,$2,1) returning id', [X.id, X.planB]))[0].id;
    X.f2 = (await as(X.owner, 'insert into featured_items (club_id, plan_id, sort) values ($1,$2,2) returning id', [X.id, X.planC]))[0].id;
    X.spare = (await as(X.owner, "insert into players (club_id, name) values ($1,'備用打手') returning id", [X.id]))[0].id;
  }
  return [C, D];
}
const planWrites = (C, uid) => {
  const made = {};
  const w = (sql, p) => wrote(as(uid, sql + ' returning *', p));
  return [
    ['新增方案', async () => { made.plan = (await w('insert into plans (club_id, name) values ($1,$2)', [C.id, '會計方案']))[0].id; }],
    ['改方案（含下架、排序、圖片）', () => w("update plans set name = 'B 改名', active = true, sort = 5, image_path = $2 where id = $1", [C.planB, `${C.id}/plans/a.jpg`])],
    ['新增子方案', async () => { made.sub = (await w('insert into sub_plans (club_id, plan_id, name, price, hours) values ($1,$2,$3,700,1)', [C.id, C.planB, '會計子方案']))[0].id; }],
    ['改子方案（價錢、單護、限購）', () => w('update sub_plans set price = 650, allow_solo = true, price_solo = 400, solo_only = false, limit_count = 2, limit_period = $2, new_only = true, limit_group = $3, free_designate = true, sort = 9 where id = $1', [C.sub, 'week', '組'])],
    ['新增加購', async () => { made.addon = (await w('insert into addons (club_id, plan_id, name, price) values ($1,$2,$3,30)', [C.id, C.planB, '會計加購']))[0].id; }],
    ['改加購', () => w('update addons set price = 60 where id = $1', [C.addon])],
    ['刪加購', () => w('delete from addons where id = $1', [made.addon || C.addon])],
    ['刪子方案', () => w('delete from sub_plans where id = $1', [made.sub || C.sub])],
    ['刪方案', () => w('delete from plans where id = $1', [made.plan || C.planC])],
    ['改特價', () => flashSave38(C, uid, C.flash, C.subB, 450)],
    ['停用特價', () => rpc(uid, 'set_flash_sale_active', C.flash, false)],
    ['刪特價', () => rpc(uid, 'delete_flash_sale', C.flash)],
    ['新增特價', () => flashSave38(C, uid, null, C.sub, 100)],
    ['新增推薦', async () => { made.feat = (await w('insert into featured_items (club_id, plan_id, sub_plan_id, sort) values ($1,$2,$3,3)', [C.id, C.planB, C.subB]))[0].id; }],
    ['改推薦', () => w("update featured_items set note = '主打' where id = $1", [C.f1])],
    ['刪推薦', () => w('delete from featured_items where id = $1', [made.feat || C.f2])],
    ['推薦排序', async () => rpc(uid, 'reorder_featured', C.id, (await su('select id from featured_items where club_id = $1 order by sort desc', [C.id])).map(x => x.id))]
  ];
};
const playerWrites = (C, uid) => {
  const made = {};
  const w = (sql, p) => wrote(as(uid, sql + ' returning *', p));
  return [
    ['新增打手', async () => { made.p = (await w("insert into players (club_id, name, hourly_rate, designate_fee, shifts) values ($1,'會計新增',320,80,$2)", [C.id, ALL_WEEK]))[0].id; }],
    ['改打手（時薪、指定費、年齡、班表、照片、上下架）', () => w("update players set name = '改名', hourly_rate = 777, designate_fee = 88, age = 25, shifts = '{}', tags = '{a}', roles = '{b}', bio = 'x', photo_path = $2, active = false where id = $1", [C.p9, `${C.id}/players/${C.p9}/a.jpg`])],
    ['刪打手', () => w('delete from players where id = $1', [made.p || C.spare])],
    ['打手分類', () => rpc(uid, 'set_player_categories', C.id, ['甲', '乙'], '{}')]
  ];
};
const snapshot = async C => {
  const out = [];
  for (const t of ['plans', 'sub_plans', 'addons', 'players', 'player_private', 'flash_sales', 'featured_items', 'club_settings', 'club_private', 'memberships'])
    out.push(await su(`select * from ${t} where club_id = $1 order by 1, 2`, [C.id]));
  return JSON.stringify(out);
};
const denyAll = async (C, uid, writes, who) => {
  for (const [name, run] of writes(C, uid)) await rejects(run(), DENIED, `${who}：${name}`);
};
const allowAll = async (C, uid, writes, who) => {
  for (const [name, run] of writes(C, uid)) {
    try { await run(); } catch (e) { assert.fail(`${who}：${name} 應該可以，卻失敗 ${e.code} ${e.message}`); }
  }
};

test('38a 預設關閉：會計沒有這兩頁；每一種寫入都被擋、資料不變；只有老闆能改權限表', async () => {
  const [C] = await manageFixture('r38a');
  assert.deepEqual(await one("select app.page_default('accountant', 'players') p, app.page_default('accountant', 'plans') q, app.rule_defaults() ? 'acct_players' r, app.rule_defaults() ? 'acct_plans' t"), { p: false, q: false, r: false, t: false });
  const before = await snapshot(C);
  await denyAll(C, C.acct, planWrites, '會計');
  await denyAll(C, C.acct, playerWrites, '會計');
  assert.equal(await snapshot(C), before);
  assert.equal((await as(C.acct, 'select * from flash_sale_list($1)', [C.id])).length, 1, '進行中的特價本來就看得到');
  await rpc(C.owner, 'set_flash_sale_active', C.flash, false);
  assert.equal((await as(C.acct, 'select * from flash_sale_list($1)', [C.id])).length, 0, '停用的特價只有老闆看得到');
  assert.equal((await as(C.acct, 'select * from flash_sales where club_id = $1', [C.id])).length, 0);
  for (const uid of [C.acct, C.cs, C.p1u, C.c1]) assert.equal((await setPerms(C, ACCT_BOTH, uid)).length, 0);
  for (const bad of [{ accountant: { plans: 'true' } }, { accountant: { players: 1 } }]) await rejects(setPerms(C, bad), /權限表/, JSON.stringify(bad));
  for (const bad of [{ acct_plans: true }, { acct_players: true }]) await rejects(setRules(C, bad), /不認得的規則/, JSON.stringify(bad));
  assert.deepEqual(await one('select rules, perms from club_settings where club_id = $1', [C.id]), { rules: {}, perms: {} });
});

test('38b 權限表給會計「方案管理」：會計可以做方案管理的每一件事；打手仍不行；客服、打手、顧客、別家什麼都沒多', async () => {
  const [C, D] = await manageFixture('r38b');
  await setPerms(C, ACCT_PLANS);
  const before = await snapshot(C);
  for (const [who, uid] of [['客服', C.cs], ['打手', C.p1u], ['顧客', C.c1], ['別家老闆', D.owner], ['別家會計', D.acct]]) {
    await denyAll(C, uid, planWrites, who);
    await denyAll(C, uid, playerWrites, who);
  }
  await denyAll(C, C.acct, playerWrites, '只開方案的會計');
  await denyAll(D, C.acct, planWrites, '本店會計動別家');
  assert.equal(await snapshot(C), before);
  await rpc(C.owner, 'set_flash_sale_active', C.flash, false);
  assert.equal((await as(C.acct, 'select * from flash_sale_list($1)', [C.id])).length, 1, '會計看得到停用的特價');
  assert.equal((await as(C.acct, 'select * from flash_sales where club_id = $1', [C.id])).length, 1);
  await allowAll(C, C.acct, planWrites, '會計');
  assert.deepEqual(await one('select price, limit_count from sub_plans where id = $1', [C.sub]), { price: 650, limit_count: 2 });
  /* 停用的會計、被拿掉會計身分、規則關回去：立刻失效 */
  await setPerms(C, {});
  await rejects(wrote(as(C.acct, 'update plans set sort = 1 where id = $1 returning 1', [C.planB])), DENIED, '關回去');
  await setPerms(C, ACCT_PLANS);
  await rpc(C.owner, 'set_member_active', C.id, C.acct, false);
  await rejects(wrote(as(C.acct, 'update plans set sort = 1 where id = $1 returning 1', [C.planB])), DENIED, '停用');
});

test('38c 權限表給會計「打手管理」：會計可以做打手管理的每一件事；方案仍不行；別家不受影響', async () => {
  const [C, D] = await manageFixture('r38c');
  await setPerms(C, ACCT_PLAYERS);
  await denyAll(C, C.acct, planWrites, '只開打手的會計');
  await denyAll(D, C.acct, playerWrites, '本店會計動別家');
  await denyAll(C, D.acct, playerWrites, '別家會計');
  for (const uid of [C.cs, C.p1u, C.c1]) await denyAll(C, uid, playerWrites, '非會計');
  await rejects(wrote(as(C.acct, 'update players set club_id = $2 where id = $1 returning 1', [C.spare, D.id])), DENIED, '不能搬到別家');
  await allowAll(C, C.acct, playerWrites, '會計');
  assert.deepEqual(await one('select hourly_rate h, designate_fee f, active from players where id = $1', [C.p9]), { h: 777, f: 88, active: false });
  assert.equal((await one('select age from player_ages where player_id = $1', [C.p9])).age, 25);
  assert.deepEqual((await one('select player_categories c from club_settings where club_id = $1', [C.id])).c, ['甲', '乙']);
});

test('38d 兩個都打開，抽成、帳號、身分、設定、刪單退款仍只有老闆', async () => {
  const [C, D] = await manageFixture('r38d');
  const o = await order(C);
  await paidUp(C, o.id);
  await setPerms(C, ACCT_BOTH);
  await as(C.owner, 'update player_private set commission_pct = 20 where player_id = $1', [C.p1]);
  await as(C.owner, 'update sub_plans set tier_count = true where id = $1', [C.sub]);
  const before = await snapshot(C);
  const zero = async (sql, p) => assert.equal((await as(C.acct, sql + ' returning 1', p)).length, 0, sql);
  /* 抽成 */
  await zero('update player_private set commission_pct = 1 where player_id = $1', [C.p1]);
  await zero('update player_private set commission_pct = 1 where club_id = $1', [C.id]);
  await zero('update club_private set commission_pct = 1, tier_on = true, fee_commissioned = false where club_id = $1', [C.id]);
  await rejects(rpc(C.acct, 'retier', C.id, await month()), DENIED, 'retier');
  /* 帳號綁定：沒有欄位權限，連寫都不行 */
  await rejects(as(C.acct, 'update player_private set user_id = $2 where player_id = $1', [C.spare, C.acct]), DENIED, '綁帳號');
  await rejects(as(C.acct, 'insert into player_private (player_id, club_id, user_id) values ($1,$2,$3)', [C.spare, C.id, C.acct]), DENIED);
  await rejects(as(C.acct, 'delete from player_private where player_id = $1', [C.p1]), DENIED);
  /* 有綁帳號／個人抽成／發薪紀錄的打手不能刪（刪了會連帶刪掉那些） */
  await rejects(as(C.acct, 'delete from players where id = $1', [C.p1]), /只有老闆能刪除/);
  await as(C.owner, 'update player_private set commission_pct = 20 where player_id = $1', [C.spare]);
  await rejects(as(C.acct, 'delete from players where id = $1', [C.spare]), /只有老闆能刪除/);
  await as(C.owner, 'update player_private set commission_pct = null where player_id = $1', [C.spare]);
  /* 身分、帳號、密碼、手機 */
  await rejects(rpc(C.acct, 'set_member_roles', C.id, C.acct, ['customer', 'owner'], null), DENIED, 'set_member_roles');
  await rejects(rpc(C.acct, 'set_member_active', C.id, C.c1, false), DENIED, 'set_member_active');
  await rejects(rpc(C.acct, 'reset_password', C.id, C.c1, 'newpassword1'), DENIED, 'reset_password');
  await rejects(rpc(C.acct, 'change_account_phone', C.id, C.c1, '0955000111'), DENIED, 'change_account_phone');
  const applicant = await member(C, 'customer', '應徵');
  const app1 = await rpc(applicant, 'apply_staff', C.id, ['player'], '');
  await rejects(rpc(C.acct, 'review_application', app1, true, null, C.spare), DENIED, 'review_application');
  await rejects(as(C.acct, "update memberships set roles = '{customer,owner}' where club_id = $1", [C.id]), DENIED, 'memberships');
  /* 設定、規則、文字、外觀、付款方式、儲值方案、名稱 */
  for (const set of ["rules = '{}'", "perms = '{}'", 'texts = \'{"a":"b"}\'', "look = '{}'", 'feat_flash = false', 'default_duo = true'])
    await zero(`update club_settings set ${set} where club_id = $1`, [C.id]);
  await rejects(as(C.acct, "update club_settings set player_categories = '{x}' where club_id = $1", [C.id]), DENIED, '分類只能走 set_player_categories');
  await zero("update clubs set name = 'x' where id = $1", [C.id]);
  await zero("update payment_methods set account = 'x' where club_id = $1", [C.id]);
  await rejects(as(C.acct, "insert into wallet_plans (club_id, name, pay_amount) values ($1,'x',100)", [C.id]), DENIED);
  /* 刪單、退款 */
  await rejects(rpc(C.acct, 'refund_and_cancel', o.id, ''), DENIED, 'refund');
  await rejects(rpc(C.acct, 'cancel_order', o.id), DENIED, 'cancel');
  await rejects(rpc(C.acct, 'delete_order', o.id, '測試'), DENIED, 'delete_order');
  const now = JSON.parse(await snapshot(C)), was = JSON.parse(before);
  for (const i of [4, 7, 8]) assert.deepEqual(now[i], was[i], 'player_private／club_settings／club_private 不變');
  assert.equal((await one('select commission_pct::float v from player_private where player_id = $1', [C.p1])).v, 20);
  assert.equal((await one('select count(*)::int n from memberships where club_id = $1 and \'owner\' = any(roles)', [C.id])).n, 1);
  assert.equal((await one('select count(*)::int n from players where club_id = $1', [D.id])).n, 3);
});

test('38e 算體驗單（tier_count）：會計新增一律 false、修改維持原值（含 upsert）；老闆照舊能改', async () => {
  const [C] = await manageFixture('r38e');
  await setPerms(C, ACCT_PLANS);
  const tier = async id => (await one('select tier_count v from sub_plans where id = $1', [id])).v;
  const id = (await as(C.acct, 'insert into sub_plans (club_id, plan_id, name, price, hours, tier_count) values ($1,$2,$3,100,1,true) returning id', [C.id, C.planB, '偷勾']))[0].id;
  assert.equal(await tier(id), false);
  await as(C.acct, 'update sub_plans set tier_count = true, price = 111 where id = $1', [id]);
  assert.equal(await tier(id), false);
  assert.equal((await one('select price from sub_plans where id = $1', [id])).price, 111, '其他欄位照改');
  await as(C.owner, 'update sub_plans set tier_count = true where id = $1', [C.sub]);
  await as(C.acct, 'update sub_plans set tier_count = false where id = $1', [C.sub]);
  assert.equal(await tier(C.sub), true);
  await as(C.acct, 'insert into sub_plans (id, club_id, plan_id, name, price, hours) values ($1,$2,$3,$4,200,1) on conflict (id) do update set price = excluded.price, tier_count = excluded.tier_count', [C.sub, C.id, C.planB, '待改']);
  assert.equal(await tier(C.sub), true, 'upsert');
  await as(C.owner, 'update sub_plans set tier_count = true where id = $1', [id]);
  assert.equal(await tier(id), true);
});

test('38f 圖片空間（80_storage.sql 的判斷，含已上線環境由 38 換掉舊版，39 起跟權限表）：只開放 plans/、players/，Logo 那層仍只有老闆', async () => {
  const [C, D] = await manageFixture('r38f');
  const st = fs.readFileSync(path.join(__dirname, '../80_storage.sql'), 'utf8');
  const fns = st.slice(st.indexOf('create function app.try_uuid'), st.indexOf('create policy'));
  const m38 = fs.readFileSync(path.join(__dirname, '../migrations/38_accountant_manage.sql'), 'utf8');
  const upgrade = m38.slice(m38.indexOf('do $$'));
  const names = [`${C.id}/logo.jpg`, `${C.id}/plans/a.jpg`, `${C.id}/players/${C.p9}/a.jpg`, `${D.id}/plans/a.jpg`, `${D.id}/players/${D.p9}/a.jpg`];
  const check = async (uid) => {
    await db.query('set local role authenticated');
    await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: uid })]);
    const out = [];
    for (const n of names) out.push((await db.query('select app.can_write_public_image($1) ok', [n])).rows[0].ok === true);
    await db.query('reset role');
    return out;
  };
  for (const old of [false, true]) {
    for (const [rules, want] of [[{}, [false, false, false]], [ACCT_PLANS, [false, true, false]], [ACCT_PLAYERS, [false, false, true]]]) {
      await setPerms(C, rules);
      await db.query('begin');
      try {
        await db.query(fns);
        if (old) {
          await db.query("create or replace function app.can_write_public_image(p_name text) returns boolean language sql stable security definer as 'select false'");
          await db.query(upgrade);
        }
        assert.deepEqual(await check(C.acct), [...want, false, false], `會計 ${JSON.stringify(rules)} ${old}`);
        assert.deepEqual(await check(C.owner), [true, true, true, false, false], '老闆');
        assert.deepEqual(await check(C.cs), [false, false, false, false, false], '客服');
        assert.deepEqual(await check(C.p9u), [false, false, true, false, false], '打手本人照舊');
      } finally { await db.query('rollback'); }
    }
  }
});

/* ================= 39 權限表 ================= */
/* 和資料庫 app.page_default 一樣的預設值，故意在這裡另外寫一份：資料庫改了預設，這裡會紅 */
const PAGES = ['dispatch', 'orders', 'customers', 'hall', 'ledger', 'pending', 'expenses', 'payroll', 'export', 'ratings', 'plans', 'players'];
const DEFAULT39 = { cs: ['dispatch', 'orders', 'customers', 'hall', 'ratings'], accountant: ['dispatch', 'customers', 'ledger', 'pending', 'expenses', 'payroll', 'export', 'ratings'] };
const onlyPages = on => Object.fromEntries(PAGES.map(p => [p, on.includes(p)]));

let phone39 = 0;
async function permFixture(slug) {
  const [C, D] = await rulesPair(slug);
  D.acct2 = D.acct;
  const m = C.month = await month();
  await setRules(C, { cs_refund: true, cs_cancel_closed: true });
  await as(C.owner, 'update club_private set tier_on = true, tiers = $2 where club_id = $1', [C.id, JSON.stringify([{ min: 0, pct: 18 }, { min: 6, pct: 14 }])]);
  await player(C, 'p8', '烏魯魯', 250, 0, null);
  C.c2 = await member(C, 'customer', '顧客乙');
  /* 更換手機要真的手機格式的帳號（固定資料的流水號超過兩位數後不是 10 碼） */
  C.c3 = await member(C, 'customer', '顧客丙', null, await user(`0988${String(++phone39).padStart(6, '0')}`));
  C.both = await member(C, 'cs', '雙重身分');
  await rpc(C.owner, 'set_member_roles', C.id, C.both, ['customer', 'cs', 'accountant'], null);
  await as(C.owner, 'update players set age = 25 where id = $1', [C.p1]);
  const o = C.o = {};
  const make = async (players = [], extra = {}) => (await order(C, { players, ...extra })).id;
  const paidRun = async p => { const id = await make([p]); await paidUp(C, id); await rpc(C[p + 'u'], 'start_order', id); return id; };
  o.open = await make(); o.state = await make(); o.cancel = await make();
  o.hall = await make(); await rpc(C.owner, 'post_to_hall', o.hall, 0, '', false);
  o.inv = await make([], { team: 2 }); await rpc(C.owner, 'post_to_hall', o.inv, 0, '', false); await rpc(C.p1u, 'invite_teammate', o.inv, C.p9);
  o.dispute = await make(['p1']); await toReported(C, o.dispute, 'p1'); await rpc(C.c1, 'raise_dispute', o.dispute, '少打一局', []);
  o.run = await paidRun('p1');
  o.relay = await paidRun('p1'); await rpc(C.owner, 'add_relay', o.relay, 0, C.p9, ''); await rpc(C.owner, 'set_contribution', o.relay, 0, C.p9, 1);
  o.paid = await make(['p1']); await paidUp(C, o.paid);
  o.done = await make(['p1']); await toReported(C, o.done, 'p1'); await rpc(C.c1, 'confirm_done', o.done);
  C.tip = await rpc(C.c1, 'add_tip', o.done, [50], C.method, '末五碼');
  await rpc(C.c1, 'add_ratings', o.done, JSON.stringify([{ player_id: C.p1, skill: 5, voice: 5, emotion: 5, overall: 5, comment: '讚' }]));
  o.gone = await make(); await rpc(C.owner, 'cancel_order', o.gone); await rpc(C.owner, 'delete_order', o.gone, '測試');
  o.dead = await make(); await rpc(C.owner, 'cancel_order', o.dead);
  o.late = await make(['p8']); await paidUp(C, o.late);
  await su("update orders set starts_at = now() - interval '2 days', ends_at = now() - interval '1 day' where id = $1", [o.late]);
  await su('insert into slot_overdue (order_id, idx, club_id) values ($1, 0, $2) on conflict do nothing', [o.late, C.id]);
  await rpc(C.owner, 'create_order', C.id, input(C, { date: await freshDay(), extra: { customer_nick: '來客', customer_phone: '0933000222' } }));
  const cidOf = async uid => (await one('select id from customers where club_id = $1 and user_id = $2', [C.id, uid])).id;
  C.cid1 = await cidOf(C.c1); C.cid2 = await cidOf(C.c2);
  C.walkin = (await one('select id from customers where club_id = $1 and user_id is null', [C.id])).id;
  C.limited = await newSub(C, '新客限定', { new_only: true });
  C.newDate = await freshDay();
  /* 儲值 */
  const wplan = (await as(C.owner, "insert into wallet_plans (club_id, name, pay_amount) values ($1,'五百',500) returning id", [C.id]))[0].id;
  await as(C.owner, "insert into wallet_plans (club_id, name, pay_amount, active) values ($1,'停用儲值',100,false)", [C.id]);
  await rpc(C.owner, 'staff_topup', C.id, C.cid1, null, 500, 0, null, '現金', null);
  C.top1 = await rpc(C.c1, 'request_topup', C.id, wplan, C.method, '末五碼 1', []);
  C.top2 = await rpc(C.c1, 'request_topup', C.id, wplan, C.method, '末五碼 2', []);
  /* 支出、薪資 */
  await as(C.owner, "insert into expenses (club_id, spent_on, item, amount) values ($1, current_date, '宵夜', 100)", [C.id]);
  await as(C.owner, "insert into member_pay (club_id, user_id, pay_type, amount) values ($1,$2,'hourly',100)", [C.id, C.p1u]);
  await as(C.owner, 'insert into pay_entries (club_id, user_id, month, units) values ($1,$2,$3,5)', [C.id, C.p1u, m]);
  C.adj = await rpc(C.owner, 'add_pay_adjustment', C.id, C.p1, null, m, 10, '獎金');
  await rpc(C.owner, 'mark_paid', C.id, m, C.p1, null);
  const applicant = await member(C, 'customer', '應徵');
  C.app = await rpc(applicant, 'apply_staff', C.id, ['player'], '');
  /* 停用中的東西 */
  await as(C.owner, "insert into plans (club_id, name, active) values ($1,'停用方案',false)", [C.id]);
  C.spare = (await as(C.owner, "insert into players (club_id, name, active) values ($1,'停用打手',false) returning id", [C.id]))[0].id;
  await as(C.owner, "insert into payment_methods (club_id, name, active) values ($1,'停用付款',false)", [C.id]);
  C.flash = await rpc(C.owner, 'save_flash_sale', C.id, null, C.subB, 500, new Date(Date.now() - 36e5).toISOString(), new Date(Date.now() + 36e5).toISOString());
  await rpc(C.owner, 'set_flash_sale_active', C.flash, false);
  C.feat = [];
  for (const p of [C.planB, C.planC]) C.feat.push((await as(C.owner, 'insert into featured_items (club_id, plan_id) values ($1,$2) returning id', [C.id, p]))[0].id);
  await su('update club_settings set feat_ratings = false where club_id = $1', [C.id]);   // 關閉評分後只有員工看得到平均
  return [C, D];
}

/* 權限表盤點（supabase/權限盤點.md）的可執行版：每一項是 [名稱, 誰可以, SQL, 參數]。
   誰可以(w)：w.p(頁)＝任一身分有這頁；w.cs(頁)／w.acct(頁)＝那個身分有這頁；w.isCs／w.isAcct＝只看身分 */
function permProbes(C) {
  const o = C.o, m = C.month, never = () => false;
  const handle = w => w.p('orders') || w.cs('dispatch');
  const reads = w => w.any('dispatch', 'orders', 'customers', 'hall', 'ledger', 'pending', 'export') || w.cs('ratings');
  const money = w => w.any('ledger', 'pending', 'export');
  const staff = w => w.any(...PAGES);
  const pg = (...a) => w => w.any(...a);
  const move = pg('dispatch', 'orders', 'hall');
  const wallet = w => w.p('customers') && w.p('pending');
  const isCs = w => w.isCs, isAcct = w => w.isAcct;
  const sel = (name, need, table, where, params) => [name, need, `select 1 from ${table} where ${where} limit 1`, params];
  const call = (name, need, fn, ...args) => [name, need, `select ${fn}(${args.map((_, i) => '$' + (i + 1)).join(',')})`, args];
  const rows = (name, need, from, where, ...args) => [name, need, `select 1 from ${from} where ${where} limit 1`, args];
  const byOrder = id => ['order_id = $1', [id]], club = ['club_id = $1', [C.id]];
  const quote = { plan_id: C.planB, sub_plan_id: C.limited, qty: 1, team_size: 1, player_ids: [], customer_id: C.cid1 };
  const manual = input(C, { date: C.newDate, extra: { customer_id: C.cid1 } });
  return [
    /* 讀取（RLS） */
    sel('讀 orders', reads, 'orders', 'id = $1', [o.done]),
    sel('讀 order_slots', reads, 'order_slots', ...byOrder(o.done)),
    sel('讀 order_bills', reads, 'order_bills', ...byOrder(o.done)),
    sel('讀 order_events', reads, 'order_events', ...byOrder(o.done)),
    sel('讀 bounties', reads, 'bounties', ...byOrder(o.hall)),
    sel('讀 slot_members', reads, 'slot_members', ...byOrder(o.relay)),
    sel('讀 slot_member_contribs', reads, 'slot_member_contribs', ...byOrder(o.relay)),
    sel('讀 顧客', reads, 'customers', 'id = $1', [C.cid2]),
    sel('讀 LINE 來客', w => reads(w) || w.isCs, 'customers', 'id = $1', [C.walkin]),
    sel('讀 order_finance', money, 'order_finance', ...byOrder(o.done)),
    sel('讀 slot_finance', money, 'slot_finance', ...byOrder(o.done)),
    sel('讀 slot_member_finance', money, 'slot_member_finance', ...byOrder(o.relay)),
    sel('讀 tips', money, 'tips', ...byOrder(o.done)),
    sel('讀 expenses', pg('expenses', 'export'), 'expenses', ...club),
    sel('讀 member_pay', pg('payroll'), 'member_pay', 'user_id = $1', [C.p1u]),
    sel('讀 pay_entries', pg('payroll'), 'pay_entries', 'user_id = $1', [C.p1u]),
    sel('讀 pay_adjustments', pg('payroll'), 'pay_adjustments', ...club),
    sel('讀 payouts', pg('payroll'), 'payouts', 'player_id = $1', [C.p1]),
    sel('讀 wallets', pg('customers'), 'wallets', 'customer_id = $1', [C.cid1]),
    sel('讀 wallet_txns', pg('customers'), 'wallet_txns', 'customer_id = $1', [C.cid1]),
    sel('讀 wallet_topups', pg('customers', 'pending'), 'wallet_topups', 'id = $1', [C.top1]),
    sel('讀 slot_overdue', handle, 'slot_overdue', ...byOrder(o.late)),
    sel('讀 逐份評分', w => w.cs('ratings'), 'reviews', ...club),
    sel('讀 停用方案', staff, 'plans', 'club_id = $1 and not active', [C.id]),
    sel('讀 停用打手', staff, 'players', 'id = $1', [C.spare]),
    sel('讀 停用付款方式', staff, 'payment_methods', 'club_id = $1 and not active', [C.id]),
    sel('讀 停用儲值方案', staff, 'wallet_plans', 'club_id = $1 and not active', [C.id]),
    sel('讀 打手年齡', staff, 'player_ages', 'player_id = $1', [C.p1]),
    sel('讀 停用特價', pg('plans'), 'flash_sales', ...club),
    rows('flash_sale_list 停用特價', pg('plans'), 'flash_sale_list($1)', 'not active', C.id),
    rows('rating_summary（功能關閉）', pg('ratings'), 'rating_summary($1)', 'true', C.id),
    /* 刻意仍照身分 */
    sel('讀 club_private（抽成）', isAcct, 'club_private', ...club),
    sel('讀 player_private（抽成）', isAcct, 'player_private', 'player_id = $1', [C.p1]),
    sel('讀 order_deletions', isAcct, 'order_deletions', ...club),
    rows('tier_status 看別人', isAcct, 'tier_status($1,$2)', 'player_id = $3', C.id, m, C.p1),
    /* 只有老闆 */
    sel('讀 contribution_log', never, 'contribution_log', ...club),
    sel('讀 account_audit', never, 'account_audit', ...club),
    sel('讀 staff_applications', never, 'staff_applications', 'id = $1', [C.app]),
    sel('讀 別人的 memberships', never, 'memberships', 'user_id = $1', [C.c2]),
    /* 派單 */
    call('assign_slot', move, 'assign_slot', o.open, 0, C.p9),
    call('cancel_invite', move, 'cancel_invite', o.inv, 1),
    call('post_to_hall', move, 'post_to_hall', o.open, 0, '', false),
    call('recall_from_hall', move, 'recall_from_hall', o.hall),
    /* 處理訂單 */
    call('set_order_status', handle, 'set_order_status', o.run, '已排定'),
    call('cancel_order', handle, 'cancel_order', o.cancel),
    call('cancel_order 已結單', handle, 'cancel_order', o.done),
    call('resolve_dispute', handle, 'resolve_dispute', o.dispute, '完成', '已確認'),
    call('add_relay', handle, 'add_relay', o.run, 0, C.p9, ''),
    call('remove_relay', handle, 'remove_relay', o.relay, 0),
    call('set_contribution', handle, 'set_contribution', o.relay, 0, C.p9, 2),
    rows('overdue_list', handle, 'overdue_list($1)', 'true', C.id),
    call('unlock_overdue', handle, 'unlock_overdue', o.late, 0, 60),
    call('refund_preview', handle, 'refund_preview', o.paid),
    call('refund_and_cancel', handle, 'refund_and_cancel', o.paid, ''),
    call('create_order 代客', pg('orders'), 'create_order', C.id, manual),
    ['quote_order 查顧客的限購', pg('orders'), "select 1 where quote_order($1,$2)->'limit'->>'available' = 'false'", [C.id, quote]],
    rows('order_contact', reads, 'order_contact($1)', 'phone is not null', o.open),
    /* 顧客頁 */
    rows('customer_list', pg('customers'), 'customer_list($1)', 'true', C.id),
    rows('customer_orders', pg('customers'), 'customer_orders($1,$2)', 'true', C.id, C.cid1),
    call('update_customer', w => w.cs('customers'), 'update_customer', C.cid2, '改名', '', ''),
    call('staff_topup', wallet, 'staff_topup', C.id, C.cid1, null, 100, 0, null, '', null),
    call('wallet_adjust', wallet, 'wallet_adjust', C.id, C.cid1, 10, 0, '測試'),
    call('wallet_cash_refund', wallet, 'wallet_cash_refund', C.id, C.cid1, 10, false, '測試'),
    call('wallet_set_expiry', wallet, 'wallet_set_expiry', C.id, C.cid1, null, '測試'),
    /* 收款與帳務 */
    call('confirm_topup', pg('pending'), 'confirm_topup', C.top1),
    call('reject_topup', pg('pending'), 'reject_topup', C.top2, '查無款項'),
    call('confirm_payment', pg('pending'), 'confirm_payment', o.state),
    call('confirm_tip', pg('pending'), 'confirm_tip', C.tip),
    call('update_order_finance', pg('ledger'), 'update_order_finance', o.state, { note: 'x' }),
    rows('ledger', pg('ledger', 'export'), "ledger($1,'2000-01-01','2100-01-01')", 'true', C.id),
    rows('cash_rows', pg('ledger', 'export'), 'cash_rows($1,$2)', 'true', C.id, m),
    call('money_summary', pg('ledger'), 'money_summary', C.id, m),
    call('revenue_summary', pg('ledger'), 'revenue_summary', C.id, m),
    sel('改 expenses', pg('expenses'), 'expenses', ...club).map((x, i) => (i === 2 ? "update expenses set note = 'x' where club_id = $1 returning 1" : x)),
    ['新增 expenses', pg('expenses'), "insert into expenses (club_id, spent_on, item, amount) values ($1, current_date, 'x', 1) returning 1", [C.id]],
    ['刪 expenses', pg('expenses'), 'delete from expenses where club_id = $1 returning 1', [C.id]],
    /* 薪資 */
    rows('payroll 看別人', pg('payroll', 'export'), 'payroll($1,$2)', 'user_id = $3', C.id, m, C.p1u),
    rows('payroll_detail', pg('payroll'), 'payroll_detail($1,$2,$3)', 'true', C.id, m, C.p1),
    call('mark_paid', pg('payroll'), 'mark_paid', C.id, m, C.p9, null),
    call('add_pay_adjustment', pg('payroll'), 'add_pay_adjustment', C.id, C.p9, null, m, 5, '測試'),
    call('void_pay_adjustment', pg('payroll'), 'void_pay_adjustment', C.adj),
    rows('pay_adjustments_list', pg('payroll'), 'pay_adjustments_list($1,$2)', 'true', C.id, m),
    ['新增 member_pay', pg('payroll'), "insert into member_pay (club_id, user_id, pay_type, amount) values ($1,$2,'monthly',1) returning 1", [C.id, C.p9u]],
    ['改 member_pay', pg('payroll'), 'update member_pay set amount = 2 where user_id = $1 returning 1', [C.p1u]],
    ['新增 pay_entries', pg('payroll'), 'insert into pay_entries (club_id, user_id, month, units) values ($1,$2,$3,1) returning 1', [C.id, C.p9u, m]],
    rows('account_list 員工列', pg('payroll'), 'account_list($1)', 'user_id = $2', C.id, C.p1u),
    rows('account_list 顧客列（帳號管理）', isCs, 'account_list($1)', 'user_id = $2', C.id, C.c2),
    /* 客服固定的帳號管理 */
    call('reset_password 顧客', isCs, 'reset_password', C.id, C.c2, 'newpassword1'),
    call('set_member_active 顧客', isCs, 'set_member_active', C.id, C.c2, false),
    call('link_walkin', isCs, 'link_walkin', C.id, C.walkin, C.c2),
    /* 方案、打手 */
    ['改方案', pg('plans'), 'update plans set sort = 7 where id = $1 returning 1', [C.planB]],
    ['改打手', pg('players'), 'update players set bio = $2 where id = $1 returning 1', [C.p9, 'x']],
    call('set_player_categories', pg('players'), 'set_player_categories', C.id, ['甲'], '{}'),
    call('reorder_featured', pg('plans'), 'reorder_featured', C.id, [C.feat[1], C.feat[0]]),
    call('save_flash_sale', pg('plans'), 'save_flash_sale', C.id, C.flash, C.subB, 400, new Date(Date.now() - 36e5).toISOString(), new Date(Date.now() + 36e5).toISOString()),
    call('set_flash_sale_active', pg('plans'), 'set_flash_sale_active', C.flash, true),
    call('delete_flash_sale', pg('plans'), 'delete_flash_sale', C.flash),
    /* 只有老闆，表裡全勾也一樣 */
    call('set_member_roles', never, 'set_member_roles', C.id, C.c2, ['customer', 'cs'], null),
    call('review_application', never, 'review_application', C.app, false, null, null),
    call('delete_order', never, 'delete_order', o.dead, ''),
    call('retier', never, 'retier', C.id, m),
    call('改結單的單（狀態）', never, 'set_order_status', o.done, '進行中'),
    call('改結單的單（打手）', never, 'assign_slot', o.done, 0, C.p9),
    call('change_account_phone', never, 'change_account_phone', C.id, C.c3, `0977${C.c3.replace(/\D/g, '').slice(0, 6).padEnd(6, '1')}`),
    call('reset_password 員工', never, 'reset_password', C.id, C.p9u, 'newpassword1'),
    call('set_member_active 員工', never, 'set_member_active', C.id, C.p9u, false),
    ['改抽成', never, 'update club_private set commission_pct = 1 where club_id = $1 returning 1', [C.id]],
    ['改個人抽成', never, 'update player_private set commission_pct = 1 where player_id = $1 returning 1', [C.p1]],
    ['改規則', never, "update club_settings set rules = '{}' where club_id = $1 returning 1", [C.id]],
    ['改網站文字', never, "update club_settings set texts = '{}' where club_id = $1 returning 1", [C.id]],
    ['改外觀', never, "update club_settings set look = '{}' where club_id = $1 returning 1", [C.id]],
    ['改功能開關', never, 'update club_settings set feat_flash = false where club_id = $1 returning 1', [C.id]],
    ['改俱樂部名稱', never, "update clubs set name = 'x' where id = $1 returning 1", [C.id]],
    ['改付款方式', never, "update payment_methods set account = 'x' where club_id = $1 returning 1", [C.id]],
    ['新增儲值方案', never, "insert into wallet_plans (club_id, name, pay_amount) values ($1,'x',100) returning 1", [C.id]]
  ];
}
/* 39 才有的東西（升級前後對照時跳過） */
const probes39 = C => [
  ['改權限表', () => false, "update club_settings set perms = '{}' where club_id = $1 returning 1", [C.id]],
  ['直接叫改帳本體', null, 'select app.update_order_finance_core($1, $2)', [C.o.state, { note: 'x' }]],
  ['直接叫薪資本體', null, 'select app.payroll_rows($1, $2, true)', [C.id, C.month]]
];
/* 一項一個交易、一律 rollback，跑完資料不變 */
async function outcomes(uid, probes) {
  const out = {};
  for (const [name, , sql, params] of probes) {
    await begin(db, uid);
    try { out[name] = (await db.query(sql, params)).rowCount ? 'ok' : 'deny'; }
    catch (e) { out[name] = e.code === '42501' ? 'deny' : 'err ' + e.message; }
    await db.query('rollback');
  }
  return out;
}
/* roles：這個人的身分；perms：權限表的覆寫。回傳每一項應該是 ok 還是 deny */
function expected(probes, roles, perms = {}) {
  const has = (r, p) => roles.includes(r) && ((perms[r] || {})[p] ?? DEFAULT39[r].includes(p));
  const owner = roles.includes('owner');
  const w = { cs: p => owner || has('cs', p), acct: p => owner || has('accountant', p), isCs: owner || roles.includes('cs'), isAcct: owner || roles.includes('accountant') };
  w.p = p => owner || has('cs', p) || has('accountant', p);
  w.any = (...ps) => ps.some(w.p);
  return Object.fromEntries(probes.map(([name, need]) => [name, need && (owner || need(w)) ? 'ok' : 'deny']));
}
const diff39 = (got, want) => Object.keys(want).filter(k => got[k] !== want[k]).map(k => `${k}：應該 ${want[k]}，實際 ${got[k]}`);
const check39 = async (uid, probes, roles, perms, label) => assert.deepEqual(diff39(await outcomes(uid, probes), expected(probes, roles, perms)), [], label);
const people39 = (C, D) => ({ owner: C.owner, cs: C.cs, acct: C.acct, both: C.both, 打手: C.p9u, 顧客甲: C.c1, 顧客乙: C.c2, 訪客: null, 別家老闆: D.owner, 別家客服: D.cs, 別家會計: D.acct });

/* 套到 38 為止建好資料、記下每個人每一項的結果，再套 39，比對一模一樣 */
async function upgrade39(name, rules, wantPerms) {
  await su(`create database ${name}`);
  const main = db, c = new Client({ user: 'postgres', database: name });
  await c.connect();
  db = c;
  try {
    const root = path.join(__dirname, '..'), read = f => fs.readFileSync(path.join(root, f), 'utf8');
    await c.query(read('local/00_local_shim.sql').replace(/^create role .*$/gm, ''));
    const files = fs.readdirSync(path.join(root, 'migrations')).sort();
    for (const f of files.filter(f => f < '39')) await c.query(read('migrations/' + f));
    const [C, D] = await permFixture('up39');
    await setRules(C, { cs_refund: true, cs_cancel_closed: true, ...rules });
    const probes = permProbes(C), before = {};
    for (const [who, uid] of Object.entries(people39(C, D))) before[who] = await outcomes(uid, probes);
    const dRules = (await one('select rules from club_settings where club_id = $1', [D.id])).rules;
    for (const f of files.filter(f => f >= '39')) await c.query(read('migrations/' + f));
    for (const [who, uid] of Object.entries(people39(C, D))) assert.deepEqual(diff39(await outcomes(uid, probes), before[who]), [], `${name}：${who} 升級前後不同`);
    assert.deepEqual(await one('select rules, perms from club_settings where club_id = $1', [C.id]), { rules: { cs_refund: true, cs_cancel_closed: true }, perms: wantPerms });
    assert.deepEqual(await one('select rules, perms from club_settings where club_id = $1', [D.id]), { rules: dRules, perms: {} });
    return before;
  } finally { db = main; await c.end(); }
}

test('39a 升級前後：預設權限下每個身分的每一項讀寫結果完全相同', async () => {
  const before = await upgrade39('mig39a', {}, {});
  /* 探測項目本身要有意義：老闆全部做得到，會計和客服各有做得到、做不到的 */
  assert.deepEqual(Object.entries(before.owner).filter(([, v]) => v !== 'ok'), []);
  for (const who of ['cs', 'acct']) assert.ok(Object.values(before[who]).includes('ok') && Object.values(before[who]).includes('deny'), who);
});

test('39b 升級帶過舊規則：原本讓會計管方案／打手的店，套用後權限表自動打勾、行為不變', async () => {
  await upgrade39('mig39b', { acct_plans: true, acct_players: true }, ACCT_BOTH);
  await upgrade39('mig39c', { acct_plans: true, acct_players: false }, ACCT_PLANS);
});

test('39c 預設值對照盤點：客服、會計、兩者兼任的每一項允許／拒絕；老闆全部可以', async () => {
  const [C, D] = await permFixture('r39c');
  const probes = [...permProbes(C), ...probes39(C)];
  await check39(C.cs, probes, ['cs'], {}, '客服');
  await check39(C.acct, probes, ['accountant'], {}, '會計');
  await check39(C.both, probes, ['cs', 'accountant'], {}, '兼任');
  /* 老闆：除了只給函式內部用的兩個本體，全部可以；權限表全部取消勾選也一樣 */
  await setPerms(C, { cs: onlyPages([]), accountant: onlyPages([]) });
  const got = await outcomes(C.owner, probes);
  assert.deepEqual(Object.keys(got).filter(k => got[k] !== 'ok').sort(), ['直接叫改帳本體', '直接叫薪資本體']);
  for (const uid of [D.owner, D.cs, D.acct, null]) await check39(uid, probes, [], {}, '別家／訪客');
});

test('39d 勾選與取消：每一頁單獨打開、單獨關掉、全開、全關，客服與會計的每一項都跟著權限表走', async () => {
  const [C] = await permFixture('r39d');
  const probes = [...permProbes(C), ...probes39(C)];
  for (const [role, uid] of [['cs', C.cs], ['accountant', C.acct]]) {
    const variants = [['全開', onlyPages(PAGES)], ['全關', onlyPages([])],
      ...PAGES.map(p => [`只改 ${p}`, { [p]: !DEFAULT39[role].includes(p) }]), ...PAGES.map(p => [`只開 ${p}`, onlyPages([p])])];
    for (const [label, v] of variants) {
      await setPerms(C, { [role]: v });
      await check39(uid, probes, [role], { [role]: v }, `${role} ${label}`);
    }
  }
});

test('39e 一人兼客服與會計：拿兩邊的聯集；只改其中一邊不影響另一邊', async () => {
  const [C] = await permFixture('r39e');
  const probes = permProbes(C);
  for (const [label, perms] of [
    ['兩邊全關', { cs: onlyPages([]), accountant: onlyPages([]) }],
    ['客服全關', { cs: onlyPages([]) }], ['會計全關', { accountant: onlyPages([]) }],
    ['客服只剩待收款、會計只剩顧客', { cs: onlyPages(['pending']), accountant: onlyPages(['customers']) }],
    ['客服只剩派單台、會計只剩訂單', { cs: onlyPages(['dispatch']), accountant: onlyPages(['orders']) }]
  ]) {
    await setPerms(C, perms);
    await check39(C.both, probes, ['cs', 'accountant'], perms, label);
  }
});

test('39f 全部打勾：打手、顧客、訪客、別家一點都沒多；停用的員工什麼都沒有', async () => {
  const [C, D] = await permFixture('r39f');
  const probes = permProbes(C), all = { cs: onlyPages(PAGES), accountant: onlyPages(PAGES) };
  const outsiders = [C.p9u, C.c1, C.c2, null, D.cs, D.acct];
  const before = [];
  for (const uid of outsiders) before.push(await outcomes(uid, probes));
  await setPerms(C, all);
  await setPerms(D, all);
  for (const [i, uid] of outsiders.entries()) assert.deepEqual(diff39(await outcomes(uid, probes), before[i]), [], `第 ${i} 位`);
  for (const uid of [null, D.cs, D.acct]) await check39(uid, probes, [], {}, '訪客／別家');
  /* 停用（含客服停用不了的員工由老闆停用） */
  for (const uid of [C.cs, C.acct, C.both]) await rpc(C.owner, 'set_member_active', C.id, uid, false);
  const gone = await outcomes(C.c2, probes);
  for (const uid of [C.cs, C.acct, C.both]) {
    const got = await outcomes(uid, probes);
    assert.deepEqual(Object.keys(got).filter(k => got[k] === 'ok' && gone[k] !== 'ok'), [], '停用後只剩一般外人看得到的');
  }
});

test('39g 權限表只有該店老闆能寫；格式不對一律拒絕', async () => {
  const [C, D] = await rulesPair('r39g');
  const all = { cs: onlyPages(PAGES) };
  for (const uid of [C.cs, C.acct, C.p1u, C.c1, D.owner, D.cs]) assert.equal((await setPerms(C, all, uid)).length, 0);
  await rejects(as(null, "update club_settings set perms = '{}' where club_id = $1", [C.id]), DENIED, 'anon');
  for (const bad of [[], 'x', 1, { boss: {} }, { owner: { orders: false } }, { player: { orders: true } }, { cs: [] }, { cs: true }, { cs: { settings: true } },
    { cs: { accounts: true } }, { accountant: { look: true } }, { cs: { orders: 'true' } }, { cs: { orders: null } }, { cs: { orders: 1 } }])
    await rejects(setPerms(C, bad), /權限表/, JSON.stringify(bad));
  await rejects(as(C.owner, 'update club_settings set perms = null where club_id = $1', [C.id]), /權限表|null/);
  for (const ok of [{}, { cs: {} }, { cs: { ledger: true }, accountant: { payroll: false } }]) assert.equal((await setPerms(C, ok)).length, 1);
  assert.deepEqual((await one('select perms from club_settings where club_id = $1', [D.id])).perms, {});
});

test('39h 拿到別頁權限後做得到整套事情；原本的防護照樣管到他：自己接的單、退款規則、自己與會計的薪水、綁定打手', async () => {
  const [C] = await permFixture('r39h');
  await setPerms(C, { accountant: { orders: true }, cs: { ledger: true, pending: true, payroll: true, players: true, plans: true } });
  /* 會計拿到訂單管理：代客下單 → 指派 → 改狀態 → 取消，時間軸署名是會計 */
  const o = await rpc(C.acct, 'create_order', C.id, input(C, { date: await freshDay(), extra: { customer_id: C.cid1 } }));
  await rpc(C.acct, 'assign_slot', o.id, 0, C.p9);
  await rpc(C.acct, 'set_order_status', o.id, '進行中');
  await rpc(C.acct, 'cancel_order', o.id);
  const ev = await su('select actor, text from order_events where order_id = $1 order by id', [o.id]);
  assert.ok(ev.some(e => e.text === '訂單狀態改為「已取消」' && e.actor === '會計'), JSON.stringify(ev));
  /* 客服拿到待確認收款與帳務：確認收款、改帳；營收摘要和老闆看到的一樣（不需要薪資頁） */
  const x = await order(C);
  await rpc(C.cs, 'confirm_payment', x.id);
  await rpc(C.cs, 'update_order_finance', x.id, { note: '客服改的' });
  await setPerms(C, { cs: { ledger: true } });
  assert.deepEqual(await rpc(C.cs, 'revenue_summary', C.id, C.month), await rpc(C.owner, 'revenue_summary', C.id, C.month));
  assert.deepEqual((await as(C.cs, 'select user_id from payroll($1,$2)', [C.id, C.month])).filter(r => r.user_id !== C.cs), [], '沒有薪資頁仍看不到別人的薪水');
  await setPerms(C, { accountant: { orders: true }, cs: { ledger: true, pending: true, payroll: true, players: true, plans: true } });
  /* 薪水：不能改自己的，也不能改會計的 */
  const set = (uid, user) => as(uid, "insert into member_pay (club_id, user_id, pay_type, amount) values ($1,$2,'monthly',99999)", [C.id, user]);
  await rejects(set(C.cs, C.cs), /不能改自己的薪資/);
  await rejects(as(C.cs, 'insert into pay_entries (club_id, user_id, month, units) values ($1,$2,$3,99)', [C.id, C.cs, C.month]), /不能改自己的薪資/);
  await rejects(rpc(C.cs, 'add_pay_adjustment', C.id, null, C.cs, C.month, 100, 'x'), /不能替自己/);
  await rejects(rpc(C.cs, 'mark_paid', C.id, C.month, null, C.cs), /不能改自己的薪資|找不到/);
  await rejects(set(C.cs, C.acct), /會計的薪水只有老闆/);
  await set(C.cs, C.p9u);
  assert.equal((await as(C.cs, 'select * from account_list($1) where user_id = $2', [C.id, C.p1u]))[0].phone, null, '薪資頁看得到員工名單，看不到員工電話');
  /* 打手、方案頁：綁定帳號的打手不能刪、算體驗單不能勾 */
  await rejects(as(C.cs, 'delete from players where id = $1', [C.p1]), /只有老闆能刪除/);
  const sub = (await as(C.cs, 'insert into sub_plans (club_id, plan_id, name, price, hours, tier_count) values ($1,$2,$3,100,1,true) returning id, tier_count', [C.id, C.planB, '偷勾']))[0];
  assert.equal(sub.tier_count, false);
  /* 自己接的單：會計兼打手，拿到訂單管理也不能裁定／改狀態／接力自己的單 */
  await rpc(C.owner, 'set_member_roles', C.id, C.p1u, ['customer', 'player', 'accountant'], null);
  for (const [fn, args] of [['resolve_dispute', [C.o.dispute, '完成', 'x']], ['set_order_status', [C.o.dispute, '進行中']], ['add_relay', [C.o.dispute, 0, C.p9, '']]])
    await rejects(rpc(C.p1u, fn, ...args), /你有接這張單/, fn);
  /* 退款與結單取消照舊看規則 */
  await setRules(C, {});
  await rejects(rpc(C.acct, 'refund_and_cancel', C.o.paid, ''), DENIED, '沒開 cs_refund');
  await rejects(rpc(C.acct, 'cancel_order', C.o.done), DENIED, '沒開 cs_cancel_closed');
  await setRules(C, { cs_refund: true });
  await rpc(C.acct, 'refund_and_cancel', C.o.paid, '');
  assert.equal((await one('select status from orders where id = $1', [C.o.paid])).status, '已取消');
});

test('39i 截圖空間（80_storage.sql，含已上線環境由 39 換掉舊版）：儲值截圖跟「待確認收款」，訂單截圖跟看得到訂單的人', async () => {
  const [C, D] = await rulesPair('r39i');
  const o = await order(C);
  const st = fs.readFileSync(path.join(__dirname, '../80_storage.sql'), 'utf8');
  const fns = st.slice(st.indexOf('create function app.try_uuid'), st.indexOf('create policy'));
  const m39 = fs.readFileSync(path.join(__dirname, '../migrations/39_permissions.sql'), 'utf8');
  const upgrade = m39.slice(m39.indexOf('do $$'));
  const names = [`${C.id}/${o.id}/a.jpg`, `${C.id}/topups/${o.id}/a.jpg`];
  const check = async uid => {
    await db.query('set local role authenticated');
    await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: uid })]);
    const out = [];
    for (const n of names) out.push((await db.query('select app.can_access_shot($1) ok', [n])).rows[0].ok === true);
    await db.query('reset role');
    return out;
  };
  for (const old of [false, true]) {
    for (const [perms, cs, acct] of [[{}, [true, false], [true, true]],
      [{ cs: { pending: true }, accountant: onlyPages(['expenses']) }, [true, true], [false, false]]]) {
      await setPerms(C, perms);
      await db.query('begin');
      try {
        await db.query(fns);
        if (old) {
          await db.query("create or replace function app.can_access_shot(p_name text) returns boolean language sql stable security definer as 'select false'");
          await db.query(upgrade);
        }
        assert.deepEqual(await check(C.cs), cs, `客服 ${JSON.stringify(perms)} ${old}`);
        assert.deepEqual(await check(C.acct), acct, `會計 ${JSON.stringify(perms)} ${old}`);
        assert.deepEqual(await check(C.owner), [true, true], '老闆');
        assert.deepEqual(await check(D.owner), [false, false], '別家');
        assert.deepEqual(await check(C.p1u), [false, false], '沒接這張單的打手');
      } finally { await db.query('rollback'); }
    }
  }
});

(async () => {
  db = await conn();
  let pass = 0, fail = 0, skip = 0;
  try { await setup(); }
  catch (e) { console.log('FAIL  建立測試資料\n      ' + e.message + '\n' + (e.where || e.stack)); await db.end(); process.exit(1); }
  for (const t of tests) {
    try {
      if (await t.fn() === SKIP) { skip++; console.log(`SKIP  ${t.name}（找不到展示版原始碼 ${DEMO_SRC}）`); }
      else { pass++; console.log('PASS  ' + t.name); }
    } catch (e) {
      fail++;
      console.log(`FAIL  ${t.name}\n      ${String(e.message).split('\n').join('\n      ')}${e.where ? '\n      ' + e.where.split('\n')[0] : ''}`);
      await db.query('rollback').catch(() => {});
    }
  }
  await db.end();
  console.log(`\n結果：${pass} 通過、${fail} 失敗、${skip} 略過（共 ${tests.length}）`);
  process.exit(fail ? 1 : 0);
})();

test('36 只能單護：不帶人數就是 1 位、收牌價；要 2 位被擋；計時單照基本時薪；特價也適用；只有老闆能改；別的子方案不變', async () => {
  const C = await duoClub('solo36');
  assert.equal((await one('select solo_only v from sub_plans where id = $1', [C.subB])).v, false, '預設不是只單護');
  for (const uid of [C.cs, C.acct, C.c1, C.p1u]) await as(uid, 'update sub_plans set solo_only = true where id = $1', [C.subB]).catch(() => {});
  assert.equal((await one('select solo_only v from sub_plans where id = $1', [C.subB])).v, false, '只有老闆能改');
  assert.equal((await q30(C)).team_size, 2, '原本是雙護');
  await as(C.owner, 'update sub_plans set solo_only = true where id = $1', [C.subB]);
  const q = await q30(C, { qty: 2 });
  assert.deepEqual([q.team_size, q.amounts, q.due], [1, [1200], 1200]);
  assert.equal((await q30(C, { team: 1 })).due, 600);
  await rejects(q30(C, { team: 2 }), /只開放單護/);
  const o = await bare(C);
  assert.deepEqual([(await O(o.id)).team_size, (await slots(o.id)).map(x => x.amount)], [1, [600]]);
  /* 計時單：只單護＝一位的基本時薪；指定打手照打手時薪 */
  assert.equal((await q30(C, { plan: 'planC', qty: 2 })).due, 1200, '計時單原本兩位');
  await as(C.owner, 'update sub_plans set solo_only = true where id = $1', [C.subC]);
  const h = await q30(C, { plan: 'planC', qty: 2 });
  assert.deepEqual([h.team_size, h.due], [1, 600]);
  const rate = (await one('select hourly_rate r from players where id = $1', [C.p1])).r;
  assert.equal((await q30(C, { plan: 'planC', qty: 2, players: ['p1'] })).due, rate * 2, '指定照打手時薪');
  /* 特價：只單護的項目也吃特價 */
  await rpc(C.owner, 'save_flash_sale', C.id, null, C.subB, 500, new Date(Date.now() - 6e4).toISOString(), new Date(Date.now() + 36e5).toISOString());
  const f = await q30(C);
  assert.deepEqual([f.team_size, f.due, f.flash.list_unit_price], [1, 500, 600]);
  /* 關掉就回到雙護 */
  await as(C.owner, 'update sub_plans set solo_only = false where id = $1', [C.subB]);
  assert.equal((await q30(C)).team_size, 2);
});

/* ================= 37 抽成級距（依當月體驗單量） ================= */
const TIERS = [{ min: 0, pct: 18 }, { min: 6, pct: 14 }, { min: 20, pct: 10 }, { min: 30, pct: 8 }];
const SMALL = [{ min: 2, pct: 14 }, { min: 3, pct: 10 }];
const round37 = x => Math.floor(x + 0.5);
const setTier = (C, on, tiers, by) => as(by || C.owner, 'update club_private set tier_on = $2, tiers = $3 where club_id = $1 returning 1', [C.id, on, JSON.stringify(tiers)]);
async function tierClub(slug, tiers = SMALL, on = true) {
  const C = await newClub(slug);
  C.trial = await newSub(C, '體驗單', { price: 199, tier_count: true });
  await setTier(C, on, tiers);
  await as(C.owner, 'update players set designate_fee = 0 where club_id = $1', [C.id]);   // 讓金額就是子方案價
  return C;
}
/* 下單（指定打手）→ 會計確認收款 → 客服結單。o.trial＝用體驗單子方案（$199），否則 $600 */
async function closed(C, o = {}) {
  const r = await order(C, { players: ['p1'], ...o, extra: { ...(o.trial ? { sub_plan_id: C.trial } : {}), ...(o.extra || {}) } });
  await rpc(C.acct, 'confirm_payment', r.id);
  await rpc(C.cs, 'set_order_status', r.id, '已結單');
  return r.id;
}
const rateOf = async (id, idx = 0) => { const x = (await slots(id))[idx]; return [x.pct, x.club_cut, x.player_share]; };
const expectRate = (price, pct) => [pct, round37(price * pct / 100), price - round37(price * pct / 100)];
const status37 = async (C, by, m) => (await as(by || C.owner, 'select * from tier_status($1, $2)', [C.id, m || await month()]));
const rowOf = async (C, key, m) => (await status37(C, C.owner, m)).find(r => r.player_id === C[key]);
const brief = r => [r.trial_count, Number(r.pct), r.source, r.next_min, r.next_pct == null ? null : Number(r.next_pct), r.locked];
/* 驗收 4：某打手某月 sum(club_cut) = Σ round((got − fee_exempt) × pct)，薪資表的抽成、分潤也一致 */
async function checkCut(C, key, pct) {
  const m = await month();
  const rows = await su(`select r.got, r.fee_exempt, r.pct::float pct, r.club_cut from (
      select s.order_id, f.got, f.fee_exempt, f.commission_pct pct, f.club_cut from order_slots s join slot_finance f using (order_id, idx)
        where s.player_id = $1 and not exists (select 1 from slot_members x where x.order_id = s.order_id and x.idx = s.idx)
      union all select x.order_id, f.got, f.fee_exempt, f.commission_pct, f.club_cut from slot_members x join slot_member_finance f using (order_id, idx, seq) where x.player_id = $1) r
    join orders o on o.id = r.order_id where o.status = '已結單' and to_char(o.closed_at at time zone 'Asia/Taipei', 'YYYY-MM') = $2`, [C[key], m]);
  if (pct != null) assert.ok(rows.every(r => r.pct === pct), `${key} 每一列都是 ${pct}%：${rows.map(r => r.pct)}`);
  const want = rows.reduce((n, r) => n + round37((r.got - r.fee_exempt) * r.pct / 100), 0);
  assert.equal(rows.reduce((n, r) => n + r.club_cut, 0), want);
  const pay = (await as(C.owner, 'select * from payroll($1, $2)', [C.id, m])).find(r => r.player_id === C[key]);
  assert.equal(pay.cut, want, '薪資表的已扣抽成');
  return { rows, want, pay };
}

test('37a 抽成級距關閉（預設）：金額與沒有這個功能完全相同；打開後要重新套用才會動舊單', async () => {
  const fresh = (await one("insert into clubs (slug, name) values ('tier-default', 'x') returning id")).id;
  assert.deepEqual(await one('select tier_on, tiers from club_private where club_id = $1', [fresh]), { tier_on: false, tiers: [] });
  const C = await tierClub('tier-off', [{ min: 0, pct: 5 }], false);
  const ids = [await closed(C, { trial: true }), await closed(C, { trial: true }), await closed(C)];
  assert.deepEqual(await rateOf(ids[0]), expectRate(199, 18));
  assert.deepEqual(await rateOf(ids[2]), expectRate(600, 18));
  assert.equal((await one('select tier_count v from orders where id = $1', [ids[0]])).v, true, '下單時凍結');
  assert.equal((await one('select tier_count v from orders where id = $1', [ids[2]])).v, false);
  assert.deepEqual(await status37(C), []);
  assert.equal(await rpc(C.owner, 'retier', C.id, await month()), 0);
  await setTier(C, true, [{ min: 0, pct: 5 }]);
  assert.deepEqual(await rateOf(ids[0]), expectRate(199, 18), '打開開關本身不改舊單');
  assert.equal(await rpc(C.owner, 'retier', C.id, await month()), 3);
  assert.deepEqual(await rateOf(ids[0]), expectRate(199, 5));
  assert.deepEqual(await rateOf(ids[2]), expectRate(600, 5));
  assert.equal(await rpc(C.owner, 'retier', C.id, await month()), 0, '重跑沒有東西要改');
  await setTier(C, false, [{ min: 0, pct: 5 }]);
  assert.deepEqual(await rateOf(ids[0]), expectRate(199, 5), '關掉不回復');
  const after = await closed(C, { trial: true });
  assert.deepEqual(await rateOf(after), expectRate(199, 18), '關閉後新結的單照原本抽成');
});

test('37b 門檻邊界 5/6、19/20、29/30：同月先前的單追溯重算；非體驗單套級距但不計數', async () => {
  const C = await tierClub('tier-bounds', TIERS);
  const other = await closed(C);   // 非體驗單
  assert.deepEqual(await rateOf(other), expectRate(600, 18));
  const ids = [];
  const want = n => (n >= 30 ? 8 : n >= 20 ? 10 : n >= 6 ? 14 : 18);
  for (let n = 1; n <= 30; n++) {
    ids.push(await closed(C, { trial: true }));
    if (![1, 5, 6, 19, 20, 29, 30].includes(n)) continue;
    const pct = want(n);
    for (const id of ids) assert.deepEqual(await rateOf(id), expectRate(199, pct), `${n} 單時體驗單 ${pct}%`);
    assert.deepEqual(await rateOf(other), expectRate(600, pct), `${n} 單時非體驗單 ${pct}%`);
    const o = await O(other);
    assert.deepEqual([o.cut, o.share], [round37(600 * pct / 100), 600 - round37(600 * pct / 100)]);
    const next = n >= 30 ? [null, null] : n >= 20 ? [30, 8] : n >= 6 ? [20, 10] : [6, 14];
    assert.deepEqual(brief(await rowOf(C, 'p1')), [n, pct, 'tier', ...next, false], `${n} 單的狀態`);
    const r = await checkCut(C, 'p1', pct);
    assert.equal(r.want, n * round37(199 * pct / 100) + round37(600 * pct / 100));
    assert.equal(r.pay.share, n * 199 + 600 - r.want);
  }
  assert.deepEqual(brief(await rowOf(C, 'p9')), [0, 18, 'tier', 6, 14, false]);
  /* 沒有符合任何級距＝俱樂部原本的抽成 */
  await setTier(C, true, [{ min: 99, pct: 1 }]);
  assert.equal(await rpc(C.owner, 'retier', C.id, await month()), 31);
  await checkCut(C, 'p1', 18);
  assert.deepEqual(brief(await rowOf(C, 'p1')), [30, 18, 'base', 99, 1, false]);
});

test('37c 雙人單兩位各算 1 單（數量不加乘）；接力的每位參與者都算；小費、加給不抽成', async () => {
  const C = await tierClub('tier-duo');
  await player(C, 'p2', '第三位', 300, 0, null);
  const first = await closed(C);                                   // p1 的非體驗單
  const duo = await closed(C, { trial: true, team: 2, players: ['p1', 'p9'], qty: 3, extra: { sub_plan_id: await newSub(C, '雙人體驗', { price: 301, price_duo: 301, allow_duo: true, tier_count: true }) } });
  for (const k of ['p1', 'p9']) assert.equal((await rowOf(C, k)).trial_count, 1, k);
  /* 接力：p1 開頭、p2 接手，兩人都算 */
  const r = await order(C, { players: ['p1'], extra: { sub_plan_id: C.trial } });
  await rpc(C.acct, 'confirm_payment', r.id);
  await rpc(C.cs, 'add_relay', r.id, 0, C.p2, '');
  await rpc(C.cs, 'set_order_status', r.id, '已結單');
  assert.deepEqual(await Promise.all(['p1', 'p2', 'p9'].map(async k => (await rowOf(C, k)).trial_count)), [2, 1, 1]);
  const members = async () => su('select x.player_id, f.commission_pct::float pct, f.got, f.club_cut, f.player_share from slot_members x join slot_member_finance f using (order_id, idx, seq) where x.order_id = $1 order by x.seq', [r.id]);
  let m = await members();
  assert.deepEqual(m.map(x => x.pct), [14, 18], '各人自己的級距');
  assert.deepEqual(m.map(x => x.club_cut), [round37(m[0].got * 0.14), round37(m[1].got * 0.18)]);
  assert.equal((await slots(r.id))[0].pct, 18, '位置的抽成＝目前拿著位置的人');
  assert.equal((await slots(r.id))[0].club_cut, m[0].club_cut + m[1].club_cut);
  assert.deepEqual(await rateOf(first), expectRate(600, 14));
  /* 第三張體驗單：p1 升到 10%，p2 的列不動 */
  await closed(C, { trial: true });
  m = await members();
  assert.deepEqual(m.map(x => x.pct), [10, 18]);
  assert.deepEqual(await rateOf(first), expectRate(600, 10));
  assert.equal((await rowOf(C, 'p9')).trial_count, 1);
  assert.equal((await slots(duo))[1].pct, 18, '另一位打手的位置照自己的');
  assert.equal((await slots(duo))[0].pct, 10);
  /* 小費、手動加給整筆給打手 */
  await rpc(C.c1, 'add_tip', first, [100], C.method, 'x');
  await rpc(C.acct, 'confirm_tip', (await one('select id from tips where order_id = $1', [first])).id);
  await rpc(C.acct, 'update_order_finance', first, JSON.stringify({ extra_total: 150 }));
  const s = (await slots(first))[0];
  assert.deepEqual([s.club_cut, s.player_share, s.tip_share + s.extra], [60, 540 + s.tip_share + s.extra, 150]);
  assert.ok(s.tip_share + s.extra > 0);
  for (const k of ['p1', 'p2', 'p9']) await checkCut(C, k);
});

test('37d 取消、退款並取消、改回進行中、老闆改派已結單的單：單數跟著變並重算', async () => {
  const C = await tierClub('tier-cancel');
  const plain = await closed(C);
  const t = [await closed(C, { trial: true }), await closed(C, { trial: true }), await closed(C, { trial: true })];
  assert.deepEqual(await rateOf(plain), expectRate(600, 10));
  await rpc(C.owner, 'refund_and_cancel', t[2], '測試');
  assert.equal((await rowOf(C, 'p1')).trial_count, 2);
  assert.deepEqual(await rateOf(plain), expectRate(600, 14));
  assert.deepEqual(await rateOf(t[0]), expectRate(199, 14));
  assert.equal((await O(t[2])).cut, 0);
  await rpc(C.owner, 'set_order_status', t[1], '進行中');
  assert.deepEqual(await rateOf(plain), expectRate(600, 18), '1 單：沒有符合的級距');
  await rpc(C.owner, 'set_order_status', t[1], '已結單');
  assert.deepEqual(await rateOf(plain), expectRate(600, 14));
  assert.deepEqual(await rateOf(t[1]), expectRate(199, 14));
  /* 改派：p1 少一張、p9 多一張 */
  await rpc(C.owner, 'assign_slot', t[1], 0, C.p9);
  assert.deepEqual([(await rowOf(C, 'p1')).trial_count, (await rowOf(C, 'p9')).trial_count], [1, 1]);
  assert.deepEqual(await rateOf(plain), expectRate(600, 18));
  await rpc(C.owner, 'assign_slot', t[0], 0, C.p9);
  assert.deepEqual(await rateOf(t[0]), expectRate(199, 14), '新打手湊到 2 單');
  assert.deepEqual(await rateOf(t[1]), expectRate(199, 14));
  await rpc(C.owner, 'cancel_order', t[0]);
  assert.deepEqual(await rateOf(t[1]), expectRate(199, 18));
});

test('37e 個人抽成優先，級距完全不動他；拿掉個人抽成後重新套用', async () => {
  const C = await tierClub('tier-personal');
  await as(C.owner, 'update player_private set commission_pct = 25 where player_id = $1', [C.p1]);
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push(await closed(C, { trial: true }));
  for (const id of ids) assert.deepEqual(await rateOf(id), expectRate(199, 25));
  assert.deepEqual(brief(await rowOf(C, 'p1')), [3, 25, 'personal', null, null, false]);
  assert.equal(await rpc(C.owner, 'retier', C.id, await month()), 0);
  await as(C.owner, 'update player_private set commission_pct = null where player_id = $1', [C.p1]);
  assert.equal(await rpc(C.owner, 'retier', C.id, await month()), 3);
  for (const id of ids) assert.deepEqual(await rateOf(id), expectRate(199, 10));
  /* 之後再設個人抽成：已經套過的單不動（新單照個人抽成） */
  await as(C.owner, 'update player_private set commission_pct = 30 where player_id = $1', [C.p1]);
  assert.equal(await rpc(C.owner, 'retier', C.id, await month()), 0);
  assert.deepEqual(await rateOf(ids[0]), expectRate(199, 10));
  assert.deepEqual(await rateOf(await closed(C, { trial: true })), expectRate(199, 30));
});

test('37f 已發薪的月份完全不重算（改級距、重新套用、新結單、取消都一樣）；月份以台北時間分界', async () => {
  const C = await tierClub('tier-paid');
  const a = await closed(C, { trial: true }), b = await closed(C, { trial: true });
  const m = await month();
  await rpc(C.owner, 'mark_paid', C.id, m, C.p1, null);
  const snap = async () => JSON.stringify([await rateOf(a), await rateOf(b)]);
  const before = await snap(), paid = await one('select * from payouts where player_id = $1', [C.p1]);
  const c = await closed(C, { trial: true });
  assert.equal(await snap(), before);
  assert.deepEqual(await rateOf(c), expectRate(199, 18), '發薪後才結的單維持下單時的抽成');
  await setTier(C, true, [{ min: 0, pct: 1 }]);
  assert.equal(await rpc(C.owner, 'retier', C.id, m), 0);
  await rpc(C.owner, 'cancel_order', c);
  assert.equal(await snap(), before);
  assert.deepEqual(await one('select * from payouts where player_id = $1', [C.p1]), paid);
  assert.deepEqual(brief(await rowOf(C, 'p1')), [2, 14, 'tier', null, null, true], '顯示實際用的抽成');

  /* 2026-02-28 16:30 UTC ＝台北 3/1 00:30 → 算 3 月 */
  await setTier(C, true, SMALL);
  const ids = [await closed(C, { trial: true, players: ['p9'] }), await closed(C, { trial: true, players: ['p9'] })];
  assert.deepEqual(await rateOf(ids[0]), expectRate(199, 14));
  await su("update orders set closed_at = '2025-02-28T15:59:00Z' where id = $1", [ids[0]]);   // 台北 2/28 23:59
  await su("update orders set closed_at = '2025-02-28T16:00:00Z' where id = $1", [ids[1]]);   // 台北 3/1 00:00
  assert.deepEqual([(await rowOf(C, 'p9', '2025-02')).trial_count, (await rowOf(C, 'p9', '2025-03')).trial_count, (await rowOf(C, 'p9', m)).trial_count], [1, 1, 0]);
  for (const id of ids) assert.deepEqual(await rateOf(id), expectRate(199, 18), '分到兩個月後各只有 1 單');
  await su("update orders set closed_at = '2025-02-28T16:00:00Z' where id = $1", [ids[0]]);
  for (const id of ids) assert.deepEqual(await rateOf(id), expectRate(199, 14));
});

test('37g 權限：只有老闆改設定與重新套用；tier_status 打手只看自己；別家不受影響；不合法的級距被擋', async () => {
  const C = await tierClub('tier-perm'), D = await tierClub('tier-perm-other', SMALL, false);
  const d = [await closed(D, { trial: true }), await closed(D, { trial: true })];
  for (let i = 0; i < 2; i++) await closed(C, { trial: true });
  for (const uid of [C.cs, C.acct, C.p1u, C.c1, D.owner])
    assert.equal((await setTier(C, false, [], uid)).length, 0, '只有本店老闆能改');
  await rejects(as(null, 'update club_private set tier_on = false where club_id = $1', [C.id]), DENIED, '未登入');
  assert.deepEqual(await one('select tier_on, jsonb_array_length(tiers) n from club_private where club_id = $1', [C.id]), { tier_on: true, n: 2 });
  for (const uid of [C.cs, C.acct, C.p1u, C.c1]) await as(uid, 'update sub_plans set tier_count = false where id = $1', [C.trial]);
  assert.equal((await one('select tier_count v from sub_plans where id = $1', [C.trial])).v, true);
  const m = await month();
  for (const uid of [C.cs, C.acct, C.p1u, C.c1, D.owner]) await rejects(rpc(uid, 'retier', C.id, m), DENIED, 'retier');
  await rejects(rpc(null, 'retier', C.id, m), DENIED);
  await rejects(rpc(C.owner, 'retier', C.id, 'x'), /月份/);
  assert.equal((await status37(C, C.owner)).length, 2);
  assert.equal((await status37(C, C.acct)).length, 2);
  assert.deepEqual((await status37(C, C.p1u)).map(r => r.player_id), [C.p1]);
  for (const uid of [C.cs, C.c1, D.owner, null]) await rejects(status37(C, uid || '00000000-0000-0000-0000-000000000000'), DENIED, 'tier_status');
  await rejects(as(null, 'select * from tier_status($1, $2)', [C.id, m]), DENIED, 'anon');
  for (const [fn, args] of [['apply_tier', [C.id, C.p1, m]], ['tier_rate', [C.id, C.p1, m]], ['tier_count', [C.id, C.p1, m]]])
    await rejects(as(C.owner, `select app.${fn}($1,$2,$3)`, args), DENIED, fn);
  for (const id of d) assert.deepEqual(await rateOf(id), expectRate(199, 18), '別家不受影響');

  const bad = [[{ min: -1, pct: 5 }], [{ min: 1.5, pct: 5 }], [{ min: 1, pct: 101 }], [{ min: 1, pct: -1 }], [{ min: 1, pct: 5.555 }], [{ min: '1', pct: 5 }], [{ min: 1 }],
    [{ min: 1, pct: 5, x: 1 }], [1], [[1, 2]], [null], { min: 1, pct: 5 }, [{ min: 1, pct: 5 }, { min: 1, pct: 6 }], Array.from({ length: 9 }, (_, i) => ({ min: i, pct: 5 }))];
  for (const t of bad) await rejects(setTier(C, true, t), /抽成級距/, JSON.stringify(t));
  await setTier(C, true, Array.from({ length: 8 }, (_, i) => ({ min: i, pct: 12.5 })));
});

test('37h 併發：同一打手兩張體驗單同時結單，後提交的數得到前面那張', async () => {
  const C = await tierClub('tier-race', [{ min: 2, pct: 10 }]);
  const ids = [];
  for (let i = 0; i < 2; i++) {
    const r = await order(C, { players: ['p1'], extra: { sub_plan_id: C.trial } });
    await rpc(C.acct, 'confirm_payment', r.id);
    ids.push(r.id);
  }
  const a = await conn(), b = await conn();
  try {
    await begin(a, C.cs); await begin(b, C.cs);
    await a.query('select set_order_status($1, $2)', [ids[0], '已結單']);
    await b.query('select set_order_status($1, $2)', [ids[1], '已結單']);
    await Promise.all([a.query('commit'), b.query('commit')]);
  } finally { await a.end(); await b.end(); }
  for (const id of ids) assert.deepEqual(await rateOf(id), expectRate(199, 10));
});
