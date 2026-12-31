/* 只給本機開發與測試：建立兩家的測試帳號、Logo、付款方式、打手資料。絕對不要對正式環境執行。 */
const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');

const PASSWORD = 'test1234';
const PEOPLE = {
  owner: ['0911000001', '老闆阿哲'], accountant: ['0911000002', '會計小美'], cs: ['0911000003', '客服阿寶'], dual: ['0911000004', '露娜'],
  p1: ['0911000011', '紅狼'], p2: ['0911000012', '威龍'], p3: ['0911000013', '蜂醫'],
  c1: ['0911000021', '釘子戶'], c2: ['0911000022', '阿明']
};
const PROFILE = {
  p1: { name: '紅狼', category: '男打手', class: '突擊', hourly_rate: 450, designate_fee: 150 },
  p2: { name: '威龍', category: '男打手', class: '突擊', hourly_rate: 400, designate_fee: 120 },
  p3: { name: '蜂醫', category: '女陪', class: '支援', hourly_rate: 600, designate_fee: 300 },
  dual: { name: '露娜', category: '女打手', class: '偵察', hourly_rate: 520, designate_fee: 220 }
};
const ALL_WEEK = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(d => [d, { s: '12:00', e: '04:00' }]));

async function seed({ url, anonKey, db }) {
  const must = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
  const client = () => createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const users = {};
  for (const [key, [phone, nick]] of Object.entries(PEOPLE)) {
    const sb = client();
    const { user } = must(await sb.auth.signUp({ email: `${phone}@phone.invalid`, password: PASSWORD }));
    users[key] = { sb, id: user.id, phone, nick, password: PASSWORD };
  }
  const clubs = {};
  for (const slug of ['lc', 'mami']) {
    const owner = users.owner.sb;
    const cid = must(await owner.rpc('join_club', { p_slug: slug, p_nick: PEOPLE.owner[1], p_game_id: 'boss', p_line_id: null }));
    await db.query("update memberships set roles = '{customer,owner}' where club_id = $1 and user_id = $2", [cid, users.owner.id]);
    for (const [key, u] of Object.entries(users)) if (key !== 'owner') must(await u.sb.rpc('join_club', { p_slug: slug, p_nick: u.nick, p_game_id: `${key}-game`, p_line_id: `${key}-line` }));
    const logo = fs.readFileSync(path.resolve(__dirname, `../assets/${slug}_logo.png`));
    const logoPath = `${cid}/logo.png`;
    must(await owner.storage.from('public-images').upload(logoPath, new Blob([logo], { type: 'image/png' }), { contentType: 'image/png' }));
    must(await owner.from('club_settings').update({ line_id: `@${slug}-demo`, tagline: slug === 'lc' ? '跟緊我們，滿載撤離。' : '純女打手，陪你撤離。', look: { logo_path: logoPath, cover_path: '', primary: '', accent: '' } }).eq('club_id', cid));
    must(await owner.from('payment_methods').insert({ club_id: cid, name: '銀行轉帳', description: '轉帳後回報帳號末五碼。', account: `測試銀行 000-${slug}`, sort: 1 }));
    const roles = { accountant: ['accountant'], cs: ['cs'], dual: ['player', 'cs'], p1: ['player'], p2: ['player'], p3: ['player'] };
    const players = {};
    for (const [key, r] of Object.entries(roles)) {
      const pid = must(await owner.rpc('set_member_roles', { p_club: cid, p_user: users[key].id, p_roles: r }));
      if (pid) {
        players[key] = pid;
        must(await owner.from('players').update({ ...PROFILE[key], age: 24, shifts: ALL_WEEK, active: true, bio: `${PROFILE[key].name}：撤離交給我。`, tags: ['測試'] }).eq('id', pid));
      }
    }
    clubs[slug] = { id: cid, players };
  }
  /* 稽核紀錄從乾淨狀態開始 */
  await db.query('delete from account_audit');
  return { users, clubs, PASSWORD };
}
module.exports = { seed, PEOPLE, PASSWORD };
