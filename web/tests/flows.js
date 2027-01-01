const fs = require('fs');
const L = require('./lib');
const { T, assert, eq, num, sql, one, club, open, close, reload, go, tab, role, idle, settle, closeModals, upload, shot, plan, orderByNo, slotsOf, book, api, newCustomer, payFor, login } = L;

const INVITE = '如果闆闆願意，可以幫我們填寫一下陪陪評分表～這能讓我們更直接的收到闆闆意見，便加以改進';
/* 依序填 技術、聲音、情緒價值、總滿意度 */
const rate = async (p, pid, scores, comment) => {
  const box = `[data-rate="${pid}"]`;
  for (const [i, k] of ['skill', 'voice', 'emotion', 'overall'].entries()) await p.selectOption(`${box} select[data-k="${k}"]`, String(scores[i]));
  if (comment) await p.fill(`${box} textarea`, comment);
};
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const players = () => T.data.clubs.lc.players;
const state = {};   // 前面流程做出來的訂單，後面接著用
const card = (p, id, sel = '') => `[data-order="${id}"] ${sel}`;
const ymdTpe = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);

/* ---------- A. 驗收 8 ---------- */
test('A 驗收8：手機註冊下單，客服派單台 5 秒內出現', async () => {
  const cs = await open({ user: 'cs', admin: true });
  await tab(cs, 'dispatch');
  const buyer = await open({ view: 'mobile' });
  await buyer.click('#userbtn');
  await buyer.click('[data-mode="register"]');
  await buyer.fill('#lg-phone', '0922-333-444');
  await buyer.fill('#lg-pass', 'newpass123');
  await buyer.fill('#lg-nick', '新客人');
  await buyer.fill('#lg-gameid', 'NEW-0001');
  await buyer.click('#lg-ok');
  await buyer.waitForFunction(() => document.querySelector('#userbtn').textContent === '新客人');
  const no = await book(buyer, { sub: 0 });
  const t0 = Date.now();
  await cs.waitForSelector(`#openlist article:has-text("${no}")`, { timeout: 5000 });
  const ms = Date.now() - t0;
  state.newbie = { phone: '0922333444', password: 'newpass123', no };
  await reload(buyer);
  eq(await buyer.textContent('#userbtn'), '新客人', '重新整理後仍是登入狀態');
  return `${no}，下單完成後 ${ms}ms 出現在派單台（未重新整理）`;
});

/* ---------- B. 驗收 9 ---------- */
test('B1 老闆改方案（雙護、加購、完成條件）並上架到前台', async () => {
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'plans');
  const pl = await plan('lc', '絕密護航單');
  await boss.click(`[data-act="edit-plan"][data-id="${pl.id}"]`);
  const sub = boss.locator('[data-row="sub"]').nth(2);
  const subId = await sub.getAttribute('data-id');
  await sub.locator('[data-f="priceDuo"]').fill('1500');
  await sub.locator('[data-f="allowDuo"]').check();
  await boss.click('#ep-addaddon');
  await boss.fill('[data-row="addon"] [data-f="name"]', '指定地圖');
  await boss.fill('[data-row="addon"] [data-f="price"]', '100');
  await boss.click('#ep-save');
  await boss.waitForSelector('.modal', { state: 'detached' });
  const row = await one('select id, price_duo, allow_duo, rules from sub_plans where id = $1', [subId]);
  assert(row && row.allow_duo && row.price_duo === 1500, '子方案沒有就地更新 ' + JSON.stringify(row));
  assert(row.rules.includes('1500W'), '完成條件不見了');
  const guest = await open({ view: 'mobile', hash: 'plans' });
  await guest.click(`[data-act="plan"][data-id="${pl.id}"]`);
  await guest.click('.modal [data-sub="2"]');
  await guest.waitForFunction(() => document.querySelector('#pm-rules').textContent.includes('保底 1500W'));
  await guest.check('.modal label.opt:has-text("指定地圖") input');
  await guest.waitForFunction(() => document.querySelector('#pm-total').textContent === '$900');
  await guest.click('.modal [data-book]');
  await guest.click('#bnext');
  await guest.locator('[data-act="bdate"]').nth(2).click();
  await guest.locator('.slot.ok').first().click();
  await guest.click('#bnext');
  await guest.waitForSelector('#need-login');
  assert(!(await guest.$('#bsubmit')), '訪客不該看到送出按鈕');
  return '子方案 id 不變；訪客能走到最後一步才被要求登入';
});

test('B2 指定單下單→回報付款→會計確認→金額與資料庫一致', async () => {
  const P = players();
  const c1 = await open({ user: 'c1', view: 'mobile' });
  const no = await book(c1, { sub: 2, players: [P.p1], addons: ['指定地圖'], day: 1, expectDue: 800 + 150 + 100, note: '怕黑' });
  let o = await orderByNo('lc', no);
  eq(o.due, 1050, '應付（800＋指定費150＋加購100）');
  eq(o.status, '待確認', '顧客指定單收款前不排定');
  await c1.click('[data-act="report"]');
  assert((await c1.textContent('.modal')).includes('傳至官方 LINE'), '回報視窗沒有引導傳明細到官方 LINE');
  await c1.fill('#rp-text', '末五碼 12345');
  await upload(c1, '.modal input[type=file]');
  await c1.waitForSelector('.picked img');
  await c1.click('#rp-ok');
  await c1.waitForSelector('.modal', { state: 'detached' });
  await settle(c1);
  eq((await orderByNo('lc', no)).pay_status, '已回報', '付款狀態');
  const acc = await open({ user: 'accountant', admin: true });
  await tab(acc, 'pending');
  await acc.waitForFunction(id => { const i = document.querySelector(`[data-order="${id}"] img[data-shot]`); return i && i.complete && i.naturalWidth > 0; }, o.id);
  await acc.click(`[data-act="confirm-pay"][data-id="${o.id}"]`);
  await acc.waitForSelector(`[data-act="confirm-pay"][data-id="${o.id}"]`, { state: 'detached' });
  o = await orderByNo('lc', no);
  eq(o.pay_status, '已收款', '確認收款'); eq(o.status, '已排定', '收款確認後指定單排定'); eq(o.received, 1050, '實收'); eq(o.cut + o.share, 1050, '抽成＋分潤');
  await tab(acc, 'ledger');
  const row = `#sheet tr[data-order="${o.id}"]`;
  eq(num(await acc.textContent(`${row} td[data-col="cut"]`)), o.cut, '帳務表抽成');
  eq(num(await acc.textContent(`${row} td[data-col="share"]`)), o.share, '帳務表分潤');
  state.main = { no, id: o.id };
  return `${no} 應收 $1,050、抽成 $${o.cut}、分潤 $${o.share}，截圖經簽名網址顯示`;
});

test('B3 雙護單→客服直接指派兩位', async () => {
  const P = players();
  const c2 = await open({ user: await newCustomer('雙護客') });
  const no = await book(c2, { sub: 2, players: ['', ''], day: 2, expectDue: 1500 });
  const cs = await open({ user: 'cs', admin: true });
  await tab(cs, 'dispatch');
  const o = await orderByNo('lc', no);
  await cs.click(`#openlist article[data-order="${o.id}"] [data-op="assign"]`);
  await cs.selectOption('#as-0', P.p2);
  await cs.selectOption('#as-1', P.p2);
  await cs.click('#as-ok');
  assert((await cs.textContent('#as-err')).includes('同一人'), '兩位置同一人沒擋');
  await cs.selectOption('#as-1', P.p3);
  await cs.click('#as-ok');
  await cs.waitForSelector('.modal', { state: 'detached' });
  await settle(cs);
  const s = await slotsOf(o.id);
  assert(s[0].player_id === P.p2 && s[1].player_id === P.p3, '指派結果不對');
  eq((await orderByNo('lc', no)).status, '已排定', '狀態');
  eq(s[0].amount + s[1].amount, 1500, '兩位置金額合計');
  return `${no} 指派兩位，狀態已排定`;
});

test('B4 搶單大廳：懸賞＋四種接單方式（含邀請接受／婉拒）', async () => {
  const P = players();
  const c2 = await open({ user: await newCustomer('大廳客甲') });
  const nos = [await book(c2, { sub: 0, day: 3, hour: 13 })];
  for (const hour of [15, 19]) nos.push(await book(c2, { sub: 2, players: ['', ''], day: 3, hour }));
  nos.push(await book(await open({ user: await newCustomer('大廳客乙') }), { sub: 2, players: ['', ''], day: 3, hour: 23 }));
  const [single, pair, invite, solo] = await Promise.all(nos.map(n => orderByNo('lc', n)));
  const cs = await open({ user: 'cs', admin: true });
  await tab(cs, 'dispatch');
  for (const [o, amount, canSolo] of [[single, 100, false], [pair, 0, false], [invite, 200, false], [solo, 50, true]]) {
    await cs.click(`#openlist article[data-order="${o.id}"] [data-op="bounty"]`);
    await cs.fill('#bt-amount', String(amount));
    await cs.fill('#bt-note', '趕時間');
    if (canSolo) await cs.check('#bt-solo');
    await cs.click('#bt-ok');
    await cs.waitForSelector('.modal', { state: 'detached' });
    await settle(cs);
  }
  eq((await sql('select count(*)::int n from bounties where order_id = any($1)', [[single.id, pair.id, invite.id, solo.id]]))[0].n, 4, '懸賞數');

  const p1 = await open({ user: 'p1', admin: true, view: 'mobile' });
  const p2 = await open({ user: 'p2', admin: true, view: 'mobile' });
  const p3 = await open({ user: 'p3', admin: true });
  const hall = async p => { await reload(p); await tab(p, 'hall'); };
  const press = async (p, o, act) => { await p.click(card(p, o.id, `[data-act="${act}"]`)); await idle(p); };

  /* 1. 單人單「我來接」 */
  await hall(p1);
  const text = await p1.textContent(`[data-order="${single.id}"]`);
  assert(!text.includes('大廳客') && !text.includes('09550'), '大廳卡片露出顧客資料');
  await press(p1, single, 'claim');
  let s = await slotsOf(single.id);
  eq(s[0].player_id, P.p1, '單人接單'); eq(s[0].bonus, 100, '懸賞加給');
  /* 2. 我先接、隊友補位 */
  await press(p1, pair, 'claim');
  eq((await slotsOf(pair.id)).filter(x => x.player_id).length, 1, '我先接等隊友');
  await hall(p2);
  await press(p2, pair, 'claim');
  s = await slotsOf(pair.id);
  eq(s.filter(x => x.player_id).length, 2, '補位後兩人');
  eq((await orderByNo('lc', nos[1])).status, '已排定', '滿員後已排定');
  /* 3. 帶隊友：先婉拒、再接受 */
  await hall(p1);
  const inviteMate = async () => { await p1.click(card(p1, invite.id, '[data-act="claim-mate"]')); await p1.selectOption('#mt-id', P.p3); await p1.click('#mt-ok'); await p1.waitForSelector('.modal', { state: 'detached' }); await settle(p1); };
  await inviteMate();
  eq((await slotsOf(invite.id)).filter(x => x.invite_player_id === P.p3).length, 1, '邀請已送出');
  await hall(p3);
  await press(p3, invite, 'inv-no');
  eq((await slotsOf(invite.id)).filter(x => x.invite_player_id).length, 0, '婉拒後邀請清除');
  await hall(p1);
  await p1.click(card(p1, invite.id, '[data-act="op-quit"]')); await p1.click('.modal [data-ok]'); await p1.waitForSelector('.modal', { state: 'detached' }); await settle(p1);
  await hall(p1);
  await inviteMate();
  await hall(p3);
  await press(p3, invite, 'inv-yes');
  s = await slotsOf(invite.id);
  assert(s.some(x => x.player_id === P.p1) && s.some(x => x.player_id === P.p3), '接受邀請後兩人');
  eq(s[0].bonus + s[1].bonus, 200, '懸賞平分合計');
  /* 4. 單人吃整張雙護 */
  await hall(p2);
  await p2.click(card(p2, solo.id, '[data-act="claim-solo"]')); await p2.click('.modal [data-ok]');
  await p2.waitForSelector(card(p2, solo.id), { state: 'detached' });
  const after = await orderByNo('lc', nos[3]);
  eq(after.status, '已排定', '單人接整單狀態'); eq(after.team_size, 1, '單人接整單人數');
  eq((await slotsOf(solo.id))[0].player_id, P.p2, '整單是 p2');
  return '我來接／先接等隊友＋補位／帶隊友（婉拒、接受）／單人接整單 全部寫入資料庫';
});

test('B5 打手回報（截圖＋數字）→顧客確認→評價→小費→會計確認→帳務與薪資一致', async () => {
  const { no, id } = state.main;
  const p1 = await open({ user: 'p1', admin: true, view: 'mobile' });
  await tab(p1, 'mine');
  await p1.click(card(p1, id, '[data-op="start"]')); await idle(p1); await p1.waitForSelector('.modal');
  eq((await orderByNo('lc', no)).status, '進行中', '開始');
  assert((await p1.textContent('.modal')).includes('保底 1500W'), '打手看不到完成條件');
  await p1.click('.modal [data-op="done"]');
  await p1.click('#dn-ok');
  assert((await p1.textContent('#dn-err')).includes('截圖'), '沒截圖也能回報');
  await p1.fill('#dn-value', '1600W');
  await p1.fill('#dn-red', '2');
  await p1.fill('#dn-note', '出了兩紅');
  await upload(p1, '#dn-file');
  await p1.waitForSelector('.picked img');
  await p1.click('#dn-ok');
  await p1.waitForFunction(() => [...document.querySelectorAll('.modal')].some(m => m.textContent.includes('打手回報')));
  eq((await orderByNo('lc', no)).status, '待顧客確認', '回報後狀態');

  const c1 = await open({ user: 'c1', view: 'mobile', hash: 'me' });
  await c1.click(card(c1, id, '[data-act="detail"]'));
  const detail = await c1.textContent('.modal');
  assert(detail.includes('1600W') && detail.includes('大紅數') && detail.includes('保底 1500W'), '詳情缺回報數字或完成條件');
  await c1.waitForFunction(() => { const i = document.querySelector('.modal img[data-shot]'); return i && i.complete && i.naturalWidth > 0; });
  await c1.click('.modal [data-op="confirm"]');
  await c1.waitForSelector('.modal [data-rate]');
  eq((await orderByNo('lc', no)).status, '已結單', '確認後狀態');
  const form = await c1.textContent('.modal:has([data-rate])');
  assert(form.includes(INVITE) && form.includes('陪陪評分表（填 1～5，5 為滿分）') && form.includes('陪陪名稱：紅狼'), '邀請文字或表單標題不對');
  await rate(c1, players().p1, [5, 4, 5, 5], '超穩，下次再約');
  await c1.click('.modal [data-amt="100"]');
  await c1.fill('#tp-report', '小費末五碼 999');
  await c1.click('#fb-ok');
  await c1.waitForSelector('.modal', { state: 'detached' });
  const rv = await one('select skill, voice, emotion, overall, comment, player_id from reviews where order_id = $1', [id]);
  eq(JSON.stringify([rv.skill, rv.voice, rv.emotion, rv.overall, rv.comment, rv.player_id]), JSON.stringify([5, 4, 5, 5, '超穩，下次再約', players().p1]), '評分寫入');
  const tip = await one('select * from tips where order_id = $1', [id]);
  eq(tip.status, '待確認', '小費狀態');
  const before = (await slotsOf(id))[0];

  const acc = await open({ user: 'accountant', admin: true });
  await tab(acc, 'pending');
  await acc.click(`[data-act="confirm-tip"][data-tip="${tip.id}"]`);
  await acc.waitForSelector(`[data-tip="${tip.id}"]`, { state: 'detached' });
  const after = (await slotsOf(id))[0];
  eq(after.player_share - before.player_share, 100, '小費全額給打手'); eq(after.club_cut, before.club_cut, '小費不抽成');
  const o = await orderByNo('lc', no);
  await tab(acc, 'ledger');
  const row = `#sheet tr[data-order="${id}"]`;
  eq(num(await acc.textContent(`${row} td[data-col="share"]`)), o.share, '帳務表分潤');
  eq(num(await acc.textContent(`${row} td[data-col="cut"]`)), o.cut, '帳務表抽成');
  eq(num(await acc.inputValue(`${row} td[data-col="tip"] input`)), o.tip, '帳務表加給');

  await tab(acc, 'payroll');
  const P = players();
  const want = (await one(`select coalesce(sum(f.player_share), 0)::int v from slot_finance f join order_slots s using (order_id, idx) join orders o on o.id = f.order_id where o.status = '已結單' and s.player_id = $1`, [P.p1])).v;
  eq(num(await acc.textContent(`tr[data-player="${P.p1}"] td[data-col="share"]`)), want, '薪資分潤與資料庫');
  await p1.context().pages()[0].reload();
  await L.ready(p1);
  await tab(p1, 'board');
  eq(num(await p1.textContent('#pb-share')), want, '打手看板分潤');

  const boss = await open({ user: 'owner', admin: true });
  const db = await one(`select coalesce(sum(f.received),0)::int revenue, coalesce(sum(f.cut),0)::int cut from order_finance f where f.club_id = $1`, [club('lc')]);
  eq(num(await boss.textContent('#ov-revenue')), db.revenue, '總覽營收');
  eq(num(await boss.textContent('#ov-cut')), db.cut, '總覽抽成');
  return `分潤 $${want}、營收 $${db.revenue}、抽成 $${db.cut} 與資料庫一致`;
});

test('B6 爭議：顧客提出→客服裁定取消退款', async () => {
  const P = players();
  const buyer = await newCustomer('爭議客');
  const c2 = await open({ user: buyer });
  const no = await book(c2, { sub: 0, players: [P.p3], day: 4 });
  const o = await orderByNo('lc', no);
  await payFor(buyer, o.id);
  await api('p3', 'start_order', { p_order: o.id });
  const p3 = await open({ user: 'p3', admin: true });
  await tab(p3, 'mine');
  await p3.click(card(p3, o.id, '[data-op="done"]'));
  await upload(p3, '#dn-file');
  await p3.waitForSelector('.picked img');
  await p3.click('#dn-ok');
  await p3.waitForFunction(() => [...document.querySelectorAll('.modal')].some(m => m.textContent.includes('打手回報')));
  await reload(c2); await go(c2, 'me');
  await c2.click(card(c2, o.id, '[data-op="problem"]'));
  await c2.click('#dp-ok');
  assert((await c2.textContent('#dp-err')).length > 0, '空白爭議被接受');
  await c2.fill('#dp-reason', '沒有打到保底');
  await upload(c2, '.modal input[type=file]');
  await c2.waitForSelector('.picked img');
  await c2.click('#dp-ok');
  await c2.waitForFunction(() => [...document.querySelectorAll('.modal')].some(m => m.textContent.includes('客服處理中')));
  eq((await orderByNo('lc', no)).status, '有爭議', '狀態');
  const cs = await open({ user: 'cs', admin: true });
  await tab(cs, 'dispatch');
  await cs.click(`#disputes article[data-order="${o.id}"] [data-op="resolve"]`);
  await cs.click('.modal [data-r="取消／退款"]');
  assert((await cs.textContent('#rs-err')).length > 0, '沒寫說明也能裁定');
  await cs.fill('#rs-note', '查證後退款');
  await cs.click('.modal [data-r="取消／退款"]');
  await cs.waitForFunction(() => [...document.querySelectorAll('.modal')].some(m => m.textContent.includes('查證後退款')));
  const end = await orderByNo('lc', no);
  eq(end.status, '已取消', '裁定後狀態');
  return `${no} 有爭議→已取消`;
});

test('B7 帳務表合計、格內修改由伺服器重算、支出、手動新增訂單', async () => {
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'ledger');
  const sums = async () => {
    for (const k of ['due', 'received', 'cut', 'share', 'tip']) {
      const [s, t] = await boss.evaluate(k => {
        const n = x => Number(String(x).replace(/[^0-9\-]/g, '') || 0);
        return [[...document.querySelectorAll(`#sheet tbody td[data-col="${k}"]`)].reduce((a, td) => a + n(td.querySelector('input') ? td.querySelector('input').value : td.textContent), 0), n(document.querySelector(`#sheet [data-total="${k}"]`).textContent)];
      }, k);
      eq(s, t, `合計 ${k}`);
    }
  };
  await sums();
  const { id, no } = state.main;
  const input = `#sheet tr[data-order="${id}"] td[data-col="received"] input`;
  await boss.fill(input, '2000'); await boss.press(input, 'Tab'); await idle(boss);
  const o = await orderByNo('lc', no);
  eq(o.received, 2000, '改實收'); 
  eq(num(await boss.textContent(`#sheet tr[data-order="${id}"] td[data-col="cut"]`)), o.cut, '抽成重算');
  await sums();
  await tab(boss, 'expenses');
  await boss.fill('#ex-item', '=HYPERLINK("x")');
  await boss.fill('#ex-amount', '321');
  await boss.click('[data-act="add-exp"]'); await idle(boss);
  await boss.waitForFunction(() => document.querySelector('#ex-total').textContent === '$321');
  await tab(boss, 'overview');
  eq(num(await boss.textContent('#ov-exp')), 321, '總覽支出');
  await tab(boss, 'orders');
  await boss.click('[data-act="new-order"]');
  await boss.fill('#no-nick', 'LINE 來的客人');
  await boss.fill('#no-phone', '0933-111-222');
  const pl = await plan('lc', '絕密護航單');
  await boss.selectOption('#no-sub', `${pl.id}|1`);
  await boss.waitForFunction(() => document.querySelector('#no-due').value === '600');
  await boss.click('#no-ok');
  await boss.waitForSelector('.modal', { state: 'detached' });
  const made = await one(`select o.status, c.phone from orders o join customers c on c.id = o.customer_id where c.nick = 'LINE 來的客人'`);
  eq(made.phone, '0933111222', '來客電話'); eq(made.status, '待確認', '狀態');
  return '合計＝各列相加；改實收後抽成由伺服器重算';
});

test('B8 外觀設定（Logo、主色）在全新瀏覽器仍然生效', async () => {
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'look');
  const before = (await one('select look from club_settings where club_id = $1', [club('lc')])).look.logo_path;
  await upload(boss, '#lk-logo'); await boss.waitForTimeout(200); await idle(boss);
  await boss.click('[data-act="lk-color"][data-k="primary"][data-v="#24456b"]'); await idle(boss);
  const look = (await one('select look from club_settings where club_id = $1', [club('lc')])).look;
  assert(look.logo_path && look.logo_path !== before && !look.logo_path.startsWith('data:'), 'Logo 路徑 ' + look.logo_path);
  eq(look.primary, '#24456b', '主色');
  const guest = await open({ view: 'mobile' });
  await guest.waitForFunction(p => { const i = document.querySelector('#logo img'); return i && i.complete && i.naturalWidth > 0 && i.src.includes(p); }, look.logo_path);
  eq(await guest.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--fill').trim()), '#24456b', '主色套用');
  await boss.click('[data-act="lk-color"][data-k="primary"][data-v=""]'); await idle(boss);
  await sql(`update club_settings set look = jsonb_set(look, '{logo_path}', to_jsonb($2::text)) where club_id = $1`, [club('lc'), before]);
  return 'Logo 與主色存在雲端';
});

test('B8b 外觀設定：背景色選粉紅後訪客看到粉紅底，選回米色恢復', async () => {
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'look');
  await boss.click('[data-act="lk-color"][data-k="bg"][data-v="#fde6ee"]'); await idle(boss);
  eq((await one('select look from club_settings where club_id = $1', [club('lc')])).look.bg, '#fde6ee', '背景色存檔');
  const guest = await open({ view: 'mobile' });
  await guest.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(253, 230, 238)');
  await shot(guest, 'bg-pink-mobile');
  await guest.click('#themebtn'); await guest.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  assert(await guest.evaluate(() => getComputedStyle(document.body).backgroundColor !== 'rgb(253, 230, 238)'), '深色模式不該是粉紅底');
  await shot(guest, 'bg-pink-dark');
  const other = await open({ slug: 'mami' });
  eq(await other.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(246, 239, 226)', '另一家不受影響');
  /* 背景花樣：粉紅水彩，圖檔要真的載得到；深色模式不鋪 */
  await boss.click('[data-act="lk-color"][data-k="pattern"][data-v="watercolor-pink"]'); await idle(boss);
  await guest.click('#themebtn'); await reload(guest);
  const url = await guest.evaluate(() => getComputedStyle(document.body, '::before').backgroundImage);
  assert(/bg\/watercolor-pink\.webp/.test(url), '花樣沒鋪上：' + url);
  eq(await guest.evaluate(async u => (await fetch(u.replace(/^url\("?|"?\)$/g, ''))).status, url), 200, '花樣圖檔');
  const pc = await guest.evaluate(() => { const v = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim(); return [Look.contrast(v('--ink'), '#f9b7c7'), Look.contrast(v('--muted'), '#f9b7c7'), Look.contrast(v('--green'), '#f9b7c7')]; });
  assert(Math.min(...pc) >= 4.5, '花樣最深處的文字對比 ' + pc.map(x => x.toFixed(1)).join(' '));
  await shot(guest, 'bg-watercolor-mobile');
  const wide = await open({}); await shot(wide, 'bg-watercolor-desktop');
  await guest.click('#themebtn');
  eq(await guest.evaluate(() => getComputedStyle(document.body, '::before').content), 'none', '深色模式不鋪花樣');
  /* 粉紅格子：純 CSS，不載圖 */
  await boss.click('[data-act="lk-color"][data-k="pattern"][data-v="grid-pink"]'); await idle(boss);
  await guest.click('#themebtn'); await reload(guest);
  assert(/linear-gradient/.test(await guest.evaluate(() => getComputedStyle(document.body).backgroundImage)), '格子沒鋪上');
  eq(await guest.evaluate(() => getComputedStyle(document.body, '::before').content), 'none', '格子不用圖層');
  await shot(guest, 'bg-grid-mobile');
  const wide2 = await open({}); await wide2.waitForTimeout(900); await shot(wide2, 'bg-grid-desktop');
  await boss.click('[data-act="lk-color"][data-k="pattern"][data-v=""]'); await idle(boss);
  /* 自選很深的顏色：會被調淡，內文對比仍 ≥ 4.5 */
  await boss.evaluate(() => Look.save({ bg: '#7a0030' })); await idle(boss);
  await guest.click('#themebtn'); await reload(guest);
  const c = await guest.evaluate(() => { const v = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim(); return [Look.contrast(v('--ink'), v('--bg')), Look.contrast(v('--muted'), v('--bg2')), Look.contrast(v('--green'), v('--bg2'))]; });
  assert(Math.min(...c) >= 4.5, '深色自選背景的對比 ' + c.map(x => x.toFixed(1)).join(' '));
  await shot(guest, 'bg-custom-deep');
  await boss.click('[data-act="lk-color"][data-k="bg"][data-v=""]'); await idle(boss);
  eq((await one('select look from club_settings where club_id = $1', [club('lc')])).look.bg, '', '改回米色');
  return '背景色存在雲端、兩家各自獨立';
});

test('B8c 打手分類：老闆改名、新增、刪除、排序；打手跟著改名、被刪分類的打手仍在全部', async () => {
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'players');
  await boss.click('[data-act="edit-cats"]');
  const rows = () => boss.locator('.cat-row');
  eq(await rows().count(), 3, '預設三個分類');
  await rows().nth(0).locator('.cat-name').fill('技術');            // 男打手 → 技術
  await rows().nth(2).locator('[data-cat="del"]').click();          // 刪掉 女陪
  await boss.click('#cat-add'); await rows().nth(2).locator('.cat-name').fill('娛樂');
  await rows().nth(2).locator('[data-cat="up"]').click();           // 娛樂 移到 女打手 前面
  await boss.click('#cat-save'); await idle(boss);
  const cs = await one('select player_categories from club_settings where club_id = $1', [club('lc')]);
  eq(cs.player_categories.join(','), '技術,娛樂,女打手', '分類清單');
  const cats = await sql('select name, category from players where club_id = $1 order by name', [club('lc')]);
  assert(cats.some(p => p.category === '技術') && !cats.some(p => p.category === '男打手'), '改名沒有帶到打手：' + JSON.stringify(cats));
  assert(cats.some(p => p.category === '女陪'), '被刪分類的打手應保留原分類文字');
  const guest = await open({ hash: 'players' }); await settle(guest);
  eq((await guest.locator('[data-act="pfilter"]').allTextContents()).join(','), '全部,技術,娛樂,女打手', '前台篩選鈕');
  const all = await guest.locator('.grid.players > *').count();
  await guest.click('[data-act="pfilter"][data-v="技術"]'); await settle(guest);
  assert(await guest.locator('.grid.players > *').count() < all, '篩選沒有作用');
  eq((await one('select player_categories from club_settings where club_id = $1', [club('mami')])).player_categories.join(','), '媽咪,技術,小技術,娛樂', '媽咪的分類不受影響');
  /* 非老闆不能改；空清單被擋 */
  let denied = false; try { await api('cs', 'set_player_categories', { p_club: club('lc'), p_list: ['x'], p_renames: {} }); } catch (e) { denied = true; }
  assert(denied, '客服不該能改分類');
  let empty = false; try { await api('owner', 'set_player_categories', { p_club: club('lc'), p_list: [' '], p_renames: {} }); } catch (e) { empty = true; }
  assert(empty, '空清單應被擋');
  await api('owner', 'set_player_categories', { p_club: club('lc'), p_list: ['男打手', '女打手', '女陪'], p_renames: { '技術': '男打手' } });
  return '分類存在雲端、兩家各自獨立';
});

test('B8d 網站文字：老闆改字→新訪客看得到；當純文字顯示；恢復預設；另一家與非老闆不受影響', async () => {
  const texts = async slug => (await one('select texts from club_settings where club_id = $1', [club(slug)])).texts;
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'texts');
  const field = k => `[data-tx="${k}"] [data-f]`;
  const save = async () => { await boss.click('[data-act="tx-save"]'); await idle(boss); };
  const evil = '<img src=x onerror=alert(1)>';
  await boss.fill(field('home.step3t'), '付好款了');
  await boss.fill(field('pay.intro'), '轉帳後把明細傳給 {line}\n' + evil);
  await boss.fill(field('home.badge'), evil);
  await save();
  eq(Object.keys(await texts('lc')).sort().join(','), 'home.badge,home.step3t,pay.intro', '只存改過的字');
  await reload(boss); await tab(boss, 'texts'); await boss.evaluate(() => window.scrollTo(0, 0)); await boss.waitForTimeout(3000);
  await shot(boss, 'admin-texts-desktop');
  const guest = await open({});
  eq(await guest.locator('.step h3').nth(2).textContent(), '付好款了', '步驟 3 標題');
  eq((await guest.textContent('.hero .kicker')).trim(), evil, '標籤要原樣顯示');
  await go(guest, 'pay');
  const intro = guest.locator('#app p.muted.pl').first();
  eq(await intro.textContent(), '轉帳後把明細傳給 @lc-demo\n' + evil, '付款說明');
  eq(await intro.locator('b').textContent(), '@lc-demo', 'LINE ID 代入');
  eq(await guest.locator('img[src="x"]').count(), 0, '不可以變成 HTML');
  /* 單項恢復預設 */
  await boss.click('[data-tx="home.step3t"] [data-act="tx-reset"]');
  eq(await boss.inputValue(field('home.step3t')), '匯款完成', '欄位回到預設');
  await save();
  assert(!('home.step3t' in await texts('lc')), '預設值不該存');
  await reload(guest); await go(guest, 'home');
  eq(await guest.locator('.step h3').nth(2).textContent(), '匯款完成', '訪客看到預設');
  const other = await open({ slug: 'mami', hash: 'pay' });
  assert((await other.textContent('#app p.muted.pl')).startsWith('匯款完成後'), '另一家要是預設');
  await go(other, 'home');
  eq((await other.textContent('.hero .kicker')).trim(), '三角洲行動 護航陪玩', '另一家標籤');
  const denied = await T.data.users.cs.sb.from('club_settings').update({ texts: { 'home.badge': '客服亂改' } }).eq('club_id', club('lc')).select('club_id');
  eq((denied.data || []).length, 0, '客服改到的列數');
  eq((await texts('lc'))['home.badge'], evil, '文字沒被客服改掉');
  await boss.click('[data-act="tx-reset-all"]'); await boss.click('.modal [data-ok]'); await idle(boss);
  eq(JSON.stringify(await texts('lc')), '{}', '全部恢復預設');
  return '純文字顯示、兩家各自獨立、只有老闆能改';
});

test('B8e 自訂背景圖：上傳→訪客看得到、拼貼、文字對比、深色不顯示、移除回到原花樣', async () => {
  const lookOf = async () => (await one('select look from club_settings where club_id = $1', [club('lc')])).look;
  const original = await lookOf();
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'look');
  await boss.click('[data-act="lk-color"][data-k="pattern"][data-v="grid-pink"]'); await idle(boss);
  const sendFile = async file => {
    const before = (await lookOf()).bg_image_path;
    await file(); await boss.waitForFunction(p => { const x = Look.get().bgImagePath; return x && x !== p; }, before || ''); await idle(boss);
  };
  await sendFile(() => upload(boss, '#lk-bgimage'));
  const look = await lookOf();
  assert(look.bg_image_path && !look.bg_image_path.startsWith('data:'), '背景圖路徑 ' + look.bg_image_path);
  assert(/^#[0-9a-f]{6}$/.test(look.bg_image_tone), '平均色 ' + look.bg_image_tone);
  const before = (guest, prop) => guest.evaluate(p => getComputedStyle(document.body, '::before')[p], prop);
  const guest = await open({ view: 'mobile' });
  const image = await before(guest, 'backgroundImage');
  assert(image.includes(look.bg_image_path) && image.includes('linear-gradient'), '背景圖沒鋪上：' + image);
  eq(await guest.evaluate(async u => (await fetch(u)).status, image.match(/url\("([^"]+)"\)/)[1]), 200, '圖片網址');
  /* 對比：底色，以及「圖是全黑」時淡色層的最深處 */
  const contrasts = () => guest.evaluate(() => {
    const v = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
    const [r, g, b, a] = getComputedStyle(document.body, '::before').backgroundImage.match(/rgba\(([^)]+)\)/)[1].split(',').map(Number);
    const worst = '#' + [r, g, b].map(x => Math.round(x * a).toString(16).padStart(2, '0')).join('');
    return [v('--bg'), worst].flatMap(bg => [Look.contrast(v('--ink'), bg), Look.contrast(v('--muted'), bg), Look.contrast(v('--green'), bg)]);
  });
  const check = async label => { const c = await contrasts(); assert(Math.min(...c) >= 4.5, `${label} 文字對比 ` + c.map(x => x.toFixed(1)).join(' ')); };
  await check('紅圖');
  await guest.waitForTimeout(900); await shot(guest, 'bg-own-mobile');
  const wide = await open({}); await wide.waitForTimeout(900); await shot(wide, 'bg-own-desktop');
  await boss.click('[data-act="lk-mode"][data-v="tile"]'); await idle(boss);
  await reload(guest);
  assert((await before(guest, 'backgroundRepeat')).split(', ').every(x => x === 'repeat'), '拼貼 ' + await before(guest, 'backgroundRepeat'));
  await guest.click('#themebtn');
  eq(await before(guest, 'content'), 'none', '深色模式不鋪圖');
  await guest.click('#themebtn');
  /* 全黑的圖也要看得清楚；不是圖片的檔案擋下 */
  const black = Buffer.from(await boss.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 64; c.getContext('2d').fillRect(0, 0, 64, 64); return c.toDataURL('image/png').split(',')[1]; }), 'base64');
  await sendFile(() => boss.setInputFiles('#lk-bgimage', { name: 'black.png', mimeType: 'image/png', buffer: black }));
  await reload(guest); await check('黑圖');
  const path = (await lookOf()).bg_image_path;
  await boss.setInputFiles('#lk-bgimage', { name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
  await boss.waitForSelector('.toast:has-text("讀不出圖片")');
  eq((await lookOf()).bg_image_path, path, '非圖片不該改到');
  await boss.click('[data-act="lk-bgimage-clear"]'); await idle(boss);
  const after = await lookOf();
  eq(after.bg_image_path, '', '移除'); eq(after.pattern, 'grid-pink', '花樣保留');
  await reload(guest);
  eq(await before(guest, 'content'), 'none', '移除後沒有圖層');
  assert(/linear-gradient/.test(await guest.evaluate(() => getComputedStyle(document.body).backgroundImage)), '格子沒回來');
  await sql('update club_settings set look = $2 where club_id = $1', [club('lc'), JSON.stringify(original)]);
  return '背景圖存在雲端，全黑的圖文字仍清楚';
});

test('A2 註冊表單：暱稱欄在密碼欄前面，暱稱和密碼相同會被擋', async () => {
  const g = await open({});
  await g.click('#userbtn');
  await g.click('[data-mode="register"]');
  const order = await g.evaluate(() => [...document.querySelectorAll('#lg-form input')].filter(i => i.offsetParent).map(i => i.id));
  assert(order.indexOf('lg-nick') < order.indexOf('lg-pass') && order.indexOf('lg-pass') === order.length - 1, '密碼欄後面不該再有文字欄：' + order.join(','));
  await g.fill('#lg-nick', 'Same-as-pass-1'); await g.fill('#lg-gameid', 'g#1');
  await g.fill('#lg-phone', '0955123987'); await g.fill('#lg-pass', 'Same-as-pass-1');
  await g.click('#lg-ok');
  assert((await g.textContent('#lg-err')).includes('不能和密碼一樣'), '暱稱等於密碼卻沒被擋');
  eq((await sql(`select 1 from auth.users where email like '0955123987@%'`)).length, 0, '被擋下時不該建立帳號');
  return '順序與防呆都在';
});

test('B9 陪陪評分表：雙人單只評一位→前台只見平均、老闆客服見意見、打手與訪客拿不到意見', async () => {
  const P = players(), SECRET = '聲音很好聽但集合慢了一點-QX7';
  const c1 = await open({ user: 'c1', view: 'mobile' });
  const no = await book(c1, { sub: 2, players: [P.p1, P.p2], day: 6 });
  const o = await orderByNo('lc', no);
  await payFor('c1', o.id);
  await api('p1', 'start_order', { p_order: o.id });
  const file = `${club('lc')}/${o.id}/done.png`;
  const up = await T.data.users.p1.sb.storage.from('order-shots').upload(file, new Blob([fs.readFileSync(require('path').join(__dirname, '../assets/lc_logo.png'))], { type: 'image/png' }), { contentType: 'image/png' });
  assert(!up.error, '上傳結算圖失敗');
  await api('p1', 'report_done', { p_order: o.id, p_actual: '1 單', p_note: '', p_images: [file], p_result: null });
  await reload(c1); await go(c1, 'me');
  await c1.click(card(c1, o.id, '[data-op="confirm"]'));
  await c1.waitForSelector('.modal [data-rate]');
  eq(await c1.locator('.modal [data-rate]').count(), 2, '兩位打手兩份表');
  const names = await c1.$$eval('.modal [data-rate] legend b', b => b.map(x => x.textContent));
  eq(names.join(), '紅狼,威龍', '陪陪名稱自動帶入');
  eq(await c1.locator('.modal [data-rate] input').count(), 0, '名稱不用手打');
  await c1.click('#fb-ok');
  assert((await c1.textContent('#fb-err')).length > 0, '整張空白也能送出');
  const box = `[data-rate="${P.p2}"]`;
  await c1.selectOption(`${box} select[data-k="skill"]`, '4');
  await c1.click('#fb-ok');
  assert((await c1.textContent('#fb-err')).includes('四項'), '只填一項也能送出');
  await rate(c1, P.p2, [4, 2, 3, 3], SECRET);
  await c1.locator('.modal [data-rate]').first().scrollIntoViewIfNeeded();
  await c1.locator('.modal .invite').scrollIntoViewIfNeeded();
  await shot(c1, 'rating-form-mobile');
  await c1.click('#fb-ok');
  await c1.waitForSelector('.modal', { state: 'detached' });
  const rows = await sql('select player_id from reviews where order_id = $1', [o.id]);
  eq(rows.length, 1, '略過的那位沒有資料'); eq(rows[0].player_id, P.p2, '評的是威龍');
  /* 略過的之後可以從詳情補填，且只剩那一位 */
  await c1.click(card(c1, o.id, '[data-act="detail"]'));
  assert((await c1.textContent('.modal .my-rating')).includes(SECRET), '顧客看不到自己填的');
  await c1.click('.modal [data-op="review"]');
  await c1.waitForSelector('.modal [data-rate]');
  eq(await c1.locator('[data-rate]').count(), 1, '只剩沒評的那位');
  await c1.click('.modal-foot [data-close]');

  const want = await one(`select count(*)::int n, avg(skill)::float skill, avg(voice)::float voice, avg(emotion)::float emotion, avg(overall)::float overall from reviews where player_id = $1`, [P.p2]);
  const guest = await open({ view: 'mobile', hash: 'players', record: true });
  await guest.click(`[data-act="player"][data-id="${P.p2}"]`);
  await guest.waitForSelector('.modal #pl-score [data-score-row]');
  for (const k of ['skill', 'voice', 'emotion', 'overall']) eq(await guest.textContent(`.modal [data-score-row="${k}"] b`), want[k].toFixed(1), '公開平均 ' + k);
  assert((await guest.textContent('.modal')).includes(`顧客評分（${want.n} 份）`), '份數');
  await closeModals(guest);
  assert((await guest.textContent(`[data-act="player"][data-id="${P.p2}"]`)).includes(`★ ${want.overall.toFixed(1)}`), '卡片星等＝總滿意度平均');
  for (const r of ['home', 'reviews']) {
    await go(guest, r);
    assert(await guest.$(`#app [data-score="${P.p2}"]`), r + ' 沒有打手評分');
    assert(!(await guest.textContent('body')).includes('QX7') && !(await guest.textContent('body')).includes('超穩'), r + ' 露出意見');
  }
  const p2 = await open({ user: 'p2', admin: true, view: 'mobile', record: true });
  eq(await p2.textContent('#pb-score [data-score-row="voice"] b'), want.voice.toFixed(1), '打手看到自己的平均');
  assert(!(await p2.$('[data-tab="ratings"]')), '打手不該有評分分頁');
  await tab(p2, 'mine');
  await p2.evaluate(id => OrderUI.detail(id), o.id);
  await p2.waitForSelector('.modal');
  const acc = await open({ user: 'accountant', admin: true, record: true });
  await tab(acc, 'ratings');
  assert(await acc.$('#rt-summary') && !(await acc.$('#rt-forms')), '會計只看平均');
  await p2.waitForTimeout(800);
  for (const [label, p] of [['訪客', guest], ['打手', p2], ['會計', acc]]) {
    assert(p.seen.some(r => r.url.includes('rating_summary')), label + ' 沒錄到回應');
    for (const r of p.seen) assert(!r.body.includes('QX7') && !r.body.includes('超穩'), `${label} 的網路回應含意見：${r.url}`);
  }
  for (const user of ['owner', 'cs']) {
    const staff = await open({ user, admin: true });
    await tab(staff, 'ratings');
    const text = await staff.textContent('#rt-forms');
    assert(text.includes(SECRET) && text.includes(no) && text.includes('釘子戶'), `${user} 看不到意見／訂單／顧客`);
    eq(await staff.textContent(`#rt-summary tr[data-player="${P.p2}"] td[data-col="overall"]`), want.overall.toFixed(1), '後台平均');
    eq(num(await staff.textContent(`#rt-summary tr[data-player="${P.p2}"] td[data-col="count"]`)), want.n, '後台份數');
    if (user === 'owner') await shot(staff, 'admin-ratings-desktop', true);
  }
  return `${no} 只評威龍；意見僅老闆、客服與填寫者看得到`;
});

/* ---------- C. 驗收 10 ---------- */
test('C 驗收10：訪客與顧客進 /admin/ 被拒，網路回應沒有員工資料', async () => {
  const STAFF_ONLY = /\/rest\/v1\/(orders|order_finance|order_slots|slot_finance|order_bills|expenses|payouts|player_private|club_private|member_pay|pay_entries|account_audit|self_assign_log|rpc\/(account_list|payroll|payroll_detail|revenue_summary|ledger|hall_list))\b/;
  const phones = (await sql('select distinct phone from customers where phone <> $1 and phone <> $2', ['', '0911000022'])).map(r => r.phone);
  assert(phones.length >= 3, '沒有足夠的其他顧客可比對');
  const check = (page, label) => {
    assert(page.seen.length > 3, label + ' 沒有錄到回應');
    for (const r of page.seen) {
      assert(!STAFF_ONLY.test(r.url), `${label} 呼叫了員工資料 ${r.url}`);
      for (const ph of phones) assert(!r.body.includes(ph), `${label} 回應含其他人電話 ${ph}：${r.url}`);
      assert(!/"(commission_pct|player_share|club_cut|received)"/.test(r.body), `${label} 回應含帳務欄位：${r.url}`);
    }
  };
  const guest = await open({ admin: true, record: true });
  await guest.waitForSelector('#gate');
  assert(!(await guest.$('#panel')) && (await guest.textContent('#gate')).includes('登入') && await guest.$('#gate a[href="../"]'), '訪客沒被擋');
  await guest.waitForTimeout(800);
  check(guest, '訪客');
  const cust = await open({ admin: true, record: true, user: 'c2' });
  await cust.waitForSelector('#gate');
  assert(!(await cust.$('#panel')) && (await cust.textContent('#gate')).includes('沒有後台權限'), '顧客沒被擋');
  await cust.waitForTimeout(4500);
  check(cust, '顧客');
  /* 就算自己打 API，資料庫也不給 */
  const sb = T.data.users.c2.sb;
  for (const t of ['order_finance', 'expenses', 'member_pay', 'account_audit', 'player_private', 'club_private']) {
    const { data } = await sb.from(t).select('*');
    assert(!data || !data.length, `顧客直接讀到 ${t}`);
  }
  const al = await sb.rpc('account_list', { p_club: club('lc') });
  assert(al.error, '顧客能呼叫 account_list');
  return `訪客 ${guest.seen.length}、顧客 ${cust.seen.length} 個回應皆無員工資料`;
});

/* ---------- E. 驗收 12 ---------- */
test('E 驗收12：上傳的打手照片在全新瀏覽器看得到；截圖空間是私人的', async () => {
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'players');
  await boss.click(`[data-act="edit-player"][data-id="${players().p2}"]`);
  await upload(boss, '#ph-file');
  await boss.waitForSelector('#ph-prev img');
  await boss.click('#pp-save');
  await boss.waitForSelector('.modal', { state: 'detached' });
  const path = (await one('select photo_path from players where id = $1', [players().p2])).photo_path;
  assert(path && !path.startsWith('data:'), '照片路徑 ' + path);
  const guest = await open({ view: 'mobile', hash: 'players' });
  await guest.waitForFunction(p => [...document.querySelectorAll('#app .ava img')].some(i => i.complete && i.naturalWidth > 0 && i.src.includes(p)), path);
  const bad = await sql(`select 1 from players where photo_path like 'data:%' union all select 1 from plans where image_path like 'data:%' union all select 1 from order_bills where array_to_string(pay_images, ',') like '%data:%'`);
  eq(bad.length, 0, '資料庫不可存 data: 網址');
  const shotPath = (await one('select pay_images[1] p from order_bills where order_id = $1', [state.main.id])).p;
  const pub = await fetch(`${T.env.url}/storage/v1/object/public/order-shots/${shotPath}`);
  assert(!pub.ok, '付款截圖可以公開讀取');
  const other = await T.data.users.c2.sb.storage.from('order-shots').createSignedUrl(shotPath, 60);
  assert(other.error, '別的顧客拿得到簽名網址');
  await sql(`update players set photo_path = '' where id = $1`, [players().p2]);
  return path;
});

/* ---------- F. 新功能 ---------- */
test('F1 申請成為員工→老闆核准兩種身分→身分切換→帳號紀錄', async () => {
  const u = await open({ view: 'mobile' });
  await u.click('#userbtn');
  await u.click('[data-mode="register"]');
  await u.fill('#lg-phone', '0944000111');
  await u.fill('#lg-pass', 'staffpass1');
  await u.fill('#lg-nick', '新員工');
  await u.fill('#lg-gameid', 'STAFF-1');
  await u.click('#lg-ok');
  await u.waitForSelector('#lg-form', { state: 'detached' }); await settle(u);
  await u.waitForFunction(() => document.querySelector('#userbtn').textContent === '新員工');   // 註冊視窗先關、帳號資料稍後才載入完
  await u.click('#userbtn');
  await u.click('[data-apply]');
  await u.check('#ap-roles input[value="player"]');
  await u.check('#ap-roles input[value="cs"]');
  await u.fill('#ap-note', '晚上可以上班');
  await u.click('#ap-ok');
  await u.waitForSelector('.modal', { state: 'detached' });
  await u.click('#userbtn');
  await u.waitForSelector('#apply-state');
  await closeModals(u);
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'accounts');
  const app = boss.locator('.application:has-text("新員工")');
  await app.waitFor();
  await app.locator('[data-act="acc-approve"]').click();
  await app.waitFor({ state: 'detached' });
  await boss.waitForFunction(() => document.querySelector('#audit').textContent.includes('新員工'));
  await shot(boss, 'admin-accounts-desktop', true);
  const mobileBoss = await open({ user: 'owner', admin: true, view: 'mobile' });
  await tab(mobileBoss, 'accounts');
  await shot(mobileBoss, 'admin-accounts-mobile');
  await reload(u);
  await u.goto(`${T.env.url}/lc/admin/`); await L.ready(u); await settle(u);
  await u.waitForSelector('#rolebar [data-role="cs"]');
  eq(await u.locator('#rolebar [data-role]').count(), 2, '兩個身分');
  const tabsNow = () => u.$$eval('[data-act="tab"]', b => b.map(x => x.dataset.tab).join());
  await role(u, 'cs'); eq(await tabsNow(), 'dispatch,orders,customers,hall,ratings,accounts,mypay', '客服分頁');
  await role(u, 'player'); eq(await tabsNow(), 'board,hall,mine,profile', '打手分頁');
  assert((await u.textContent('#panel')).includes('尚未上架'), '新打手應顯示尚未上架');
  return '核准 打手＋客服，切換身分只顯示該身分分頁';
});

test('F2 停用帳號被拒；客服重設顧客密碼、不能動員工', async () => {
  const cs = await open({ user: 'cs', admin: true });
  await tab(cs, 'accounts');
  assert(!(await cs.$('#applications')) && !(await cs.$('#audit')), '客服看到老闆專區');
  const names = await cs.$$eval('#members .member b', b => b.map(x => x.textContent));
  assert(names.includes('阿明') && !names.includes('會計小美') && !names.includes('紅狼') && !names.includes('新員工'), '客服只該看到顧客：' + names);
  await cs.locator('.member:has-text("阿明") [data-act="acc-reset"]').click();
  await cs.fill('#rs-pass', 'short');
  await cs.click('#rs-ok');
  assert((await cs.textContent('#rs-err')).includes('8'), '短密碼被接受');
  await cs.fill('#rs-pass', 'reset-9999');
  await cs.click('#rs-ok');
  await cs.waitForSelector('.modal', { state: 'detached' });
  const c2 = await open({});
  c2.allow = [/400/];
  await c2.click('#userbtn');
  await c2.fill('#lg-phone', '0911000022'); await c2.fill('#lg-pass', 'test1234'); await c2.click('#lg-ok');
  await c2.waitForFunction(() => document.querySelector('#lg-err').textContent.length > 0);
  await c2.fill('#lg-pass', 'reset-9999'); await c2.click('#lg-ok');
  await c2.waitForFunction(() => document.querySelector('#userbtn').textContent === '阿明');
  const forbidden = await T.data.users.cs.sb.rpc('reset_password', { p_club: club('lc'), p_user: T.data.users.p1.id, p_new_password: 'hacked-123' });
  assert(forbidden.error, '客服能重設員工密碼');
  const forbidden2 = await T.data.users.cs.sb.rpc('set_member_active', { p_club: club('lc'), p_user: T.data.users.accountant.id, p_active: false });
  assert(forbidden2.error, '客服能停用員工');
  /* 停用：正在用的分頁與重新登入都被拒 */
  await cs.locator('.member:has-text("阿明") [data-act="acc-active"]').click();
  await cs.click('.modal [data-ok]');
  await cs.waitForSelector('.member.off:has-text("阿明")');
  c2.allow = [/400/, /403/];
  await c2.reload(); await L.ready(c2); await c2.waitForTimeout(500);
  eq(await c2.textContent('#userbtn'), '登入', '停用後應被登出');
  await c2.click('#userbtn');
  await c2.fill('#lg-phone', '0911000022'); await c2.fill('#lg-pass', 'reset-9999'); await c2.click('#lg-ok');
  await c2.waitForTimeout(1500);
  eq(await c2.textContent('#userbtn'), '登入', '停用帳號不可登入');
  const msg = await c2.textContent('body');
  assert(msg.includes('停用'), '沒有告訴使用者帳號已停用');
  const c2sb = await T.data.users.c2.sb.rpc('create_order', { p_club: club('lc'), p_input: {} });
  assert(c2sb.error, '停用帳號能下單');
  await cs.locator('.member:has-text("阿明") [data-act="acc-active"]').click();
  await cs.waitForSelector('.member:not(.off):has-text("阿明")');
  T.data.users.c2.password = 'reset-9999';
  return '新密碼可登入、舊密碼不行；停用後登出且無法登入、啟用後恢復';
});

test('F3 固定薪資：老闆／會計可設定，其他人只看得到自己的', async () => {
  const acc = await open({ user: 'accountant', admin: true });
  await tab(acc, 'payroll');
  const csId = T.data.users.cs.id, p1Id = T.data.users.p1.id;
  const set = async (p, uid, type, amount, units) => {
    const c = `.pay-card[data-user="${uid}"]`;
    await p.selectOption(`${c} [data-pay="type"]`, type);
    await p.fill(`${c} [data-pay="amount"]`, amount);
    if (units != null) await p.fill(`${c} [data-pay="units"]`, units);
    await p.click(`${c} [data-act="pay-save"]`); await idle(p);
  };
  eq(await acc.inputValue(`.pay-card[data-user="${csId}"] [data-pay="amount"]`), '', '金額預設空白');
  await set(acc, csId, 'monthly', '30000');
  await set(acc, p1Id, 'per_order', '50', '4');
  await acc.waitForFunction(u => document.querySelector(`tr[data-user="${u}"] td[data-col="fixed"]`)?.textContent === '$30,000', csId);
  await acc.waitForFunction(u => document.querySelector(`tr[data-user="${u}"] td[data-col="fixed"]`)?.textContent === '$200', p1Id);
  const share = num(await acc.textContent(`tr[data-user="${p1Id}"] td[data-col="share"]`));
  eq(num(await acc.textContent(`tr[data-user="${p1Id}"] td[data-col="total"]`)), share + 200, '合計＝分潤＋固定');
  await shot(acc, 'admin-payroll-desktop', true);
  const am = await open({ user: 'accountant', admin: true, view: 'mobile' });
  await tab(am, 'payroll');
  await shot(am, 'admin-payroll-mobile');
  const cs = await open({ user: 'cs', admin: true, record: true });
  await tab(cs, 'mypay');
  assert(!(await cs.$('#paysettings')), '客服看到薪資設定');
  eq(await cs.locator('#panel tbody tr[data-user]').count(), 1, '只看得到自己一列');
  assert((await cs.textContent('#panel')).includes('30,000'), '看不到自己的薪資');
  const pays = cs.seen.filter(r => /member_pay|rpc\/payroll/.test(r.url)).map(r => r.body).join('');
  assert(!pays.includes(p1Id), '客服的回應含別人的薪資');
  const p1 = await open({ user: 'p1', admin: true, view: 'mobile' });
  eq(num(await p1.textContent('#pb-fixed')), 200, '打手固定薪資');
  eq(num(await p1.textContent('#pb-total')), num(await p1.textContent('#pb-share')) + 200, '打手合計');
  const w = await T.data.users.cs.sb.from('member_pay').upsert({ club_id: club('lc'), user_id: csId, pay_type: 'monthly', amount: 99999 });
  assert(w.error, '客服能改自己的薪資');
  return '會計設定月薪與按單；客服、打手只看到自己的';
});

test('F4 限購顯示與擋下；可免費指定', async () => {
  const me = await newCustomer('限購客');
  const c1 = await open({ user: me, view: 'mobile' });
  const pl = await plan('lc', '性價比體驗單');
  await go(c1, 'plans');
  await c1.click(`[data-act="plan"][data-id="${pl.id}"]`);
  await c1.waitForFunction(() => document.querySelector('#pm-total').textContent === '$800');
  await closeModals(c1);
  await book(c1, { planName: '性價比體驗單', sub: 0, day: 5 });
  await book(c1, { planName: '性價比體驗單', sub: 1, day: 5 });
  await go(c1, 'plans');
  await c1.click(`[data-act="plan"][data-id="${pl.id}"]`);
  await c1.waitForFunction(() => document.querySelector('#pm-limit').textContent.includes('每個帳號限購 1 次') && document.querySelector('.modal [data-book]').disabled);
  assert(await c1.isDisabled('.modal [data-sub="0"]') && await c1.isDisabled('.modal [data-sub="2"]'), '用完的項目要停用');
  assert((await c1.textContent('.modal [data-sub="2"]')).includes('下次可購買：'), '每月限購沒寫下次日期');
  const sub = await one('select id from sub_plans where plan_id = $1 order by sort limit 1', [pl.id]);
  const method = await one('select id from payment_methods where club_id = $1 limit 1', [club('lc')]);
  const direct = await T.data.users[me].sb.rpc('create_order', { p_club: club('lc'), p_input: { plan_id: pl.id, sub_plan_id: sub.id, qty: 1, team_size: 1, player_ids: [null], addon_ids: [], date: ymdTpe(), start: '03:00', pay_method_id: method.id } });
  assert(direct.error && direct.error.message.includes('每個帳號限購 1 次'), '直接呼叫 API 可繞過限購：' + (direct.error && direct.error.message));
  await closeModals(c1);
  const secret = await plan('lc', '絕密護航單');
  await go(c1, 'plans');
  await c1.click(`[data-act="plan"][data-id="${secret.id}"]`);
  assert((await c1.textContent('.modal [data-sub="0"]')).includes('可免費指定'), '沒顯示可免費指定');
  await closeModals(c1);
  const no = await book(c1, { sub: 0, players: [players().p3], day: 6, expectDue: 400 });
  eq((await slotsOf((await orderByNo('lc', no)).id))[0].designate_fee, 0, '免指定費');
  return '首單體驗與每月限一單皆停用；免指定費方案收 $400';
});

test('F5 CSV（BOM、合計＝各列相加）與老闆匯出備份', async () => {
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'export');
  const parse = text => text.split('\r\n').map(line => { const out = []; let cur = '', q = false; for (let i = 0; i < line.length; i++) { const c = line[i]; if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; } else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c; } out.push(cur); return out; });
  const get = async sel => { const [d] = await Promise.all([boss.waitForEvent('download'), boss.click(sel)]); return fs.readFileSync(await d.path()); };
  const notes = [];
  for (const [kind, keys] of [['ledger', ['應收', '實收', '俱樂部抽成', '打手分潤', '加給']], ['expenses', ['金額']], ['payroll', ['實收合計', '分潤', '固定薪資', '加扣', '合計', '尚未發放']]]) {
    const buf = await get(`[data-act="csv"][data-kind="${kind}"]`);
    assert(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, kind + ' 沒有 BOM');
    const rows = parse(buf.toString('utf8').slice(1));
    const head = rows[0], body = rows.slice(1, -1), total = rows[rows.length - 1];
    assert(body.length > 0, kind + ' 沒有資料列');
    for (const k of keys) {
      const i = head.indexOf(k);
      assert(i >= 0, `${kind} 缺欄位 ${k}`);
      eq(body.reduce((n, r) => n + num(r[i]), 0), num(total[i]), `${kind} ${k} 合計`);
    }
    if (kind === 'expenses') assert(body.some(r => r[1].startsWith("'=")), '公式字首沒有跳脫');
    notes.push(`${kind} ${body.length} 列`);
  }
  const json = JSON.parse((await get('[data-act="backup"]')).toString('utf8'));
  eq(json.tables.orders.length, (await one('select count(*)::int n from orders where club_id = $1', [club('lc')])).n, '備份訂單數');
  assert(json.tables.customers.length && json.tables.order_finance.length && json.tables.expenses.length, '備份缺資料');
  assert(!JSON.stringify(json).includes('encrypted_password'), '備份含密碼');
  assert(json.tables.orders.every(o => o.club_id === club('lc')), '備份混到另一家');
  return notes.join('、') + `、備份 ${Object.keys(json.tables).length} 張表`;
});

test('F5a 手動扣薪：薪資表合計跟著變、打手看得到、作廢後回復', async () => {
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'payroll');
  const pid = players().p1, row = `tr[data-player="${pid}"]`;
  const total = async () => num(await boss.textContent(`${row} td[data-col="total"]`));
  const waitTotal = v => boss.waitForFunction(([s, want]) => Number(document.querySelector(s)?.textContent.replace(/[^0-9\-]/g, '')) === want, [`${row} td[data-col="total"]`, v]);
  const before = await total();
  await boss.click(`${row} [data-act="adjust"]`);
  await boss.check('input[name="aj-kind"][value="-1"]');
  await boss.fill('#aj-amount', '137');
  await boss.click('#aj-ok');
  eq(await boss.textContent('#aj-err'), '請填寫原因', '原因必填');
  await boss.fill('#aj-reason', '遲到扣款');
  await boss.click('#aj-ok');
  await waitTotal(before - 137);
  await boss.waitForSelector('#aj-list [data-void]');
  eq(num(await boss.textContent(`${row} td[data-col="adjust"]`)), -137, '加扣欄');
  const p1 = await open({ user: 'p1', admin: true, view: 'mobile' });
  await p1.waitForSelector('#my-adjust td:has-text("遲到扣款")');
  assert((await p1.textContent('#my-adjust')).includes('-$137'), '打手看不到扣薪金額');
  eq(num(await p1.textContent('#pb-adjust')), -137, '看板加扣');
  eq(num(await p1.textContent('#pb-total')), before - 137, '看板合計');
  await boss.click('#aj-list [data-void]');
  await boss.click('.modal [data-ok]');
  await waitTotal(before);
  await boss.waitForSelector('#aj-list s:has-text("遲到扣款")');
  assert((await boss.textContent('#aj-list')).includes('已作廢'), '沒有標示作廢者');
  await p1.waitForSelector('#my-adjust td:has-text("遲到扣款")', { state: 'detached', timeout: 10000 });
  return `合計 ${before} → ${before - 137} → ${before}`;
});

test('F5b 自己修改密碼：新密碼可登入、舊密碼不行', async () => {
  const key = await newCustomer('改密碼客');
  const { phone, password } = T.data.users[key];
  const p = await open({});
  await login(p, key);
  await p.click('#userbtn');
  await p.click('.modal [data-password]');
  eq(await p.getAttribute('#pw-new', 'autocomplete'), 'new-password', 'autocomplete');
  await p.fill('#pw-new', 'changed-pass-1');
  await p.fill('#pw-again', 'changed-pass-2');
  await p.click('#pw-ok');
  eq(await p.textContent('#pw-err'), '兩次輸入的密碼不一樣', '兩次不同');
  await p.fill('#pw-again', 'changed-pass-1');
  await p.click('#pw-ok');
  await p.waitForSelector('#pw-form', { state: 'detached' });
  await p.waitForSelector('.toast:has-text("密碼已修改")');
  const fresh = await open({});
  fresh.allow = [/400/];
  await fresh.click('#userbtn');
  await fresh.fill('#lg-phone', phone);
  await fresh.fill('#lg-pass', password);
  await fresh.click('#lg-ok');
  await fresh.waitForFunction(() => document.querySelector('#lg-err').textContent === '手機號碼或密碼不對');
  await closeModals(fresh);
  await login(fresh, key, 'changed-pass-1');
  /* 後台的選單也有 */
  const cs = await open({ user: 'cs', admin: true });
  await cs.click('#userbtn');
  await cs.waitForSelector('.modal [data-password]');
});

test('F6 兩家網站各自名稱與 Logo，資料不互通', async () => {
  const a = await open({ user: 'c1' });
  const b = await open({ user: 'c1', slug: 'mami' });
  eq(await a.textContent('#brandname'), 'LC工作室', 'lc 名稱');
  eq(await b.textContent('#brandname'), '媽咪純女電競', 'mami 名稱');
  const src = p => p.$eval('#logo img', i => i.src);
  assert((await src(a)) !== (await src(b)) && (await src(a)).includes(club('lc')) && (await src(b)).includes(club('mami')), 'Logo 沒分開');
  const text = await b.textContent('body');
  assert(!text.includes('LC工作室') && !text.includes('@lc-demo'), '媽咪網站出現 LC 資料');
  await go(b, 'me');
  eq(await b.locator('#app article[data-order]').count(), 0, 'lc 的訂單出現在 mami');
  await go(a, 'me');
  assert(await a.locator('#app article[data-order]').count() > 0, 'lc 訂單不見了');
  const bossB = await open({ user: 'owner', admin: true, slug: 'mami' });
  await tab(bossB, 'orders');
  eq(await bossB.locator('#olist tbody tr[data-order]').count(), 0, 'mami 後台看到 lc 訂單');
  return 'lc 訂單在 mami 前台與後台都看不到';
});

test('F7 付款方式未設定時不開放下單；忘記密碼與隱私權說明', async () => {
  const boss = await open({ user: 'owner', admin: true, slug: 'mami' });
  await tab(boss, 'settings');
  await boss.click('[data-act="del-pay"]');
  await boss.click('[data-act="save-settings"]'); await idle(boss);
  const g = await open({ slug: 'mami', view: 'mobile', hash: 'booking' });
  await g.waitForSelector('#not-open');
  await g.click('[data-privacy]');
  const text = await g.textContent('.modal');
  assert(['手機號碼', '暱稱', '遊戲 ID', '截圖', 'LINE', '範本'].every(w => text.includes(w)), '隱私權說明缺項');
  await closeModals(g);
  await g.click('#userbtn');
  await g.click('#lg-forgot');
  assert((await g.textContent('#lg-forgot-text')).includes('LINE'), '忘記密碼');
  await g.click('[data-mode="register"]');
  assert(await g.isVisible('#lg-privacy'), '註冊表單缺隱私權連結');
  await boss.click('[data-act="add-pay"]');
  await boss.fill('#st-pays [data-f="name"]', 'LINE Pay');
  await boss.fill('#st-pays [data-f="account"]', 'mami-pay');
  await boss.click('[data-act="save-settings"]'); await idle(boss);
  await reload(g); await go(g, 'booking');
  assert(!(await g.$('#not-open')) && await g.$('[data-act="bplan"]'), '新增付款方式後仍未開放');
  return '';
});

/* ---------- W. 儲值與顧客頁 ---------- */
const csvRows = text => text.split('\r\n').map(line => { const out = []; let cur = '', q = false; for (let i = 0; i < line.length; i++) { const c = line[i]; if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; } else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c; } out.push(cur); return out; });
const downloadCsv = async (p, sel) => {
  const [d] = await Promise.all([p.waitForEvent('download'), p.click(sel)]);
  const buf = fs.readFileSync(await d.path());
  assert(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, 'CSV 沒有 BOM');
  const rows = csvRows(buf.toString('utf8').slice(1));
  return { head: rows[0], body: rows.slice(1, -1), total: rows[rows.length - 1] };
};
const walletOf = async id => one('select coalesce(sum(w.principal),0)::int principal, coalesce(sum(w.bonus),0)::int bonus from customers c left join wallets w on w.customer_id = c.id and w.club_id = c.club_id where c.club_id = $1 and c.user_id = $2', [club('lc'), id]);

test('W1 儲值：沒有方案時隱藏→老闆建方案→顧客儲值→會計確認→餘額付款→客服取消退回', async () => {
  const P = players();
  const key = await newCustomer('儲值客'), uid = T.data.users[key].id;
  const c = await open({ user: key });
  await go(c, 'me');
  eq(await c.$('#my-wallet'), null, '沒有方案、沒有餘額時不顯示');
  const pl = await plan('lc', '絕密護航單');
  const toContact = async () => {
    await go(c, 'plans'); await c.click(`[data-act="plan"][data-id="${pl.id}"]`); await c.click('.modal [data-book]');
    await c.click(`[data-act="bplayer"][data-id=""]`); await c.click('#bnext');
    await c.locator('[data-act="bdate"]').nth(2).click(); await c.locator('.slot.ok').first().click(); await c.click('#bnext');
    await c.waitForSelector('select[name="method"]');
  };
  await toContact();
  eq(await c.$('#bk-balance'), null, '精靈不顯示餘額');
  eq(await c.$('select[name="method"] option[value="wallet"]'), null, '沒有儲值付款選項');

  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'settings');
  await boss.click('[data-act="add-wplan"]');
  const row = boss.locator('#st-wplans .rowbox').last();
  await row.locator('[data-f="name"]').fill('尊榮卡');
  await row.locator('[data-f="pay"]').fill('5000');
  await row.locator('[data-f="bonus"]').fill('500');
  await boss.fill('#st-wterms', '儲值金不得轉讓。');
  await boss.click('[data-act="save-wallet"]');
  await idle(boss);
  eq((await one("select count(*)::int n from wallet_plans where club_id = $1 and name = '尊榮卡'", [club('lc')])).n, 1, '方案寫入');

  await reload(c); await go(c, 'me');
  await c.click('[data-act="topup"]');
  eq(await c.textContent('#tu-terms'), '儲值金不得轉讓。', '儲值說明');
  await c.fill('#tu-text', '末五碼 55555');
  await upload(c, '.modal input[type=file]');
  await c.waitForSelector('.picked img');
  await c.click('#tu-ok');
  await c.waitForSelector('[data-topup="已回報"]');
  eq(num(await c.textContent('#wl-balance')), 0, '確認前不入帳');

  const acct = await open({ user: 'accountant', admin: true });
  await tab(acct, 'pending');
  const card = acct.locator('#panel article[data-topup]:has-text("儲值客")');
  await card.locator('img[data-shot][src]').waitFor();
  await card.locator('[data-act="confirm-topup"]').click();
  await card.waitFor({ state: 'detached' });
  await reload(c); await go(c, 'me');
  eq(num(await c.textContent('#wl-balance')), 5500, '入帳後餘額');

  await toContact();
  assert((await c.textContent('#bk-balance')).includes('5,500'), '精靈顯示餘額');
  const no = await book(c, { sub: 0, players: [P.p1], day: 5, method: 'wallet' });
  eq(await c.$('[data-act="report"]'), null, '不需要回報付款');
  const o = await orderByNo('lc', no);
  eq(o.pay_status, '已收款', '付款狀態'); eq(o.status, '已排定', '指定打手的單直接排定'); eq(o.received, o.due, '實收');
  eq((await walletOf(uid)).principal, 5000 - o.due, '扣本金');
  eq((await walletOf(uid)).bonus, 500, '贈送金未動');

  const cs = await open({ user: 'cs', admin: true });
  await tab(cs, 'orders');
  await cs.click(`tr[data-order="${o.id}"] [data-act="edit-order"]`);
  await cs.click('.modal [data-q="cancel"]');
  await cs.click('.modal [data-ok]');
  await idle(cs);
  eq((await orderByNo('lc', no)).status, '已取消', '已取消');
  await reload(c); await go(c, 'me');
  eq(num(await c.textContent('#wl-balance')), 5500, '取消後餘額退回');

  const no2 = await book(c, { sub: 0, players: [P.p1], day: 6, method: 'wallet' });
  state.wallet = { key, uid, nos: [no, no2] };
  return `${no} 儲值付款後取消退回；${no2} 儲值付款`;
});

test('W2 顧客頁：合計、搜尋、明細、CSV；員工儲值操作；現金與營業額分開；打手不能看', async () => {
  const { key, uid, nos } = state.wallet;
  const o2 = await orderByNo('lc', nos[1]);
  const cid = (await one('select id from customers where club_id = $1 and user_id = $2', [club('lc'), uid])).id;
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'customers');
  await boss.fill('#csearch', '儲值客');
  eq(await boss.$$eval('#clist tbody tr', r => r.length), 1, '暱稱搜尋');
  await boss.fill('#csearch', T.data.users[key].phone.slice(-6));
  const row = boss.locator(`#clist tr[data-customer="${cid}"]`);
  eq(num(await row.locator('[data-col="spent"]').textContent()), o2.due, '累計消費（取消的不算）');
  eq(num(await row.locator('[data-col="count"]').textContent()), 1, '單數');
  eq(num(await row.locator('[data-col="balance"]').textContent()), 5500 - o2.due, '餘額');
  await boss.fill('#csearch', '');
  for (const sort of ['order_count', 'last_date', 'balance', 'spent']) {
    await boss.selectOption('#csort', sort);
    if (sort === 'spent' || sort === 'balance') {
      const v = await boss.$$eval(`#clist tbody [data-col="${sort}"]`, t => t.map(x => Number(x.textContent.replace(/[^0-9\-]/g, ''))));
      eq(v.join(), [...v].sort((a, b) => b - a).join(), '排序 ' + sort);
    }
  }
  await shot(boss, 'admin-customers-desktop');
  await boss.click(`#clist tr[data-customer="${cid}"] button[data-act="customer"]`);
  await boss.waitForSelector('#cust-detail');
  const text = await boss.textContent('#cd-orders');
  assert(nos.every(n => text.includes(n)), '明細缺訂單');
  eq((await boss.$$('#cd-txns tr[data-txn="spend"]')).length, 2, '扣款紀錄');
  eq((await boss.$$('#cd-txns tr[data-txn="refund_to_wallet"]')).length, 1, '退回紀錄');
  eq((await boss.$$('#cd-txns tr[data-txn="topup"]')).length, 1, '儲值紀錄');
  await boss.waitForTimeout(600);
  await shot(boss, 'admin-customer-detail-desktop');
  const csv = await downloadCsv(boss, '#cust-detail ~ * [data-w="csv"], #cust-detail [data-w="csv"]');
  eq(csv.body.length, 2, 'CSV 列數');
  for (const k of ['應收', '計入消費', '小費']) { const i = csv.head.indexOf(k); eq(csv.body.reduce((n, r) => n + num(r[i]), 0), num(csv.total[i]), 'CSV 合計 ' + k); }
  eq(num(csv.total[csv.head.indexOf('計入消費')]), o2.due, 'CSV 合計＝累計消費');
  await boss.click(`#cd-orders tr[data-order="${o2.id}"] button`);
  await boss.waitForFunction(n => [...document.querySelectorAll('.modal-head h3')].some(h => h.textContent === `訂單 ${n}`), nos[1]);
  assert((await boss.textContent('.overlay:last-child .modal')).includes('儲值（本金'), '訂單詳情顯示儲值');
  await closeModals(boss);

  /* 帳務表：儲值單顯示拆分、實收不能改；CSV */
  await tab(boss, 'ledger');
  const tr = boss.locator(`#sheet tr[data-order="${o2.id}"]`);
  assert((await tr.locator('[data-col="method"]').textContent()).startsWith('儲值（本金'), '帳務表付款方式');
  eq(await tr.locator('[data-col="received"] input').count(), 0, '儲值單實收不能改');
  await boss.waitForSelector('#mv-cash');
  await tab(boss, 'export');
  const cash = await downloadCsv(boss, '[data-act="csv"][data-kind="cash"]');
  eq(cash.body.reduce((n, r) => n + num(r[4]), 0), num(cash.total[4]), '現金收入合計');
  assert(cash.body.some(r => r[1] === '儲值收款' && num(r[4]) === 5000), '儲值收款在現金收入');
  assert(!cash.body.some(r => r[2] === nos[1]), '儲值付款的訂單不能算現金收入');
  const log = await downloadCsv(boss, '[data-act="csv"][data-kind="wallet"]');
  assert(log.body.length >= 5, '儲值紀錄 CSV');

  /* 客服看得到、不能動 */
  const cs = await open({ user: 'cs', admin: true });
  await tab(cs, 'customers');
  await cs.click(`#clist tr[data-customer="${cid}"] button[data-act="customer"]`);
  await cs.waitForSelector('#cust-detail');
  eq(await cs.$$eval('#cust-detail [data-w]', b => b.map(x => x.dataset.w).join()), 'edit,csv', '客服只有修改資料和匯出');

  /* 會計：代客儲值、現金退款、調整 */
  const acct = await open({ user: 'accountant', admin: true });
  const openDetail = async () => { await closeModals(acct); await tab(acct, 'customers'); await acct.click(`#clist tr[data-customer="${cid}"] button[data-act="customer"]`); await acct.waitForSelector('#cust-detail'); };
  const balance = async () => { const w = await walletOf(uid); return w.principal + w.bonus; };
  const done = async () => { await acct.waitForSelector('#wf-ok', { state: 'detached' }); await acct.waitForSelector('#cust-detail'); await idle(acct); };
  await openDetail();
  const before = await balance();
  await acct.click('#cust-detail [data-w="topup"]');
  await acct.fill('#wf-amount', '300'); await acct.fill('#wf-bonus', '30');
  await acct.click('#wf-ok'); await done();
  eq(await balance(), before + 330, '代客儲值');
  acct.allow = [/status of 400/];   // 下面兩次故意填錯
  await acct.click('#cust-detail [data-w="refund"]');
  await acct.fill('#wf-amount', '999999'); await acct.click('#wf-ok');
  await acct.waitForFunction(() => document.querySelector('#wf-err').textContent.length > 0);
  await acct.fill('#wf-amount', '100'); await acct.click('#wf-ok'); await done();
  eq(await balance(), before + 230, '現金退款');
  await acct.click('#cust-detail [data-w="adjust"]');
  await acct.fill('#wf-bonus', '-30'); await acct.click('#wf-ok');
  await acct.waitForFunction(() => document.querySelector('#wf-err').textContent.length > 0);
  await acct.fill('#wf-note', '更正贈送金'); await acct.click('#wf-ok'); await done();
  eq(await balance(), before + 200, '調整');
  await closeModals(acct);

  /* 退回申請：顧客看得到原因 */
  const plan2 = await one("select id from wallet_plans where club_id = $1 and name = '尊榮卡'", [club('lc')]);
  const method = await one('select id from payment_methods where club_id = $1 and active order by sort limit 1', [club('lc')]);
  await api(key, 'request_topup', { p_club: club('lc'), p_plan: plan2.id, p_method: method.id, p_report: '末五碼 00001', p_images: [] });
  await tab(acct, 'pending');
  await acct.click('#panel article[data-topup]:has-text("儲值客") [data-act="reject-topup"]');
  await acct.fill('#wf-note', '沒有收到款項'); await acct.click('#wf-ok');
  await acct.waitForSelector('#wf-ok', { state: 'detached' });

  /* 畫面上的兩種看法 = 資料庫 */
  const month = ymdTpe().slice(0, 7);
  await tab(acct, 'ledger');
  await acct.waitForSelector('#mv-cash');
  const m = await one(`select
    (select coalesce(sum(f.received),0) from orders o join order_bills b on b.order_id = o.id join order_finance f on f.order_id = o.id where o.club_id = $1 and not b.wallet)
    + (select coalesce(sum(pay_amount),0) from wallet_topups where club_id = $1 and status = '已入帳')
    + (select coalesce(sum(principal_delta),0) from wallet_txns where club_id = $1 and type = 'cash_refund') cash,
    (select coalesce(sum(f.received),0) from orders o join order_bills b on b.order_id = o.id join order_finance f on f.order_id = o.id where o.club_id = $1 and o.status <> '已取消' and b.pay_status = '已收款') sales,
    (select coalesce(sum(principal + bonus),0) from wallets where club_id = $1) owed`, [club('lc')]);
  eq(num(await acct.textContent('#mv-cash')), Number(m.cash), `現金收入 ${month}`);
  eq(num(await acct.textContent('#mv-sales')), Number(m.sales), '營業額');
  eq(num(await acct.textContent('#mv-owed')), Number(m.owed), '未使用儲值餘額');

  const c = await open({ user: key, view: 'mobile' });
  await go(c, 'me');
  assert((await c.textContent('#my-wallet')).includes('沒有收到款項'), '顧客看得到退回原因');
  await c.waitForTimeout(3500);   // 等歡迎提示消失
  await shot(c, 'wallet-mobile', true);

  /* 打手不能開顧客頁 */
  const p1 = await open({ user: 'p1', admin: true });
  eq(await p1.$('[data-act="tab"][data-tab="customers"]'), null, '打手沒有顧客分頁');
  await p1.evaluate(() => { Admin.tab = 'customers'; UI.render(); });
  eq(await p1.$('#panel[data-panel="customers"]'), null, '硬切也打不開');
  let denied = '';
  await api('p1', 'customer_list', { p_club: club('lc') }).catch(e => { denied = e.message; });
  assert(denied, '打手呼叫得到 customer_list');
  /* 有餘額的顧客在方案停用後仍看得到；沒有餘額的看不到 */
  await sql('update wallet_plans set active = false where club_id = $1', [club('lc')]);
  await reload(c); await go(c, 'me');
  assert(await c.$('#my-wallet'), '有餘額仍顯示');
  eq(await c.$('[data-act="topup"]'), null, '沒有方案不能儲值');
  const other = await open({ user: await newCustomer('沒儲值客') });
  await go(other, 'me');
  eq(await other.$('#my-wallet'), null, '沒有餘額也沒有方案就隱藏');
  await sql('update wallet_plans set active = true where club_id = $1', [club('lc')]);
  /* 給 c1 一點儲值紀錄，讓版面檢查看得到有資料的畫面 */
  const c1 = (await one('select c.id from customers c join memberships m on m.club_id = c.club_id and m.user_id = c.user_id join auth.users u on u.id = c.user_id where c.club_id = $1 and u.email like $2', [club('lc'), L.PEOPLE.c1[0] + '@%'])).id;
  await api('accountant', 'staff_topup', { p_club: club('lc'), p_customer: c1, p_amount: 1234567 - 1000000, p_bonus: 12345, p_note: '版面檢查' });
  await api(key, 'request_topup', { p_club: club('lc'), p_plan: plan2.id, p_method: method.id, p_report: '末五碼 00002', p_images: [] });   // 留一筆待確認給版面檢查
  return `累計 $${o2.due}、現金收入 $${m.cash}、營業額 $${m.sales}、未使用餘額 $${m.owed}`;
});

/* ---------- X. 雙人平分、半小時、長單 ---------- */
test('X1 種子菜單雙人護航：總價不變、兩位平分（走完預約精靈）', async () => {
  const key = await newCustomer('雙護客');
  const c = await open({ user: key });
  const no = await book(c, { planName: '趣味娛樂單', sub: 2, players: ['', ''], day: 2, expectDue: 1788 });
  const o = await orderByNo('lc', no);
  eq(o.due, 1788, '應付');
  eq((await slotsOf(o.id)).map(x => x.amount).join(), '894,894', '兩位平分');
  assert((await c.textContent('#app')).includes('預估約 2 小時'), '完成頁顯示預估時數');
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'plans');
  const pl = await plan('lc', '趣味娛樂單');
  await boss.click(`[data-act="edit-plan"][data-id="${pl.id}"]`);
  assert((await boss.textContent('#ep-duo-help')).includes('平分'), '方案管理要說明平分');
  return `${no} $1,788 → $894＋$894`;
});

test('X2 半點開始、預估時數字樣、長單只卡第一段且有標記', async () => {
  const key = await newCustomer('長單客');
  const c = await open({ user: key, view: 'mobile' });
  const sure = await plan('lc', '必出大紅單');
  await go(c, 'plans'); await c.click(`[data-act="plan"][data-id="${sure.id}"]`);
  assert((await c.textContent('.modal')).includes('預估至少 1.5 小時'), '必出大紅寫「至少」');
  await closeModals(c);
  const P = players();
  const half = await book(c, { sub: 0, players: [P.p2], day: 4, hour: 13.5 });
  const h = await orderByNo('lc', half);
  eq(h.start_hour, 13.5, '13:30 開始');
  eq(h.hours, 0.5, '半小時');
  assert((await c.textContent('#app')).includes('13:30'), '畫面顯示 13:30');
  const gamble = await plan('lc', '賭大紅單');
  await go(c, 'plans'); await c.click(`[data-act="plan"][data-id="${gamble.id}"]`); await c.click('.modal [data-sub="2"]'); await c.click('.modal [data-book]');
  await c.click('[data-act="bplayer"][data-id=""]'); await c.click('#bnext');
  assert((await c.textContent('#bk-long')).includes('此單時間較長，可分次進行'), '精靈要說明長單');
  eq(await c.textContent('#sum-dur'), '預估約 14.5 小時', '明細時數');
  await c.locator('[data-act="bdate"]').nth(3).click(); await c.locator('.slot.ok[data-h="12.5"]').click(); await c.click('#bnext');
  await c.click('#bsubmit');
  await c.waitForSelector('#done-id');
  const no = (await c.textContent('#done-id')).trim();
  const o = await orderByNo('lc', no);
  eq([o.hours, o.reserved_hours, o.is_long].join(), '14.5,8,true', '長單欄位');
  eq((o.ends_at - o.starts_at) / 3600000, 8, '只卡 8 小時');
  await go(c, 'me');
  await c.click(`[data-order="${o.id}"] [data-act="detail"]`);
  assert((await c.textContent('.modal .long')) === '長單', '顧客詳情有長單標記');
  const cs = await open({ user: 'cs', admin: true });
  await tab(cs, 'dispatch');
  const card = cs.locator(`#openlist article[data-order="${o.id}"]`);
  eq(await card.locator('.long').count(), 1, '派單台長單標記');
  assert((await card.textContent()).includes('預估約 14.5 小時（先保留 8 小時）'), '派單台時數');
  await card.locator('[data-act="detail"]').click();
  assert((await cs.textContent('.modal')).includes('後續場次請客服與顧客另外約'), '訂單詳情提醒客服');
  return `${half} 13:30 開始；${no} 長單 14.5 小時卡 8 小時`;
});

/* ---------- Y. 儲值期限、指定費抽成 ---------- */
test('Y1 儲值期限：方案天數→顧客看得到→過期不能付→會計延長後可付', async () => {
  const key = await newCustomer('期限客'), uid = T.data.users[key].id;
  const cid = (await one('select id from customers where club_id = $1 and user_id = $2', [club('lc'), uid])).id;
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'settings');
  await boss.click('[data-act="add-wplan"]');
  const row = boss.locator('#st-wplans .rowbox').last();
  await row.locator('[data-f="name"]').fill('月卡');
  await row.locator('[data-f="pay"]').fill('3000');
  await row.locator('[data-f="days"]').fill('30');
  await boss.click('[data-act="save-wallet"]');
  await idle(boss);
  const pl = await one("select id from wallet_plans where club_id = $1 and name = '月卡'", [club('lc')]);
  const c = await open({ user: key, view: 'mobile' });
  await go(c, 'me');
  await c.click('[data-act="topup"]');
  assert((await c.textContent(`.modal [data-wplan="${pl.id}"]`)).includes('儲值後 30 天內有效'), '方案卡顯示天數');
  assert((await c.textContent('#tu-plans')).includes('無使用期限'), '沒有期限的方案要寫明');
  await c.check(`.modal [data-wplan="${pl.id}"] input`);
  await c.fill('#tu-text', '末五碼 33333'); await c.click('#tu-ok');
  await c.waitForSelector('[data-topup="已回報"]');
  const acct = await open({ user: 'accountant', admin: true });
  await tab(acct, 'pending');
  await acct.click('#panel article[data-topup]:has-text("期限客") [data-act="confirm-topup"]');
  await idle(acct);
  await reload(c); await go(c, 'me');
  assert((await c.textContent('#wl-expiry')).includes('前有效'), '顯示有效期限');
  await sql("update wallets set expires_at = now() - interval '1 minute' where customer_id = $1", [cid]);
  await sql('update clubs set name = name where id = $1', [club('lc')]);
  await reload(c); await go(c, 'me');
  assert((await c.textContent('#my-wallet')).includes('已過期') && (await c.textContent('#my-wallet')).includes('儲值已過期，請聯絡客服'), '顧客看到已過期');
  const menu = await plan('lc', '趣味娛樂單');
  await go(c, 'plans'); await c.click(`[data-act="plan"][data-id="${menu.id}"]`); await c.click('.modal [data-sub="2"]'); await c.click('.modal [data-book]');
  await c.click('[data-act="bplayer"][data-id=""]'); await c.click('#bnext');
  await c.locator('[data-act="bdate"]').nth(2).click(); await c.locator('.slot.ok').first().click(); await c.click('#bnext');
  assert((await c.textContent('#bk-balance')).includes('儲值已過期'), '精靈說明已過期');
  eq(await c.$('select[name="method"] option[value="wallet"]'), null, '不能選儲值付款');
  await tab(acct, 'customers');
  const line = acct.locator(`#clist tr[data-customer="${cid}"]`);
  assert((await line.textContent()).includes('已過期'), '顧客頁標記已過期');
  await line.locator('button[data-act="customer"]').click();
  await acct.waitForSelector('#cust-detail');
  await acct.click('#cust-detail [data-w="expiry"]');
  await acct.fill('#wf-date', new Date(Date.now() + 8 * 3600e3 + 14 * 86400e3).toISOString().slice(0, 10));
  await acct.fill('#wf-note', '客人反映'); await acct.click('#wf-ok');
  await acct.waitForSelector('#wf-ok', { state: 'detached' }); await acct.waitForSelector('#cust-detail');
  assert((await acct.textContent('#cd-expiry')).includes('前有效'), '延長後');
  assert((await acct.textContent('#cd-txns')).includes('使用期限：'), '紀錄');
  const no = await book(c, { planName: '趣味娛樂單', sub: 2, day: 3, method: 'wallet' });
  eq((await orderByNo('lc', no)).pay_status, '已收款', '延長後可用');
  return `過期擋下，延長後 ${no} 以儲值付款`;
});

test('Y2 指定費不抽成：老闆改設定→新單指定費全給打手、舊設定的單不變', async () => {
  const P = players();
  const key = await newCustomer('指定費客');
  const c = await open({ user: key });
  const make = async day => orderByNo('lc', await book(c, { planName: '趣味娛樂單', sub: 2, players: [P.p3], day }));
  const before = await make(5);
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'settings');
  eq(await boss.inputValue('#st-feecut'), 'yes', '預設抽成');
  await boss.selectOption('#st-feecut', 'no');
  await boss.click('[data-act="save-settings"]');
  await idle(boss);
  const after = await make(6);
  const pick = async o => (await sql('select s.amount, s.designate_fee, f.got, f.club_cut, f.player_share, f.commission_pct::float pct from order_slots s join slot_finance f using (order_id, idx) where s.order_id = $1', [o.id]))[0];
  for (const o of [before, after]) await payFor(key, o.id);
  const a = await pick(before), b = await pick(after);
  assert(b.designate_fee > 0, '要有指定費');
  eq(a.club_cut, Math.round(a.got * a.pct / 100), '舊單照舊');
  eq(b.club_cut, Math.round((b.got - b.designate_fee) * b.pct / 100), '新單指定費不抽');
  eq(b.player_share, b.got - b.club_cut, '分潤');
  await tab(boss, 'orders');
  await boss.click(`tr[data-order="${after.id}"] [data-act="detail"]`);
  const text = await boss.textContent('.modal');
  assert(text.includes(`指定費 $${b.designate_fee.toLocaleString('en-US')} 不抽成`), '詳情標示不抽成');
  assert(text.includes(`分潤 $${b.player_share.toLocaleString('en-US')}`), '詳情分潤');
  await closeModals(boss);
  await tab(boss, 'settings');
  await boss.selectOption('#st-feecut', 'yes');
  await boss.click('[data-act="save-settings"]');
  await idle(boss);
  return `指定費 $${b.designate_fee}：抽成 $${a.club_cut} → $${b.club_cut}`;
});

/* ---------- D. 驗收 11 ---------- */
test('G1 老闆在顧客頁改暱稱：顧客頁與訂單都換成新的', async () => {
  const key = await newCustomer('誤填的暱稱');
  const P = players();
  const c = await open({ user: key, view: 'mobile' });
  const no = await book(c, { players: [P.p1], day: 3 });
  const o = await orderByNo('lc', no);
  const cid = (await one('select id from customers where club_id = $1 and user_id = $2', [club('lc'), T.data.users[key].id])).id;
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'customers');
  await boss.click(`#clist tr[data-customer="${cid}"] button[data-act="customer"]`);
  await boss.click('#cust-detail [data-w="edit"]');
  for (const id of ['ce-nick', 'ce-game', 'ce-line']) {
    eq(await boss.getAttribute('#' + id, 'type'), 'text', id);
    eq(await boss.getAttribute('#' + id, 'autocomplete'), 'off', id);
  }
  eq(await boss.inputValue('#ce-line'), `${key}-line`, 'LINE ID 帶入目前的值');
  /* 密碼不能當暱稱 */
  boss.allow.push(/status of 400/);
  await boss.fill('#ce-nick', L.PASSWORD);
  await boss.click('#wf-ok');
  await boss.waitForFunction(() => document.querySelector('#wf-err').textContent.includes('不能和密碼一樣'));
  await boss.fill('#ce-nick', '改好的暱稱');
  await boss.click('#wf-ok');
  await boss.waitForFunction(() => [...document.querySelectorAll('.modal-head h3')].some(h => h.textContent === '顧客・改好的暱稱'));
  await boss.waitForSelector(`#clist tr[data-customer="${cid}"] button:has-text("改好的暱稱")`, { state: 'attached' });
  await boss.click(`#cd-orders tr[data-order="${o.id}"] button`);
  await boss.waitForFunction(n => [...document.querySelectorAll('.modal-head h3')].some(h => h.textContent === `訂單 ${n}`), no);
  const text = await boss.textContent('.overlay:last-child .modal');
  assert(text.includes('改好的暱稱') && !text.includes('誤填的暱稱'), '訂單詳情（含時間軸）還看得到舊暱稱');
  await closeModals(boss);
  await tab(boss, 'orders');
  assert((await boss.textContent(`#olist tr[data-order="${o.id}"]`)).includes('改好的暱稱'), '訂單列表沒更新');
  return no;
});

test('G2 取消後老闆刪除訂單：訂單消失、列出刪除紀錄；客服看不到按鈕', async () => {
  const key = await newCustomer('亂下單客');
  const c = await open({ user: key, view: 'mobile' });
  const no = await book(c, { players: [''], day: 4 });
  const o = await orderByNo('lc', no);
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'orders');
  const row = `#olist tr[data-order="${o.id}"]`;
  await boss.click(`${row} [data-act="detail"]`);
  eq(await boss.$$eval('.modal [data-op="delete"]', b => b.length), 0, '沒取消的單不能刪');
  await closeModals(boss);
  await boss.click(`${row} [data-act="edit-order"]`);
  await boss.click('.modal [data-q="cancel"]');
  await boss.click('.modal [data-ok]');
  await boss.waitForFunction(s => document.querySelector(s)?.textContent.includes('已取消'), row);
  await closeModals(boss);
  const cs = await open({ user: 'cs', admin: true });
  await tab(cs, 'orders');
  await cs.click(`${row} [data-act="detail"]`);
  await cs.waitForSelector('.modal [data-op="edit"]');
  eq(await cs.$$eval('.modal [data-op="delete"]', b => b.length), 0, '客服看到刪除按鈕（詳情）');
  await cs.click('.modal [data-op="edit"]');
  await cs.waitForSelector('#eo-save');
  eq(await cs.$$eval('.modal [data-q="delete"]', b => b.length), 0, '客服看到刪除按鈕（編輯）');
  eq(await cs.$$eval('#deleted-orders', b => b.length), 0, '客服看到刪除紀錄');
  await boss.click(`${row} [data-act="detail"]`);
  await boss.click('.modal [data-op="delete"]');
  assert((await boss.textContent('.overlay:last-child .modal')).includes('無法復原'), '沒有說明不能復原');
  await boss.fill('#del-reason', '重複下單');
  await boss.click('#del-ok');
  await boss.waitForSelector(row, { state: 'detached' });
  await boss.waitForSelector(`#deleted-orders tr[data-deleted="${no}"]`);
  assert((await boss.textContent(`#deleted-orders tr[data-deleted="${no}"]`)).includes('重複下單'), '紀錄缺原因');
  await boss.waitForSelector('.modal', { state: 'detached', timeout: 10000 });   // 背景更新可能比彈窗關閉早一步把列拿掉
  eq((await sql('select 1 from orders where id = $1', [o.id])).length, 0, '資料庫還有訂單');
  await closeModals(cs);
  await cs.waitForSelector(row, { state: 'detached', timeout: 10000 });
  return no;
});

test('D 驗收11：兩個入口所有畫面 1440×900／390×844 無橫向溢出', async () => {
  await featureLong();
  let n = 0;
  const check = async (p, where) => {
    const o = await p.evaluate(() => {
      const w = document.documentElement.scrollWidth, m = [...document.querySelectorAll('.modal-body')].pop();
      return { doc: w > innerWidth + 1 ? `${w}>${innerWidth}` : '', modal: m && m.scrollWidth > m.clientWidth + 1 ? `modal ${m.scrollWidth}>${m.clientWidth}` : '' };
    });
    assert(!o.doc && !o.modal, `溢出 @${where} ${o.doc}${o.modal}`);
    n++;
  };
  const modal = async (p, sel, where) => {
    await closeModals(p);
    if (!(await p.locator(sel).first().isVisible().catch(() => false))) return false;
    await p.locator(sel).first().click();
    await p.waitForSelector('.modal');
    await p.waitForTimeout(150);
    await check(p, where);
    await closeModals(p);
    return true;
  };
  for (const view of Object.keys(L.VIEWS)) {
    for (const slug of ['lc', 'mami']) {
      const g = await open({ view, slug });
      for (const r of ['home', 'plans', 'players', 'booking', 'pay', 'reviews', 'me']) { await go(g, r); await check(g, `${view} ${slug} 訪客 #${r}`); }
      await go(g, 'home'); await g.waitForTimeout(700); await shot(g, `${slug}-home-${view}`);
      await go(g, 'plans'); await modal(g, '[data-act="plan"]', `${view} 方案彈窗`);
      await go(g, 'players'); await modal(g, '[data-act="player"]', `${view} 打手彈窗`);
      await modal(g, '#userbtn', `${view} 登入`);
      await close(g);
    }
    const c = await open({ view, user: 'c1' });
    for (const r of ['home', 'plans', 'players', 'booking', 'pay', 'reviews', 'me']) { await go(c, r); await check(c, `${view} 顧客 #${r}`); }
    await modal(c, '[data-act="detail"]', `${view} 顧客詳情`);
    assert(await modal(c, '[data-act="op"][data-op="review"]', `${view} 陪陪評分表`), '找不到評分表按鈕');
    await modal(c, '#bellbtn', `${view} 通知`);
    await go(c, 'me');
    assert(await c.$('#my-wallet'), '版面檢查：沒有儲值區塊');
    assert(await modal(c, '[data-act="topup"]', `${view} 儲值彈窗`), '找不到儲值按鈕');
    const pl = await plan('lc', '絕密護航單');
    await go(c, 'plans'); await c.click(`[data-act="plan"][data-id="${pl.id}"]`); await c.click('.modal [data-book]');
    await check(c, `${view} 預約步驟2`); await shot(c, `booking-players-${view}`);
    await c.click('#bnext'); await c.locator('[data-act="bdate"]').nth(1).click(); await settle(c); await check(c, `${view} 預約步驟3`);
    await c.locator('.slot.ok').first().click(); await shot(c, `booking-time-${view}`); await c.click('#bnext'); await check(c, `${view} 預約步驟4`); await shot(c, `booking-confirm-${view}`);
    await close(c);
    for (const user of ['owner', 'accountant', 'cs', 'p1', 'dual']) {
      const p = await open({ view, user, admin: true });
      const roles = await p.$$eval('#rolebar [data-role]', b => b.map(x => x.dataset.role));
      for (const r of roles.length ? roles : ['']) {
        if (r) await role(p, r);
        const tabs = await p.$$eval('[data-act="tab"]', b => b.map(x => x.dataset.tab));
        assert(tabs.length, `${user} 沒有分頁`);
        for (const t of tabs) {
          await tab(p, t);
          assert(await p.$(`#panel[data-panel="${t}"] *`), '空白分頁 ' + t);
          await check(p, `${view} ${user} ${r} ${t}`);
          if (user === 'owner' && t === 'dispatch') await shot(p, `admin-dispatch-${view}`);
        }
      }
      if (user === 'owner') {
        for (const [t, sel] of [['dispatch', '[data-act="detail"]'], ['dispatch', '[data-op="assign"]'], ['dispatch', '[data-op="bounty"]'], ['orders', '[data-act="edit-order"]'], ['orders', '[data-act="detail"]'], ['orders', '[data-act="new-order"]'], ['plans', '[data-act="edit-plan"]'], ['plans', '[data-act="flash-edit"]'], ['players', '[data-act="edit-player"]'], ['overview', '[data-act="pdetail"]'], ['accounts', '[data-act="acc-reset"]']]) {
          await tab(p, t);
          assert(await modal(p, sel, `${view} 彈窗 ${t} ${sel}`), `找不到按鈕 ${t} ${sel}`);
        }
      }
      if (user === 'owner' || user === 'accountant' || user === 'cs') {
        if (user === 'owner') { const r = await p.$('#rolebar [data-role="boss"]'); if (r) await role(p, 'boss'); }
        await tab(p, 'customers');
        await p.click('#clist tr[data-customer]:has-text("$") button[data-act="customer"]');
        await p.waitForSelector('#cust-detail');
        await check(p, `${view} ${user} 顧客明細`);
        for (const op of await p.$$eval('#cust-detail [data-w]', b => b.map(x => x.dataset.w).filter(x => x !== 'csv'))) {
          await p.click(`#cust-detail [data-w="${op}"]`); await p.waitForSelector('#wf-ok'); await check(p, `${view} ${user} 顧客 ${op}`);
          await p.click('.overlay:last-child [data-close]');
        }
        await closeModals(p);
      }
      await modal(p, '#bellbtn', `${view} ${user} 通知`);
      await close(p);
    }
  }
  await unfeature();
  return `${n} 個畫面／彈窗`;
});

test('Z1 限時特價：老闆設限量 1 單→顧客看到特價與剩 1 單→下單；下一位看到原價；後台訂單有標記；過期畫面要重新確認', async () => {
  const pl = await plan('lc', '絕密護航單');
  const sub = await one('select id, price from sub_plans where plan_id = $1 order by sort limit 1', [pl.id]);
  const special = sub.price - 111, money = n => `$${n.toLocaleString('en-US')}`;
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'plans');
  await boss.click(`[data-act="flash-edit"][data-sub="${sub.id}"]`);
  await boss.fill('#fs-price', String(sub.price));
  await boss.click('#fs-save');
  assert((await boss.textContent('#fs-err')).includes('要比原價'), '沒擋下不低於原價的特價');
  await boss.fill('#fs-price', String(special));
  await boss.fill('#fs-quota', '1');
  await boss.fill('#fs-label', '週末快閃');
  await boss.click('#fs-save');
  await boss.waitForSelector('.modal', { state: 'detached' });
  await boss.waitForFunction(() => document.querySelector('#fs-list').textContent.includes('進行中'));
  const f = await one('select id, price, quota, label, starts_at, ends_at from flash_sales where sub_plan_id = $1', [sub.id]);
  eq(Math.round((f.ends_at - f.starts_at) / 3600000), 24, '預設期間');

  const me = await newCustomer('特價客一'), next = await newCustomer('特價客二');
  const c1 = await open({ user: me, view: 'mobile' }), c2 = await open({ user: next });
  await go(c1, 'plans');
  const box = c1.locator(`[data-act="plan"][data-id="${pl.id}"] .flash-box`);
  const text = await box.textContent();
  for (const want of ['週末快閃', money(special), money(sub.price), '剩 1 單', '截止']) assert(text.includes(want), `卡片少了 ${want}：${text}`);
  eq((await box.locator('s.was').textContent()), money(sub.price), '原價劃掉');
  await shot(c1, 'flash-plans-mobile');
  await c1.click(`[data-act="plan"][data-id="${pl.id}"]`);
  assert((await c1.textContent('.modal [data-sub="0"]')).includes('剩 1 單'), '子方案列沒寫剩幾單');
  await c1.waitForFunction(v => document.querySelector('#pm-total').textContent === v, money(special));
  await closeModals(c1);
  /* 第二位先停在最後一步，畫面上還是特價 */
  await go(c2, 'plans');
  await c2.click(`[data-act="plan"][data-id="${pl.id}"]`);
  await c2.click('.modal [data-book]');
  await c2.click('#bnext');
  await c2.locator('[data-act="bdate"]').nth(3).click();
  await c2.locator('.slot.ok').first().click();
  await c2.click('#bnext');
  await c2.waitForSelector('#sum-flash');
  eq(await c2.textContent('#due'), money(special), '第二位看到的金額');
  c2.allow = [/400/];
  const hold = '**/rest/v1/rpc/club_version';
  await c2.route(hold, r => r.abort());   // 讓第二位的畫面來不及更新
  c2.allow.push(/ERR_FAILED/);

  const no = await book(c1, { sub: 0, day: 2, expectDue: special });
  const order = await orderByNo('lc', no);
  eq(order.due, special, '特價單金額');

  await c2.click('#bsubmit');
  await c2.waitForFunction(() => (document.querySelector('#berr') || {}).textContent.includes('特價已結束或名額已滿'));
  await c2.unroute(hold);
  await c2.waitForFunction(v => document.querySelector('#due').textContent === v && !document.querySelector('#sum-flash'), money(sub.price));
  await c2.click('#bsubmit');
  await c2.waitForSelector('#done-id');
  eq((await orderByNo('lc', (await c2.textContent('#done-id')).trim())).due, sub.price, '第二位用原價');
  await go(c2, 'plans');
  eq(await c2.locator(`[data-act="plan"][data-id="${pl.id}"] .flash-box`).count(), 0, '名額用完卡片不再顯示');

  await reload(boss);
  await tab(boss, 'orders');
  const row = boss.locator(`tr[data-order="${order.id}"]`);
  assert((await row.textContent()).includes('週末快閃'), '訂單列表沒有特價標記');
  await row.locator('[data-act="detail"]').click();
  assert((await boss.textContent('.modal')).includes('週末快閃'), '訂單詳情沒有特價標記');
  await closeModals(boss);
  await tab(boss, 'plans');
  assert((await boss.textContent(`tr[data-fs="${f.id}"]`)).includes('1 單／1 單，剩 0'), '清單的已用數');
  eq(await boss.locator(`tr[data-fs="${f.id}"] [data-act="flash-del"]`).count(), 0, '用過的不能刪');

  /* 改成之後才開始：只預告，不改價 */
  await sql("update flash_sales set quota = 5, starts_at = now() + interval '2 days', ends_at = now() + interval '3 days' where id = $1", [f.id]);
  const guest = await open({ hash: 'plans' });
  const soon = await guest.textContent(`[data-act="plan"][data-id="${pl.id}"] .flash-box`);
  assert(soon.includes('開始特價') && !soon.includes(money(special)), '預告：' + soon);
  await boss.click(`tr[data-fs="${f.id}"] [data-act="flash-toggle"]`);
  await boss.waitForFunction(id => document.querySelector(`tr[data-fs="${id}"]`).textContent.includes('已停用'), f.id);
  return `特價 ${money(special)} 只成立一張，第二張確認後用原價 ${money(sub.price)}`;
});

test('H1 自動完成時數：老闆改成 2 小時→顧客看到的文字跟著變、另一家仍是 24', async () => {
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'settings');
  eq(await boss.inputValue('#st-auto'), '24', '預設時數');
  await boss.fill('#st-auto', '200');
  await boss.click('[data-act="save-settings"]');
  eq((await one('select auto_complete_hours h from club_settings where club_id = $1', [club('lc')])).h, 24, '超出範圍不能存');
  await boss.fill('#st-auto', '2');
  await boss.click('[data-act="save-settings"]');
  await boss.waitForSelector('.toast:has-text("設定已儲存")');
  eq((await one('select auto_complete_hours h from club_settings where club_id = $1', [club('lc')])).h, 2, '存進資料庫');
  eq((await one('select auto_complete_hours h from club_settings where club_id = $1', [club('mami')])).h, 24, '另一家不變');
  const who = await newCustomer('時數客');
  const c = await open({ user: who });
  const no = await book(c, { sub: 0, players: [players().p1], day: 4 });
  const o = await orderByNo('lc', no);
  await payFor(who, o.id);
  await api('p1', 'start_order', { p_order: o.id });
  await api('p1', 'report_done', { p_order: o.id, p_actual: '1 單', p_note: '', p_images: [`${club('lc')}/${o.id}/x.jpg`] });
  await reload(c); await go(c, 'me');
  assert((await c.textContent(card(c, o.id))).includes('2 小時沒動作會自動完成'), '顧客看到的時數沒跟著設定');
  c.allow = [/400/, /404/];
  await sql('update club_settings set auto_complete_hours = 24 where club_id = $1', [club('lc')]);
  return `${no} 顯示「2 小時沒動作會自動完成」`;
});

test('H2 接力：客服加接手打手→兩人各填打了多少→結單→薪資照 1：2→老闆改數字薪資跟著變', async () => {
  const P = players();
  const who = await newCustomer('接力客');
  const c = await open({ user: who });
  const no = await book(c, { sub: 0, players: [P.p1], day: 5 });
  let o = await orderByNo('lc', no);
  await payFor(who, o.id);
  await api('p1', 'start_order', { p_order: o.id });
  const cs = await open({ user: 'cs', admin: true });
  await tab(cs, 'orders');
  await cs.click(`tr[data-order="${o.id}"] [data-act="detail"]`);
  await cs.click('.modal [data-op="relay-add"]');
  await cs.selectOption('#rl-player', P.p2);
  await cs.fill('#rl-note', '紅狼臨時有事');
  await cs.click('#rl-ok');
  await cs.waitForSelector('.modal [data-relay="0"]');
  assert((await cs.textContent('.modal .relay-warn')).includes('尚未填比例，將平分'), '沒有未填警告');
  eq((await slotsOf(o.id))[0].player_id, P.p2, '目前拿位置的是接手者');
  await closeModals(cs);
  await tab(cs, 'dispatch');
  assert((await cs.textContent('#relay-missing')).includes(no), '派單台沒有提醒');

  const fill = async (user, value) => {
    const p = await open({ user, admin: true, view: 'mobile' });
    await tab(p, 'mine');
    await p.click(card(p, o.id, '[data-act="detail"]'));
    const mine = p.locator(`.modal .relay-row[data-member="${P[user]}"] input`), other = p.locator(`.modal .relay-row[data-member="${P[user === 'p1' ? 'p2' : 'p1']}"] input`);
    assert(await other.isDisabled(), '不能改別人的');
    await mine.fill(value);
    await p.click('.modal [data-op="contrib-save"]');
    await p.waitForFunction(v => [...document.querySelectorAll('.modal [data-contrib]')].some(i => !i.disabled && i.dataset.old === v), value);
    return p;
  };
  const p1 = await fill('p1', '1000');
  assert(!(await p1.$('.modal [data-op="done"]')), '交棒的人不用回報');
  const p2 = await fill('p2', '2000');
  assert(!(await p2.evaluate(() => [...document.querySelectorAll('.modal-body')].some(m => m.scrollWidth > m.clientWidth + 1))), '接力區塊橫向溢出');
  const est = await p2.textContent('.modal [data-relay="0"]');
  assert(est.includes('占 33.33%') && est.includes('占 66.67%') && est.includes('扣抽成後約'), '比例／預估：' + est);
  await api('p2', 'report_done', { p_order: o.id, p_actual: '1 單', p_note: '', p_images: [`${club('lc')}/${o.id}/x.jpg`] });
  await api(who, 'confirm_done', { p_order: o.id });
  const rows = () => sql('select m.player_id, f.got, f.player_share from slot_members m join slot_member_finance f using (order_id, idx, seq) where m.order_id = $1 order by seq', [o.id]);
  let m = await rows();
  const { amount, designate_fee: fee } = (await slotsOf(o.id))[0], rest = amount - fee, first = rest - Math.floor(rest * 2 / 3);
  eq(m[0].got, first + fee, '原打手 1/3＋指定費'); eq(m[1].got, rest - first, '接手 2/3');

  const acc = await open({ user: 'accountant', admin: true });
  await tab(acc, 'payroll');
  const want = async pid => (await one(`select coalesce(sum(v), 0)::int v from (
      select f.player_share v from slot_finance f join order_slots s using (order_id, idx) join orders o on o.id = f.order_id
        where o.status = '已結單' and s.player_id = $1 and not exists (select 1 from slot_members x where x.order_id = s.order_id and x.idx = s.idx)
      union all select f.player_share from slot_member_finance f join slot_members x using (order_id, idx, seq) join orders o on o.id = x.order_id where o.status = '已結單' and x.player_id = $1) t`, [pid])).v;
  for (const k of ['p1', 'p2']) eq(num(await acc.textContent(`tr[data-player="${P[k]}"] td[data-col="share"]`)), await want(P[k]), `${k} 薪資分潤`);

  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'orders');
  await boss.click(`tr[data-order="${o.id}"] [data-act="detail"]`);
  await boss.fill(`.modal .relay-row[data-member="${P.p1}"] input`, '2000');
  await boss.click('.modal [data-op="contrib-save"]');
  await boss.waitForFunction(() => (document.querySelector('.modal .relay-log') || {}).textContent.includes('1000 → 2000'));
  const after = await rows();
  eq(after[0].got, rest - Math.floor(rest / 2) + fee, '改成 1:1');
  await reload(acc); await tab(acc, 'payroll');
  for (const k of ['p1', 'p2']) eq(num(await acc.textContent(`tr[data-player="${P[k]}"] td[data-col="share"]`)), await want(P[k]), `${k} 修改後薪資`);
  await reload(c); await go(c, 'me');
  assert((await c.textContent(card(c, o.id))).includes('紅狼→威龍'), '顧客看不到兩位名字');
  await c.click(card(c, o.id, '[data-act="detail"]'));
  assert(!(await c.$('.modal [data-relay]')), '顧客不該看到比例');
  return `${no} 1000：2000 → $${m[0].got}／$${m[1].got}，老闆改 1：1 後薪資跟著變`;
});

test('H3 逾時沒回報：打手看到兩個按鈕→客服派單台警示、不能接單→按「繼續打」後警示消失、又能接', async () => {
  const P = players();
  const who = await newCustomer('逾時客');
  const c = await open({ user: who });
  const nos = [await book(c, { sub: 0, players: [P.p1], day: 2 }), await book(c, { sub: 0, day: 2, hour: 18 }), await book(c, { sub: 0, day: 2, hour: 21 })];
  const [late, hall, spare] = await Promise.all(nos.map(n => orderByNo('lc', n)));
  await payFor(who, late.id);
  await api('p1', 'start_order', { p_order: late.id });
  await api('cs', 'post_to_hall', { p_order: hall.id, p_amount: 0, p_note: '', p_solo: false });
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'settings');
  eq(await boss.inputValue('#st-grace'), '30', '預設寬限');
  await sql("update orders set starts_at = now() - interval '2 hours', ends_at = now() - interval '45 minutes' where id = $1", [late.id]);

  const p1 = await open({ user: 'p1', admin: true, view: 'mobile' });
  await tab(p1, 'board');
  await p1.waitForSelector('#due-banner');
  const box = `[data-due="${late.id}"]`;
  assert((await p1.$(`${box} [data-act="due-extend"]`)) && (await p1.$(`${box} [data-act="due-report"]`)), '兩個按鈕');
  assert(!(await p1.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)), '看板橫向溢出');
  await tab(p1, 'hall');
  assert((await p1.textContent(card(p1, hall.id))).includes('你有逾時未回報的訂單，暫時不能接單'), '大廳沒擋');
  let refused = '';
  try { await api('p1', 'claim_slot', { p_order: hall.id }); } catch (e) { refused = e.message; }
  assert(refused.includes('暫時不能接單'), '資料庫沒擋：' + refused);

  const cs = await open({ user: 'cs', admin: true });
  await tab(cs, 'dispatch');
  await cs.waitForSelector(`#overdue [data-overdue="${late.id}"]`);
  const alert = await cs.textContent('#overdue');
  assert(alert.includes('紅狼') && alert.includes(nos[0]) && alert.includes('解除鎖定'), alert);
  eq((await cs.textContent('[data-act="tab"][data-tab="dispatch"] .count')).trim(), '1', '分頁數字');
  await cs.click(`#openlist article[data-order="${spare.id}"] [data-op="assign"]`);
  assert(await cs.$eval(`#as-0 option[value="${P.p1}"]`, x => x.disabled), '客服選單沒停用被鎖的人');
  assert((await cs.textContent(`#as-0 option[value="${P.p1}"]`)).includes('逾時鎖定'), '選單沒標示');
  await closeModals(cs);
  await reload(c); await go(c, 'me');
  await c.click(card(c, late.id, '[data-act="detail"]'));
  assert(!/逾時(?!客)|延長/.test(await c.textContent('.modal')), '顧客不該看到');
  await closeModals(c);

  await tab(p1, 'board');
  await p1.click(`${box} [data-act="due-extend"]`);
  await p1.click('#due-ok');
  assert((await p1.textContent('#due-err')).includes('請選擇'), '沒選時間也能送出');
  await p1.check('input[name="due-min"][value="60"]');
  await p1.click('#due-ok');
  await p1.waitForSelector('#due-banner', { state: 'detached' });
  await cs.waitForSelector('#overdue', { state: 'detached', timeout: 20000 });
  await tab(p1, 'hall');
  await p1.click(card(p1, hall.id, '[data-act="claim"]'));
  await p1.waitForSelector(card(p1, hall.id), { state: 'detached' });
  eq((await slotsOf(hall.id))[0].player_id, P.p1, '解除後接單');

  /* 再次逾時 → 客服手動解除 */
  await sql("update slot_overdue set extended_until = now() - interval '45 minutes' where order_id = $1", [late.id]);
  await reload(cs); await tab(cs, 'dispatch');
  await cs.click(`#overdue [data-overdue="${late.id}"] [data-act="due-unlock"]`);
  eq(await cs.isChecked('input[name="due-min"][value="60"]'), true, '預設 1 小時');
  await cs.click('#due-ok');
  await cs.waitForSelector('#overdue', { state: 'detached', timeout: 20000 });
  assert((await one('select unlocked_by from slot_overdue where order_id = $1', [late.id])).unlocked_by, '沒記錄誰解除');
  await sql("update orders set status = '已取消' where id = $1", [late.id]);
  return `${nos[0]} 逾時→鎖定→繼續打→解鎖接單→再逾時→客服解除`;
});

test('P1 客人匯款回報關閉：顧客沒有回報按鈕、只看到傳明細到官方 LINE→會計直接確認→顯示已付款；打開後恢復', async () => {
  const P = players(), who = await newCustomer('免回報客');
  /* 先做一張已結單的單（給小費用）和一個儲值方案 */
  const c = await open({ user: who, view: 'mobile' });
  const doneNo = await book(c, { sub: 0, players: [P.p1], day: 6 });
  const done = await orderByNo('lc', doneNo);
  await payFor(who, done.id);
  await sql("update orders set status = '已結單', closed_at = now() where id = $1", [done.id]);
  const wp = await one("insert into wallet_plans (club_id, name, pay_amount) values ($1, '免回報測試方案', 500) returning id", [club('lc')]);

  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'settings');
  eq(await boss.inputValue('#st-report'), 'yes', '預設開啟');
  await boss.selectOption('#st-report', 'no');
  await boss.click('[data-act="save-settings"]');
  await boss.waitForSelector('.toast:has-text("設定已儲存")');
  eq((await one('select payment_report_enabled v from club_settings where club_id = $1', [club('lc')])).v, false, '存進資料庫');
  eq((await one('select payment_report_enabled v from club_settings where club_id = $1', [club('mami')])).v, true, '另一家不變');

  await reload(c);
  const no = await book(c, { sub: 0, day: 3 });
  const o = await orderByNo('lc', no);
  const slip = async (sel, what) => assert((await c.textContent(sel)).includes('傳至官方 LINE'), `${what}沒有傳明細的說明`);
  const noReport = async what => eq(await c.$('[data-act="report"], [data-op="pay"], #rp-text'), null, `${what}不該有回報按鈕`);
  await noReport('送出預約畫面'); await slip('#app .send-slip', '送出預約畫面');
  await go(c, 'me');
  await noReport('我的訂單'); await slip(card(c, o.id, '.send-slip'), '我的訂單');
  assert((await c.textContent(card(c, o.id))).includes('未付款'), '未付款狀態');
  await c.click(card(c, o.id, '[data-act="detail"]'));
  await noReport('訂單詳情'); await slip('.modal .send-slip', '訂單詳情');
  await closeModals(c);
  await c.click('[data-act="topup"]');
  await slip('.modal .send-slip', '儲值視窗');
  eq(await c.$('#tu-ok, #tu-text, .modal input[type=file]'), null, '儲值視窗不該有回報欄位');
  await closeModals(c);
  await c.click(card(c, done.id, '[data-op="tip"]'));
  await c.click('.modal [data-amt="100"]');
  eq(await c.$('#tp-report'), null, '小費不該有回報欄位');
  await c.click('#fb-ok');
  await c.waitForSelector('.modal', { state: 'detached' });
  const tipRow = await one('select id, amount, report from tips where order_id = $1', [done.id]);
  eq(tipRow.amount, 100, '小費金額'); eq(tipRow.report, '', '沒有回報內容');
  let refused = '';
  try { await api(who, 'report_payment', { p_order: o.id, p_text: '舊網頁', p_images: [] }); } catch (e) { refused = e.message; }
  assert(refused.includes('本店不需在網站回報匯款'), '資料庫沒擋：' + refused);

  const acc = await open({ user: 'accountant', admin: true });
  assert(Number((await acc.textContent('[data-act="tab"][data-tab="pending"] .count')).trim()) >= 2, '分頁待確認數字');
  await tab(acc, 'pending');
  assert((await acc.textContent('#panel')).includes('已關閉「客人匯款回報」'), '會計說明');
  await acc.click(`[data-act="confirm-tip"][data-tip="${tipRow.id}"]`);
  await acc.waitForSelector(`[data-tip="${tipRow.id}"]`, { state: 'detached' });
  await acc.click(`[data-act="confirm-pay"][data-id="${o.id}"]`);
  await acc.waitForSelector(`[data-act="confirm-pay"][data-id="${o.id}"]`, { state: 'detached' });
  const paid = await orderByNo('lc', no);
  eq(paid.pay_status, '已收款', '確認收款'); eq(paid.received, paid.due, '實收');

  await reload(c); await go(c, 'me');
  assert((await c.textContent(card(c, o.id))).includes('已付款'), '顧客看到已付款');
  eq(await c.$(card(c, o.id, '.send-slip')), null, '付款後不再提示');

  await sql('update club_settings set payment_report_enabled = true where club_id = $1', [club('lc')]);
  const no2 = await book(c, { sub: 0, day: 5 });
  assert(await c.$('[data-act="report"]'), '打開後回報按鈕回來');
  await sql('delete from wallet_plans where id = $1', [wp.id]);
  return `${no} 關閉回報後由會計直接確認；${no2} 重新開啟後有回報按鈕`;
});

test('H4 結單不需顧客確認：老闆關閉開關→打手回報直接結單→顧客看到評分邀請、沒有確認按鈕→送出評分→薪資有分潤', async () => {
  const P = players();
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'settings');
  eq(await boss.inputValue('#st-confirm'), 'yes', '測試環境先開著');
  eq(await boss.isDisabled('#st-auto'), false, '開啟時可改自動完成時數');
  await boss.selectOption('#st-confirm', 'no');
  eq(await boss.isDisabled('#st-auto'), true, '關閉時自動完成時數反灰');
  assert(await boss.isVisible('#st-auto-off'), '缺反灰說明');
  await boss.click('[data-act="save-settings"]');
  await boss.waitForSelector('.toast:has-text("設定已儲存")');
  eq((await one('select customer_confirm_required v from club_settings where club_id = $1', [club('lc')])).v, false, '存進資料庫');
  eq((await one('select customer_confirm_required v from club_settings where club_id = $1', [club('mami')])).v, true, '另一家不變');
  try {
    const who = await newCustomer('免確認客');
    const c = await open({ user: who });
    const no = await book(c, { sub: 0, players: [P.p1], day: 5 });
    const o = await orderByNo('lc', no);
    await payFor(who, o.id);
    await api('p1', 'start_order', { p_order: o.id });
    const acc = await open({ user: 'accountant', admin: true });
    const payrollShare = async () => { await reload(acc); await tab(acc, 'payroll'); return num(await acc.textContent(`tr[data-player="${P.p1}"] td[data-col="share"]`)); };
    const sharedBefore = await payrollShare();
    const p1 = await open({ user: 'p1', admin: true, view: 'mobile' });
    await tab(p1, 'mine');
    await p1.click(card(p1, o.id, '[data-op="done"]'));
    assert((await p1.textContent('.modal')).includes('直接結單'), '回報視窗沒說會直接結單');
    await upload(p1, '#dn-file');
    await p1.waitForSelector('.picked img');
    await p1.click('#dn-ok');
    await p1.waitForSelector('.toast:has-text("訂單已結單")');
    const end = await orderByNo('lc', no);
    eq(end.status, '已結單', '回報後狀態');

    await reload(c); await go(c, 'me');
    const text = await c.textContent(card(c, o.id));
    assert(text.includes('已結單') && text.includes('打手已回報完成，歡迎留下評分'), '顧客卡片沒有評分邀請：' + text);
    assert(!text.includes('自動完成') && !text.includes('待顧客確認'), '不該出現等待確認的字樣');
    eq(await c.$(card(c, o.id, '[data-op="confirm"]')), null, '不該有確認按鈕');
    await c.click(card(c, o.id, '[data-op="issue"]'));
    await c.click('#is-ok');
    assert((await c.textContent('#is-err')).includes('請寫下問題'), '空白被接受');
    await c.fill('#is-text', '想確認一下局數');
    await c.click('#is-ok');
    await c.waitForSelector('.modal:has-text("回報問題：想確認一下局數")');
    eq((await orderByNo('lc', no)).status, '已結單', '回報問題不改狀態');
    await closeModals(c);
    await c.click(card(c, o.id, '[data-op="review"]'));
    await rate(c, P.p1, [5, 5, 4, 5], '很順');
    await c.click('#fb-ok');
    await c.waitForSelector('.modal', { state: 'detached' });
    eq((await one('select count(*)::int n from reviews where order_id = $1', [o.id])).n, 1, '評分寫入');

    const share = (await slotsOf(o.id))[0].player_share;
    assert(share > 0, '沒有分潤');
    eq(await payrollShare() - sharedBefore, share, '薪資多了這張單的分潤');
    return `${no} 回報即結單，分潤 $${share} 進薪資`;
  } finally {
    await sql('update club_settings set customer_confirm_required = true where club_id = $1', [club('lc')]);
  }
});

/* ---------- 官方 LINE、我的訂單、功能開關 ---------- */
/* 點連結，回傳新開分頁的網址 */
const popupUrl = async (p, selector) => {
  const [pop] = await Promise.all([p.context().waitForEvent('page'), p.click(selector)]);
  await pop.waitForURL(/^https:\/\/(line\.me|lin\.ee)\//);
  const url = pop.url();
  await pop.close();
  return url;
};
const noOverflow = async (p, where) => assert(!(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)), `橫向溢出 @${where}`);
const lcSettings = () => one('select * from club_settings where club_id = $1', [club('lc')]);

test('L1 綠色匯款按鈕開官方 LINE：預填訂單編號、自訂網址、關閉回報時不改狀態', async () => {
  const lc = club('lc'), who = await newCustomer('LINE客');
  await sql("update club_settings set line_id = '@testline', line_url = '' where club_id = $1", [lc]);
  try {
    const c = await open({ user: who, view: 'mobile' });
    eq(await c.getAttribute('#app .line-open', 'href'), 'https://line.me/R/ti/p/%40testline', '首頁的官方 LINE 連結');
    const no = await book(c, { sub: 0, day: 4 });
    const o = await orderByNo('lc', no);
    await c.click('[data-act="report"]');
    await c.waitForSelector('#rp-ok');
    eq(await c.textContent('#rp-ok'), '回報並開啟官方 LINE', '按鈕文字');
    const url = await popupUrl(c, '#rp-ok');
    assert(url.startsWith('https://line.me/R/oaMessage/%40testline/?'), url);
    assert(decodeURIComponent(url).includes(`訂單 ${no}，應付 $`), '沒有預填訂單：' + decodeURIComponent(url));
    await c.waitForSelector('#rp-ok', { state: 'detached' });
    eq((await orderByNo('lc', no)).pay_status, '已回報', '有記下回報');

    const boss = await open({ user: 'owner', admin: true });
    await tab(boss, 'settings');
    await boss.fill('#st-lineurl', 'https://example.com/x');
    await boss.click('[data-act="save-settings"]');
    await boss.waitForSelector('.toast:has-text("官方 LINE 連結請填")');
    eq((await lcSettings()).line_url, '', '不合格的網址不能存');
    await boss.fill('#st-lineurl', 'https://lin.ee/abc123');
    eq(await boss.getAttribute('#st-linetest a', 'href'), 'https://lin.ee/abc123', '測試開啟連結');
    await boss.click('[data-act="save-settings"]');
    await boss.waitForSelector('.toast:has-text("設定已儲存")');
    eq((await lcSettings()).line_url, 'https://lin.ee/abc123', '存進資料庫');

    await reload(c);
    const no2 = await book(c, { sub: 0, day: 5 });
    await c.click('[data-act="report"]');
    eq(await popupUrl(c, '#rp-ok'), 'https://lin.ee/abc123', '自訂網址照原樣開');
    await c.waitForSelector('#rp-ok', { state: 'detached' });

    await sql("update club_settings set line_url = '', payment_report_enabled = false where club_id = $1", [lc]);
    await reload(c);
    const no3 = await book(c, { sub: 0, day: 6 });
    const url3 = await popupUrl(c, '#app a.line-open:has-text("傳明細")');
    assert(decodeURIComponent(url3).includes(`/R/oaMessage/@testline/?訂單 ${no3}，應付`), url3);
    eq((await orderByNo('lc', no3)).pay_status, '未付款', '關閉回報時只開 LINE，不改狀態');
    return `${no} 回報並開 LINE；${no2} 走自訂網址；${no3} 只開 LINE`;
  } finally {
    await sql("update club_settings set line_id = '@lc-demo', line_url = '', payment_report_enabled = true where club_id = $1", [lc]);
  }
});

test('M1 手機找得到「我的訂單」：首頁按鈕與數量→進行中與歷史訂單；未登入先登入', async () => {
  const who = await newCustomer('找訂單客');
  const c0 = await open({ user: who });
  const activeNo = await book(c0, { sub: 0, day: 4 });
  const doneNo = await book(c0, { sub: 0, day: 5 });
  await sql("update orders set status = '已結單', closed_at = now() where id = $1", [(await orderByNo('lc', doneNo)).id]);
  await close(c0);

  const c = await open({ view: 'mobile' });
  assert(await c.isVisible('#home-orders'), '未登入首頁沒有「我的訂單」');
  await c.click('#home-orders');
  await c.fill('#lg-phone', T.data.users[who].phone);
  await c.fill('#lg-pass', T.data.users[who].password);
  await c.click('#lg-ok');
  await c.waitForSelector('#me-active');
  await settle(c);
  await go(c, 'home');
  eq((await c.textContent('#home-orders .count')).trim(), '1', '進行中數量');
  await shot(c, 'home-myorders-mobile');
  await c.click('#home-orders');
  await c.waitForSelector('#me-active');
  assert((await c.textContent('#me-active')).includes(activeNo), '進行中沒有新訂單');
  const history = await c.textContent('#me-history');
  assert(history.includes(doneNo) && history.includes('已結單'), '歷史訂單沒有已結單');
  assert(!(await c.textContent('#me-active')).includes(doneNo), '已結單不該在進行中');
  await shot(c, 'me-orders-mobile');
  for (const width of [390, 360]) {
    await c.setViewportSize({ width, height: 800 });
    for (const r of ['home', 'me']) { await go(c, r); await noOverflow(c, `${width} #${r}`); }
    const clipped = await c.$$eval('.tabbar a', a => a.filter(x => x.scrollWidth > x.clientWidth + 1).map(x => x.textContent));
    eq(clipped.join(), '', `${width} 底部列文字擠出格子`);
  }
  return `${activeNo} 在進行中、${doneNo} 在歷史訂單`;
});

test('S1 功能開關：老闆關掉小費、儲值、搶單大廳→畫面收起、伺服器拒絕→打開恢復', async () => {
  const lc = club('lc'), who = await newCustomer('開關客');
  const c = await open({ user: who });
  const openNo = await book(c, { sub: 0, day: 4 });
  const doneNo = await book(c, { sub: 0, players: [players().p1], day: 6 });
  const done = await orderByNo('lc', doneNo);
  await payFor(who, done.id);
  await sql("update orders set status = '已結單', closed_at = now() where id = $1", [done.id]);
  const wp = await one("insert into wallet_plans (club_id, name, pay_amount) values ($1, '開關測試方案', 500) returning id", [lc]);
  const boss = await open({ user: 'owner', admin: true });
  const set = async v => {
    await tab(boss, 'settings');
    for (const k of ['tips', 'wallet', 'hall']) await boss.selectOption(`#st-f-${k}`, v);
    await boss.click('[data-act="save-settings"]');
    await boss.waitForSelector('#toasts .toast:has-text("設定已儲存")');
  };
  const look = async on => {
    await reload(c); await go(c, 'me');
    eq(!!(await c.$(card(c, done.id, '[data-op="tip"]'))), on, '小費按鈕');
    eq(!!(await c.$('[data-act="topup"]')), on, '儲值按鈕');
    const p1 = await open({ user: 'p1', admin: true });
    eq(!!(await p1.$('[data-act="tab"][data-tab="hall"]')), on, '搶單大廳分頁');
    await close(p1);
    const cs = await open({ user: 'cs', admin: true });
    await tab(cs, 'dispatch');
    const open1 = (await orderByNo('lc', openNo)).id;
    eq(!!(await cs.$(`#openlist article[data-order="${open1}"] [data-op="bounty"]`)), on, '發到大廳按鈕');
    await close(cs);
  };
  try {
    await tab(boss, 'settings');
    eq(await boss.$$eval('#st-features select', s => s.length), 14, '功能開關區塊列出全部');   // 13 個開關＋預設雙護
    await look(true);
    await set('no');
    const s = await lcSettings();
    assert(!s.feat_tips && !s.feat_wallet && !s.feat_hall && s.feat_ratings, '沒有只關那三個');
    assert((await one('select feat_tips v from club_settings where club_id = $1', [club('mami')])).v, '另一家不受影響');
    await look(false);
    let refused = '';
    try { await api('p1', 'claim_slot', { p_order: (await orderByNo('lc', openNo)).id }); } catch (e) { refused = e.message; }
    assert(refused.includes('本店目前未開放搶單大廳'), '資料庫沒擋：' + refused);
    await reload(boss); await set('yes');
    await look(true);
  } finally {
    await sql('update club_settings set feat_tips = true, feat_wallet = true, feat_hall = true where club_id = $1', [lc]);
    await sql('delete from wallet_plans where id = $1', [wp.id]);
  }
  return '關閉後收起並拒絕，打開後恢復';
});

test('S2 全部開關都關：各角色每個畫面照常開得起來，顧客仍能下單（由客服安排打手）', async () => {
  const lc = club('lc'), who = await newCustomer('全關客');
  const keys = ['hall', 'wallet', 'tips', 'ratings', 'flash', 'relay', 'overdue', 'designate', 'self_cancel', 'duo', 'featured'];
  await sql(`update club_settings set ${keys.map(k => `feat_${k} = false`).join(', ')} where club_id = $1`, [lc]);
  try {
    const c = await open({ user: who, view: 'mobile' });
    for (const r of ['home', 'plans', 'players', 'booking', 'pay', 'reviews', 'me']) { await go(c, r); await noOverflow(c, `全關 顧客 #${r}`); }
    await go(c, 'home');
    eq(await c.$('a[href="#reviews"], #home-scores'), null, '評價入口應該收起');
    const pl = await plan('lc', '絕密護航單');
    await go(c, 'plans'); await c.click(`[data-act="plan"][data-id="${pl.id}"]`); await c.click('.modal [data-book]');
    await c.waitForSelector('#bk-nopick');
    eq(await c.$('[data-act="bplayer"]'), null, '不該能挑打手');
    eq(await c.$('[data-act="bteam"][data-n="2"]'), null, '不該能選雙人');
    await c.click('#bnext'); await c.locator('[data-act="bdate"]').nth(3).click(); await c.locator('.slot.ok').first().click(); await c.click('#bnext');
    await c.click('#bsubmit');
    await c.waitForSelector('#done-id', { timeout: 15000 });
    const no = (await c.textContent('#done-id')).trim();
    await go(c, 'me');
    const o = await orderByNo('lc', no);
    eq(await c.$(card(c, o.id, '[data-op="cancel"]')), null, '不該有取消按鈕');
    for (const user of ['owner', 'accountant', 'cs', 'p1', 'dual']) {
      const p = await open({ view: 'mobile', user, admin: true });
      const roles = await p.$$eval('#rolebar [data-role]', b => b.map(x => x.dataset.role));
      for (const r of roles.length ? roles : ['']) {
        if (r) await role(p, r);
        for (const t of await p.$$eval('[data-act="tab"]', b => b.map(x => x.dataset.tab))) {
          assert(t !== 'hall', `${user} 還看得到搶單大廳`);
          await tab(p, t);
          await noOverflow(p, `全關 ${user} ${r} ${t}`);
        }
      }
      await close(p);
    }
    return `${no} 下單成功，打手由客服安排`;
  } finally {
    await sql(`update club_settings set ${keys.map(k => `feat_${k} = true`).join(', ')} where club_id = $1`, [lc]);
  }
});

test('R1 已付款不能自行取消（顧客只看到說明與官方 LINE）→客服看到退款提示→老闆「退款並取消」→顧客看到已取消、已退款', async () => {
  const who = await newCustomer('退款客');
  const c = await open({ user: who, view: 'mobile' });
  const no = await book(c, { sub: 0, day: 4 });
  const o = await orderByNo('lc', no);
  await go(c, 'me');
  assert(await c.$(card(c, o.id, '[data-op="cancel"]')), '未付款要有取消按鈕');
  eq(await c.$(card(c, o.id, '.paid-note')), null, '未付款不該有說明');
  await payFor(who, o.id);
  await reload(c); await go(c, 'me');
  eq(await c.$(card(c, o.id, '[data-op="cancel"]')), null, '付款後不該有取消按鈕');
  assert((await c.textContent(card(c, o.id, '.paid-note'))).includes('已付款的訂單如需取消請聯絡客服'), '卡片說明');
  const href = await c.getAttribute(card(c, o.id, '.paid-note a.line-open'), 'href');
  assert(decodeURIComponent(href).includes(no), 'LINE 連結要帶訂單編號：' + href);
  await c.click(card(c, o.id, '[data-act="detail"]'));
  eq(await c.$('.modal [data-op="cancel"]'), null, '詳情不該有取消按鈕');
  assert(await c.$('.modal .paid-note a.line-open'), '詳情的說明與連結');
  await closeModals(c);
  await noOverflow(c, '顧客已付款');

  const openEdit = async p => { await tab(p, 'orders'); await p.click(`tr[data-order="${o.id}"] [data-act="edit-order"]`); await p.waitForSelector('#eo-pay'); };
  const cs = await open({ user: 'cs', admin: true, view: 'mobile' });
  await openEdit(cs);
  eq((await cs.textContent('#eo-refund-hint')).trim(), '退款請切換到老闆身分，或請老闆處理', '客服提示');
  eq(await cs.$('#eo-refund, [data-q="refund"], [data-q="asboss"]'), null, '客服不該有退款按鈕');
  await closeModals(cs);

  /* 同一帳號也有老闆身分：提示可以點一下切換 */
  const csId = T.data.users.cs.id, before = (await one('select roles from memberships where club_id = $1 and user_id = $2', [club('lc'), csId])).roles;
  try {
    await sql("update memberships set roles = '{customer,cs,owner}' where club_id = $1 and user_id = $2", [club('lc'), csId]);
    await reload(cs);
    await role(cs, 'cs');
    await openEdit(cs);
    await cs.click('.modal [data-q="asboss"]');
    await cs.waitForSelector('#eo-refund');
  } finally { await sql('update memberships set roles = $3 where club_id = $1 and user_id = $2', [club('lc'), csId, before]); }

  const boss = await open({ user: 'owner', admin: true, view: 'mobile' });
  await openEdit(boss);
  const box = await boss.locator('#eo-refund').boundingBox();
  assert(box && box.y >= 0 && box.y + box.height <= 844 && box.x >= 0 && box.x + box.width <= 390, '退款按鈕要不用捲動就看得到：' + JSON.stringify(box));
  eq(await boss.$eval('.modal-body', el => el.scrollTop), 0, '沒有捲動');
  await shot(boss, 'refund-edit-mobile');
  await boss.click('#eo-refund');
  await boss.waitForSelector('#rf-steps');
  assert((await boss.textContent('#rf-steps')).includes('匯款的款項請自行轉回給顧客'), '匯款提醒');
  await boss.fill('#rf-reason', '打手臨時有事');
  await shot(boss, 'refund-confirm-mobile');
  await boss.click('#rf-ok');
  await boss.waitForSelector('.toast:has-text("已退款並取消")');
  await idle(boss);
  const done = await orderByNo('lc', no);
  eq(done.status, '已取消', '狀態'); eq(done.pay_status, '已退款', '付款狀態'); eq(done.received, 0, '實收');
  eq(await boss.$('.modal [data-op="refund"]'), null, '退款後不再有按鈕');

  await reload(c); await go(c, 'me');
  const text = await c.textContent(card(c, o.id));
  assert(text.includes('已取消') && text.includes('已退款'), '顧客看到的狀態：' + text);
  eq(await c.$(card(c, o.id, '.paid-note')), null, '取消後不再顯示說明');
  return `${no} 老闆退款並取消`;
});

/* ---------- D. 預設雙護 ---------- */
test('D1 預設雙護：老闆勾可單護並定單護價→卡片兩個價錢、顧客可選單護；沒勾的項目沒得選、直接開兩個位置；代客下單同一套', async () => {
  const lc = club('lc'), money = n => `$${n.toLocaleString('en-US')}`;
  const pl = await plan('lc', '絕密護航單');
  const subs = await sql('select id, price, price_duo, allow_duo from sub_plans where plan_id = $1 order by sort limit 2', [pl.id]);
  const [a, b] = subs, solo = a.price - 130;
  await sql('update flash_sales set active = false where club_id = $1', [lc]);
  try {
    const boss = await open({ user: 'owner', admin: true, view: 'mobile' });
    await tab(boss, 'settings');
    eq(await boss.inputValue('#st-duodef'), 'no', '目前是原本模式');
    await boss.selectOption('#st-f-duo', 'no');
    eq(await boss.isDisabled('#st-duodef'), true, '雙人單關閉時不能設');
    assert(await boss.isVisible('#st-duodef-off'), '要說明用不到');
    await boss.selectOption('#st-f-duo', 'yes');
    await boss.selectOption('#st-duodef', 'yes');
    await boss.click('[data-act="save-settings"]');
    await idle(boss);
    eq((await one('select default_duo v from club_settings where club_id = $1', [lc])).v, true, '設定沒存');
    await reload(boss);
    await tab(boss, 'plans');
    await boss.click(`[data-act="edit-plan"][data-id="${pl.id}"]`);
    const row = boss.locator(`[data-row="sub"][data-id="${a.id}"]`);
    const text = await row.textContent();
    assert(text.includes('雙護價（預設）') && text.includes('單護價') && text.includes('可單護') && text.includes('可雙護'), '編輯欄位標籤：' + text);
    eq(await row.locator('[data-f="priceDuo"]').count(), 0, '原本的雙護總價欄位收起');
    await boss.selectOption('#ep-billing', 'hourly');
    eq(await row.locator('[data-f="priceSolo"]').isVisible(), false, '計時單不填單護價');
    assert(await boss.isVisible('#ep-hourly-help'), '計時單說明');
    await boss.selectOption('#ep-billing', 'flat');
    await row.locator('[data-f="allowSolo"]').check();
    await boss.click('#ep-save');
    assert((await boss.textContent('#ep-err')).includes('請填單護價'), '沒填單護價要擋');
    await row.locator('[data-f="priceSolo"]').fill(String(solo));
    await shot(boss, 'duo-editor-mobile');
    await boss.click('#ep-save');
    await boss.waitForSelector('.modal', { state: 'detached' });
    const saved = await one('select price, price_duo, allow_duo, allow_solo, price_solo from sub_plans where id = $1', [a.id]);
    eq([saved.price, saved.allow_solo, saved.price_solo].join(), [a.price, true, solo].join(), '子方案');
    eq([saved.price_duo, saved.allow_duo].join(), [a.price_duo, a.allow_duo].join(), '原本欄位不動');

    const me = await newCustomer('單護客');
    const c = await open({ user: me, view: 'mobile' });
    await go(c, 'plans');
    const cardText = await c.textContent(`[data-act="plan"][data-id="${pl.id}"]`);
    assert(cardText.includes('雙護') && cardText.includes(`單護 ${money(solo)}`), '卡片兩個價錢：' + cardText);
    await noOverflow(c, '預設雙護 方案卡');
    await shot(c, 'duo-plans-mobile');
    await c.click(`[data-act="plan"][data-id="${pl.id}"]`);
    assert((await c.textContent('.modal [data-sub="0"]')).includes(`單護 ${money(solo)}`), '子方案列寫單護價');
    eq((await c.textContent('.modal [data-sub="1"]')).includes('單護 $'), false, '沒開放的不寫單護價');
    await c.waitForFunction(v => document.querySelector('#pm-total').textContent === v, money(a.price));
    await c.click('.modal [data-book]');
    await c.waitForSelector('[data-act="bteam"]');
    eq(await c.getAttribute('[data-act="bteam"][data-n="2"]', 'aria-checked'), 'true', '預設雙護');
    assert((await c.textContent('[data-act="bteam"][data-n="2"]')).includes(`雙護 ${money(a.price)}（預設）`), '雙護選項');
    assert((await c.textContent('[data-act="bteam"][data-n="1"]')).includes(`單護 ${money(solo)}`), '單護選項');
    await c.click('[data-act="bteam"][data-n="1"]');
    await c.waitForFunction(v => document.querySelector('#due').textContent === v, money(solo));
    await noOverflow(c, '預設雙護 選人數');
    await shot(c, 'duo-choose-mobile');
    const finishBooking = async (day, due) => {
      await c.click('#bnext');
      await c.locator('[data-act="bdate"]').nth(day).click();
      await c.locator('.slot.ok').first().click();
      await c.click('#bnext');
      await c.waitForFunction(v => document.querySelector('#due').textContent === v, money(due));
      await c.click('#bsubmit');
      await c.waitForSelector('#done-id', { timeout: 15000 });
      return orderByNo('lc', (await c.textContent('#done-id')).trim());
    };
    const single = await finishBooking(3, solo);
    eq([single.team_size, single.due, (await slotsOf(single.id)).length].join(), [1, solo, 1].join(), '單護單');

    await go(c, 'plans');
    await c.click(`[data-act="plan"][data-id="${pl.id}"]`);
    await c.click('.modal [data-sub="1"]');
    await c.click('.modal [data-book]');
    await c.waitForSelector('#bk-duo-only');
    eq(await c.$('[data-act="bteam"]'), null, '沒開放單護就沒得選');
    eq(await c.locator('[data-act="bpos"]').count(), 2, '兩個位置');
    const two = await finishBooking(4, b.price);
    eq([two.team_size, two.due, (await slotsOf(two.id)).length].join(), [2, b.price, 2].join(), '雙護單');

    await reload(boss);
    await tab(boss, 'orders');
    await boss.click('[data-act="new-order"]');
    await boss.waitForSelector('#no-team');
    const ids = (await sql('select id from sub_plans where plan_id = $1 order by sort', [pl.id])).map(x => x.id);
    await boss.selectOption('#no-sub', `${pl.id}|${ids.indexOf(b.id)}`);
    eq([await boss.inputValue('#no-team'), await boss.isDisabled('#no-team')].join(), '2,true', '沒開放單護：固定雙護');
    await boss.selectOption('#no-sub', `${pl.id}|${ids.indexOf(a.id)}`);
    eq([await boss.inputValue('#no-team'), await boss.isDisabled('#no-team')].join(), '2,false', '開放單護：預設仍是雙護');
    await boss.selectOption('#no-team', '1');
    await boss.waitForFunction(v => document.querySelector('#no-due').value === v, String(solo));
    return `單護 ${single.order_no} ${money(solo)}、雙護 ${two.order_no} ${money(b.price)}`;
  } finally {
    await sql('update club_settings set default_duo = false, feat_duo = true where club_id = $1', [lc]);
    await sql('update sub_plans set allow_solo = false, price_solo = null where club_id = $1', [lc]);
  }
});

test('D1b 只能單護／只能雙護：老闆用兩個勾選框設定→只單護的項目顧客只看到單護價、小計是一位的錢、直接開一個位置；都不勾不能存', async () => {
  const lc = club('lc'), money = n => `$${n.toLocaleString('en-US')}`;
  const pl = await plan('lc', '絕密護航單');
  const [a, b] = await sql('select id, price from sub_plans where plan_id = $1 order by sort limit 2', [pl.id]);
  await sql('update flash_sales set active = false where club_id = $1', [lc]);
  await sql('update club_settings set default_duo = true where club_id = $1', [lc]);
  try {
    const boss = await open({ user: 'owner', admin: true, view: 'mobile' });
    await tab(boss, 'plans');
    await boss.click(`[data-act="edit-plan"][data-id="${pl.id}"]`);
    const row = boss.locator(`[data-row="sub"][data-id="${a.id}"]`);
    eq([await row.locator('[data-f="duoOk"]').isChecked(), await row.locator('[data-f="allowSolo"]').isChecked()].join(), 'true,false', '既有項目＝只雙護');
    await row.locator('[data-f="duoOk"]').uncheck();
    await boss.click('#ep-save');
    assert((await boss.textContent('#ep-err')).includes('至少要勾一個'), '都不勾要擋');
    await row.locator('[data-f="allowSolo"]').check();
    eq(await row.locator('.price-label').textContent(), '單護價', '價格欄改叫單護價');
    eq(await row.locator('[data-f="priceSolo"]').isVisible(), false, '只單護不用另填單護價');
    await noOverflow(boss, '只單護 編輯');
    await shot(boss, 'solo-only-editor-mobile');
    await boss.click('#ep-save');
    await boss.waitForSelector('.modal', { state: 'detached' });
    const saved = await one('select price, allow_solo, solo_only from sub_plans where id = $1', [a.id]);
    eq([saved.price, saved.allow_solo, saved.solo_only].join(), [a.price, false, true].join(), '子方案');
    eq((await one('select solo_only v from sub_plans where id = $1', [b.id])).v, false, '別的子方案不變');
    /* 再打開：勾選狀態還在 */
    await reload(boss); await tab(boss, 'plans');
    await boss.click(`[data-act="edit-plan"][data-id="${pl.id}"]`);
    eq([await row.locator('[data-f="duoOk"]').isChecked(), await row.locator('[data-f="allowSolo"]').isChecked()].join(), 'false,true', '重開仍是只單護');

    const me = await newCustomer('只單護客');
    const c = await open({ user: me, view: 'mobile' });
    await go(c, 'plans');
    await c.click(`[data-act="plan"][data-id="${pl.id}"]`);
    const subText = await c.textContent('.modal [data-sub="0"]');
    assert(subText.includes('單護') && !subText.includes('雙護'), '只單護的子方案不出現雙護：' + subText);
    assert((await c.textContent('.modal [data-sub="1"]')).includes('雙護'), '另一個仍是雙護');
    await c.waitForFunction(v => document.querySelector('#pm-total').textContent === v, money(a.price));
    await noOverflow(c, '只單護 方案彈窗');
    await shot(c, 'solo-only-plan-mobile');
    await c.click('.modal [data-book]');
    await c.waitForSelector('#bk-solo-only');
    eq(await c.locator('[data-act="bteam"]').count(), 0, '沒有人數可選');
    eq(await c.locator('.positions .pos').count(), 0, '只有一個位置');
    await c.waitForFunction(v => document.querySelector('#due').textContent === v, money(a.price));
    eq(await c.textContent('#sum-mode'), '單護（1 位打手）', '明細');
  } finally {
    await sql('update club_settings set default_duo = false, feat_duo = true where club_id = $1', [lc]);
    await sql('update sub_plans set allow_solo = false, price_solo = null, solo_only = false where club_id = $1', [lc]);
  }
});

test('D1c 單護／雙護的叫法：老闆在網站文字改成單人／雙人→方案卡片、方案彈窗、預約都跟著換；改回預設就還原', async () => {
  const lc = club('lc');
  const pl = await plan('lc', '絕密護航單');
  const before = (await one('select texts from club_settings where club_id = $1', [lc])).texts;
  await sql('update flash_sales set active = false where club_id = $1', [lc]);
  await sql('update club_settings set default_duo = true where club_id = $1', [lc]);
  try {
    const boss = await open({ user: 'owner', admin: true });
    await tab(boss, 'settings');
    await boss.click('.btn[data-tab="texts"]');
    await boss.waitForSelector('#panel[data-panel="texts"]');
    await boss.fill('[data-tx="term.solo"] [data-f]', '單人');
    await boss.fill('[data-tx="term.duo"] [data-f]', '雙人');
    await boss.click('[data-act="tx-save"]');
    await boss.waitForSelector('#toasts .toast:has-text("文字已儲存")');
    await idle(boss);
    eq(await boss.inputValue('[data-tx="term.duo"] [data-f]'), '雙人', '設定欄位本身');
    const me = await newCustomer('叫法客');
    const c = await open({ user: me, view: 'mobile' });
    await go(c, 'plans');
    const card = await c.innerText(`[data-act="plan"][data-id="${pl.id}"]`);
    assert(card.includes('雙人') && !card.includes('雙護'), '方案卡片：' + card);
    await c.click(`[data-act="plan"][data-id="${pl.id}"]`);
    const modal = await c.innerText('.modal');
    assert(modal.includes('雙人') && !modal.includes('雙護') && !modal.includes('單護'), '方案彈窗：' + modal);
    await c.click('.modal [data-book]');
    await c.waitForSelector('#sum-mode');
    assert((await c.innerText('#sum-mode')).includes('雙人'), '訂單明細');
    await noOverflow(c, '叫法 預約');
    await sql('update club_settings set texts = $2 where club_id = $1', [lc, JSON.stringify(before)]);
    await reload(c);
    await go(c, 'plans');
    assert((await c.innerText(`[data-act="plan"][data-id="${pl.id}"]`)).includes('雙護'), '改回預設要還原');
  } finally {
    await sql('update club_settings set texts = $2, default_duo = false where club_id = $1', [lc, JSON.stringify(before)]);
  }
});

/* ---------- N. 開放給老闆調整的規則與名稱 ---------- */
const saveSettings = async boss => {
  await boss.click('[data-act="save-settings"]');
  await boss.waitForSelector('#toasts .toast:has-text("設定已儲存")');
  await idle(boss);
};
const resetRules = () => sql("update club_settings set rules = '{}' where club_id = $1", [club('lc')]);
const textOf = (p, sel) => p.$$eval(sel, list => list.map(x => x.innerText).join('\n'));

test('N1 名稱與用語：老闆把打手／老闆／客服改名→選單、頁面、後台都跟著換；打手自己打的字與另一家不變；清空後復原', async () => {
  const lc = club('lc'), P = players(), who = await newCustomer('改名客');
  const before = (await one('select bio from players where id = $1', [P.p1])).bio;
  await sql("update players set bio = '我是最會帶老闆的打手' where id = $1", [P.p1]);
  try {
    const boss = await open({ user: 'owner', admin: true });
    await tab(boss, 'settings');
    await boss.click('.btn[data-tab="texts"]');
    await boss.waitForSelector('#panel[data-panel="texts"]');
    for (const [k, v] of [['role.player', '陪陪'], ['role.customer', '闆闆'], ['role.cs', '小幫手'], ['status.待確認', '等安排'], ['btn.book', '送出闆單']]) await boss.fill(`[data-tx="${k}"] [data-f]`, v);
    await boss.click('[data-act="tx-save"]');
    await boss.waitForSelector('#toasts .toast:has-text("文字已儲存")');
    await idle(boss);
    eq((await one('select texts from club_settings where club_id = $1', [lc])).texts['role.player'], '陪陪', '沒存到');
    await reload(boss);
    await tab(boss, 'texts');
    eq(await boss.inputValue('[data-tx="role.player"] [data-f]'), '陪陪', '設定頁自己的欄位不能被換字');
    assert((await boss.textContent('[data-tx="role.player"]')).includes('預設：打手'), '預設值要照原字顯示');
    await tab(boss, 'players');
    const adminText = (await textOf(boss, '#app')).replace(/[男女]打手/g, '');   // 打手分類是老闆自己取的名字，不換
    assert(adminText.includes('陪陪') && !adminText.includes('打手'), '老闆後台沒換字：' + adminText.slice(0, 300));

    const c = await open({ user: who });
    await go(c, 'players');
    const chrome = await textOf(c, '#topnav, #tabbar');
    assert(chrome.includes('陪陪名冊') && !chrome.includes('打手'), '選單：' + chrome);
    assert((await c.textContent('#app h2')).includes('陪陪名冊'), '頁面標題');
    await c.click(`[data-act="player"][data-id="${P.p1}"]`).catch(() => {});
    await c.waitForTimeout(200);
    assert((await textOf(c, 'body')).includes('我是最會帶老闆的打手'), '打手自己寫的簡介不能被改字');
    await closeModals(c);

    const no = await book(c, { sub: 0, day: 5 });
    await go(c, 'me');
    const mine = await textOf(c, '#app');
    assert(mine.includes(no) && mine.includes('等安排') && !mine.includes('待確認'), '狀態名稱：' + mine.slice(0, 200));
    eq((await orderByNo('lc', no)).status, '待確認', '資料庫裡的狀態值不變');

    const mami = await open({ slug: 'mami' });
    await go(mami, 'players');
    assert((await textOf(mami, '#topnav')).includes('打手名冊'), '另一家不受影響');

    const cs = await open({ user: 'cs', admin: true });
    await tab(cs, 'orders');
    const head = await textOf(cs, '#userbtn, #app');
    assert(head.includes('小幫手') && !head.includes('客服'), '客服後台沒換字：' + head.slice(0, 200));
    assert((await cs.$$eval('#app select[name="status"] option', o => o.map(x => `${x.value}=${x.textContent}`))).includes('待確認=等安排'), '狀態篩選：值不變、字換掉');

    await sql("update club_settings set texts = '{}' where club_id = $1", [lc]);
    await reload(c); await go(c, 'players');
    assert((await textOf(c, '#topnav')).includes('打手名冊'), '清空後要復原');
  } finally {
    await sql("update club_settings set texts = '{}' where club_id = $1", [lc]);
    await sql('update players set bio = $2 where id = $1', [P.p1, before]);
  }
  return '打手→陪陪、老闆→闆闆、客服→小幫手、待確認→等安排';
});

test('N2 訂單規則：老闆在設定改數量上限、未付款上限、可預約天數、單號開頭→畫面跟著變、超過時有清楚訊息', async () => {
  const who = await newCustomer('上限客');
  try {
    const boss = await open({ user: 'owner', admin: true });
    await tab(boss, 'settings');
    eq([await boss.inputValue('#st-r-qty_max_customer'), await boss.inputValue('#st-r-unpaid_max'), await boss.inputValue('#st-r-order_prefix')].join(), '8,3,A', '預設值');
    await saveSettings(boss);
    eq(JSON.stringify((await one('select rules from club_settings where club_id = $1', [club('lc')])).rules), '{}', '沒改就不存任何鍵');
    await tab(boss, 'settings');
    await boss.fill('#st-r-qty_max_customer', '2');
    await boss.fill('#st-r-unpaid_max', '1');
    await boss.fill('#st-r-booking_days', '3');
    await boss.fill('#st-r-order_prefix', 'LC');
    await saveSettings(boss);

    const c = await open({ user: who });
    const pl = await plan('lc', '絕密護航單');
    await go(c, 'plans');
    await c.click(`[data-act="plan"][data-id="${pl.id}"]`);
    for (let i = 0; i < 4; i++) await c.click('.modal [data-q][data-d="1"]');
    eq((await c.textContent('.modal .qtyn')).trim(), '2', '數量停在上限');
    await c.click('.modal [data-book]');
    await c.waitForSelector('[data-act="bteam"]');
    await c.click('#bnext');
    eq(await c.locator('[data-act="bdate"]').count(), 3, '只列 3 天');
    await closeModals(c);
    const no = await book(c, { sub: 0, day: 1 });
    assert(/^LC\d{8}-/.test(no), '單號開頭：' + no);
    await c.click('[data-act="bagain"]');
    c.allow.push(/400/);
    let message = '';
    try { await book(c, { sub: 0, day: 2 }); } catch (e) { message = await textOf(c, '#app, #toasts'); }
    assert(message.includes('你已經有 1 筆尚未完成付款的訂單'), '第二張要擋並說明：' + message.slice(-200));
  } finally { await resetRules(); }
  return '上限 2 單、未付款 1 張、3 天、單號 LC';
});

test('N3 打手與取消規則：關掉自行退單、看不到聯絡方式、免截圖；客服可退款並取消', async () => {
  const P = players(), who = await newCustomer('規則客');
  try {
    const boss = await open({ user: 'owner', admin: true });
    await tab(boss, 'settings');
    for (const k of ['player_can_quit', 'player_sees_contact', 'report_shot_required']) await boss.selectOption(`#st-r-${k}`, 'no');
    await boss.selectOption('#st-r-cs_refund', 'yes');
    await saveSettings(boss);

    const c = await open({ user: who });
    const no = await book(c, { sub: 0, players: [P.p1], day: 6 });
    const o = await orderByNo('lc', no);
    await payFor(who, o.id);

    const p1 = await open({ user: 'p1', admin: true });
    await p1.evaluate(id => OrderUI.detail(id), o.id);
    await p1.waitForSelector('.modal [data-op="start"]');
    eq(await p1.$('.modal [data-op="quit"]'), null, '退單按鈕收起');
    eq((await textOf(p1, '.modal')).includes('遊戲 ID'), false, '聯絡方式收起');
    await p1.click('.modal [data-op="start"]');
    await p1.waitForSelector('.modal [data-op="done"]');
    await p1.click('.modal [data-op="done"]');
    assert((await textOf(p1, '.modal')).includes('選填，最多 3 張'), '截圖改成選填');
    await p1.click('#dn-ok');
    await p1.waitForSelector('#dn-ok', { state: 'detached' });
    await idle(p1);
    eq((await orderByNo('lc', no)).status, '待顧客確認', '沒附截圖也能回報');

    const no2 = await book(await open({ user: who }), { sub: 0, day: 4 });
    const o2 = await orderByNo('lc', no2);
    await payFor(who, o2.id);
    const cs = await open({ user: 'cs', admin: true });
    await cs.evaluate(id => OrderUI.detail(id), o2.id);
    await cs.click('.modal [data-op="refund"]');
    await cs.click('#rf-ok');
    await cs.waitForSelector('#rf-ok', { state: 'detached' });
    await idle(cs);
    const after = await orderByNo('lc', no2);
    eq([after.status, after.pay_status, after.received].join(), '已取消,已退款,0', '客服退款並取消');
  } finally { await resetRules(); }
  return '打手規則生效、客服退款';
});

test('Q1 最精簡整合：只用開關→顧客下單→客服派單→會計確認收款→客服直接結單（打手完全不用登入）→薪資有分潤', async () => {
  const lc = club('lc'), P = players(), who = await newCustomer('精簡客');
  const off = ['hall', 'wallet', 'tips', 'ratings', 'flash', 'relay', 'overdue', 'designate', 'self_cancel'];
  const was = await one('select * from club_settings where club_id = $1', [lc]);
  await sql(`update club_settings set ${off.map(k => `feat_${k} = false`).join(', ')}, payment_report_enabled = false, customer_confirm_required = false, default_duo = false where club_id = $1`, [lc]);
  try {
    const share = async () => {
      const acc = await open({ user: 'accountant', admin: true });
      await tab(acc, 'payroll');
      await acc.waitForSelector('#payroll-table');
      const cell = await acc.$(`tr[data-player="${P.p3}"] td[data-col="share"]`);
      const v = cell ? num(await cell.textContent()) : 0;
      await close(acc);
      return v;
    };
    const before = await share();
    const c = await open({ user: who, view: 'mobile' });
    const pl = await plan('lc', '絕密護航單');
    await go(c, 'plans'); await c.click(`[data-act="plan"][data-id="${pl.id}"]`); await c.click('.modal [data-book]');
    await c.waitForSelector('#bk-nopick');
    await c.click('#bnext');
    await c.locator('[data-act="bdate"]').nth(2).click();
    await c.locator('.slot.ok').last().click();
    await c.click('#bnext');
    await c.click('#bsubmit');
    await c.waitForSelector('#done-id', { timeout: 15000 });
    const no = (await c.textContent('#done-id')).trim();
    eq(await c.$('[data-act="report"]'), null, '沒有回報付款按鈕');
    let o = await orderByNo('lc', no);

    const cs = await open({ user: 'cs', admin: true });
    await tab(cs, 'dispatch');
    await cs.click(`#openlist article[data-order="${o.id}"] [data-op="assign"]`);
    await cs.selectOption('#as-0', P.p3);
    await cs.click('#as-ok');
    await cs.waitForSelector('#as-ok', { state: 'detached' });
    await idle(cs);

    const acc = await open({ user: 'accountant', admin: true });
    await tab(acc, 'pending');
    await acc.click(`[data-act="confirm-pay"][data-id="${o.id}"]`);
    await acc.waitForSelector(`[data-act="confirm-pay"][data-id="${o.id}"]`, { state: 'detached' });

    await reload(cs);
    await tab(cs, 'orders');
    await cs.click(`tr[data-order="${o.id}"] [data-act="edit-order"]`);
    await cs.click('.modal [data-q="close"]');
    await cs.waitForSelector('.modal [data-q="close"]', { state: 'detached' });
    await idle(cs);
    o = await orderByNo('lc', no);
    eq([o.status, o.pay_status].join(), '已結單,已收款', '結單');
    const slot = (await slotsOf(o.id))[0];
    assert(slot.player_share > 0, '要有分潤');
    eq(await share() - before, slot.player_share, '薪資多出這張單的分潤');
    return `${no}：分潤 $${slot.player_share}`;
  } finally {
    const keys = [...off.map(k => `feat_${k}`), 'payment_report_enabled', 'customer_confirm_required', 'default_duo'];
    await sql(`update club_settings set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} where club_id = $1`, [lc, ...keys.map(k => was[k])]);
  }
});

/* ---------- 限購、特價每帳號次數、背景音樂 ---------- */
const nextMonthFirst = () => { const d = new Date(Date.now() + 8 * 3600e3); return `${(d.getUTCMonth() + 1) % 12 + 1}/1`; };
/* 停在預約最後一步（還沒送出）；之後用它模擬「畫面是舊的」 */
const toLastStep = async (p, planId, sub) => {
  await go(p, 'plans');
  await p.click(`[data-act="plan"][data-id="${planId}"]`);
  await p.click(`.modal [data-sub="${sub}"]`);
  await p.click('.modal [data-book]');
  await p.click('#bnext');
  await p.locator('[data-act="bdate"]').nth(4).click();
  await p.locator('.slot.ok').first().click();
  await p.click('#bnext');
  await p.waitForSelector('#bsubmit');
};
const freeze = async p => { p.allow = [/400/, /ERR_FAILED/]; await p.route('**/rest/v1/rpc/club_version', r => r.abort()); };

test('K1 限購：老闆設每月 1 次→顧客買一次後項目停用並顯示下次可購買日；舊畫面與直接呼叫都被擋；老闆代客下單可勾不受限', async () => {
  const pl = await plan('lc', '絕密護航單');
  const sub = await one('select id from sub_plans where plan_id = $1 order by sort limit 1', [pl.id]);
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'plans');
  await boss.click(`[data-act="edit-plan"][data-id="${pl.id}"]`);
  const row = boss.locator('[data-row="sub"]').nth(0);
  eq(await row.locator('[data-f="limitCount"]').isVisible(), false, '沒勾限購時次數欄位收起來');
  eq(await row.locator('[data-f="limitGroup"]').isVisible(), false, '沒勾限購時組名欄位收起來');
  await row.locator('[data-f="limitOn"]').check();
  eq(await row.locator('[data-f="limitCount"]').isVisible() && await row.locator('[data-f="limitPeriod"]').isVisible() && await row.locator('[data-f="limitGroup"]').isVisible(), true, '勾了才出現');
  await row.locator('[data-f="limitCount"]').fill('0');
  await boss.click('#ep-save');
  assert((await boss.textContent('#ep-err')).includes('限購次數'), '次數 0 沒擋下');
  await row.locator('[data-f="limitCount"]').fill('1');
  await row.locator('[data-f="limitPeriod"]').selectOption('month');
  await boss.click('#ep-save');
  await boss.waitForSelector('.modal', { state: 'detached' });
  const saved = await one('select limit_count, limit_period, new_only from sub_plans where id = $1', [sub.id]);
  eq(`${saved.limit_count}/${saved.limit_period}/${saved.new_only}`, '1/month/false', '子方案限購設定');

  const guest = await open({ view: 'mobile', hash: 'plans' });
  await guest.click(`[data-act="plan"][data-id="${pl.id}"]`);
  assert((await guest.textContent('.modal [data-sub="0"]')).includes('每月限購 1 次'), '訪客沒看到限購文字');
  assert(!(await guest.isDisabled('.modal [data-sub="0"]')), '訪客不該被停用');

  const me = await newCustomer('月限客');
  const c1 = await open({ user: me, view: 'mobile' }), stale = await open({ user: me });
  await toLastStep(stale, pl.id, 0);
  await freeze(stale);
  await book(c1, { sub: 0, day: 3 });
  await stale.click('#bsubmit');
  await stale.waitForFunction(() => (document.querySelector('#berr') || {}).textContent.includes('每月限購 1 次'));
  eq((await one("select count(*)::int n from orders o join customers c on c.id = o.customer_id where c.nick = '月限客'")).n, 1, '只成立一張');

  await reload(c1);
  await go(c1, 'plans');
  await c1.click(`[data-act="plan"][data-id="${pl.id}"]`);
  assert(await c1.isDisabled('.modal [data-sub="0"]'), '用完的項目沒有停用');
  const text = await c1.textContent('.modal [data-sub="0"]');
  assert(text.includes('每月限購 1 次') && text.includes(`下次可購買：${nextMonthFirst()}`), '停用說明：' + text);
  eq(await c1.getAttribute('.modal [data-sub="1"]', 'aria-checked'), 'true', '改選下一個可以買的');
  await shot(c1, 'limit-modal-mobile');
  const method = await one('select id from payment_methods where club_id = $1 limit 1', [club('lc')]);
  const direct = await T.data.users[me].sb.rpc('create_order', { p_club: club('lc'), p_input: { plan_id: pl.id, sub_plan_id: sub.id, qty: 1, team_size: 1, player_ids: [null], addon_ids: [], date: ymdTpe(), start: '03:00', pay_method_id: method.id } });
  assert(direct.error && direct.error.message.includes(`${nextMonthFirst()} 起可以再買`), '直接呼叫：' + (direct.error && direct.error.message));

  const cid = (await one("select id from customers where nick = '月限客' and club_id = $1", [club('lc')])).id;
  const fill = async p => {
    await reload(p);
    await tab(p, 'orders');
    await p.click('[data-act="new-order"]');
    await p.selectOption('#no-cust', cid);
    await p.selectOption('#no-sub', `${pl.id}|0`);
    await p.waitForFunction(() => document.querySelector('#no-limit').textContent.includes('這位顧客這個月已經買過了'));
  };
  const cs = await open({ user: 'cs', admin: true });
  await fill(cs);
  assert(await cs.isHidden('#no-override-wrap'), '客服不該看到不受限的勾選');
  await fill(boss);
  boss.allow.push(/400/);
  await boss.click('#no-ok');
  await boss.waitForFunction(() => document.querySelector('#no-err').textContent.includes('已經買過了'));
  await boss.check('#no-override');
  await boss.click('#no-ok');
  await boss.waitForSelector('.modal', { state: 'detached' });
  eq((await one("select count(*)::int n from order_events e join orders o on o.id = e.order_id where o.customer_id = $1 and e.internal and e.text like '老闆略過限購%'", [cid])).n, 1, '紀錄');
  await sql('update sub_plans set limit_count = null where id = $1', [sub.id]);
  return `第二張被擋，顯示下次可購買 ${nextMonthFirst()}`;
});

test('K2 特價每帳號 1 次：第二張用原價，預約頁說明原因', async () => {
  const pl = await plan('lc', '絕密護航單');
  const sub = await one('select id, price from sub_plans where plan_id = $1 order by sort offset 1 limit 1', [pl.id]);
  const special = sub.price - 99, money = n => `$${n.toLocaleString('en-US')}`;
  await sql('update flash_sales set active = false where sub_plan_id = $1', [sub.id]);
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'plans');
  await boss.click(`[data-act="flash-edit"][data-sub="${sub.id}"]`);
  await boss.fill('#fs-price', String(special));
  await boss.fill('#fs-per', '1');
  await boss.click('#fs-save');
  await boss.waitForSelector('.modal', { state: 'detached' });
  await boss.waitForFunction(() => document.querySelector('#fs-list').textContent.includes('每個帳號限用特價 1 次'));

  const me = await newCustomer('特價一次客');
  const c1 = await open({ user: me, view: 'mobile' });
  await go(c1, 'plans');
  await c1.click(`[data-act="plan"][data-id="${pl.id}"]`);
  assert((await c1.textContent('.modal [data-sub="1"]')).includes('每個帳號限用特價 1 次'), '子方案列沒寫次數');
  const first = await book(c1, { sub: 1, day: 3, expectDue: special });
  eq((await orderByNo('lc', first)).due, special, '第一張特價');
  await reload(c1);
  await go(c1, 'plans');
  await c1.click(`[data-act="plan"][data-id="${pl.id}"]`);
  await c1.click('.modal [data-sub="1"]');
  await c1.waitForFunction(v => document.querySelector('#pm-total').textContent === v && document.querySelector('#pm-flash-used').textContent.includes('這次以原價計算'), money(sub.price));
  await c1.click('.modal [data-book]');
  await c1.click('#bnext');
  await c1.locator('[data-act="bdate"]').nth(5).click();
  await c1.locator('.slot.ok').first().click();
  await c1.click('#bnext');
  await c1.waitForFunction(v => document.querySelector('#due').textContent === v, money(sub.price));
  eq(await c1.textContent('#sum-flash-used'), '你已用過本次特價，這次以原價計算', '說明');
  await shot(c1, 'flash-used-mobile');
  await c1.click('#bsubmit');
  await c1.waitForSelector('#done-id');
  eq((await orderByNo('lc', (await c1.textContent('#done-id')).trim())).due, sub.price, '第二張原價');
  await sql('update flash_sales set active = false where sub_plan_id = $1', [sub.id]);
  return `第一張 ${money(special)}、第二張 ${money(sub.price)}`;
});

/* 8kHz 單聲道 2 秒的小音檔 */
const WAV = () => {
  const n = 16000, b = Buffer.alloc(44 + n);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(n, 40);
  for (let i = 0; i < n; i++) b[44 + i] = 128 + Math.round(40 * Math.sin(i / 3));
  return b;
};
const bgm = p => p.evaluate(() => { const a = document.querySelector('#bgm'); return a ? { src: a.src, paused: a.paused, loop: a.loop, volume: a.volume, preload: a.preload } : null; });
const playingNow = p => p.waitForFunction(() => { const a = document.querySelector('#bgm'); return a && !a.paused; });

test('K3 背景音樂：老闆上傳→前台按鈕播放上傳的檔案；不要音樂收起按鈕；換回內建恢復', async () => {
  const look = async () => (await one('select look from club_settings where club_id = $1', [club('lc')])).look;
  const before = await look();
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'look');
  assert((await boss.textContent('[data-look="music"]')).includes('請使用自己有權使用的音樂'), '缺版權提醒');
  await boss.setInputFiles('#lk-music-file', { name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
  await boss.waitForFunction(() => document.querySelector('#lk-music-err').textContent.includes('只能上傳'));
  await boss.setInputFiles('#lk-music-file', { name: 'big.mp3', mimeType: 'audio/mpeg', buffer: Buffer.alloc(8 * 1024 * 1024 + 1) });
  await boss.waitForFunction(() => document.querySelector('#lk-music-err').textContent.includes('最大 8 MB'));
  eq((await look()).music_path || '', '', '被拒的沒有存');
  await boss.setInputFiles('#lk-music-file', { name: 'tune.wav', mimeType: 'audio/wav', buffer: WAV() });
  await boss.waitForSelector('#lk-audio');
  await idle(boss);
  const up = await look();
  eq(up.music_mode, 'upload', '模式');
  assert(new RegExp(`^${club('lc')}/music/.+\\.wav$`).test(up.music_path), '路徑 ' + up.music_path);
  eq(await boss.getAttribute('#lk-audio', 'preload'), 'none', '試聽不預先下載');
  /* 改其他外觀不會把音樂設定洗掉 */
  await boss.click('[data-act="lk-color"][data-k="accent"][data-v="#ffd0da"]'); await idle(boss);
  eq((await look()).music_path, up.music_path, '改顏色後音樂還在');

  const guest = await open({ view: 'mobile' });
  const got = [];
  guest.on('request', r => { if (r.url().includes('/public-media/')) got.push(r.url()); });
  await guest.click('a[href="#plans"] >> visible=true');
  eq(got.length, 0, '沒開音樂就不下載');
  await guest.click('#musicbtn');
  await playingNow(guest);
  const a = await bgm(guest);
  assert(a.src.endsWith(`/public-media/${up.music_path}`), 'src ' + a.src);
  eq(`${a.paused}/${a.loop}/${a.volume}/${a.preload}`, 'false/true/0.5/none', '播放狀態');
  eq(await guest.getAttribute('#musicbtn', 'aria-pressed'), 'true', '按鈕狀態');
  await guest.click('#musicbtn');
  eq((await bgm(guest)).paused, true, '再按一下停止');

  await boss.locator('#lk-volume').fill('30'); await idle(boss);
  await boss.waitForFunction(() => document.querySelector('#lk-volume-n').textContent === '30');
  await reload(guest);
  await guest.click('#musicbtn');
  await playingNow(guest);
  eq((await bgm(guest)).volume, 0.3, '音量');

  /* 檔案壞掉：安靜地停在關閉 */
  await sql(`update club_settings set look = jsonb_set(look, '{music_path}', to_jsonb($2::text)) where club_id = $1`, [club('lc'), `${club('lc')}/music/gone.wav`]);
  const g2 = await open({});
  g2.allow = [/404/, /Failed to load resource/];
  await g2.click('#musicbtn');
  await g2.waitForFunction(() => document.querySelector('#musicbtn').getAttribute('aria-pressed') === 'false' && document.querySelector('#bgm').error);

  await reload(boss); await tab(boss, 'look');
  await boss.click('[data-act="lk-music"][data-v="off"]'); await idle(boss);
  await reload(guest);
  assert(await guest.isHidden('#musicbtn'), '不要音樂時按鈕要收起來');
  await guest.click('a[href="#plans"] >> visible=true');
  eq(await bgm(guest), null, '不播任何音樂');

  await boss.click('[data-look="music"] .btn[data-act="lk-music"][data-v="builtin"]'); await idle(boss);
  eq((await look()).music_mode, 'builtin', '換回內建');
  await reload(guest);
  assert(await guest.isVisible('#musicbtn'), '按鈕回來');
  await guest.evaluate(() => Store.setPref('music', 'off'));
  await guest.click('#musicbtn');
  eq(await guest.evaluate(() => Music.playing), true, '內建音樂播放');
  eq(await bgm(guest), null, '內建不用音檔');
  await sql('update club_settings set look = $2 where club_id = $1', [club('lc'), before]);
  return '上傳的 wav 播放中；不要音樂收起按鈕；內建恢復';
});

/* ---------- 打手年齡與「現在推薦」 ---------- */
const unfeature = () => sql('delete from featured_items');
/* 版面用：最長的備註＋限購＋限時特價限量＋整個方案 */
async function featureLong() {
  const lc = club('lc'), pl = await plan('lc', '絕密護航單');
  const subs = await sql('select id from sub_plans where plan_id = $1 order by sort limit 2', [pl.id]);
  await unfeature();
  await sql("insert into featured_items (club_id, plan_id, sub_plan_id, note, sort) values ($1,$2,$3,$4,1), ($1,$2,$5,'ABCDEFGHIJKLMNOPQRSTUVWXYZABCD',2), ($1,$2,null,'今晚主打',3)", [lc, pl.id, subs[0].id, '今晚主打'.repeat(7), subs[1].id]);
}

test('V1 打手年齡：下限 18 時擋 16 歲；不限時老闆存得了→首頁與名冊看得到；改成不公開後顧客端看不到也拿不到', async () => {
  const id = players().p2;
  const before = (await one('select age from players where id = $1', [id])).age;
  const boss = await open({ user: 'owner', admin: true });
  const setRule = async (key, value) => {
    await tab(boss, 'settings');
    if (key === 'show_player_age') await boss.selectOption(`#st-r-${key}`, value); else await boss.fill(`#st-r-${key}`, value);
    await boss.click('[data-act="save-settings"]');
    await boss.waitForSelector('#toasts .toast:has-text("設定已儲存")');
    await boss.evaluate(() => { document.querySelector('#toasts').innerHTML = ''; });
  };
  const edit = async () => { await tab(boss, 'players'); await boss.click(`[data-act="edit-player"][data-id="${id}"]`); await boss.waitForSelector('#pp-age'); };
  const view = async (g, want) => {
    await go(g, 'home');
    const home = await g.textContent(`#app .pcard[data-id="${id}"]`);
    await go(g, 'players');
    const roster = await g.textContent(`#app .pcard[data-id="${id}"]`);
    await g.click(`.pcard[data-id="${id}"]`);
    const modal = await g.textContent('.modal-body');
    await closeModals(g);
    for (const [where, text] of [['首頁', home], ['名冊', roster], ['彈窗', modal]]) eq(text.includes('16 歲'), want, `${where}年齡：${text.slice(0, 60)}`);
  };
  try {
    await setRule('player_min_age', '18');
    await edit();
    eq(await boss.getAttribute('#pp-age', 'min'), '18', '編輯器下限');
    await boss.fill('#pp-age', '16');
    await boss.click('#pp-save');
    eq(await boss.textContent('#pp-err'), '打手需年滿 18 歲', '訊息用設定的數字');
    await closeModals(boss);
    await setRule('player_min_age', '0');
    await edit();
    await boss.fill('#pp-age', '16');
    await boss.click('#pp-save');
    await boss.waitForSelector('.modal', { state: 'detached' });
    eq((await one('select age from players where id = $1', [id])).age, 16, '資料庫');
    const g = await open({ view: 'mobile' });
    await view(g, true);
    await close(g);

    await setRule('show_player_age', 'no');
    const g2 = await open({ view: 'mobile', record: true });
    await view(g2, false);
    const sent = g2.seen.filter(r => r.url.includes('/rest/v1/players'));
    assert(sent.length && sent.every(r => JSON.parse(r.body).every(x => x.age === null)), '訪客拿到的資料還有年齡');
    assert(!g2.seen.some(r => r.url.includes('player_ages')), '訪客不該讀年齡表');
    await close(g2);
    await reload(boss);
    await edit();
    eq(await boss.inputValue('#pp-age'), '16', '老闆仍看得到實際年齡');
    assert((await boss.textContent('.modal-body')).includes('不公開年齡'), '編輯器要說明');
    await boss.click('#pp-save');   // 原樣儲存不能把年齡弄丟
    await boss.waitForSelector('.modal', { state: 'detached' });
    eq((await one('select age from player_ages where player_id = $1', [id])).age, 16, '原樣儲存後');
  } finally {
    await sql("update club_settings set rules = rules - 'player_min_age' - 'show_player_age' where club_id = $1", [club('lc')]);
    await sql('update players set age = $2 where id = $1', [id, before]);
  }
  return '16 歲：下限 18 擋下、不限可存；不公開時顧客端沒有資料';
});

test('V2 現在推薦：老闆加兩項、寫備註、調順序→首頁照順序顯示價錢／特價／限購→點了帶進預約；到期與關閉開關會收起', async () => {
  const lc = club('lc'), pl = await plan('lc', '絕密護航單'), other = await plan('lc', '賭大紅單');
  const [a, b] = await sql('select id, name, price, limit_count, limit_period from sub_plans where plan_id = $1 order by sort limit 2', [pl.id]);
  const money = n => `$${n.toLocaleString('en-US')}`;
  await unfeature();
  await sql('update flash_sales set active = false where sub_plan_id = any($1)', [[a.id, b.id]]);   // 前面情境的特價（有訂單用過，不能刪）
  const guest = await open({ hash: 'home', view: 'mobile' });
  eq(await guest.locator('#home-featured').count(), 0, '沒有項目時整區不出現');
  const boss = await open({ user: 'owner', admin: true, view: 'mobile' });
  try {
    await sql("update sub_plans set limit_count = 2, limit_period = 'day' where id = $1", [b.id]);
    await sql("insert into flash_sales (club_id, sub_plan_id, item_name, price, starts_at, ends_at, quota, per_account_count) values ($1,$2,'x',$3, now() - interval '1 hour', now() + interval '1 day', 3, 1)", [lc, b.id, b.price - 50]);
    await tab(boss, 'plans');
    const add = async sel => { await boss.click(sel); await boss.waitForSelector(`${sel}:disabled`); };
    await add(`[data-act="featured-add"][data-sub-id="${a.id}"]`);
    await add(`[data-act="featured-add"][data-sub-id="${b.id}"]`);
    const rows = () => boss.$$eval('#featured-admin .feat-name', x => x.map(e => e.textContent));
    eq((await rows()).join('|'), `1. 絕密護航單・${a.name}|2. 絕密護航單・${b.name}`, '加入順序');
    const second = await one('select id from featured_items where sub_plan_id = $1', [b.id]);
    const field = f => boss.locator(`#featured-admin [data-featured="${second.id}"] [data-field="${f}"]`);
    await field('ends').fill('2020-01-01T00:00');
    await field('ends').blur();
    assert((await boss.textContent(`#featured-admin [data-featured="${second.id}"] .ft-err`)).includes('已經過了'), '過去的時間要擋');
    eq(await field('ends').inputValue(), '', '不能存的時間要還原');
    await field('note').fill('今晚主打');
    await field('note').blur();
    await boss.waitForSelector('#featured-status:has-text("已儲存")');
    await boss.click(`#featured-admin [data-featured="${second.id}"] [data-sort-move="-1"]`);
    await boss.waitForFunction(id => document.querySelector('#featured-admin [data-featured]').dataset.featured === id && document.querySelector('#featured-status').textContent.includes('已儲存'), second.id);
    await noOverflow(boss, '方案管理的推薦卡');
    await shot(boss, 'featured-admin-mobile', true);

    await reload(guest);
    const cards = guest.locator('#home-featured .feat-card');
    eq((await cards.locator('h3').allTextContents()).join('|'), `${b.name}|${a.name}`, '首頁順序');
    eq(await guest.$eval('#app .hero', e => e.nextElementSibling.id), 'home-featured', '緊接在主視覺下面');
    eq(await guest.textContent('#home-featured h2'), '現在推薦', '標題');
    const first = cards.nth(0), text = await first.textContent();
    for (const want of ['今晚主打', '絕密護航單', money(b.price - 50), money(b.price), '剩 3 單', '每天限購 2 次', '每個帳號限用特價 1 次']) assert(text.includes(want), `卡片少了 ${want}：${text}`);
    eq(await first.locator('.foot s.was').textContent(), money(b.price), '原價劃掉');
    eq(await cards.nth(1).locator('.foot .price').textContent(), money(a.price) + `／${(await one('select unit from sub_plans where id = $1', [a.id])).unit}`, '原價顯示');
    /* 價錢和方案彈窗一模一樣 */
    const onCard = await first.locator('.foot .price').innerHTML();
    await go(guest, 'plans');
    await guest.click(`[data-act="plan"][data-id="${pl.id}"]`);
    eq(await guest.locator('.modal [data-sub="1"] .right .price').innerHTML(), onCard, '和方案頁一致');
    await closeModals(guest);
    await go(guest, 'home');
    await shot(guest, 'featured-home-mobile', true);
    await guest.locator('#home-featured .feat-card').nth(0).click();
    await guest.waitForSelector('[data-act="bteam"], [data-act="bplayer"]');
    const summary = await guest.textContent('#summary');
    assert(summary.includes(b.name) && summary.includes('絕密護航單'), '預約沒有帶到項目：' + summary);

    /* 整個方案：點了開方案彈窗 */
    await tab(boss, 'plans');
    await boss.click(`[data-act="featured-add"][data-plan-id="${other.id}"][data-sub-id=""]`);
    await boss.waitForFunction(() => document.querySelectorAll('#featured-admin [data-featured]').length === 3);
    await reload(guest); await go(guest, 'home');
    await guest.locator('#home-featured .feat-card:has-text("整個方案")').click();
    eq(await guest.textContent('.modal-head h3'), '賭大紅單', '方案彈窗');
    await closeModals(guest);

    await sql("update featured_items set ends_at = now() - interval '1 minute' where sub_plan_id = $1", [a.id]);
    await sql('update plans set active = false where id = $1', [other.id]);
    await reload(guest); await go(guest, 'home');
    eq((await guest.locator('#home-featured .feat-card h3').allTextContents()).join('|'), b.name, '到期與下架的不顯示');
    await reload(boss); await tab(boss, 'plans');
    const admin = await boss.textContent('#featured-admin');
    assert(admin.includes('已到期') && admin.includes('方案已下架'), '後台要標示：' + admin);
    await boss.click(`#featured-admin [data-featured="${second.id}"] [data-act="ft-del"]`);
    await boss.click('.modal [data-ok]');
    await boss.waitForFunction(() => document.querySelectorAll('#featured-admin [data-featured]').length === 2 && document.querySelector('#featured-status').textContent.includes('已儲存'));
    await reload(guest); await go(guest, 'home');
    eq(await guest.locator('#home-featured').count(), 0, '沒有可顯示的就整區收起');

    await sql('update featured_items set ends_at = null where sub_plan_id = $1', [a.id]);
    const toggle = async v => {
      await tab(boss, 'settings');
      await boss.selectOption('#st-f-featured', v);
      await boss.click('[data-act="save-settings"]');
      await boss.waitForSelector('#toasts .toast:has-text("設定已儲存")');
      await boss.evaluate(() => { document.querySelector('#toasts').innerHTML = ''; });
      await reload(guest); await go(guest, 'home');
    };
    await toggle('no');
    eq(await guest.locator('#home-featured').count(), 0, '關閉後首頁收起');
    await tab(boss, 'plans');
    assert(await boss.$('#featured-paused'), '後台要寫暫停中');
    eq(await boss.locator('[data-act="featured-add"]').count(), 0, '不能再加');
    await toggle('yes');
    eq(await guest.locator('#home-featured .feat-card').count(), 1, '打開後恢復');
  } finally {
    await unfeature();
    await sql("delete from flash_sales where sub_plan_id = $1 and item_name = 'x'", [b.id]);
    await sql('update sub_plans set limit_count = $2, limit_period = $3 where id = $1', [b.id, b.limit_count, b.limit_period]);
    await sql('update plans set active = true where id = $1', [other.id]);
    await sql('update club_settings set feat_featured = true where club_id = $1', [lc]);
  }
  return '順序、價錢、帶入預約、到期／下架／開關';
});

/* ---------- 拖拉排序、字體大小 ---------- */
const savedOk = p => p.waitForFunction(() => document.querySelector('#featured-status').textContent.includes('已儲存'));
const featIds = async () => (await sql('select id from featured_items where club_id = $1 order by sort, created_at, id', [club('lc')])).map(x => x.id);
const domIds = p => p.$$eval('#featured-admin [data-featured]', x => x.map(e => e.dataset.featured));
const centre = async loc => { const b = await loc.boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
/* 手指：用 CDP 送真的觸控事件（瀏覽器自己產生 pointerType=touch 的指標事件，touch-action 也照算） */
async function finger(p) {
  const cdp = await p.context().newCDPSession(p);
  const send = (type, pt) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pt ? [{ x: Math.round(pt.x), y: Math.round(pt.y) }] : [] });
  return {
    down: pt => send('touchStart', pt),
    async move(from, to, steps = 12) { for (let i = 1; i <= steps; i++) { await send('touchMove', { x: from.x + (to.x - from.x) * i / steps, y: from.y + (to.y - from.y) * i / steps }); await p.waitForTimeout(16); } },
    up: () => send('touchEnd')
  };
}
/* 把 from 把手所在的項目拖到 to 項目的上緣（收合後才量目標位置） */
async function dragAbove(p, from, to, touch) {
  await from.scrollIntoViewIfNeeded();
  const a = await centre(from), f = touch ? await finger(p) : null;
  const nudge = { x: a.x, y: a.y - 12 };
  if (f) { await f.down(a); await f.move(a, nudge, 3); } else { await p.mouse.move(a.x, a.y); await p.mouse.down(); await p.mouse.move(nudge.x, nudge.y, { steps: 3 }); }
  await p.waitForSelector('.sort-ph');
  const box = await to.boundingBox(), end = { x: a.x, y: box.y + 8 };
  if (f) { await f.move(nudge, end); await f.up(); } else { await p.mouse.move(end.x, end.y, { steps: 12 }); await p.mouse.up(); }
  await p.waitForSelector('.sort-ph', { state: 'detached' });
}
async function featureThree() {
  const lc = club('lc'), pl = await plan('lc', '絕密護航單');
  const subs = await sql('select id, name from sub_plans where plan_id = $1 order by sort limit 3', [pl.id]);
  await unfeature();
  for (const [k, s] of subs.entries()) await sql('insert into featured_items (club_id, plan_id, sub_plan_id, sort) values ($1,$2,$3,$4)', [lc, pl.id, s.id, k + 1]);
  return { pl, subs, ids: await featIds() };
}
const homeNames = async g => { await reload(g); await go(g, 'home'); return (await g.locator('#home-featured .feat-card h3').allTextContents()).join('|'); };

test('V3 推薦拖拉排序：手指與滑鼠拖把手→順序存起來、首頁跟著變；Esc 取消；鍵盤上下鍵；存失敗會還原', async () => {
  const { subs, ids } = await featureThree();
  const [A, B, C] = ids, [na, nb, nc] = subs.map(s => s.name);
  try {
    const guest = await open({ hash: 'home', view: 'mobile' });
    for (const view of ['mobile', 'desktop']) {
      const touch = view === 'mobile';
      for (const [k, id] of ids.entries()) await sql('update featured_items set sort = $2 where id = $1', [id, k + 1]);
      const boss = await open({ user: 'owner', admin: true, view });
      await tab(boss, 'plans');
      const handle = id => boss.locator(`#featured-admin [data-featured="${id}"] [data-sort-handle]`);
      const row = id => boss.locator(`#featured-admin [data-featured="${id}"]`);
      eq(await handle(A).evaluate(e => getComputedStyle(e).touchAction), 'none', '把手不讓頁面跟著捲');
      eq(await row(A).evaluate(e => getComputedStyle(e).touchAction), 'auto', '其他地方照常捲');
      await dragAbove(boss, handle(C), row(A), touch);
      eq((await domIds(boss)).join(), [C, A, B].join(), `${view} 畫面順序`);
      await savedOk(boss);
      eq((await featIds()).join(), [C, A, B].join(), `${view} 資料庫順序`);
      await reload(boss); await tab(boss, 'plans');
      eq((await domIds(boss)).join(), [C, A, B].join(), `${view} 重新整理後`);
      eq(await homeNames(guest), [nc, na, nb].join('|'), `${view} 首頁順序`);
      if (!touch) {
        const a = await centre(handle(B));
        await boss.mouse.move(a.x, a.y); await boss.mouse.down(); await boss.mouse.move(a.x, a.y - 300, { steps: 10 });
        await boss.keyboard.press('Escape');
        await boss.mouse.up();
        eq(await boss.locator('.sort-ph, .sort-dragging, .sorting').count(), 0, 'Esc 後收乾淨');
        eq((await domIds(boss)).join(), [C, A, B].join(), 'Esc 取消不改順序');
        /* 鍵盤 */
        await handle(C).focus();
        await boss.keyboard.press('ArrowDown');
        await boss.keyboard.press('ArrowDown');
        eq((await domIds(boss)).join(), [A, B, C].join(), '鍵盤往下兩格');
        eq(await boss.evaluate(() => document.activeElement.closest('[data-featured]')?.dataset.featured), C, '焦點跟著卡片');
        await savedOk(boss);
        await boss.waitForTimeout(400);
        eq((await featIds()).join(), [A, B, C].join(), '鍵盤排序寫進資料庫');
        await boss.keyboard.press('ArrowUp');
        await savedOk(boss);
        eq((await featIds()).join(), [A, C, B].join(), '鍵盤往上');
        /* 存失敗：跳提示、回到原本順序 */
        boss.allow = [/ERR_FAILED/, /Failed to load/];
        await boss.route('**/rest/v1/rpc/reorder_featured', r => r.abort());
        await handle(B).focus();
        await boss.keyboard.press('ArrowUp');
        await boss.waitForSelector('#toasts .toast.bad');
        await boss.waitForFunction(() => document.querySelector('#featured-status').textContent.includes('已還原'));
        eq((await domIds(boss)).join(), [A, C, B].join(), '失敗後畫面還原');
        await boss.unroute('**/rest/v1/rpc/reorder_featured');
      }
      await noOverflow(boss, '拖拉後');
      await shot(boss, `featured-editor-${view}`, true);
      await close(boss);
    }
    await close(guest);
  } finally { await unfeature(); }
  return '390 觸控與 1440 滑鼠都能拖；Esc、鍵盤、失敗還原';
});

test('V4 推薦卡片就地編輯：＋新增、改備註、複製、移除自動儲存；手指滑卡片本身會捲頁、拖到邊緣會自動捲', async () => {
  const { pl, subs, ids } = await featureThree();
  const other = await plan('lc', '賭大紅單');
  try {
    const boss = await open({ user: 'owner', admin: true, view: 'mobile' });
    await tab(boss, 'plans');
    const count = () => boss.locator('#featured-admin [data-card]').count();
    await boss.click('#ft-new');
    eq(await count(), 4, '多一張空白卡');
    eq((await featIds()).length, 3, '還沒選項目不寫入');
    const draft = boss.locator('#featured-admin .feat-row.draft');
    eq(await draft.locator(`option[value="${pl.id}|${subs[0].id}"]`).evaluate(o => o.disabled), true, '已在清單的不能再選');
    await draft.locator('[data-field="note"]').fill('新上架');
    await draft.locator('[data-field="item"]').selectOption(`${other.id}|`);
    await boss.waitForFunction(() => !document.querySelector('#featured-admin .draft') && document.querySelectorAll('#featured-admin [data-featured]').length === 4);
    await savedOk(boss);
    const added = await one('select * from featured_items where plan_id = $1 and sub_plan_id is null', [other.id]);
    eq(added.note, '新上架', '草稿的備註一起存');
    const card = boss.locator(`#featured-admin [data-featured="${added.id}"]`);
    await card.locator('[data-field="note"]').fill('今晚主打');
    assert((await card.locator('.feat-preview').textContent()).includes('今晚主打'), '邊打邊預覽');
    assert((await card.locator('.feat-preview').textContent()).includes('賭大紅單'), '預覽名稱');
    assert(await card.locator('.feat-preview .price').count(), '預覽價錢');
    /* 換到下一欄就存，游標不能掉 */
    await card.locator('[data-field="ends"]').focus();
    await savedOk(boss);
    await boss.waitForTimeout(500);
    eq((await one('select note from featured_items where id = $1', [added.id])).note, '今晚主打', '改備註');
    eq(await boss.evaluate(() => document.activeElement.dataset.field), 'ends', '存檔後游標還在');
    await card.locator('[data-field="ends"]').fill('2099-01-02T03:04');
    await card.locator('[data-field="ends"]').blur();
    await savedOk(boss);
    await boss.waitForTimeout(500);
    eq((await one("select to_char(ends_at at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI') t from featured_items where id = $1", [added.id])).t, '2099-01-02 03:04', '下架時間');
    /* 複製：帶備註與時間，排在來源下面 */
    await sql("update featured_items set note = '限今天' where id = $1", [ids[0]]);
    await reload(boss); await tab(boss, 'plans');
    await boss.click(`#featured-admin [data-featured="${ids[0]}"] [data-act="ft-copy"]`);
    eq(await boss.$eval('#featured-admin [data-card]:nth-child(2) [data-field="note"]', e => e.value), '限今天', '複製的備註');
    const sub4 = await one('select id from sub_plans where plan_id = $1 order by sort offset 3 limit 1', [pl.id]);
    const pick = sub4 ? `${pl.id}|${sub4.id}` : `${pl.id}|`;
    await boss.selectOption('#featured-admin .draft [data-field="item"]', pick);
    await boss.waitForFunction(() => !document.querySelector('#featured-admin .draft'));
    await savedOk(boss);
    await boss.waitForTimeout(500);
    const after = await featIds();
    eq(after.length, 5, '五項');
    eq(after[0], ids[0], '來源不動');
    eq((await one('select note from featured_items where id = $1', [after[1]])).note, '限今天', '複製品排在第二');
    /* 移除：要確認 */
    await boss.click(`#featured-admin [data-featured="${after[1]}"] [data-act="ft-del"]`);
    await boss.click('.modal [data-close]');
    eq((await featIds()).length, 5, '取消就不刪');
    await boss.click(`#featured-admin [data-featured="${after[1]}"] [data-act="ft-del"]`);
    await boss.click('.modal [data-ok]');
    await savedOk(boss);
    await boss.waitForTimeout(300);
    eq((await featIds()).length, 4, '移除');
    eq(await count(), 4, '畫面也是四張');
    /* 手指滑卡片本身：頁面要能捲 */
    await boss.evaluate(() => window.scrollTo(0, 0));
    const f = await finger(boss);
    const from = { x: 200, y: 600 };
    await f.down(from); await f.move(from, { x: 200, y: 200 }); await f.up();
    await boss.waitForFunction(() => window.scrollY > 100);
    eq((await featIds()).join(), (await domIds(boss)).join(), '滑動不會改順序');
    /* 把最後一張拖到畫面上緣停住：自動往上捲到第一張 */
    const now = await domIds(boss);
    const last = boss.locator(`#featured-admin [data-featured="${now[3]}"] [data-sort-handle]`);
    await last.scrollIntoViewIfNeeded();
    await boss.evaluate(() => window.scrollBy(0, 300));
    const a = await centre(last), start = await boss.evaluate(() => window.scrollY);
    await f.down(a); await f.move(a, { x: a.x, y: 80 });
    await boss.waitForFunction(id => document.querySelector('#feat-list > .sort-ph')?.nextElementSibling?.nextElementSibling?.dataset.featured === id || document.querySelector('#feat-list > :not(.sort-dragging)')?.classList.contains('sort-ph'), now[0], { timeout: 8000 });
    assert(await boss.evaluate(s => window.scrollY < s, start), '沒有自動捲動');
    await f.up();
    await savedOk(boss);
    await boss.waitForTimeout(300);
    eq((await featIds())[0], now[3], '最後一張拖到最前面');
    await close(boss);
  } finally { await unfeature(); }
  return '新增、就地編輯、複製、移除、捲動';
});

test('V5 其他拖拉排序：方案順序（自動儲存）、子方案、打手分類、付款方式（按原本的儲存鈕）', async () => {
  const lc = club('lc');
  const planOrder = async () => (await sql('select id from plans where club_id = $1 order by sort, id', [lc])).map(x => x.id);
  const sorts = await sql('select id, sort from plans where club_id = $1', [lc]);
  const cats = (await one('select player_categories c from club_settings where club_id = $1', [lc])).c;
  const pl = await plan('lc', '絕密護航單');
  const subSorts = await sql('select id, sort from sub_plans where plan_id = $1', [pl.id]);
  await unfeature();
  await sql("insert into payment_methods (club_id, name, sort) values ($1, '排序測試', 99)", [lc]);
  const paySorts = await sql('select id, sort from payment_methods where club_id = $1', [lc]);
  try {
    const boss = await open({ user: 'owner', admin: true, view: 'mobile' });
    const names = sel => boss.$$eval(sel, x => x.map(e => e.value));
    await tab(boss, 'plans');
    const p0 = await planOrder();
    const planCardOf = id => boss.locator(`#plan-list [data-plan="${id}"]`);
    await dragAbove(boss, planCardOf(p0[2]).locator('[data-sort-handle]'), planCardOf(p0[0]), true);
    await boss.waitForSelector('#toasts .toast:has-text("順序已儲存")');
    eq((await planOrder()).join(), [p0[2], p0[0], p0[1], ...p0.slice(3)].join(), '方案順序');
    /* 子方案 */
    await boss.click(`[data-act="edit-plan"][data-id="${pl.id}"]`);
    const subs = () => names('#ep-subs [data-f="name"]');
    const s0 = await subs();
    const subRows = boss.locator('#ep-subs > [data-sort-item]');
    await dragAbove(boss, subRows.nth(2).locator('[data-sort-handle]'), subRows.nth(0), true);
    eq((await subs()).join(), [s0[2], s0[0], s0[1], ...s0.slice(3)].join(), '子方案畫面順序');
    await noOverflow(boss, '子方案編輯');
    await boss.click('#ep-save');
    await boss.waitForSelector('.modal', { state: 'detached' });
    eq((await sql('select name from sub_plans where plan_id = $1 order by sort', [pl.id])).map(x => x.name).join(), [s0[2], s0[0], s0[1], ...s0.slice(3)].join(), '子方案存檔');
    /* 打手分類 */
    await tab(boss, 'players');
    await boss.click('[data-act="edit-cats"]');
    const catRows = boss.locator('.cat-row');
    const c0 = await names('.cat-name');
    await dragAbove(boss, catRows.nth(2).locator('[data-sort-handle]'), catRows.nth(0), true);
    eq((await names('.cat-name')).join(), [c0[2], c0[0], c0[1]].join(), '分類畫面順序');
    await boss.click('#cat-save');
    await boss.waitForSelector('.modal', { state: 'detached' });
    eq((await one('select player_categories c from club_settings where club_id = $1', [lc])).c.join(), [c0[2], c0[0], c0[1]].join(), '分類存檔');
    /* 付款方式 */
    await tab(boss, 'settings');
    const pays = () => names('#st-pays [data-f="name"]');
    const m0 = await pays();
    const payRows = boss.locator('#st-pays > [data-sort-item]');
    await dragAbove(boss, payRows.nth(m0.length - 1).locator('[data-sort-handle]'), payRows.nth(0), true);
    eq((await pays())[0], '排序測試', '付款方式畫面順序');
    await boss.click('[data-act="save-settings"]');
    await boss.waitForSelector('#toasts .toast:has-text("設定已儲存")');
    eq((await sql('select name from payment_methods where club_id = $1 order by sort, id', [lc]))[0].name, '排序測試', '付款方式存檔');
    await close(boss);
  } finally {
    for (const x of sorts) await sql('update plans set sort = $2 where id = $1', [x.id, x.sort]);
    for (const x of subSorts) await sql('update sub_plans set sort = $2 where id = $1', [x.id, x.sort]);
    await sql('update club_settings set player_categories = $2 where club_id = $1', [lc, cats]);
    await sql("delete from payment_methods where club_id = $1 and name = '排序測試'", [lc]);
    for (const x of paySorts) await sql('update payment_methods set sort = $2 where id = $1', [x.id, x.sort]);
  }
});

const fontSizes = p => p.evaluate(() => {
  const px = sel => { const e = document.querySelector(sel); return e ? parseFloat(getComputedStyle(e).fontSize) : 0; };
  return { h1: px('#app .hero h1'), h2: px('#app .section-head h2'), h3: px('#app .plan-card h3'), p: px('#app .plan-card p'), body: px('body'), btn: px('#app .hero-cta .btn'), tab: px('#tabbar a') };
});
const setLook = (slug, patch) => sql('update club_settings set look = look || $2::jsonb where club_id = $1', [club(slug), JSON.stringify(patch)]);

test('V6 字體大小：老闆設標題特小＋內文大→前台跟著變、重新整理還在、另一家不變；不認得的值當標準；恢復標準', async () => {
  const before = (await one('select look from club_settings where club_id = $1', [club('lc')])).look;
  try {
    const guest = await open({ hash: 'home', view: 'mobile' });
    const other = await open({ hash: 'home', view: 'mobile', slug: 'mami' });
    const std = await fontSizes(guest), stdOther = await fontSizes(other);
    eq(std.body, 16, '標準內文');
    const boss = await open({ user: 'owner', admin: true, view: 'mobile' });
    await tab(boss, 'look');
    const previewSizes = () => boss.evaluate(() => ['.fs-h', '.fs-p'].map(s => parseFloat(getComputedStyle(document.querySelector('#fs-preview ' + s)).fontSize)));
    const [ph, pp] = await previewSizes();
    await boss.click('[data-act="lk-size"][data-k="head_size"][data-v="xs"]'); await idle(boss);
    await boss.click('[data-act="lk-size"][data-k="body_size"][data-v="l"]'); await idle(boss);
    const [ph2, pp2] = await previewSizes();
    assert(ph2 < ph && pp2 > pp, `預覽沒變：${ph}→${ph2} ${pp}→${pp2}`);
    await shot(boss, 'font-size-panel', true);
    /* 存其他外觀不能把字體大小弄丟 */
    await boss.click('[data-act="lk-color"][data-k="accent"][data-v="#ffd0da"]'); await idle(boss);
    const saved = (await one('select look from club_settings where club_id = $1', [club('lc')])).look;
    eq(`${saved.head_size}|${saved.body_size}`, 'xs|l', '資料庫');
    for (const round of ['第一次', '重新整理']) {
      await reload(guest);
      const now = await fontSizes(guest);
      assert(now.h1 < std.h1 && now.h2 < std.h2 && now.h3 < std.h3, `${round} 標題沒變小 ${JSON.stringify(now)}`);
      assert(now.p > std.p && now.body > std.body && now.btn > std.btn, `${round} 內文沒變大 ${JSON.stringify(now)}`);
    }
    /* 首頁大標題單獨調：只動 h1，其他標題不變；選回「跟著標題」就恢復 */
    const mid = await fontSizes(guest);
    await boss.click('[data-act="lk-size"][data-k="hero_size"][data-v="xl"]'); await idle(boss);
    await reload(guest);
    const hero = await fontSizes(guest);
    assert(hero.h1 > mid.h1 * 1.5, `大標題沒有單獨變大 ${mid.h1}→${hero.h1}`);
    eq(hero.h2, mid.h2, '其他標題不受大標題影響');
    await boss.click('[data-act="lk-size"][data-k="hero_size"][data-v=""]'); await idle(boss);
    await reload(guest);
    eq((await fontSizes(guest)).h1, mid.h1, '跟著標題');
    await reload(other);
    eq(JSON.stringify(await fontSizes(other)), JSON.stringify(stdOther), '另一家不變');
    await guest.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    assert((await fontSizes(guest)).h1 < std.h1, '深色模式一樣');
    await setLook('lc', { head_size: '99', body_size: '__proto__' });
    await reload(guest);
    eq(JSON.stringify(await fontSizes(guest)), JSON.stringify(std), '不認得的值當標準');
    await setLook('lc', { head_size: 'xl', body_size: 'xs' });
    await reload(boss); await tab(boss, 'look');
    await boss.click('[data-act="lk-size-reset"]'); await idle(boss);
    await reload(guest);
    eq(JSON.stringify(await fontSizes(guest)), JSON.stringify(std), '恢復標準');
    assert(!(await guest.evaluate(() => document.querySelector('#look-css').textContent.includes('--fs-'))), '標準不寫任何字級 CSS');
    assert(await guest.evaluate(() => [...document.styleSheets].some(s => [...s.cssRules].some(r => r.cssText.includes('max(16px')))) || (await guest.content()).includes('max(16px,1em)'), 'iOS 輸入框 16px 規則');
    for (const p of [guest, other, boss]) await close(p);
  } finally { await sql('update club_settings set look = $2 where club_id = $1', [club('lc'), before]); }
});

test('V7 字體最大／最小：320～1440 各主要畫面（含後台）沒有橫向溢出、標籤按鈕不重疊', async () => {
  const slugLooks = await sql('select look from club_settings where club_id = $1', [club('lc')]);
  const texts = (await one('select name from clubs where id = $1', [club('lc')])).name;
  await featureLong();
  let n = 0;
  /* 看得到的按鈕、標籤、選單字兩兩不可相交；單行字不可超出自己的框 */
  const problemsOn = p => p.evaluate(() => {
    const root = [...document.querySelectorAll('.modal')].pop() || document.body;
    const seen = e => { const r = e.getBoundingClientRect(); return r.width && r.height && getComputedStyle(e).visibility !== 'hidden'; };
    const els = [...root.querySelectorAll('.sort-handle,.pill,.tag,.badge,.chip,.btn,.iconbtn,.tabbar a,.side button,.topnav a,.slot,.day,.fs-step,.brand')].filter(seen).filter(e => !e.closest('.thumb,.table-wrap,.sheet-wrap,.days,.side'));
    const bad = [];
    const doc = document.documentElement.scrollWidth;
    if (doc > innerWidth + 1) bad.push(`橫向溢出 ${doc}>${innerWidth}`);
    const body = root.querySelector('.modal-body');
    if (body && body.scrollWidth > body.clientWidth + 1) bad.push(`彈窗溢出 ${body.scrollWidth}>${body.clientWidth}`);
    els.forEach((a, i) => els.slice(i + 1).forEach(b => {
      /* 固定的頁首／底部選單、可捲動的彈窗內容會蓋住別的東西，只比同一層的 */
      if (a.contains(b) || b.contains(a) || ['.tabbar', 'header.top', '.modal-body'].some(s => !!a.closest(s) !== !!b.closest(s))) return;
      const x = a.getBoundingClientRect(), y = b.getBoundingClientRect();
      if (Math.min(x.right, y.right) - Math.max(x.left, y.left) > 1 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 1) bad.push(`重疊 ${a.textContent.trim().slice(0, 12)}｜${b.textContent.trim().slice(0, 12)}`);
    }));
    /* 不會換行的字不能比框寬（按鈕、標籤、選單） */
    [...root.querySelectorAll('.btn,.tabbar a span,.chip,.slot,.day,.fs-step,.tag,.pill')].filter(seen).forEach(e => { const box = e.closest('.tabbar a') || e; if (e.scrollWidth > box.clientWidth + 1 && e.clientWidth) bad.push(`字超出框 ${e.textContent.trim().slice(0, 12)} ${e.scrollWidth}>${box.clientWidth}`); });
    return bad.slice(0, 6);
  });
  const found = [];
  const check = async (p, where) => { await p.waitForTimeout(60); const bad = await problemsOn(p); n++; if (bad.length) { found.push(`${where}：${bad.join('；')}`); await shot(p, `fs-bad-${found.length}`, true); } };
  try {
    for (const [tag, size] of [['最大', 'xl'], ['最小', 'xs']]) {
      await setLook('lc', { head_size: size, body_size: size });
      const g = await open({ view: 'mobile' }), c = await open({ user: 'c1', view: 'mobile' });
      const boss = await open({ user: 'owner', admin: true, view: 'mobile' });
      for (const [width, height] of [[320, 700], [360, 800], [390, 844], [412, 915], [1440, 900]]) {
        const at = `${tag} ${width}`;
        for (const p of [g, c, boss]) { await p.setViewportSize({ width, height }); await closeModals(p); }
        for (const r of ['home', 'plans', 'players', 'booking', 'pay', 'reviews', 'me']) { await go(g, r); await g.waitForTimeout(500); await check(g, `${at} 訪客 #${r}`); }
        await go(g, 'home'); await g.waitForTimeout(700); await shot(g, `fs-${size}-home-${width}`, true);
        await go(g, 'plans'); await g.locator('[data-act="plan"]').first().click(); await check(g, `${at} 方案詳情`); await closeModals(g);
        await g.click('#userbtn'); await check(g, `${at} 登入`); await closeModals(g);
        for (const r of ['home', 'me', 'pay']) { await go(c, r); await c.waitForTimeout(500); await check(c, `${at} 顧客 #${r}`); }
        await go(c, 'me');
        if (await c.locator('[data-act="detail"]').count()) { await c.locator('[data-act="detail"]').first().click(); await check(c, `${at} 訂單詳情`); await closeModals(c); }
        const pl = await plan('lc', '絕密護航單');
        await go(c, 'plans'); await c.click(`[data-act="plan"][data-id="${pl.id}"]`); await c.click('.modal [data-book]');
        await check(c, `${at} 預約2`);
        await c.click('#bnext'); await c.locator('[data-act="bdate"]').nth(1).click(); await settle(c); await check(c, `${at} 預約3`);
        await c.locator('.slot.ok').first().click(); await c.click('#bnext'); await check(c, `${at} 預約4`);
        const tabs = await boss.$$eval('[data-act="tab"]', b => b.map(x => x.dataset.tab));
        for (const t of ['dispatch', 'orders', 'settings', 'plans', 'look']) assert(tabs.includes(t), '後台少了分頁 ' + t);
        for (const t of tabs) {
          await tab(boss, t); await check(boss, `${at} 後台 ${t}`);
          if (t === 'plans') { await boss.locator('[data-act="edit-plan"]').nth(1).click(); await check(boss, `${at} 編輯方案`); await closeModals(boss); }
          if (width === 320) await shot(boss, `fs-${size}-admin-${t}`, true);
        }
      }
      for (const p of [g, c, boss]) await close(p);
    }
    assert(!found.length, `${found.length} 個畫面有問題（共 ${texts}）\n    ` + found.slice(0, 25).join('\n    '));
  } finally {
    await unfeature();
    await sql('update club_settings set look = $2 where club_id = $1', [club('lc'), slugLooks[0].look]);
  }
  return `${n} 個畫面`;
});

/* ---------- TR. 抽成級距（依體驗單量） ---------- */
/* 自己的打手、方案、顧客：這個月沒有發薪紀錄，也不受前面情境影響 */
async function tierFixture() {
  const lc = club('lc'), who = await newCustomer('級距打手'), buyer = await newCustomer('級距客');
  const player = await api('owner', 'set_member_roles', { p_club: lc, p_user: T.data.users[who].id, p_roles: ['customer', 'player'], p_player_id: null });
  await sql("update players set name = '級距測試手', active = true, designate_fee = 0, shifts = $2 where id = $1",
    [player, JSON.stringify(Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(d => [d, { s: '12:00', e: '04:00' }])))]);
  const planName = `級距測試單${who}`;   // 每次不同名：book() 用名稱找方案
  const pl = (await one("insert into plans (club_id, name, billing, sort) values ($1, $2, 'flat', 999) returning id", [lc, planName])).id;
  await sql("insert into sub_plans (club_id, plan_id, name, price, hours, sort) values ($1, $2, '體驗', 500, 1, 1)", [lc, pl]);
  return { lc, who, buyer, player, pl, planName };
}
async function tierCleanup(f) {
  await sql("update club_private set tier_on = false, tiers = '[]'");
  await sql('update sub_plans set tier_count = false');
  if (!f) return;
  await sql('update plans set active = false where id = $1', [f.pl]);
  await sql('update players set active = false where id = $1', [f.player]);
}
const noTierUI = async (p, where) => {
  eq(await p.locator('.tier-line, #pb-tier, [data-act="retier"], [data-f="tierCount"]').count(), 0, `${where}：不該有抽成級距畫面`);
  assert(!/體驗單 \d+ 單|本月抽成|算體驗單/.test(await p.innerText('body')), `${where}：不該有抽成級距文字`);
};

test('TR1 抽成級距：老闆開啟並設級距、勾體驗單→結單後整月重算→薪資頁與打手看到單數與抽成→發薪後鎖定', async () => {
  let f;
  try {
    f = await tierFixture();
    const boss = await open({ user: 'owner', admin: true });
    await tab(boss, 'settings');
    await boss.selectOption('#st-tier', 'yes');
    const rows = boss.locator('#st-tiers [data-row="tier"]');
    for (const [i, [min, pct]] of [[1, 14], [2, 10]].entries()) {
      await boss.click('[data-act="add-tier"]');
      await rows.nth(i).locator('[data-f="min"]').fill(String(min));
      await rows.nth(i).locator('[data-f="pct"]').fill(String(pct));
    }
    await rows.nth(1).locator('[data-f="min"]').fill('1');
    await boss.click('[data-act="save-settings"]');
    await boss.waitForSelector('#toasts .toast:has-text("不能重複")');
    eq((await one('select tier_on from club_private where club_id = $1', [f.lc])).tier_on, false, '不合法時不儲存');
    await rows.nth(1).locator('[data-f="min"]').fill('2');
    await boss.click('[data-act="save-settings"]');
    await boss.waitForSelector('#toasts .toast:has-text("設定已儲存")');
    await settle(boss);
    const cp = await one('select tier_on, tiers from club_private where club_id = $1', [f.lc]);
    assert(cp.tier_on && JSON.stringify(cp.tiers.map(x => [x.min, x.pct])) === '[[1,14],[2,10]]', '級距沒存好 ' + JSON.stringify(cp));

    await tab(boss, 'plans');
    await boss.click(`[data-act="edit-plan"][data-id="${f.pl}"]`);
    await boss.check('[data-row="sub"] [data-f="tierCount"]');
    await boss.click('#ep-save');
    await boss.waitForSelector('.modal', { state: 'detached' });
    eq((await one('select tier_count from sub_plans where plan_id = $1', [f.pl])).tier_count, true, '子方案沒勾到');

    const c = await open({ user: f.buyer });
    const closeOne = async day => {
      const no = await book(c, { planName: f.planName, players: [f.player], day });
      const o = await orderByNo('lc', no);
      await payFor(f.buyer, o.id);
      await api('cs', 'set_order_status', { p_order: o.id, p_status: '已結單' });
      return o.id;
    };
    const rateOf = async id => { const s = (await slotsOf(id))[0]; return [Number(s.commission_pct), s.club_cut, s.player_share]; };
    const a = await closeOne(2);
    eq(JSON.stringify(await rateOf(a)), '[14,70,430]', '1 單 14%');

    const acc = await open({ user: 'accountant', admin: true });
    await tab(acc, 'payroll');
    const line = `#payroll-table tr[data-player="${f.player}"] .tier-line`;
    await acc.waitForSelector(line);
    eq(await acc.textContent(line), '體驗單 1 單・本月抽成 14%・再 1 單降到 10%', '薪資頁');
    assert(!(await acc.$('[data-act="retier"]')), '會計沒有重新套用按鈕');

    const b = await closeOne(3);
    for (const id of [a, b]) eq(JSON.stringify(await rateOf(id)), '[10,50,450]', '2 單後兩張都是 10%');
    await reload(boss);
    await tab(boss, 'payroll');
    await boss.waitForSelector(`${line}:has-text("體驗單 2 單・本月抽成 10%")`);
    eq(await boss.textContent(`#payroll-table tr[data-player="${f.player}"] td[data-col="share"]`), '$900', '分潤');
    await sql('update club_private set tiers = $2 where club_id = $1', [f.lc, JSON.stringify([{ min: 2, pct: 5 }])]);
    await boss.click('[data-act="retier"]');
    await boss.click('.modal button:has-text("重新套用")');
    await boss.waitForSelector(`${line}:has-text("本月抽成 5%")`);
    eq(JSON.stringify(await rateOf(a)), '[5,25,475]', '重新套用後');

    const p = await open({ user: f.who, admin: true, view: 'mobile' });
    await p.waitForSelector('#pb-tier');
    assert((await p.textContent('#pb-tier')).includes('體驗單 2 單・本月抽成 5%'), '打手看不到自己的級距');
    await shot(p, 'tier-player-mobile', true);

    await api('accountant', 'mark_paid', { p_club: f.lc, p_month: ymdTpe().slice(0, 7), p_player: f.player });
    await reload(boss);
    await tab(boss, 'payroll');
    await boss.waitForSelector(`${line}:has-text("已發薪，不再重算")`);
    await shot(boss, 'tier-payroll', true);
    await tab(boss, 'settings');
    await shot(boss, 'tier-settings', true);
    return '14% → 10%（整月追溯）→ 重新套用 5% → 發薪後鎖定';
  } finally { await tierCleanup(f); }
});

test('TR2 抽成級距關閉：設定只剩開關，方案、薪資、打手、顧客畫面都沒有級距內容', async () => {
  let f;
  try {
    f = await tierFixture();
    const boss = await open({ user: 'owner', admin: true });
    await tab(boss, 'settings');
    eq(await boss.inputValue('#st-tier'), 'no', '預設關閉');
    assert(!(await boss.isVisible('#st-tierbox')), '關閉時不顯示級距列');
    await tab(boss, 'plans');
    await boss.click(`[data-act="edit-plan"][data-id="${f.pl}"]`);
    await boss.waitForSelector('[data-row="sub"]');
    await noTierUI(boss, '方案編輯');
    await closeModals(boss);
    const c = await open({ user: f.buyer, view: 'mobile' });
    const no = await book(c, { planName: f.planName, players: [f.player], day: 4 });
    const o = await orderByNo('lc', no);
    await payFor(f.buyer, o.id);
    await api('cs', 'set_order_status', { p_order: o.id, p_status: '已結單' });
    eq(Number((await slotsOf(o.id))[0].commission_pct), Number((await one('select commission_pct v from club_private where club_id = $1', [f.lc])).v), '照原本抽成');
    await reload(boss);
    await tab(boss, 'payroll');
    await boss.waitForSelector(`#payroll-table tr[data-player="${f.player}"]`);
    await noTierUI(boss, '薪資頁');
    const p = await open({ user: f.who, admin: true, view: 'mobile' });
    await p.waitForSelector('#pb-count');
    await settle(p);
    await noTierUI(p, '打手首頁');
    await reload(c);
    await go(c, 'me');
    await noTierUI(c, '顧客我的訂單');
    await go(c, 'plans');
    await noTierUI(c, '顧客方案');
  } finally { await tierCleanup(f); }
});

module.exports = tests;



/* ---------- 版面：打手卡片的價格標籤不重疊 ---------- */
/* 同一頁上看得到的標籤兩兩不可相交（互為父子的不算） */
const overlaps = p => p.evaluate(() => {
  const els = [...document.querySelectorAll('#app .pill, #app .tag, #app .badge, #app .chip, #app .pcard .ava')].filter(e => e.offsetParent && e.getBoundingClientRect().width);
  const bad = [];
  els.forEach((a, i) => els.slice(i + 1).forEach(b => {
    if (a.contains(b) || b.contains(a)) return;
    const x = a.getBoundingClientRect(), y = b.getBoundingClientRect();
    if (Math.min(x.right, y.right) - Math.max(x.left, y.left) > .5 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > .5) bad.push(`${a.textContent.trim()}｜${b.textContent.trim()}`);
  }));
  return bad.slice(0, 5);
});
test('D2 打手卡片：窄手機上價格、指定費、頭像、標籤不重疊；指定費 0 與空的擅長不顯示', async () => {
  const P = players(), ids = [P.p1, P.p2];
  const before = await sql('select id, hourly_rate, designate_fee, roles, bio, tags from players where id = any($1)', [ids]);
  try {
    await sql("update players set hourly_rate = 1200, designate_fee = 1000, roles = '{紅狼,蜂醫}', tags = '{聲音好聽,很會帶新手,不壓力,晚班常駐}' where id = $1", [P.p1]);
    await sql("update players set designate_fee = 0, roles = '{}', bio = '' where id = $1", [P.p2]);
    await featureLong();
    let n = 0;
    for (const [width, height] of [[320, 700], [360, 800], [390, 844], [412, 915]]) {
      const g = await open({ view: 'mobile' });
      await g.setViewportSize({ width, height });
      for (const r of ['home', 'players', 'plans']) {
        await go(g, r); await g.waitForTimeout(800);
        const bad = await overlaps(g);
        assert(!bad.length, `${width} #${r} 重疊：${bad.join('、')}`);
        if (r === 'home') {
          eq(await g.locator('.feat-card').count(), 3, `${width} 推薦卡片`);
          eq(await g.$$eval('.feat-card', cards => cards.filter(c => { const b = c.getBoundingClientRect(); return b.right > innerWidth + 1 || [...c.querySelectorAll('*')].some(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > b.right + 1 || r.left < b.left - 1); }); }).length), 0, `${width} 推薦卡片內容超出`);
          await noOverflow(g, `${width} 首頁推薦`);
          await shot(g, `featured-${width}`, true);
        }
        if (r === 'plans') continue;
        const card = id => g.locator(`.pcard[data-id="${id}"]`);
        const long = card(P.p1), free = card(P.p2);
        eq(await long.locator('.pill').allTextContents().then(x => x.join('|')), '$1,200／小時|指定費 +$1,000', `${width} 兩個標籤`);
        const [ava, a, b, tag, box] = await Promise.all([long.locator('.ava'), long.locator('.pill').nth(0), long.locator('.pill').nth(1), long.locator('.tags'), long].map(x => x.boundingBox()));
        assert(a.y >= ava.y + ava.height + 6, `${width} 價格貼到頭像`);
        assert(b.y >= a.y + a.height + 6 || b.x >= a.x + a.width + 6, `${width} 兩個標籤沒有間距`);
        assert(tag.y >= Math.max(a.y + a.height, b.y + b.height), `${width} 分類標籤壓到價格`);
        for (const x of [a, b]) assert(x.x >= box.x && x.x + x.width <= box.x + box.width, `${width} 標籤超出卡片`);
        eq(await free.locator('.pill').count(), 1, `${width} 指定費 0 不顯示`);
        const text = await free.textContent();
        assert(!text.includes('指定費') && !text.includes('擅長') && await free.locator('p').count() === 0, `${width} 空欄位還在：${text}`);
        n++;
      }
      await go(g, 'players'); await g.waitForTimeout(800);
      await shot(g, `players-${width}`, true);
      await g.locator(`.pcard[data-id="${P.p2}"]`).click();
      const modal = await g.textContent('.modal-body');
      assert(!modal.includes('指定費') && !modal.includes('擅長'), '彈窗的空欄位還在：' + modal);
      await close(g);
    }
    return `${n} 組卡片`;
  } finally {
    await unfeature();
    for (const x of before) await sql('update players set hourly_rate = $2, designate_fee = $3, roles = $4, bio = $5, tags = $6 where id = $1', [x.id, x.hourly_rate, x.designate_fee, x.roles, x.bio, x.tags]);
  }
});

test('M2 顧客從選單修改資料：暱稱換到右上角與後台顧客頁；可清空 LINE；手機唯讀', async () => {
  const key = await newCustomer('改名前');
  const u = T.data.users[key];
  const cid = (await one('select id from customers where club_id = $1 and user_id = $2', [club('lc'), u.id])).id;
  const c = await open({ user: key, view: 'mobile' });
  await c.click('#userbtn');
  await c.click('.modal [data-profile]');
  for (const id of ['me-nick', 'me-game', 'me-line']) {
    eq(await c.getAttribute('#' + id, 'type'), 'text', id);
    eq(await c.getAttribute('#' + id, 'autocomplete'), 'off', id);
  }
  eq(await c.locator('#me-form input').count(), 3, '沒有手機或密碼輸入框');
  eq((await c.textContent('#me-phone')).replace(/\D/g, ''), u.phone, '手機顯示');
  assert((await c.textContent('#me-form')).includes('手機號碼是登入帳號，不能自行修改；換號碼請聯絡客服'), '缺說明');
  c.allow.push(/status of 400/);
  await c.fill('#me-nick', L.PASSWORD);
  await c.click('#me-ok');
  await c.waitForFunction(() => document.querySelector('#me-err').textContent.includes('不能和密碼一樣'));
  await c.fill('#me-nick', '改名後');
  await c.fill('#me-line', '');
  await c.click('#me-ok');
  await c.waitForSelector('#me-form', { state: 'detached' });
  eq(await c.textContent('#userbtn'), '改名後', '右上角');
  await c.click('#userbtn');
  assert((await c.textContent('.modal-head h3')).startsWith('改名後・'), '選單標題');
  eq((await one('select line_id from customers where id = $1', [cid])).line_id, '', 'LINE ID 清空');
  const boss = await open({ user: 'owner', admin: true });
  await tab(boss, 'customers');
  await boss.waitForSelector(`#clist tr[data-customer="${cid}"] button:has-text("改名後")`);
  await boss.click('#userbtn');
  eq(await boss.locator('.modal [data-profile]').count(), 1, '後台選單也有');
});

test('M3 老闆更換顧客手機號碼：新號碼＋原密碼登入看得到舊訂單；舊號碼不行；客服沒有按鈕', async () => {
  const key = await newCustomer('換號碼的客人');
  const u = T.data.users[key], fresh = '0977000111';
  const cid = (await one('select id from customers where club_id = $1 and user_id = $2', [club('lc'), u.id])).id;
  const c = await open({ user: key, view: 'mobile' });
  const no = await book(c, { players: [''], day: 4 });
  await close(c);
  const openCustomer = async p => {
    await tab(p, 'customers');
    await p.click(`#clist tr[data-customer="${cid}"] button[data-act="customer"]`);
    await p.waitForSelector('#cust-detail');
  };
  const cs = await open({ user: 'cs', admin: true });
  await openCustomer(cs);
  eq(await cs.locator('#cust-detail [data-w="phone"]').count(), 0, '客服沒有按鈕');
  const boss = await open({ user: 'owner', admin: true, view: 'mobile' });
  await openCustomer(boss);
  await boss.click('#cust-detail [data-w="phone"]');
  assert((await boss.textContent('.overlay:last-child .modal')).includes('這位顧客在本系統的所有俱樂部都會改用新號碼登入，密碼不變'), '缺警告');
  await boss.fill('#cp-new', fresh);
  await boss.fill('#cp-again', '0977000112');
  await boss.click('#wf-ok');
  eq(await boss.textContent('#wf-err'), '兩次輸入的號碼不一樣', '兩次不同');
  boss.allow.push(/status of 400/);
  for (const id of ['cp-new', 'cp-again']) await boss.fill('#' + id, T.data.users.c1.phone);
  await boss.click('#wf-ok');
  await boss.waitForFunction(() => document.querySelector('#wf-err').textContent.includes('已經有人註冊'));
  for (const id of ['cp-new', 'cp-again']) await boss.fill('#' + id, '0977-000-111');
  await boss.click('#wf-ok');
  await boss.waitForSelector('.toast:has-text("通知顧客")');
  await boss.waitForFunction(() => (document.querySelector('#cd-phone') || {}).textContent === '0977-000-111');

  const g = await open({ view: 'mobile' });
  g.allow.push(/status of 400/);
  await g.click('#userbtn');
  await g.fill('#lg-phone', u.phone);
  await g.fill('#lg-pass', L.PASSWORD);
  await g.click('#lg-ok');
  await g.waitForFunction(() => document.querySelector('#lg-err').textContent === '手機號碼或密碼不對');
  await closeModals(g);
  await login(g, { phone: fresh, password: L.PASSWORD });
  await go(g, 'me');
  assert((await g.textContent('#app')).includes(no), '看不到舊訂單 ' + no);
  return no;
});

test('AC1 會計權限：預設沒有方案／打手分頁→老闆在權限表幫會計打勾→會計改方案價錢與打手指定費（資料庫跟著變）；抽成欄位與體驗單勾選框看不到；關回去分頁收起', async () => {
  const lc = club('lc');
  let planId, playerId;
  try {
    planId = (await one("insert into plans (club_id, name, sort) values ($1, '會計測試方案', 90) returning id", [lc])).id;
    const subId = (await one("insert into sub_plans (club_id, plan_id, name, price, hours, tier_count) values ($1,$2,'會計測試項目', 300, 1, true) returning id", [lc, planId])).id;
    playerId = (await one("insert into players (club_id, name, designate_fee) values ($1, '會計測試手', 100) returning id", [lc])).id;
    await sql('update player_private set commission_pct = 22 where player_id = $1', [playerId]);
    await sql('update club_private set tier_on = true where club_id = $1', [lc]);

    const acc = await open({ user: 'accountant', admin: true });
    const tabsOf = () => acc.$$eval('.side [data-tab]', x => x.map(b => b.dataset.tab));
    const before = await tabsOf();
    assert(!before.includes('plans') && !before.includes('players'), '預設不該有分頁：' + before);

    const boss = await open({ user: 'owner', admin: true });
    await tab(boss, 'settings');
    for (const k of ['players', 'plans']) {
      eq(await boss.isChecked(`#st-perms tr[data-page="${k}"] [data-perm="accountant"]`), false, `${k} 預設`);
      await boss.check(`#st-perms tr[data-page="${k}"] [data-perm="accountant"]`);
    }
    await saveSettings(boss);
    const perms = (await one('select perms from club_settings where club_id = $1', [lc])).perms;
    assert(perms.accountant.players === true && perms.accountant.plans === true, '權限表沒存好 ' + JSON.stringify(perms));

    await reload(acc);
    eq((await tabsOf()).join(), [...before, 'plans', 'players'].join(), '只多兩個分頁');

    /* 方案：改價錢、換圖片 */
    await tab(acc, 'plans');
    await acc.click(`[data-act="edit-plan"][data-id="${planId}"]`);
    await acc.waitForSelector('[data-row="sub"]');
    eq(await acc.$('[data-row="sub"] [data-f="tierCount"]'), null, '體驗單勾選框');
    await acc.fill('[data-row="sub"] [data-f="price"]', '360');
    await upload(acc, '#ep-image');
    await acc.waitForSelector('#ep-imgprev img');
    await acc.click('#ep-save');
    await acc.waitForSelector('.modal', { state: 'detached' });
    await idle(acc);
    const sub = await one('select price, tier_count from sub_plans where id = $1', [subId]);
    eq([sub.price, sub.tier_count].join(), '360,true', '價錢改了、體驗單維持');
    const image = (await one('select image_path from plans where id = $1', [planId])).image_path;
    assert(image.startsWith(`${lc}/plans/`), '方案圖路徑 ' + image);

    /* 打手：改指定費、換照片 */
    await tab(acc, 'players');
    assert(!(await acc.textContent(`#panel [data-player="${playerId}"]`)).includes('抽成'), '卡片不顯示抽成');
    await acc.click(`[data-act="edit-player"][data-id="${playerId}"]`);
    await acc.waitForSelector('#pp-fee');
    eq(await acc.$('#pp-rate'), null, '抽成欄位');
    await acc.fill('#pp-fee', '135');
    await upload(acc, '#ph-file');
    await acc.waitForSelector('#ph-prev img');
    await acc.click('#pp-save');
    await acc.waitForSelector('.modal', { state: 'detached' });
    await idle(acc);
    const pl = await one('select p.designate_fee, p.photo_path, pp.commission_pct::float pct from players p join player_private pp on pp.player_id = p.id where p.id = $1', [playerId]);
    eq([pl.designate_fee, pl.pct].join(), '135,22', '指定費改了、個人抽成維持');
    assert(pl.photo_path.startsWith(`${lc}/players/${playerId}/`), '照片路徑 ' + pl.photo_path);

    /* 老闆照舊看得到抽成與體驗單 */
    await reload(boss);
    await tab(boss, 'players');
    await boss.click(`[data-act="edit-player"][data-id="${playerId}"]`);
    eq(await boss.inputValue('#pp-rate'), '22', '老闆的抽成欄位');
    await closeModals(boss);
    await tab(boss, 'plans');
    await boss.click(`[data-act="edit-plan"][data-id="${planId}"]`);
    await boss.waitForSelector('[data-row="sub"] [data-f="tierCount"]');
    await closeModals(boss);

    await sql("update club_settings set perms = '{}' where club_id = $1", [lc]);
    await reload(acc);
    eq((await tabsOf()).join(), before.join(), '關回去');
    return '會計改價 $360、指定費 $135；抽成 22% 與體驗單不變';
  } finally {
    await sql("update club_settings set perms = '{}' where club_id = $1", [club('lc')]);
    await sql("update club_private set tier_on = false, tiers = '[]'");
    if (planId) await sql('delete from plans where id = $1', [planId]);
    if (playerId) await sql('delete from players where id = $1', [playerId]);
  }
});

/* ---------- AC. 權限表 ---------- */
const resetPerms = () => sql("update club_settings set perms = '{}' where club_id = $1", [club('lc')]);
const permsOf = async () => (await one('select perms from club_settings where club_id = $1', [club('lc')])).perms;
const sideTabs = p => p.$$eval('.side [data-tab]', x => x.map(b => b.dataset.tab));
const permBox = (r, page) => `#st-perms tr[data-page="${page}"] [data-perm="${r}"]`;
const apiDenied = async (user, fn, args) => {
  try { await api(user, fn, args); } catch (e) { return assert(/permission|權限|denied/i.test(e.message), `${user} ${fn} 的錯誤不是權限錯誤：${e.message}`); }
  assert(false, `${user} 直接呼叫 ${fn} 應該被拒絕`);
};

test('AC2 權限表：老闆取消客服「顧客」→分頁消失、直接呼叫也被拒；給客服「帳務表」→看得到、打得開、改得了；恢復預設；手機不橫向溢出', async () => {
  const lc = club('lc');
  try {
    await resetPerms();
    const cs = await open({ user: 'cs', admin: true });
    const before = await sideTabs(cs);
    assert(before.includes('customers') && !before.includes('ledger'), '客服預設分頁 ' + before);
    await api('cs', 'customer_list', { p_club: lc });
    await apiDenied('cs', 'money_summary', { p_club: lc, p_month: '2026-01' });

    const boss = await open({ user: 'owner', admin: true });
    await tab(boss, 'settings');
    eq(await boss.isChecked(permBox('cs', 'customers')), true, '客服顧客預設打勾');
    eq(await boss.isChecked(permBox('cs', 'ledger')), false, '客服帳務預設沒勾');
    eq(await boss.isChecked(permBox('accountant', 'ledger')), true, '會計帳務預設打勾');
    await boss.uncheck(permBox('cs', 'customers'));
    await saveSettings(boss);
    eq(JSON.stringify(await permsOf()), JSON.stringify({ cs: { customers: false } }), '只存和預設不同的格子');
    await reload(cs);
    eq((await sideTabs(cs)).join(), before.filter(t => t !== 'customers').join(), '只少了顧客');
    await apiDenied('cs', 'customer_list', { p_club: lc });

    await tab(boss, 'settings');
    await boss.check(permBox('cs', 'ledger'));
    await saveSettings(boss);
    await reload(cs);
    assert((await sideTabs(cs)).includes('ledger'), '客服要看到帳務表');
    await tab(cs, 'ledger');
    await cs.waitForSelector('#money-views #mv-cash');
    await api('cs', 'money_summary', { p_club: lc, p_month: '2026-01' });
    const row = cs.locator('#sheet tbody tr[data-order]').first();
    if (await row.count()) {
      const id = await row.getAttribute('data-order');
      await row.locator('[data-col="note"] input').fill('權限表測試');
      await row.locator('[data-col="note"] input').press('Tab');
      await cs.waitForSelector('#toasts .toast:has-text("已儲存")');
      await idle(cs);
      eq((await one('select note from order_bills where order_id = $1', [id])).note, '權限表測試', '客服改到帳了');
    }

    await tab(boss, 'settings');
    await boss.click('[data-act="perm-reset"]');
    eq(await boss.isChecked(permBox('cs', 'customers')), true, '恢復預設：顧客');
    eq(await boss.isChecked(permBox('cs', 'ledger')), false, '恢復預設：帳務');
    await saveSettings(boss);
    eq(JSON.stringify(await permsOf()), '{}', '恢復預設後不留覆寫');
    await reload(cs);
    eq((await sideTabs(cs)).join(), before.join(), '分頁回到原樣');

    const phone = await open({ user: 'owner', admin: true, view: 'mobile' });
    await tab(phone, 'settings');
    for (const width of [320, 360, 390]) {
      await phone.setViewportSize({ width, height: 800 });
      await phone.locator('#st-perms').scrollIntoViewIfNeeded();
      const m = await phone.evaluate(() => { const t = document.querySelector('#st-perms'); return [document.documentElement.scrollWidth, innerWidth, t.scrollWidth, t.clientWidth]; });
      assert(m[0] <= m[1] + 1 && m[2] <= m[3] + 1, `${width}px 溢出 ${m}`);
      await shot(phone, `perms-${width}`);
    }
    await close(phone);
    return '取消顧客→分頁與 RPC 都擋；給帳務表→客服可改帳；恢復預設';
  } finally { await resetPerms(); }
});

test('AC3 權限表：客服、會計各只開一頁，逐頁打開看都沒有被資料庫拒絕的請求；全部取消的會計看到說明；拿到訂單管理的會計有編輯與裁定按鈕', async () => {
  const lc = club('lc');
  const PAGES = ['dispatch', 'orders', 'customers', 'hall', 'ledger', 'pending', 'expenses', 'payroll', 'export', 'ratings', 'plans', 'players'];
  const only = on => Object.fromEntries(PAGES.map(p => [p, on.includes(p)]));
  const setPerms = p => sql('update club_settings set perms = $2 where club_id = $1', [lc, JSON.stringify(p)]);
  let n = 0;
  try {
    await resetPerms();
    /* 單跑這一項時可能還沒有任何訂單：先下一張 */
    if (!(await one('select 1 from orders where club_id = $1 limit 1', [lc]))) {
      const c = await open({ user: 'c1', view: 'mobile' });
      await book(c, { day: 2 });
      await close(c);
    }
    for (const [user, key] of [['cs', 'cs'], ['accountant', 'accountant']]) {
      await resetPerms();
      const p = await open({ user, admin: true });
      for (const page of [...PAGES, 'all']) {
        await setPerms({ [key]: only(page === 'all' ? PAGES : [page]) });
        await reload(p);
        const tabs = await sideTabs(p);
        const fixed = user === 'cs' ? ['accounts', 'mypay'] : [];
        eq(tabs.slice().sort().join(), [...(page === 'all' ? PAGES : [page]), ...fixed].sort().join(), `${user} 只開 ${page} 的分頁`);
        for (const t of tabs) {
          await tab(p, t);
          n++;
          /* 分頁上的第一張單、第一位顧客點進去看 */
          const more = p.locator('#panel [data-act="detail"], #panel tr[data-act="customer"]').first();
          if (await more.count()) { await more.click(); await p.waitForSelector('.modal'); await settle(p); await closeModals(p); }
        }
      }
      await close(p);
    }

    await setPerms({ accountant: only([]) });
    const a = await open({ user: 'accountant', admin: true });
    assert((await a.textContent('#app')).includes('目前沒有可用的頁面'), '全部取消要有說明');
    await setPerms({ accountant: { orders: true } });
    await reload(a);
    await tab(a, 'orders');
    await a.waitForSelector('[data-act="new-order"]');
    await a.locator('[data-act="edit-order"]').first().click();
    await a.waitForSelector('#eo-status');
    eq(await a.$('#eo-received'), null, '金額欄位仍只有老闆');
    await closeModals(a);
    await close(a);
    return `走過 ${n} 個分頁`;
  } finally { await resetPerms(); }
});
