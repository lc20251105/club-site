/* 連線、錯誤訊息、登入、圖片儲存。全部寫入都經由資料庫函式，前端不算錢。 */
const APP = document.documentElement.dataset.app;          // 'site' | 'admin'
const BASE = document.documentElement.dataset.base || '';  // 後台頁面要往上一層
const CFG = window.CLUB_CONFIG || {};

const sb = window.supabase && CFG.supabaseUrl ? window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, {
  auth: { storageKey: `club-${CFG.clubSlug}-auth`, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
}) : null;

const q = async p => { const { data, error } = await p; if (error) throw error; return data; };
const rpc = (fn, args) => q(sb.rpc(fn, args));
/* Supabase 一次最多回 1000 列，超過要分頁拿 */
async function fetchAll(make) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const rows = await q(make().range(from, from + 999));
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

function errText(e) {
  const code = (e && (e.code || e.error_code)) || '', msg = String((e && e.message) || e || '');
  const AUTH = { invalid_credentials: '手機號碼或密碼不對', user_already_exists: '這個手機號碼已經註冊過了，請直接登入', weak_password: '密碼至少 8 個字', same_password: '新密碼不能和舊密碼一樣', reauthentication_needed: '請先登出再重新登入，然後修改密碼',
    over_request_rate_limit: '嘗試太多次，請稍後再試', over_email_send_rate_limit: '嘗試太多次，請稍後再試', signup_disabled: '目前沒有開放註冊', email_address_invalid: '系統無法接受這個帳號，請聯絡客服' };
  if (AUTH[code]) return AUTH[code];
  if (/[\u4e00-\u9fff]/.test(msg)) return msg;
  if (/already registered/i.test(msg)) return AUTH.user_already_exists;
  if (/Failed to fetch|NetworkError|Load failed|fetch failed/i.test(msg)) return '連線失敗，請檢查網路後再試';
  if (code === '42501' || /row-level security|permission denied|Unauthorized/i.test(msg)) return '沒有權限';
  if (code === '23505') return '資料重複了，請重新整理後再試';
  if (['23514', '22P02', '23502', '22003', '22007', '22008'].includes(code)) return '輸入的內容不符合規定';
  if (code === '23503') return '這筆資料還有其他紀錄在使用，不能這樣改';
  if (/PGRST30[13]/.test(code) || /JWT expired/i.test(msg)) return '登入已過期，請重新登入';
  if (/maximum allowed size/i.test(msg)) return '圖片太大了';
  return '操作失敗，請稍後再試';
}

/* 所有按鈕的寫入都走這裡：鎖住畫面 → 呼叫 → 重新載入 → 提示。成功回傳 true */
let acting = false;
async function act(fn, okMsg, errEl) {
  if (acting) return false;
  acting = true;
  document.body.classList.add('busy');
  try {
    await fn();
    await Store.reload();
    if (okMsg) UI.toast(okMsg);
    return true;
  } catch (e) {
    const text = errText(e);
    if (errEl && errEl.isConnected) errEl.textContent = text;
    UI.toast(text, 'bad');
    await Store.reload().catch(() => {});
    return false;
  } finally {
    acting = false;
    document.body.classList.remove('busy');
    UI.refresh();
  }
}

/* ---------- 電話＋密碼 ---------- */
const normPhone = v => { const d = String(v || '').normalize('NFKC').replace(/\D/g, ''); return /^8869\d{8}$/.test(d) ? '0' + d.slice(3) : d; };
const validPhone = v => /^09\d{8}$/.test(normPhone(v));
const phoneEmail = v => `${normPhone(v)}@${(window.CLUB_CONFIG && window.CLUB_CONFIG.authEmailDomain) || 'phone.invalid'}`;

const Auth = {
  async signUp(phone, password, profile) {
    const data = await q(sb.auth.signUp({ email: phoneEmail(phone), password }));
    if (!data.session) throw new Error('註冊成功但沒有登入，請聯絡客服（系統需關閉 Email 確認）');
    await rpc('join_club', { p_slug: CFG.clubSlug, p_nick: profile.nick, p_game_id: profile.gameId, p_line_id: profile.line || null });
  },
  async signIn(phone, password) {
    await q(sb.auth.signInWithPassword({ email: phoneEmail(phone), password }));
    try { await rpc('join_club', { p_slug: CFG.clubSlug }); }
    catch (e) { await sb.auth.signOut({ scope: 'local' }); throw e; }
  },
  signOut: () => sb.auth.signOut({ scope: 'local' }),
  async userId() { const { data } = await sb.auth.getSession(); return data.session ? data.session.user.id : ''; }
};

/* ---------- 圖片 ---------- */
const Files = (() => {
  const signed = new Map();   // path -> { url, until }
  const toBlob = async dataUrl => (await fetch(dataUrl)).blob();
  const fileName = blob => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.${blob.type === 'image/png' ? 'png' : 'jpg'}`;
  async function upload(bucket, dir, dataUrl) {
    const blob = await toBlob(dataUrl), path = `${dir}/${fileName(blob)}`;
    const { error } = await sb.storage.from(bucket).upload(path, blob, { contentType: blob.type, upsert: false });
    if (error) throw error;
    return path;
  }
  const publicUrl = path => (path ? sb.storage.from('public-images').getPublicUrl(path).data.publicUrl : '');
  const mediaUrl = path => (path ? sb.storage.from('public-media').getPublicUrl(path).data.publicUrl : '');
  /* 背景音樂：照副檔名給固定的類型（手機回報的類型很雜），放在 public-media */
  async function uploadAudio(dir, file, ext, type) {
    const path = `${dir}/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    const { error } = await sb.storage.from('public-media').upload(path, new Blob([file], { type }), { contentType: type, upsert: false });
    if (error) throw error;
    return path;
  }
  /* 私有截圖：<img data-shot="路徑">，畫完後換成有時效的網址 */
  async function hydrate(root) {
    const imgs = [...root.querySelectorAll('img[data-shot]')].filter(i => !i.getAttribute('src'));
    if (!imgs.length) return;
    const now = Date.now(), need = [...new Set(imgs.map(i => i.dataset.shot).filter(p => !(signed.get(p) || {}).until || signed.get(p).until < now))];
    if (need.length) {
      const { data } = await sb.storage.from('order-shots').createSignedUrls(need, 3600);
      (data || []).forEach(x => { if (x.signedUrl) signed.set(x.path, { url: x.signedUrl, until: now + 50 * 60000 }); });
    }
    imgs.forEach(i => { const s = signed.get(i.dataset.shot); if (s) i.src = s.url; });
  }
  return { upload, uploadAudio, publicUrl, mediaUrl, hydrate, clear: () => signed.clear() };
})();
