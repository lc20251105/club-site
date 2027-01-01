/* 外觀設定：Logo、首頁封面、主色／點綴色、方案圖片、背景音樂 */
const Look = (() => {
  const DEFAULT = { logo: '', cover: '', primary: '', accent: '', bg: '', pattern: '', bgImagePath: '', bgImage: '', bgImageMode: 'cover', bgImageTone: '', musicMode: 'builtin', musicPath: '', musicUrl: '', musicVolume: 50, headSize: '', bodySize: '', heroSize: '' };
  /* 字體大小五段：代號 → 名稱、標題倍率、內文倍率。'' ＝標準（不寫任何 CSS，和原本完全一樣） */
  const SIZES = [['xs', '特小', 0.7, 0.85], ['s', '小', 0.85, 0.92], ['', '標準', 1, 1], ['l', '大', 1.15, 1.12], ['xl', '特大', 1.3, 1.25]];
  /* 不認得的值一律當標準 */
  const sizeKey = v => (SIZES.some(x => x[0] === v) ? v : '');
  /* 首頁大標題可以單獨調：'' ＝跟著「標題大小」；其他是自己的倍率 */
  const HERO = [['', '跟著標題', 0], ['xs', '特小', 0.6], ['s', '小', 0.8], ['m', '標準', 1], ['l', '大', 1.15], ['xl', '特大', 1.3]];
  const heroKey = v => (HERO.some(x => x[0] === v) ? v : '');
  const scales = look => ({ head: SIZES.find(x => x[0] === sizeKey(look.headSize))[2], body: SIZES.find(x => x[0] === sizeKey(look.bodySize))[3] });
  /* 背景花樣：圖檔放在 bg/，只有選了才會下載 */
  const PATTERN = [['純色', ''], ['粉紅水彩', 'watercolor-pink'], ['粉紅格子', 'grid-pink']];
  const PATTERN_DEEP = { 'watercolor-pink': '#f9b7c7', 'grid-pink': '#f7c3d2' };
  const PATTERN_BG = { 'watercolor-pink': '#fddbe4', 'grid-pink': '#fdeef3' };
  const PRIMARY = [['深綠', ''], ['海軍藍', '#24456b'], ['莓紅', '#a8325a'], ['紫', '#5b3f8c'], ['焦糖棕', '#8a5424'], ['墨黑', '#26262b']];
  const ACCENT = [['奶黃', ''], ['櫻粉', '#ffd0da'], ['天藍', '#cbe6f7'], ['薄荷', '#cdeed8']];
  const BG = [['米色', ''], ['粉紅', '#fde6ee'], ['淡藍', '#e6f0fa'], ['薄荷', '#e6f4ea'], ['淡紫', '#efe8fa'], ['純白', '#f7f7f7']];
  const BASE = { primary: '#2f4a3a', accent: '#ffe7a3', bg: '#f6efe2' };
  /* 自己上傳的背景圖上面蓋一層淡色的不透明度：就算圖是全黑，頁面上的字仍看得清楚 */
  const VEIL = 0.72;
  const hasImage = look => safeImage(look.bgImage) && hex(look.bgImageTone);

  const hex = v => /^#[0-9a-fA-F]{6}$/.test(v || '');
  const rgb = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
  const mix = (a, b, t) => { const y = rgb(b); return '#' + rgb(a).map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join(''); };
  const lum = c => { const [r, g, b] = rgb(c).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  /* 按鈕文字：米白／白／深色／黑，取第一個對比 ≥ 4.5 的 */
  const onColor = bg => ['#fdf8ea', '#ffffff', '#14231a', '#000000'].find(c => contrast(c, bg) >= 4.5) || '#000000';
  /* 往黑或白調，直到對所有背景的對比都夠 */
  const until = (c, bgs, toward, min = 4.5) => { let x = c; for (let t = 0; t <= 1.001; t += 0.04) { x = mix(c, toward, t); if (bgs.every(b => contrast(x, b) >= min)) break; } return x; };

  function vars(look) {
    const light = {}, dark = {};
    const P = hex(look.primary) ? look.primary : '', A = hex(look.accent) ? look.accent : '';
    /* 自選的背景色太深或太鮮豔時，自動往白色調淡到文字看得清楚為止（色調保留） */
    const own = hasImage(look), pat = !own && PATTERN_DEEP[look.pattern] ? look.pattern : '';
    let B = own ? look.bgImageTone.toLowerCase() : pat ? PATTERN_BG[pat] : hex(look.bg) ? look.bg.toLowerCase() : '';
    if (B) { const raw = B; for (let t = 0; t <= 1.001 && lum(B) < 0.72; t += 0.04) B = mix(raw, '#ffffff', t); }
    /* 主色要在哪些底色上看得清楚 */
    const L = B ? { bg: B, bg2: mix(B, '#000000', 0.06), card: mix(B, '#ffffff', 0.86), line: mix(B, '#000000', 0.13) } : { bg: '#f6efe2', bg2: '#efe5d1', card: '#fffdf7', line: '#e6dcc6' };
    const D = B ? { bg: mix(B, '#000000', 0.9), bg2: mix(B, '#000000', 0.86), card: mix(B, '#000000', 0.82), line: mix(B, '#000000', 0.7) } : { bg: '#171c19', bg2: '#1e2521', card: '#232b26', line: '#38433c' };
    /* 圖案或圖片上最深的地方，字也要看得清楚 */
    const deep = own ? [mix('#000000', L.bg, VEIL)] : pat ? [PATTERN_DEEP[pat]] : [];
    if (B) {
      Object.assign(light, L, { muted: until('#6d6759', [L.bg, L.bg2, L.card, ...deep], '#000000') });
      Object.assign(dark, D, { muted: until('#b0ab99', [D.bg, D.bg2, D.card], '#ffffff') });
      if (!P) { light.green = until(BASE.primary, [L.bg2, L.card, ...deep], '#000000'); dark.green = until('#9fcfb1', [D.card, D.bg2, D.bg], '#ffffff'); dark.fill = dark.green; }
    }
    if (P) {
      const green = until(P, [L.bg2, L.card, ...deep], '#000000');
      const brand = until(P, ['#fdf8ea'], '#000000', 7);
      const night = until(mix(P, '#ffffff', 0.35), [D.card, D.bg2, D.bg], '#ffffff');
      Object.assign(light, { fill: P, green, green2: mix(green, '#ffffff', 0.12), 'on-green': onColor(P), sky: mix(P, L.card, 0.72), brand, brand2: mix(brand, '#ffffff', 0.08), 'bubble-ink': brand });
      Object.assign(dark, { fill: night, green: night, green2: mix(night, '#000000', 0.08), 'on-green': onColor(night), sky: mix(P, D.card, 0.6) });
    }
    if (A) {
      let ink = until(mix(A, '#000000', 0.65), [A], '#000000');
      if (contrast(ink, A) < 4.5) ink = onColor(A);
      const shade = mix(A, '#000000', 0.62);
      Object.assign(light, { cream: A, 'cream-ink': ink, accent: A, 'accent-ink': ink });
      Object.assign(dark, { cream: shade, 'cream-ink': until(mix(A, '#ffffff', 0.5), [shade], '#ffffff') });
    }
    if (P || A) {
      const acc = A || BASE.accent, br = light.brand || BASE.primary;
      light['bubble-ink'] = contrast(br, acc) >= 4.5 ? br : (light['accent-ink'] || '#5a4510');
    }
    return { light, dark };
  }
  function css(look) {
    const v = vars(look), block = (sel, o) => (Object.keys(o).length ? `${sel}{${Object.entries(o).map(([k, x]) => `--${k}:${x}`).join(';')}}` : '');
    const own = hasImage(look), pat = !own && PATTERN_DEEP[look.pattern] ? look.pattern : '';
    /* 花樣鋪在固定的底層（不用 background-attachment:fixed，手機捲動才順）；深色模式不鋪 */
    const L = ':root:not([data-theme="dark"]) body';
    const veil = own ? `rgba(${rgb(v.light.bg).join(',')},${VEIL})` : '';
    const img = own
      ? `${L}{background-image:none}${L}::before{content:"";position:fixed;inset:0;z-index:-1;pointer-events:none;background:linear-gradient(${veil},${veil}),url("${look.bgImage}") ${look.bgImageMode === 'tile' ? 'left top/260px repeat' : 'center/cover no-repeat'}}`
      : pat === 'grid-pink'
      ? `${L}{background-image:linear-gradient(rgba(240,130,165,.30) 1px,transparent 1px),linear-gradient(90deg,rgba(240,130,165,.30) 1px,transparent 1px),linear-gradient(rgba(240,130,165,.16) 1px,transparent 1px),linear-gradient(90deg,rgba(240,130,165,.16) 1px,transparent 1px);background-size:120px 120px,120px 120px,24px 24px,24px 24px;background-position:-1px -1px}`
      : pat ? `${L}{background-image:none}${L}::before{content:"";position:fixed;inset:0;z-index:-1;pointer-events:none;background:url("${baseUrl()}bg/${pat}.webp") center/cover no-repeat}` : '';
    const z = scales(look), fs = {};
    if (z.head !== 1) fs['fs-head-scale'] = z.head;
    if (z.body !== 1) fs['fs-body-scale'] = z.body;
    const hk = heroKey(look.heroSize);
    if (hk) fs['fs-hero-scale'] = HERO.find(x => x[0] === hk)[2];
    return block(':root', v.light) + block(':root[data-theme="dark"]', v.dark) + block(':root', fs) + img;
  }
  const baseUrl = () => { const s = document.querySelector('script[src$="config.js"]'); return s ? s.src.replace(/config\.js.*$/, '') : ''; };
  const get = () => ({ ...DEFAULT, ...Store.settings().look });
  /* 套用到頁面，並另存一份讓下次開啟時第一時間就有顏色 */
  function apply(look = get(), remember = true) {
    let el = document.getElementById('look-css');
    if (!el) { el = document.createElement('style'); el.id = 'look-css'; document.head.appendChild(el); }
    const text = css(look);
    if (el.textContent !== text) el.textContent = text;
    if (remember && (Store.pref('lookcss') || '') !== text) Store.setPref('lookcss', text);
  }
  /* 圖片的平均色（#rrggbb），當作整頁底色的依據 */
  const averageColor = src => new Promise((res, rej) => {
    const img = new Image();
    img.onerror = rej;
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = c.height = 32;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0, 32, 32);
      const d = g.getImageData(0, 0, 32, 32).data;
      res('#' + [0, 1, 2].map(k => Math.round(d.reduce((n, x, i) => (i % 4 === k ? n + x : n), 0) / 1024).toString(16).padStart(2, '0')).join(''));
    };
    img.src = src;
  });
  /* 寫進雲端：look = {logo_path, cover_path, primary, accent, bg, pattern, bg_image_path, bg_image_mode, bg_image_tone} */
  async function save(patch) {
    const l = get();
    const next = { logo_path: l.logoPath || '', cover_path: l.coverPath || '', primary: l.primary || '', accent: l.accent || '', bg: l.bg || '', pattern: l.pattern || '',
      bg_image_path: l.bgImagePath || '', bg_image_mode: l.bgImageMode || 'cover', bg_image_tone: l.bgImageTone || '',
      music_mode: l.musicMode, music_path: l.musicPath || '', music_volume: l.musicVolume,
      head_size: l.headSize || '', body_size: l.bodySize || '', hero_size: l.heroSize || '', ...patch };
    const rows = await q(sb.from('club_settings').update({ look: next }).eq('club_id', Store.settings().clubId).select('club_id'));
    if (!rows.length) throw new Error('沒有權限');
  }
  const setPlanImage = (id, path) => q(sb.from('plans').update({ image_path: path }).eq('id', id));
  /* 選檔 → 縮圖 → 上傳到公開空間，回傳路徑 */
  const uploadPublic = (data, dir = '') => Files.upload('public-images', [Store.settings().clubId, dir].filter(Boolean).join('/'), data);
  return { DEFAULT, SIZES, sizeKey, HERO, heroKey, scales, PRIMARY, ACCENT, BG, PATTERN, BASE, contrast, css, vars, get, apply, save, averageColor, setPlanImage, uploadPublic };
})();

/* 有上傳 Logo 就用圖片，否則用鼠鼠 */
const brandMark = () => { const l = Look.get().logo; return safeImage(l) ? `<img class="brandimg" src="${l}" alt="">` : logoSVG(); };
const readPicture = async (file, kind) => {
  try {
    return await ({ logo: () => resizeImage(file, 256, 0.85, { keepAlpha: true }), cover: () => resizeImage(file, 1200, 0.75, { byWidth: true }), plan: () => resizeImage(file, 640, 0.75), 'bg-cover': () => resizeImage(file, 1600, 0.72), 'bg-tile': () => resizeImage(file, 512, 0.72) })[kind]();
  } catch (e) { UI.toast('這個檔案讀不出圖片', 'bad'); return ''; }
};

/* ---------- 後台：外觀設定（老闆） ---------- */
const lookImage = (k, title, hint, src, fallback) => `<div class="card" data-look="${k}"><h3>${title}</h3><p class="muted small">${hint}</p>
  <div class="lk-thumb">${safeImage(src) ? `<img src="${src}" alt="目前的${title}">` : fallback}</div>
  <label class="f">上傳圖片<input type="file" accept="image/*" id="lk-${k}" data-change="lk-file" data-k="${k}"></label>
  <button class="btn sm soft" data-act="lk-clear" data-k="${k}" style="margin-top:10px">恢復預設</button></div>`;
const swatches = (k, title, list, cur, custom = true) => `<div class="card" data-look="${k}"><h3>${title}</h3><div class="row">${list.map(([n, v]) => `<button class="swatch${cur === v ? ' on' : ''}" data-act="lk-color" data-k="${k}" data-v="${v}" aria-pressed="${cur === v}"><i style="background:${v || Look.BASE[k]}"></i>${n}</button>`).join('')}
  ${custom ? `<label class="check">自訂<input type="color" id="lk-${k}" value="${esc(cur || Look.BASE[k])}" data-change="lk-custom" data-k="${k}"></label>` : ''}</div></div>`;

const ownBackground = look => `<div class="lk-own"><h4>自己的背景圖</h4><p class="muted small">上傳後會取代上面的花樣和背景色，圖上會蓋一層淡色讓文字看得清楚；深色模式不顯示。材質小圖請先選「重複拼貼」再上傳。</p>
  <div class="row" role="group" aria-label="背景圖顯示方式">${[['鋪滿整頁', 'cover'], ['重複拼貼', 'tile']].map(([n, v]) => `<button class="swatch${look.bgImageMode === v ? ' on' : ''}" data-act="lk-mode" data-v="${v}" aria-pressed="${look.bgImageMode === v}">${n}</button>`).join('')}</div>
  ${safeImage(look.bgImage) ? `<div class="lk-thumb"><img src="${look.bgImage}" alt="目前的背景圖"></div>` : ''}
  <label class="f">上傳自己的背景圖<input type="file" accept="image/*" id="lk-bgimage" data-change="lk-bgimage"></label>
  ${look.bgImagePath ? '<button class="btn sm soft" data-act="lk-bgimage-clear" style="margin-top:10px">移除背景圖</button>' : ''}</div>`;

/* ---------- 字體大小 ---------- */
const sizeRow = (k, title, cur) => `<div class="fs-row"><b>${title}</b><div class="fs-steps" role="group" aria-label="${title}">${Look.SIZES.map(([v, n]) => `<button class="fs-step${cur === v ? ' on' : ''}" data-act="lk-size" data-k="${k}" data-v="${v}" aria-pressed="${cur === v}">${n}</button>`).join('')}</div></div>`;
const sizeCard = (look, sample) => `<div class="card" data-look="size"><h3>字體大小</h3><p class="muted small">標題和內文分開調，點一下立刻套用到整個網站（含後台）。「標準」就是原本的大小。</p>
  ${sizeRow('head_size', '標題大小', Look.sizeKey(look.headSize))}${sizeRow('body_size', '內文大小', Look.sizeKey(look.bodySize))}
  <div class="fs-row"><b>首頁大標題</b><div class="fs-steps" role="group" aria-label="首頁大標題">${Look.HERO.map(([v, n]) => `<button class="fs-step${Look.heroKey(look.heroSize) === v ? ' on' : ''}" data-act="lk-size" data-k="hero_size" data-v="${v}" aria-pressed="${Look.heroKey(look.heroSize) === v}">${n}</button>`).join('')}</div></div>
  <p class="muted small">「首頁大標題」是首頁最上面那句標語，可以和其他標題分開調。</p>
  <div class="fs-preview" id="fs-preview" aria-label="字體大小預覽"><h2 class="fs-h">熱門方案</h2><p class="fs-p">這是一段內文：挑你想玩的方案，選打手和時間就能預約。</p><button class="btn fs-b" type="button">立即預約</button>
    ${sample ? planCard(sample, 0).replace('data-act="plan"', '').replace('role="button" tabindex="0"', '') : ''}</div>
  <button class="btn sm soft" data-act="lk-size-reset"${Look.sizeKey(look.headSize) || Look.sizeKey(look.bodySize) || Look.heroKey(look.heroSize) ? '' : ' disabled'} style="margin-top:10px">恢復標準</button></div>`;
const saveSizes = patch => {
  if (!can('look')) return;
  const local = { headSize: 'head_size' in patch ? patch.head_size : Look.get().headSize, bodySize: 'body_size' in patch ? patch.body_size : Look.get().bodySize,
    heroSize: 'hero_size' in patch ? patch.hero_size : Look.get().heroSize };
  Look.apply({ ...Look.get(), ...local }, false);   // 不等雲端，先看到效果
  act(() => Look.save(patch), '字體大小已套用');
};
UI.actions['lk-size'] = b => saveSizes({ [b.dataset.k]: b.dataset.v });
UI.actions['lk-size-reset'] = () => saveSizes({ head_size: '', body_size: '', hero_size: '' });

/* ---------- 背景音樂 ---------- */
const AUDIO_TYPES = { mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', wav: 'audio/wav' };
const AUDIO_MAX = 8 * 1024 * 1024;
const musicCard = look => `<div class="card" data-look="music"><h3>背景音樂</h3><p class="muted small">顧客按右上角的音樂鈕才會播放（瀏覽器不允許自動播放），會一直重複。<b>請使用自己有權使用的音樂。</b></p>
  <div class="row" role="group" aria-label="背景音樂">${[['內建音樂', 'builtin'], ['自己上傳', 'upload'], ['不要音樂', 'off']].map(([n, v]) => `<button class="swatch${look.musicMode === v ? ' on' : ''}" data-act="lk-music" data-v="${v}" aria-pressed="${look.musicMode === v}">${n}</button>`).join('')}</div>
  <p class="small muted">${look.musicMode === 'off' ? '目前前台沒有音樂按鈕，也沒有點擊音效。' : ''}</p>
  <label class="f">上傳音樂（mp3、m4a、ogg、wav，最大 8 MB）<input type="file" id="lk-music-file" accept=".mp3,.m4a,.ogg,.wav,audio/*" data-change="lk-music-file"></label><p class="err" id="lk-music-err" role="alert"></p>
  ${look.musicPath ? `<div class="small muted">已上傳的音樂（試聽）</div><audio id="lk-audio" controls preload="none" src="${esc(look.musicUrl)}" style="width:100%"></audio>` : ''}
  <label class="f"><span>音量（<span id="lk-volume-n">${esc(look.musicVolume)}</span>）</span><input type="range" min="0" max="100" step="5" id="lk-volume" data-change="lk-volume" value="${esc(look.musicVolume)}"></label>
  <p class="small muted">iPhone 不讓網頁調音樂檔的音量，會照手機音量播放。</p>
  ${look.musicMode === 'builtin' ? '' : '<button class="btn sm soft" data-act="lk-music" data-v="builtin">換回內建</button>'}</div>`;
UI.actions['lk-music'] = b => {
  if (!can('look')) return;
  if (b.dataset.v === 'upload' && !Look.get().musicPath) return UI.toast('請先在下面上傳音樂檔', 'bad');
  act(() => Look.save({ music_mode: b.dataset.v }), '背景音樂已更新');
};
UI.changes['lk-music-file'] = b => {
  const f = b.files[0];
  if (!can('look') || !f) return;
  const ext = (f.name.split('.').pop() || '').toLowerCase();
  const bad = !AUDIO_TYPES[ext] || (f.type && !/^(audio\/|video\/(mp4|ogg)$)/.test(f.type)) ? '只能上傳 mp3、m4a、ogg、wav 音樂檔' : f.size > AUDIO_MAX ? '音樂檔太大了，最大 8 MB' : '';
  $('#lk-music-err').textContent = bad;
  if (bad) { b.value = ''; return UI.toast(bad, 'bad'); }
  act(async () => Look.save({ music_path: await Files.uploadAudio(`${Store.settings().clubId}/music`, f, ext, AUDIO_TYPES[ext]), music_mode: 'upload' }), '音樂已上傳並套用');
};
UI.changes['lk-volume'] = b => { if (can('look')) act(() => Look.save({ music_volume: Number(b.value) }), '音量已套用'); };

PANELS.look = el => {
  const look = Look.get(), plans = [...Store.list('plans')].sort((a, b) => a.sort - b.sort);
  const sample = plans.find(p => p.on && p.image) || plans.find(p => p.on) || plans[0];
  el.innerHTML = `<h2>外觀設定</h2><p class="muted small">改完會立刻套用到整個網站，所有人、所有裝置都看得到。</p>
  <div class="look-grid"><div class="stack">
    ${lookImage('logo', 'Logo', '顯示在頁首和登入視窗，建議正方形、透明背景。', look.logo, logoSVG())}
    ${lookImage('cover', '首頁封面', '取代首頁的插圖，建議橫式照片。', look.cover, heroArt())}
    ${swatches('primary', '主色', Look.PRIMARY, look.primary)}
    ${swatches('accent', '點綴色', Look.ACCENT, look.accent)}
    ${swatches('bg', '背景色', Look.BG, look.bg)}
    <div class="card" data-look="pattern"><h3>背景花樣</h3><p class="muted small">選了花樣就會蓋過上面的背景色；深色模式不顯示花樣。</p><div class="row">${Look.PATTERN.map(([n, v]) => `<button class="swatch${(look.pattern || '') === v ? ' on' : ''}" data-act="lk-color" data-k="pattern" data-v="${v}" aria-pressed="${(look.pattern || '') === v}">${n}</button>`).join('')}</div>${ownBackground(look)}</div>
    <p class="muted small" style="margin-top:-8px">背景色可以自選任何顏色；選得太深時會自動調淡，確保文字看得清楚。深色模式會換成同色調的深底。</p>
    ${sizeCard(look, sample)}
    ${musicCard(look)}
    <div class="card"><h3>方案圖片</h3><p class="muted small">有圖片的方案，卡片和介紹視窗上方會顯示橫幅。</p>${plans.map(p => `<div class="lk-plan" data-planimg="${esc(p.id)}"><div class="lk-mini">${safeImage(p.image) ? `<img src="${p.image}" alt="">` : icon(p.icon)}</div><b>${esc(p.name)}</b>
      <label class="f"><span class="small">上傳</span><input type="file" accept="image/*" id="lk-plan-${esc(p.id)}" data-change="lk-plan" data-id="${esc(p.id)}"></label>${p.image ? `<button class="btn sm soft" data-act="lk-plan-clear" data-id="${esc(p.id)}">移除</button>` : ''}</div>`).join('')}</div>
    <div><button class="btn danger" data-act="lk-reset">全部恢復預設外觀</button></div></div>
  <aside class="card lk-preview" id="lk-preview" aria-label="即時預覽"><div class="small muted">即時預覽</div>
    <div class="pv-head"><span class="brand">${brandMark()}<span>${esc(Store.settings().name)}</span></span><span class="tag green">服務方案</span></div>
    ${sample ? planCard(sample, 0).replace('data-act="plan"', '').replace('role="button" tabindex="0"', '') : ''}
    <div class="row"><button class="btn" type="button">立即預約</button><span class="tag cream">熱門</span></div></aside></div>`;
  $$('input[type="color"]', el).forEach(i => i.addEventListener('input', () => Look.apply({ ...Look.get(), [i.dataset.k]: i.value }, false)));
};
UI.changes['lk-file'] = async b => {
  if (!can('look') || !b.files[0]) return;
  const data = await readPicture(b.files[0], b.dataset.k);
  if (data) act(async () => Look.save({ [`${b.dataset.k}_path`]: await Look.uploadPublic(data) }), '圖片已套用');
};
UI.changes['lk-custom'] = b => { if (can('look')) act(() => Look.save({ [b.dataset.k]: b.value }), '顏色已套用'); };
UI.actions['lk-color'] = b => { if (can('look')) act(() => Look.save({ [b.dataset.k]: b.dataset.v }), '顏色已套用'); };
UI.actions['lk-clear'] = b => { if (can('look')) act(() => Look.save({ [`${b.dataset.k}_path`]: '' }), '已恢復預設'); };
UI.changes['lk-bgimage'] = async b => {
  if (!can('look') || !b.files[0]) return;
  const data = await readPicture(b.files[0], `bg-${Look.get().bgImageMode}`);
  if (data) act(async () => Look.save({ bg_image_tone: await Look.averageColor(data), bg_image_path: await Look.uploadPublic(data) }), '背景圖已套用');
};
UI.actions['lk-mode'] = b => { if (can('look')) act(() => Look.save({ bg_image_mode: b.dataset.v }), '已套用'); };
UI.actions['lk-bgimage-clear'] = () => { if (can('look')) act(() => Look.save({ bg_image_path: '', bg_image_tone: '' }), '已移除背景圖'); };
UI.changes['lk-plan'] = async b => {
  if (!can('look') || !b.files[0]) return;
  const data = await readPicture(b.files[0], 'plan');
  if (data) act(async () => Look.setPlanImage(b.dataset.id, await Look.uploadPublic(data)), '方案圖片已套用');
};
UI.actions['lk-plan-clear'] = b => { if (can('look')) act(() => Look.setPlanImage(b.dataset.id, ''), '已移除圖片'); };
UI.actions['lk-reset'] = async () => {
  if (!can('look')) return;
  if (!await UI.ask({ title: '全部恢復預設外觀', text: 'Logo、封面、背景圖、顏色、字體大小和所有方案圖片都會換回預設。訂單和其他資料不受影響。', ok: '恢復預設', danger: true })) return;
  act(async () => {
    await q(sb.from('plans').update({ image_path: '' }).eq('club_id', Store.settings().clubId));
    await Look.save({ logo_path: '', cover_path: '', primary: '', accent: '', bg: '', pattern: '', bg_image_path: '', bg_image_mode: 'cover', bg_image_tone: '', head_size: '', body_size: '', hero_size: '' });
  }, '已恢復預設外觀');
};
