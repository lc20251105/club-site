/* 資料層：雲端資料放在記憶體快取（形狀和展示版相同，畫面照舊同步讀取）；寫入走 RPC 後重新載入。 */
const pad2 = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const stampOf = d => `${ymd(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
/* 一律以台灣時間顯示：回傳「本地欄位 = 台北時間」的 Date */
const toTpe = v => { const d = v ? new Date(v) : new Date(); return new Date(d.getTime() + (480 + d.getTimezoneOffset()) * 60000); };
const tpeStamp = v => (v ? stampOf(toTpe(v)) : '');
const nowTpe = () => toTpe();
const one = x => (Array.isArray(x) ? x[0] : x) || null;

/* 功能開關：資料庫欄位是 club_settings.feat_<名稱>；沒讀到一律當開啟 */
const FEATURE_KEYS = ['hall', 'wallet', 'tips', 'ratings', 'flash', 'relay', 'overdue', 'designate', 'self_cancel', 'duo', 'featured'];
const RULE_DEFAULTS = {
  qty_max_customer: 8, qty_max_staff: 12, unpaid_max: 3, booking_days: 0, min_lead_minutes: 0, order_prefix: 'A',
  notify_new_order: ['cs', 'owner'], notify_payment: ['accountant', 'owner'], issue_hours: 72, issue_max: 3,
  self_cancel_hours: 0, cs_cancel_closed: false, cs_refund: false,
  relay_max: 4, extend_choices: [30, 60, 120], locked_pickable: false, player_can_quit: true, player_sees_contact: true, report_shot_required: true,
  player_min_age: 0, show_player_age: true,
  tip_min: 1, tip_max: 0, tip_choices: [50, 100, 200]
};
const rule = k => Store.settings().rules[k];
/* 權限表：可以勾的頁面，和客服／會計的預設值（要和資料庫 app.perm_pages()／app.page_default() 一樣；資料庫另外再檢查） */
const PERM_PAGES = ['dispatch', 'orders', 'customers', 'hall', 'ledger', 'pending', 'expenses', 'payroll', 'export', 'ratings', 'plans', 'players'];
const PERM_DEFAULTS = {
  cs: ['dispatch', 'orders', 'customers', 'hall', 'ratings'],
  accountant: ['dispatch', 'customers', 'ledger', 'pending', 'expenses', 'payroll', 'export', 'ratings']
};
/* perms 只存和預設不同的格子 */
const permOn = (perms, r, page) => { const v = ((perms || {})[r] || {})[page]; return typeof v === 'boolean' ? v : (PERM_DEFAULTS[r] || []).includes(page); };
const Store = (() => {
  const PREF = `club.${CFG.clubSlug}.`;
  const POLL_MS = 3500;
  const memPref = {};
  const pref = k => { if (k in memPref) return memPref[k]; try { return window.localStorage.getItem(PREF + k); } catch (e) { return null; } };
  const setPref = (k, v) => { memPref[k] = v; try { window.localStorage.setItem(PREF + k, v); } catch (e) { /* 沒有 localStorage 就只記在記憶體 */ } };

  /* 老闆可調的規則（club_settings.rules，只存改過的鍵）；預設值要和資料庫 app.rule_defaults() 一樣 */
  const emptySettings = () => ({ rules: { ...RULE_DEFAULTS }, perms: {}, clubId: '', name: '', tagline: '', lineId: '', lineUrl: '', rate: null, rateNote: '', open: '12:00', close: '04:00', payments: [], look: {}, walletTerms: '', reportOn: true, confirmRequired: true, defaultDuo: false, feeCommissioned: true, tierOn: false, tiers: [], texts: {}, features: {} });
  const empty = () => ({ settings: emptySettings(), plans: [], players: [], reviews: [], orders: [], customers: [], expenses: [], notices: [], accounts: [],
    applications: [], selfLog: [], audit: [], memberPay: [], payEntries: [],
    flashSales: [], myLimits: [], walletPlans: [], wallet: { principal: 0, bonus: 0, expiresAt: null }, walletTxns: [], topups: [], featured: [] });
  let data = empty();
  let me = null;             // { userId, roles, active, customer, playerId, application }
  let notice = '';           // 要顯示給使用者的狀態（例如帳號已停用）
  let club = null, version = null, loadedAt = 0;
  const contacts = new Map();  // 打手看顧客聯絡資料：orderId|status -> row
  const memo = new Map();      // 需要另外查的東西（薪資表、報價、已訂時段……）

  const list = c => data[c];
  const get = (c, id) => data[c].find(x => x.id === id);
  const settings = () => data.settings;
  const isStaffRole = r => ['cs', 'accountant', 'owner'].includes(r);

  /* 回傳快取值；沒有或過期就在背景查，查到後重畫 */
  function query(key, fn) {
    let m = memo.get(key);
    if (!m) memo.set(key, m = { value: undefined, stale: true, pending: false, error: '' });
    m.fn = fn;
    if (m.stale && !m.pending) {
      m.pending = true; m.stale = false;
      fn().then(v => {
        const changed = JSON.stringify(v) !== JSON.stringify(m.value) || m.error;
        m.value = v; m.error = ''; m.pending = false;
        if (changed) UI.softRender();
      }).catch(e => { m.pending = false; m.error = errText(e); if (m.value === undefined) { m.value = null; UI.softRender(); } });
    }
    return m.value;
  }
  const staleAll = () => memo.forEach(m => { m.stale = true; });
  /* 逾時是時間到了就成立，不會改版本號，要自己定期再問 */
  let dueAt = 0;
  function refreshDue() {
    if (APP !== 'admin' || Date.now() - dueAt < 10000) return;
    dueAt = Date.now();
    memo.forEach((m, key) => { if (key.startsWith('due:')) { m.stale = true; query(key, m.fn); } });
  }

  const mapPlan = p => ({ id: p.id, name: p.name, icon: p.icon, intro: p.intro, tags: p.tags, billing: p.billing, on: p.active, sort: p.sort,
    imagePath: p.image_path, image: Files.publicUrl(p.image_path),
    subs: [...p.sub_plans].sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name)).map(s => ({ id: s.id, name: s.name, price: s.price, priceDuo: s.price_duo, allowDuo: s.allow_duo, allowSolo: !!s.allow_solo, soloOnly: !!s.solo_only, priceSolo: s.price_solo,
      desc: s.description, unit: s.unit, hours: Number(s.hours), hoursMin: s.hours_is_minimum, limitCount: s.limit_count, limitPeriod: s.limit_period || 'forever', limitGroup: s.limit_group, newOnly: !!s.new_only, freeDesignate: s.free_designate, tierCount: !!s.tier_count, rules: s.rules })),
    addons: [...p.addons].sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name)).map(a => ({ id: a.id, name: a.name, price: a.price })) });
  const mapPlayer = p => ({ id: p.id, name: p.name, cat: p.category, cls: p.class, rating: null, score: null, age: p.age, tags: p.tags, bio: p.bio, roles: p.roles,
    hourlyRate: p.hourly_rate, designateFee: p.designate_fee, shifts: p.shifts || {}, look: p.look || {}, photoPath: p.photo_path, photo: Files.publicUrl(p.photo_path), on: p.active, rate: null, userId: null });

  function mapOrder(o) {
    const bill = one(o.order_bills), fin = one(o.order_finance), bounty = one(o.bounties);
    const slots = [...(o.order_slots || [])].sort((a, b) => a.idx - b.idx).map(s => {
      const f = one(s.slot_finance);
      /* 接力過的位置才有 relay；第 0 位是原打手，最後一位是目前拿著位置的人 */
      const relay = [...(s.slot_members || [])].sort((a, b) => a.seq - b.seq).map(m => {
        const c = one(m.slot_member_contribs), mf = one(m.slot_member_finance);
        return { seq: m.seq, playerId: m.player_id, contribution: c && c.contribution != null ? Number(c.contribution) : null, note: c ? c.note : '',
          commissionPct: mf ? Number(mf.commission_pct) : null, got: mf ? mf.got : 0, clubCut: mf ? mf.club_cut : 0, playerShare: mf ? mf.player_share : 0,
          bonus: mf ? mf.bonus : 0, extra: mf ? mf.extra : 0, tipShare: mf ? mf.tip_share : 0, feeExempt: mf ? mf.fee_exempt : 0, feeCommissioned: mf ? mf.fee_commissioned : true };
      });
      return { relay, playerId: s.player_id || '', source: s.source, amount: s.amount, designateFee: s.designate_fee, bonus: s.bonus,
        invite: s.invite_player_id ? { playerId: s.invite_player_id, from: s.invite_from_player_id } : null,
        commissionPct: f ? Number(f.commission_pct) : null, got: f ? f.got : 0, clubCut: f ? f.club_cut : 0, playerShare: f ? f.player_share : 0, extra: f ? f.extra : 0, tipShare: f ? f.tip_share : 0, feeExempt: f ? f.fee_exempt : 0, feeCommissioned: f ? f.fee_commissioned : true };
    });
    return {
      id: o.id, no: o.order_no, createdAt: tpeStamp(o.created_at), createdIso: o.created_at, updatedAt: o.updated_at, customerId: o.customer_id, planId: o.plan_id, planName: o.plan_name, subName: o.sub_name,
      unit: o.unit, billing: o.billing, qty: o.qty, hours: o.hours, reservedHours: o.reserved_hours, isLong: o.is_long, hoursMin: o.hours_min, teamSize: o.team_size, date: o.play_date, start: hourLabel(o.start_hour), startHour: o.start_hour,
      status: o.status, closedAt: tpeStamp(o.closed_at), closedIso: o.closed_at || '', rules: o.rules,
      report: o.report_at ? { by: o.report_by, at: tpeStamp(o.report_at), actual: o.report_actual, note: o.report_note, images: o.report_images || [], result: o.report_result || {} } : null,
      dispute: o.dispute_at ? { at: tpeStamp(o.dispute_at), reason: o.dispute_reason, images: o.dispute_images || [], result: o.dispute_result || '', note: o.dispute_note || '', by: o.dispute_by || '' } : null,
      addons: bill ? bill.addons : [], addonTotal: bill ? bill.addon_total : 0, due: bill ? bill.due : null, payMethod: bill ? bill.pay_method_id || '' : '',
      flash: bill && bill.flash_price != null ? { label: bill.flash_label, price: bill.flash_price, list: bill.flash_list_price } : null,
      payStatus: bill ? bill.pay_status : '', wallet: !!(bill && bill.wallet), walletPrincipal: bill ? bill.wallet_principal : 0, walletBonus: bill ? bill.wallet_bonus : 0,
      walletRefunded: !!(bill && bill.wallet_refunded_at), moneyReceived: !!(bill && bill.money_received), payReport: bill ? bill.pay_report : '', payImages: bill ? bill.pay_images : [], note: bill ? bill.note : '',
      baseRate: fin ? Number(fin.base_rate) : null, received: fin ? fin.received : 0, cut: fin ? fin.cut : 0, share: fin ? fin.share : 0, bonus: fin ? fin.bonus : slots.reduce((n, s) => n + (s.playerId ? s.bonus : 0), 0),
      custTip: fin ? fin.cust_tip : 0, tip: fin ? fin.tip : 0,
      slots, bounty: bounty ? { amount: bounty.amount, note: bounty.note, solo: bounty.solo } : null,
      tips: [...(o.tips || [])].sort((a, b) => a.created_at.localeCompare(b.created_at)).map(t => ({ id: t.id, at: tpeStamp(t.created_at), amount: t.amount, parts: t.parts, playerIds: t.player_ids, method: t.method_id, report: t.report, status: t.status })),
      contribLog: [...(o.contribution_log || [])].sort((a, b) => a.id - b.id).map(x => ({ idx: x.idx, playerId: x.player_id, from: x.old_value == null ? null : Number(x.old_value), to: x.new_value == null ? null : Number(x.new_value), by: x.actor, at: tpeStamp(x.at) })),
      timeline: [...(o.order_events || [])].sort((a, b) => a.id - b.id).map(e => ({ at: tpeStamp(e.at), by: e.actor, text: e.text }))
    };
  }

  async function loadOnce() {
    if (!club) {
      club = await q(sb.from('clubs').select('id,slug,name').eq('slug', CFG.clubSlug).maybeSingle());
      if (!club) throw new Error('找不到這個俱樂部，請檢查 config.js 的 clubSlug');
    }
    const cid = club.id;
    const uid = await Auth.userId();
    const next = empty();
    let nextMe = null, ver = null;

    if (uid) {
      ver = await rpc('club_version', { p_club: cid });
      let mem = await q(sb.from('memberships').select('roles,active').eq('club_id', cid).eq('user_id', uid).maybeSingle());
      if (!mem) {
        try { await rpc('join_club', { p_slug: CFG.clubSlug }); }
        catch (e) { notice = errText(e); await Auth.signOut(); return loadOnce(); }
        mem = await q(sb.from('memberships').select('roles,active').eq('club_id', cid).eq('user_id', uid).maybeSingle());
        ver = await rpc('club_version', { p_club: cid });
      }
      nextMe = { userId: uid, roles: mem.roles, customer: null, playerId: '', application: null };
      notice = '';
    }
    const roles = nextMe ? nextMe.roles : [];
    const staff = APP === 'admin' && roles.some(isStaffRole);
    const owner = APP === 'admin' && roles.includes('owner');
    const money = APP === 'admin' && (roles.includes('owner') || roles.includes('accountant'));
    const playerView = APP === 'admin' && roles.includes('player');
    const backoffice = APP === 'admin' && (staff || playerView);
    const mine = t => sb.from(t).select('*').eq('club_id', cid);

    const [cs, clubRow, plans, players, pays, summary, walletPlans, flashSales, featured] = await Promise.all([
      q(sb.from('club_settings').select('*').eq('club_id', cid).single()),
      q(sb.from('clubs').select('name').eq('id', cid).single()),
      q(sb.from('plans').select('*,sub_plans(*),addons(*)').eq('club_id', cid).order('sort').order('id')),
      q(sb.from('players').select('*').eq('club_id', cid).order('name').order('id')),
      q(sb.from('payment_methods').select('*').eq('club_id', cid).order('sort').order('id')),
      rpc('rating_summary', { p_club: cid }),
      q(mine('wallet_plans').order('sort').order('pay_amount').order('id')),
      rpc('flash_sale_list', { p_club: cid }),
      q(mine('featured_items').order('sort').order('created_at').order('id'))
    ]);
    const look = cs.look || {};
    Object.assign(next.settings, { clubId: cid, name: clubRow.name, tagline: cs.tagline, lineId: cs.line_id, lineUrl: cs.line_url || '', features: Object.fromEntries(FEATURE_KEYS.map(k => [k, cs['feat_' + k] !== false])), open: cs.open_time, close: cs.close_time, walletTerms: cs.wallet_terms, texts: cs.texts || {}, rules: { ...RULE_DEFAULTS, ...(cs.rules || {}) }, perms: cs.perms || {}, reportOn: cs.payment_report_enabled !== false, defaultDuo: cs.default_duo === true, confirmRequired: cs.customer_confirm_required !== false, longHours: Number(cs.long_order_hours), autoHours: cs.auto_complete_hours || 24, graceMin: cs.overdue_grace_minutes, playerCats: (cs.player_categories && cs.player_categories.length ? cs.player_categories : ['男打手', '女打手', '女陪']),
      payments: pays.map(m => ({ id: m.id, name: m.name, desc: m.description, account: m.account, on: m.active, sort: m.sort })),
      look: { logoPath: look.logo_path || '', coverPath: look.cover_path || '', logo: Files.publicUrl(look.logo_path), cover: Files.publicUrl(look.cover_path), primary: look.primary || '', accent: look.accent || '', bg: look.bg || '', pattern: look.pattern || '',
        bgImagePath: look.bg_image_path || '', bgImage: Files.publicUrl(look.bg_image_path), bgImageMode: look.bg_image_mode === 'tile' ? 'tile' : 'cover', bgImageTone: look.bg_image_tone || '',
        musicMode: ['upload', 'off'].includes(look.music_mode) ? look.music_mode : 'builtin', musicPath: look.music_path || '', musicUrl: Files.mediaUrl(look.music_path),
        musicVolume: Number.isFinite(look.music_volume) ? Math.min(100, Math.max(0, look.music_volume)) : 50,
        headSize: Look.sizeKey(look.head_size), bodySize: Look.sizeKey(look.body_size), heroSize: Look.heroKey(look.hero_size) } });
    next.walletPlans = walletPlans.map(w => ({ id: w.id, name: w.name, pay: w.pay_amount, bonus: w.bonus_amount, on: w.active, note: w.note, sort: w.sort, days: w.valid_days }));
    next.plans = plans.map(mapPlan);
    next.flashSales = flashSales.map(f => ({ id: f.id, subId: f.sub_plan_id, name: f.item_name, label: f.label, price: f.price, listPrice: f.list_price, startsAt: f.starts_at, endsAt: f.ends_at, quota: f.quota, used: f.used, remaining: f.remaining, active: f.active, perCount: f.per_account_count, perPeriod: f.per_account_period }));
    next.players = players.map(mapPlayer);
    next.featured = featured.map(x => ({ id: x.id, planId: x.plan_id, subId: x.sub_plan_id || '', note: x.note, endsAt: x.ends_at || '', sort: x.sort }));
    /* 公開的只有每位打手的平均；逐筆評分另外依身分讀 */
    summary.forEach(x => {
      const p = next.players.find(y => y.id === x.player_id);
      if (!p) return;
      p.score = { count: x.rating_count, skill: Number(x.skill), voice: Number(x.voice), emotion: Number(x.emotion), overall: Number(x.overall), average: Number(x.average) };
      p.rating = p.score.overall;
    });

    if (nextMe) {
      const [cust, apps, notes] = await Promise.all([
        q(mine('customers').eq('user_id', uid).maybeSingle()),
        q(mine('staff_applications').eq('user_id', uid).order('created_at', { ascending: false }).limit(1)),
        q(mine('notifications').eq('user_id', uid).order('id', { ascending: false }).limit(100))
      ]);
      const cmap = c => ({ id: c.id, userId: c.user_id, nick: c.nick, phone: c.phone, gameId: c.game_id, line: c.line_id, note: c.note });
      nextMe.customer = cust ? cmap(cust) : { id: '', userId: uid, nick: '', phone: '', gameId: '', line: '' };
      nextMe.application = apps[0] || null;
      next.notices = notes.map(n => ({ id: n.id, audience: n.audience, text: n.text, orderId: n.order_id || '', at: tpeStamp(n.created_at), read: !!n.read_at }));
      next.customers = [nextMe.customer];
      /* 限購：自己哪些子方案現在不能買、還能買幾次（下單時資料庫會再檢查一次） */
      if (APP === 'site' && nextMe.customer.id) next.myLimits = await rpc('my_purchase_limits', { p_club: cid });
      if (APP === 'site' && nextMe.customer.id) {
        const own = t => mine(t).eq('customer_id', nextMe.customer.id);
        const [w, txns, ups] = await Promise.all([q(own('wallets').maybeSingle()), fetchAll(() => own('wallet_txns').order('id', { ascending: false })), q(own('wallet_topups').order('created_at', { ascending: false }).limit(20))]);
        if (w) next.wallet = { principal: w.principal, bonus: w.bonus, expiresAt: w.expires_at };
        next.walletTxns = txns; next.topups = ups;
      }
      const readsRatings = APP === 'admin' && (roles.includes('owner') || roles.includes('cs'));
      if (readsRatings || (APP === 'site' && nextMe.customer.id)) {
        const rows = await fetchAll(() => {
          let x = mine('reviews');
          if (APP === 'site') x = x.eq('customer_id', nextMe.customer.id);
          return x.order('created_at', { ascending: false }).order('id');
        });
        next.reviews = rows.map(r => ({ id: r.id, orderId: r.order_id || '', nickname: r.nickname, playerId: r.player_id || '', skill: r.skill, voice: r.voice, emotion: r.emotion, overall: r.overall, comment: r.comment, at: tpeStamp(r.created_at) }));
      }

      if (APP === 'site' || backoffice) {
        const relayEmbed = 'slot_members(*,slot_member_contribs(*),slot_member_finance(*))';
        const embed = APP === 'site' ? '*,order_bills(*),order_slots(*,slot_members(*)),order_events(*),tips(*),bounties(*)'
          : staff ? `*,order_bills(*),order_finance(*),order_slots(*,slot_finance(*),${relayEmbed}),order_events(*),tips(*),bounties(*),contribution_log(*)`
            : `*,order_slots(*,slot_finance(*),${relayEmbed}),order_events(*),bounties(*)`;
        const rows = APP === 'site' && !nextMe.customer.id ? [] : await fetchAll(() => {
          let x = sb.from('orders').select(embed).eq('club_id', cid);
          if (APP === 'site') x = x.eq('customer_id', nextMe.customer.id);
          return x.order('created_at', { ascending: false }).order('id');
        });
        next.orders = rows.map(mapOrder);
      }
      if (backoffice) {
        if (playerView) {
          const pp = await q(mine('player_private').eq('user_id', uid).maybeSingle());
          if (pp) { nextMe.playerId = pp.player_id; const p = next.players.find(x => x.id === pp.player_id); if (p) { p.userId = uid; p.rate = pp.commission_pct == null ? null : Number(pp.commission_pct); } }
        }
        const [pay, units] = await Promise.all([fetchAll(() => mine('member_pay').order('user_id')), fetchAll(() => mine('pay_entries').order('user_id').order('month'))]);
        next.memberPay = pay; next.payEntries = units;
        /* 不公開年齡時 players.age 是空的；員工和打手本人另外讀得到實際年齡（打手只讀得到自己的） */
        (await fetchAll(() => mine('player_ages').order('player_id'))).forEach(a => { const p = next.players.find(x => x.id === a.player_id); if (p) p.age = a.age; });
        if (staff) {
          next.customers = (await fetchAll(() => mine('customers').order('created_at').order('id'))).map(cmap);
          next.accounts = await rpc('account_list', { p_club: cid });
        }
        /* 這個帳號（任一身分）在權限表上有沒有其中一頁：有才去讀那一頁要的資料 */
        const may = (...pages) => owner || (APP === 'admin' && ['cs', 'accountant'].some(r => roles.includes(r) && pages.some(p => permOn(cs.perms, r, p))));
        if (may('pending')) next.topups = await fetchAll(() => mine('wallet_topups').eq('status', '已回報').order('created_at').order('id'));
        if (may('expenses', 'export')) {
          const exp = await fetchAll(() => mine('expenses').order('spent_on', { ascending: false }).order('id'));
          next.expenses = exp.map(e => ({ id: e.id, date: e.spent_on, item: e.item, amount: e.amount, cat: e.category, note: e.note }));
        }
        /* 抽成設定不在權限表裡：照舊只有老闆和會計讀得到 */
        if (money) {
          const [pps, cp] = await Promise.all([fetchAll(() => mine('player_private').order('player_id')), q(mine('club_private').single())]);
          pps.forEach(pp => { const p = next.players.find(x => x.id === pp.player_id); if (p) { p.userId = pp.user_id; p.rate = pp.commission_pct == null ? null : Number(pp.commission_pct); } });
          next.settings.rate = Number(cp.commission_pct); next.settings.rateNote = cp.rate_note; next.settings.feeCommissioned = cp.fee_commissioned; next.settings.tierOn = !!cp.tier_on; next.settings.tiers = cp.tiers || [];
        }
        if (owner) {
          const [apps2, self, audit] = await Promise.all([q(mine('staff_applications').order('created_at', { ascending: false }).limit(200)), q(mine('self_assign_log').order('id', { ascending: false }).limit(100)), q(mine('account_audit').order('id', { ascending: false }).limit(100))]);
          next.applications = apps2; next.selfLog = self; next.audit = audit;
        }
        /* 打手看顧客資料只能走 order_contact（電話永遠拿不到） */
        if (!staff && nextMe.playerId) {
          await Promise.all(next.orders.filter(o => o.slots.some(s => s.playerId === nextMe.playerId || (s.invite && s.invite.playerId === nextMe.playerId) || s.relay.some(m => m.playerId === nextMe.playerId))).map(async o => {
            const key = `${o.id}|${o.status}|${o.updatedAt}`;
            if (!contacts.has(key)) { try { contacts.set(key, (await rpc('order_contact', { p_order: o.id }))[0] || {}); } catch (e) { return; } }
            const c = contacts.get(key);
            if (!next.customers.some(x => x.id === o.customerId && x.full)) next.customers = next.customers.filter(x => x.id !== o.customerId).concat({ id: o.customerId, nick: c.nick || '', gameId: c.game_id || '', line: c.line_id || '', phone: '', full: !!c.game_id });
          }));
        }
      }
    }
    data = next; me = nextMe; version = ver; loadedAt = Date.now();
    flashSeen = flashKey();
    staleAll();
  }

  /* 同時只跑一個載入；載入中又有人要求，就在結束後再跑一次（確保看得到剛寫入的資料） */
  let current = null, queued = null;
  function reload() {
    if (!current) { current = loadOnce().finally(() => { current = null; }); return current; }
    if (!queued) queued = current.catch(() => {}).then(() => { queued = null; return reload(); });
    return queued;
  }

  /* 特價開始或結束、推薦到期不會改版本號，要自己看時間 */
  const flashKey = () => data.flashSales.map(f => flashState(f)).join() + data.featured.map(x => (featuredExpired(x) ? 0 : 1)).join('');
  let flashSeen = '';
  let polling = false;
  async function poll() {
    if (polling || acting || document.hidden) return;
    polling = true;
    try {
      if (me) refreshDue();
      if (flashKey() !== flashSeen) { flashSeen = flashKey(); staleAll(); UI.softRender(); }
      if (me) {
        const v = await rpc('club_version', { p_club: data.settings.clubId });
        if (v !== version) { await reload(); UI.softRender(); }
      } else if (Date.now() - loadedAt > 60000) { await reload(); UI.softRender(); }
    } catch (e) { /* 網路暫時不通，下一輪再試 */ }
    polling = false;
  }
  function live() {
    setInterval(poll, POLL_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
    if (CFG.realtime === false) return;
    /* 有 Realtime 就即時，沒有或斷線也有上面的輪詢 */
    let t = null;
    const ping = () => { clearTimeout(t); t = setTimeout(poll, 250); };
    try {
      const ch = sb.channel('club');
      ['orders', 'order_slots', 'notifications', 'bounties'].forEach(table => ch.on('postgres_changes', { event: '*', schema: 'public', table }, ping));
      ch.subscribe();
    } catch (e) { /* 沒有 Realtime 也能用 */ }
  }

  return { list, get, settings, pref, setPref, query, reload, live, poll, get me() { return me; }, get notice() { return notice; }, clearNotice() { notice = ''; },
    reset() { memo.clear(); contacts.clear(); Files.clear(); } };
})();
