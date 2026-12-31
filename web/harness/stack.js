/* 本機模擬 Supabase：Postgres 16 ＋ PostgREST ＋ 假的 Auth／Storage ＋ dist/ 靜態檔，全部掛在同一個網址。只供開發與測試。 */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');

const WEB = path.resolve(__dirname, '..');
const DB = path.resolve(WEB, '../supabase');
const PGBIN = process.env.PGBIN || '/usr/lib/postgresql/16/bin';
const PORT = +(process.env.APP_PORT || 54321);
const REST_PORT = +(process.env.REST_PORT || 54322);
const PG_PORT = +(process.env.PGPORT_LOCAL || 55440);
const PGRST_VERSION = 'v13.0.4';
/* 本機專用的測試密鑰：每次啟動重新產生，不會寫進任何前端檔案 */
const SECRET = crypto.randomBytes(32).toString('hex');

const b64 = o => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
const hmac = s => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
const sign = payload => { const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}`; return `${body}.${hmac(body)}`; };
const verify = token => {
  const [h, p, s] = String(token || '').split('.');
  if (!s || s !== hmac(`${h}.${p}`)) return null;
  const c = JSON.parse(Buffer.from(p, 'base64url'));
  return c.exp && c.exp < Date.now() / 1000 ? null : c;
};
const ANON_KEY = sign({ role: 'anon', iss: 'local', exp: Math.floor(Date.now() / 1000) + 86400 * 30 });

function postgrestBinary() {
  const dir = path.join(__dirname, '.bin');
  const bin = process.env.POSTGREST || path.join(dir, 'postgrest');
  if (fs.existsSync(bin)) return bin;
  fs.mkdirSync(dir, { recursive: true });
  const url = `https://github.com/PostgREST/postgrest/releases/download/${PGRST_VERSION}/postgrest-${PGRST_VERSION}-linux-static-x86-64.tar.xz`;
  console.log('下載 PostgREST', PGRST_VERSION);
  execFileSync('curl', ['-fsSL', '-o', path.join(dir, 'pgrst.tar.xz'), url]);
  execFileSync('tar', ['-xJf', path.join(dir, 'pgrst.tar.xz'), '-C', dir]);
  fs.unlinkSync(path.join(dir, 'pgrst.tar.xz'));
  return bin;
}

async function start({ quiet = true } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clubweb.'));
  const root = process.getuid && process.getuid() === 0;
  if (root) execFileSync('chown', ['postgres', tmp]);
  const pgrun = (cmd, args) => execFileSync(root ? 'runuser' : cmd, root ? ['-u', 'postgres', '--', cmd, ...args] : args, { cwd: tmp, stdio: 'ignore' });
  const stops = [];
  const stop = async () => { for (const f of stops.reverse()) { try { await f(); } catch (e) { /* 盡量關乾淨 */ } } stops.length = 0; };
  try {
    pgrun(`${PGBIN}/initdb`, ['-D', `${tmp}/data`, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--locale=C.UTF-8']);
    pgrun(`${PGBIN}/pg_ctl`, ['-D', `${tmp}/data`, '-l', `${tmp}/log`, '-w', '-o', `-p ${PG_PORT} -k ${tmp} -c listen_addresses=127.0.0.1 -c wal_level=logical -c timezone=UTC`, 'start']);
    stops.push(() => { pgrun(`${PGBIN}/pg_ctl`, ['-D', `${tmp}/data`, '-m', 'immediate', 'stop']); fs.rmSync(tmp, { recursive: true, force: true }); });
    const psql = args => execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', String(PG_PORT), '-U', 'postgres', '-d', 'postgres', ...args], { stdio: ['pipe', 'ignore', 'inherit'] });
    psql(['-f', `${DB}/local/00_local_shim.sql`]);
    for (const f of fs.readdirSync(`${DB}/migrations`).sort()) psql(['-f', `${DB}/migrations/${f}`]);
    psql(['-f', `${DB}/seeds/clubs.sql`]);
    /* Storage 的權限函式直接用 80_storage.sql 裡的同一份（storage.* 那些陳述式本機沒有，跳過） */
    const st = fs.readFileSync(`${DB}/80_storage.sql`, 'utf8');
    const fns = st.slice(st.indexOf('create function app.try_uuid'), st.indexOf('create policy'));
    fs.writeFileSync(`${tmp}/storage_fns.sql`, fns, { mode: 0o644 });
    psql(['-f', `${tmp}/storage_fns.sql`]);
    psql(['-c', 'create role authenticator login noinherit; grant anon, authenticated, service_role to authenticator']);

    const db = new Pool({ host: '127.0.0.1', port: PG_PORT, user: 'postgres', database: 'postgres', max: 5 });
    db.on('error', () => {});
    stops.push(() => db.end());

    const rest = spawn(postgrestBinary(), [], {
      env: { ...process.env, PGRST_DB_URI: `postgres://authenticator@127.0.0.1:${PG_PORT}/postgres`, PGRST_DB_SCHEMAS: 'public', PGRST_DB_ANON_ROLE: 'anon',
        PGRST_JWT_SECRET: SECRET, PGRST_SERVER_HOST: '127.0.0.1', PGRST_SERVER_PORT: String(REST_PORT), PGRST_DB_MAX_ROWS: '1000', PGRST_LOG_LEVEL: 'error' },
      stdio: ['ignore', quiet ? 'ignore' : 'inherit', quiet ? 'ignore' : 'inherit']
    });
    stops.push(() => new Promise(res => { if (rest.exitCode != null) return res(); rest.once('exit', res); rest.kill(); }));

    const server = serve(db);
    await new Promise((res, rej) => { server.once('error', rej); server.listen(PORT, '127.0.0.1', res); });
    stops.push(() => new Promise(res => { server.closeAllConnections(); server.close(res); }));
    for (let i = 0; ; i++) {
      try { const r = await fetch(`http://127.0.0.1:${PORT}/rest/v1/clubs?select=slug`, { headers: { apikey: ANON_KEY } }); if (r.ok) break; } catch (e) { /* 還沒起來 */ }
      if (i > 100) throw new Error('PostgREST 沒有起來');
      await new Promise(r => setTimeout(r, 100));
    }
    return { url: `http://127.0.0.1:${PORT}`, anonKey: ANON_KEY, db, stop };
  } catch (e) { await stop(); throw e; }
}

/* ---------- 單一網址的伺服器 ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.css': 'text/css' };
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PATCH,PUT,DELETE,HEAD,OPTIONS', 'access-control-expose-headers': 'content-range' };
const send = (res, code, body, headers = {}) => {
  const data = Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, { 'content-type': 'application/json', ...CORS, ...headers });
  res.end(data);
};
const readBody = req => new Promise((res, rej) => { const a = []; req.on('data', c => a.push(c)); req.on('end', () => res(Buffer.concat(a))); req.on('error', rej); });
const bearer = req => (req.headers.authorization || '').replace(/^Bearer /i, '');

function serve(db) {
  const refresh = new Map();   // refresh_token -> user id
  const files = new Map();     // bucket/path -> { type, data }
  const LIMIT = 2 * 1024 * 1024, TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  /* 和正式環境的 bucket 設定一致（80_storage.sql、migrations/33） */
  const BUCKETS = {
    'public-images': { public: true, fn: 'can_write_public_image', limit: LIMIT, types: TYPES },
    'public-media': { public: true, fn: 'can_write_public_media', limit: 8 * 1024 * 1024, types: ['audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav'] },
    'order-shots': { public: false, fn: 'can_access_shot', limit: LIMIT, types: TYPES }
  };

  const userOut = u => ({ id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, app_metadata: { provider: 'email' }, user_metadata: {}, created_at: new Date().toISOString() });
  const session = u => {
    const exp = Math.floor(Date.now() / 1000) + 3600, rt = crypto.randomBytes(24).toString('base64url');
    refresh.set(rt, u.id);
    return { access_token: sign({ sub: u.id, role: 'authenticated', aud: 'authenticated', email: u.email, exp }), token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: rt, user: userOut(u) };
  };
  const authErr = (res, code, error_code, msg) => send(res, code, { code, error_code, msg }, { 'x-supabase-api-version': '2024-01-01' });

  async function auth(req, res, url) {
    const p = url.pathname.slice('/auth/v1/'.length);
    const body = req.method === 'POST' || req.method === 'PUT' ? JSON.parse((await readBody(req)).toString() || '{}') : {};
    if (p === 'signup') {
      const email = String(body.email || '').toLowerCase();
      if (!email || String(body.password || '').length < 8) return authErr(res, 422, 'weak_password', 'Password should be at least 8 characters');
      const r = await db.query('insert into auth.users (email, encrypted_password) values ($1, $2) on conflict (email) do nothing returning id, email', [email, bcrypt.hashSync(body.password, 6)]);
      if (!r.rows[0]) return authErr(res, 422, 'user_already_exists', 'User already registered');
      await db.query("insert into auth.identities (user_id, provider, provider_id, identity_data) values ($1::uuid, 'email', $1::text, jsonb_build_object('sub', $1::text, 'email', $2::text))", [r.rows[0].id, email]);
      return send(res, 200, session(r.rows[0]));
    }
    if (p === 'token') {
      const grant = url.searchParams.get('grant_type');
      let u = null;
      if (grant === 'password') {
        u = (await db.query('select id, email, encrypted_password from auth.users where email = $1', [String(body.email || '').toLowerCase()])).rows[0];
        if (!u || !bcrypt.compareSync(String(body.password || ''), u.encrypted_password)) return authErr(res, 400, 'invalid_credentials', 'Invalid login credentials');
      } else if (grant === 'refresh_token') {
        const id = refresh.get(body.refresh_token);
        refresh.delete(body.refresh_token);
        u = id && (await db.query('select id, email from auth.users where id = $1', [id])).rows[0];
        if (!u) return authErr(res, 400, 'refresh_token_not_found', 'Invalid Refresh Token');
      } else return authErr(res, 400, 'validation_failed', 'unsupported grant');
      return send(res, 200, session(u));
    }
    const c = verify(bearer(req));
    if (p === 'logout') return send(res, 204, '');
    if (p === 'user' && req.method === 'PUT' && c && c.sub) {
      const u = (await db.query('select id, email, encrypted_password from auth.users where id = $1', [c.sub])).rows[0];
      if (u) {
        const pass = String(body.password || '');
        if (pass.length < 8) return authErr(res, 422, 'weak_password', 'Password should be at least 8 characters');
        if (bcrypt.compareSync(pass, u.encrypted_password)) return authErr(res, 422, 'same_password', 'New password should be different from the old password.');
        await db.query('update auth.users set encrypted_password = $2 where id = $1', [u.id, bcrypt.hashSync(pass, 6)]);
        return send(res, 200, userOut(u));
      }
    }
    if (p === 'user' && req.method === 'GET' && c && c.sub) {
      const u = (await db.query('select id, email from auth.users where id = $1', [c.sub])).rows[0];
      if (u) return send(res, 200, userOut(u));
    }
    return authErr(res, 401, 'bad_jwt', 'invalid JWT');
  }

  /* 用資料庫裡跟正式環境同一份的函式判斷權限（簡化處：沒有 storage.objects 表，檔案放在記憶體） */
  async function allowed(fn, claims, name) {
    const c = await db.connect();
    try {
      await c.query('begin');
      await c.query('set local role authenticated');
      await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
      const r = await c.query(`select app.${fn}($1) ok`, [name]);
      await c.query('commit');
      return r.rows[0].ok === true;
    } catch (e) { await c.query('rollback'); return false; } finally { c.release(); }
  }
  const stErr = (res, code, message) => send(res, code, { statusCode: String(code), error: message, message });

  async function storage(req, res, url) {
    const parts = url.pathname.slice('/storage/v1/object/'.length).split('/').map(decodeURIComponent);
    const serveFile = key => {
      const f = files.get(key);
      return f ? send(res, 200, f.data, { 'content-type': f.type, 'cache-control': 'max-age=3600' }) : stErr(res, 404, 'Object not found');
    };
    if (req.method === 'GET' && parts[0] === 'public') {
      return BUCKETS[parts[1]] && BUCKETS[parts[1]].public ? serveFile(parts.slice(1).join('/')) : stErr(res, 400, 'Bucket not found');
    }
    const claims = verify(bearer(req));
    if (parts[0] === 'sign') {
      const bucket = parts[1];
      if (req.method === 'GET') {
        const key = parts.slice(1).join('/'), [exp, mac] = String(url.searchParams.get('token') || '').split('.');
        return mac === hmac(`${key}|${exp}`) && +exp > Date.now() / 1000 ? serveFile(key) : stErr(res, 400, 'invalid signature');
      }
      if (!claims || !claims.sub) return stErr(res, 401, 'Unauthorized');
      const body = JSON.parse((await readBody(req)).toString() || '{}');
      const make = async p => {
        const key = `${bucket}/${p}`;
        if (bucket !== 'order-shots' || !files.has(key) || !(await allowed('can_access_shot', claims, p))) return null;
        const exp = Math.floor(Date.now() / 1000) + (body.expiresIn || 60);
        return `/object/sign/${key.split('/').map(encodeURIComponent).join('/')}?token=${exp}.${hmac(`${key}|${exp}`)}`;
      };
      if (parts.length === 2) return send(res, 200, await Promise.all((body.paths || []).map(async p => { const u = await make(p); return { path: p, signedURL: u, error: u ? null : 'Object not found' }; })));
      const u = await make(parts.slice(2).join('/'));
      return u ? send(res, 200, { signedURL: u }) : stErr(res, 400, 'Object not found');
    }
    if (req.method === 'POST' || req.method === 'PUT') {
      const [bucket, ...rest] = parts, name = rest.join('/'), key = `${bucket}/${name}`;
      if (!claims || !claims.sub) return stErr(res, 401, 'Unauthorized');
      if (!BUCKETS[bucket] || !name || name.includes('..')) return stErr(res, 400, 'Bucket not found');
      if (!(await allowed(BUCKETS[bucket].fn, claims, name))) return stErr(res, 403, 'new row violates row-level security policy');
      const raw = await readBody(req);
      let data = raw, type = req.headers['content-type'] || '';
      if (type.startsWith('multipart/form-data')) {
        const form = await new Response(raw, { headers: { 'content-type': type } }).formData();
        const file = [...form.values()].find(v => typeof v !== 'string');
        if (!file) return stErr(res, 400, 'no file');
        data = Buffer.from(await file.arrayBuffer()); type = file.type;
      }
      if (data.length > BUCKETS[bucket].limit) return stErr(res, 413, 'The object exceeded the maximum allowed size');
      if (!BUCKETS[bucket].types.includes(type)) return stErr(res, 415, 'mime type not supported');
      if (files.has(key) && (bucket === 'order-shots' || req.headers['x-upsert'] !== 'true')) return stErr(res, 409, 'The resource already exists');
      files.set(key, { type, data });
      return send(res, 200, { Key: key, Id: crypto.randomUUID() });
    }
    if (req.method === 'GET') {
      const [bucket, ...rest] = parts[0] === 'authenticated' ? parts.slice(1) : parts, name = rest.join('/');
      if (bucket === 'order-shots' && claims && claims.sub && (await allowed('can_access_shot', claims, name))) return serveFile(`${bucket}/${name}`);
      return stErr(res, 400, 'Object not found');
    }
    return stErr(res, 405, 'method not allowed');
  }

  function statics(req, res, url) {
    const m = url.pathname.match(/^\/(lc|mami)(\/.*)?$/);
    if (!m) return send(res, 404, 'not found', { 'content-type': 'text/plain' });
    const [, slug, rest] = m;
    if (rest === undefined || rest === '/admin') return send(res, 301, '', { location: `${url.pathname}/` });
    if (rest === '/config.js') {
      return send(res, 200, `window.CLUB_CONFIG = ${JSON.stringify({ clubSlug: slug, supabaseUrl: `http://127.0.0.1:${PORT}`, supabaseAnonKey: ANON_KEY, realtime: false })};\n`, { 'content-type': MIME['.js'] });
    }
    const base = path.join(WEB, 'dist', slug);
    const file = path.join(base, rest.endsWith('/') ? `${rest}index.html` : rest);
    if (!file.startsWith(base + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'not found', { 'content-type': 'text/plain' });
    send(res, 200, fs.readFileSync(file), { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      if (req.method === 'OPTIONS') return send(res, 204, '');
      if (url.pathname.startsWith('/rest/v1/')) {
        const headers = { ...req.headers, host: `127.0.0.1:${REST_PORT}` };
        if (!headers.authorization && headers.apikey) headers.authorization = `Bearer ${headers.apikey}`;
        const up = http.request({ host: '127.0.0.1', port: REST_PORT, method: req.method, path: req.url.slice('/rest/v1'.length), headers }, r => {
          res.writeHead(r.statusCode, { ...r.headers, ...CORS });
          r.pipe(res);
        });
        up.on('error', () => send(res, 502, { message: 'bad gateway' }));
        return req.pipe(up);
      }
      if (url.pathname.startsWith('/auth/v1/')) return await auth(req, res, url);
      if (url.pathname.startsWith('/storage/v1/object/')) return await storage(req, res, url);
      return statics(req, res, url);
    } catch (e) {
      console.error('harness error', req.method, req.url, e.message);
      if (!res.headersSent) send(res, 500, { message: 'harness error' });
    }
  });
}

module.exports = { start };
