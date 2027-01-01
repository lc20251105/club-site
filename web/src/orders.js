/* 訂單的「顯示用」判斷。金額、抽成、接單資格一律由資料庫決定，這裡只幫畫面挑選項。 */
const STATUSES = ['待確認', '已排定', '進行中', '待顧客確認', '已結單', '有爭議', '已取消'];
const PAY_STATES = ['未付款', '已回報', '已收款', '已退款'];
/* 狀態的顯示名稱（老闆可改）；資料庫裡的值不變 */
const statusName = s => T(`status.${s}`);
const sumOf = (arr, f) => arr.reduce((n, x) => n + (typeof f === 'function' ? f(x) : x[f]), 0);

const Orders = (() => {
  const all = () => Store.list('orders');
  const get = id => Store.get('orders', id);
  const player = id => (id ? Store.get('players', id) : null);
  const pname = id => (player(id) || {}).name || '（已移除）';
  const split = (total, n) => Array.from({ length: n }, (_, i) => Math.floor(total / n) + (i < total % n ? 1 : 0));
  /* 預設雙護（本店設定，雙人單功能開著才算）：sub.price 是雙護價（兩位合計），勾了可單護才有 1 位 */
  const duoDefault = () => feat('duo') && !!Store.settings().defaultDuo;
  /* soloOnly＝只能單護：price 就是單護價（計時單＝單護時薪），不出現雙護 */
  const soloOnly = sub => !!sub.soloOnly;
  const soloOk = (plan, sub) => soloOnly(sub) || (!!sub.allowSolo && (plan.billing === 'hourly' || sub.priceSolo != null));
  /* 單護的牌價：只單護看 price；兩種都可時一口價看單護價，計時單看基本時薪 */
  const soloPrice = (plan, sub) => (soloOnly(sub) || plan.billing === 'hourly' ? sub.price : sub.priceSolo);
  /* 這個子方案能選的人數，第一個是預設（和資料庫 app.quote 同一套規則） */
  const sizes = (plan, sub) => (soloOnly(sub) ? [1] : duoDefault() ? (soloOk(plan, sub) ? [2, 1] : [2])
    : feat('duo') && sub.allowDuo && (plan.billing === 'hourly' || sub.priceDuo != null) ? [1, 2] : [1]);
  const canDuo = (plan, sub) => sizes(plan, sub).includes(2);

  const openH = () => hm(Store.settings().open);
  const toSlot = t => { const h = hm(t); return h < openH() ? h + 24 : h; };
  function hoursList() {
    const a = openH();
    let b = hm(Store.settings().close);
    if (b <= a) b += 24;
    return Array.from({ length: (b - a) * 2 }, (_, i) => a + i / 2);
  }
  function shiftRange(p, date) {
    const sh = p.shifts[parseYmd(date).getDay()];
    if (!sh) return null;
    const a = toSlot(sh.s);
    let b = hm(sh.e);
    while (b <= a) b += 24;
    return [a, b];
  }
  /* holders：目前拿著位置的人；members：含接力過的所有人 */
  const holders = o => o.slots.map(s => s.playerId).filter(Boolean);
  const slotMembers = s => (s.relay.length ? s.relay.map(m => m.playerId) : [s.playerId || '']);
  const members = o => o.slots.flatMap(slotMembers).filter(Boolean);
  const busyIn = (o, pid) => o.slots.some(s => s.playerId === pid || (s.invite && s.invite.playerId === pid));
  const involved = (o, pid) => busyIn(o, pid) || members(o).includes(pid);
  /* 公開的已訂時段（不含任何顧客資料）；還沒查到時回傳 undefined */
  const busy = date => Store.query(`busy:${date}`, () => rpc('busy_hours', { p_club: Store.settings().clubId, p_date: date }));
  const busyHit = (rows, pid, from, to) => rows.some(b => b.player_id === pid && from < b.to_hour && b.from_hour < to);
  /* ok / past / soon / off / full / short / wait */
  function slotState(pid, date, h, dur = 1) {
    const at = parseYmd(date);
    at.setHours(Math.floor(h), (h % 1) * 60);
    if (at <= nowTpe()) return 'past';
    /* 本店要求提前幾分鐘（只限顧客自己下單） */
    if (APP === 'site' && at - nowTpe() < rule('min_lead_minutes') * 60e3) return 'soon';
    if (!pid) return 'ok';
    const rows = busy(date);
    if (!rows) return 'wait';
    const p = player(pid);
    const r = p && shiftRange(p, date);
    if (!r || h < r[0] || h >= r[1]) return 'off';
    if (busyHit(rows, pid, h, h + 0.5)) return 'full';
    const hs = hoursList();
    if (h + dur > Math.min(r[1], hs[hs.length - 1] + 0.5) || busyHit(rows, pid, h, h + dur)) return 'short';
    return 'ok';
  }
  function teamState(pids, date, h, dur) {
    const list = pids.filter(Boolean);
    if (!list.length) return slotState('', date, h, dur);
    const states = list.map(p => slotState(p, date, h, dur));
    return ['past', 'soon', 'wait', 'off', 'full', 'short'].find(s => states.includes(s)) || 'ok';
  }
  /* 員工看得到全部訂單，可直接比對撞單 */
  const clash = (o, pid) => all().some(x => x.id !== o.id && x.date === o.date && x.status !== '已取消' && busyIn(x, pid) && o.startHour < x.startHour + x.reservedHours && x.startHour < o.startHour + o.reservedHours);
  function onShift(o, pid) {
    const p = player(pid), r = p && shiftRange(p, o.date);
    return !!r && o.startHour >= r[0] && o.startHour < r[1];
  }
  const availableFor = o => Store.list('players').filter(p => p.on && !involved(o, p.id) && onShift(o, p.id) && !clash(o, p.id));
  const todayCount = pid => all().filter(o => o.date === ymd(nowTpe()) && o.status !== '已取消' && members(o).includes(pid)).length;
  const startsAt = o => { const d = parseYmd(o.date); d.setHours(Math.floor(o.startHour), (o.startHour % 1) * 60); return d; };
  const openSlots = o => o.slots.filter(s => !s.playerId && !s.invite);
  const isBounty = o => feat('hall') && !!o.bounty && o.status === '待確認';

  return { get, split, canDuo, duoDefault, soloOk, soloOnly, soloPrice, sizes, hoursList, toSlot, shiftRange, busy, busyHit, slotState, teamState, clash, onShift, availableFor, todayCount, startsAt, members, holders, slotMembers, involved, openSlots, isBounty, pname };
})();
