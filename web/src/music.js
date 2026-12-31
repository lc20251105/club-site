/* 原創八位元音樂盒循環曲（C 大調，104 BPM，24 小節）＋輕點擊音。全部即時合成。
   老闆可在外觀設定改成自己上傳的音樂檔，或不要音樂（音樂按鈕整個收起來、也沒有點擊音）。 */
const Music = (() => {
  const BPM = 104, STEP = 60 / BPM / 2;
  const N = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const freq = n => 440 * Math.pow(2, ((N[n[0]] + 12 * (+n[1] + 1)) - 69) / 12);
  /* 每小節 8 個八分音符：「-」延長、「.」休止 */
  const A1 = ['G4 . E5 D5 C5 - A4 .', 'B4 C5 D5 - G4 - . .', 'A4 . F5 E5 D5 - C5 A4', 'G4 - C5 E5 D5 - . .',
    'E5 . G5 E5 C5 - D5 E5', 'F5 E5 D5 B4 D5 - . G4', 'A4 C5 F5 - E5 D5 C5 B4', 'C5 - G4 - C5 . . .'];
  const A2 = ['E5 D5 C5 . A4 . C5 -', 'D5 - B4 G4 . A4 B4 .', 'C5 . A4 F4 A4 C5 D5 -', 'E5 - . G5 E5 - C5 .',
    'G5 . E5 C5 D5 E5 F5 -', 'D5 G5 . F5 D5 - B4 .', 'C5 E5 F5 A5 G5 - E5 C5', 'D5 . B4 D5 C5 - . .'];
  const B = ['F5 - A5 - G5 F5 E5 -', 'E5 - G4 . C5 E5 . .', 'D5 . D5 E5 F5 - A4 -', 'B4 - D5 - G5 - . .',
    'A5 G5 F5 . C5 . F5 -', 'G5 E5 . C5 E5 - G5 .', 'F5 . E5 . D5 . B4 .', 'C5 - E5 - G4 - . .'];
  const melody = [...A1, ...A2, ...B].join(' ').split(' ');
  const chords = ('C G F C C G F C ' + 'Am G F C C G F G ' + 'F C Dm G F C G C').split(' ');
  const ROOT = { C: ['C3', 'G3', 'E4'], G: ['G2', 'D3', 'B3'], F: ['F2', 'C3', 'A3'], Am: ['A2', 'E3', 'C4'], Dm: ['D3', 'A3', 'F4'] };

  let ctx = null, master = null, noise = null, timer = null, step = 0, nextAt = 0, playing = false;
  let audio = null, source = '', broken = '';   // source：正在播的是哪一個；broken：播不出來的檔案，不自動重試
  const look = () => Store.settings().look || {};
  const mode = () => (look().musicMode === 'off' ? 'off' : look().musicMode === 'upload' && look().musicUrl ? 'upload' : 'builtin');
  const wanted = () => (mode() === 'upload' ? look().musicUrl : mode());
  const volume = () => (look().musicVolume == null ? 50 : look().musicVolume);
  const gain = () => 0.11 * volume() / 50;   // 內建音樂：音量 50＝原本的大小

  function fail(url) {
    if (!playing || source !== url) return;
    playing = false;
    broken = url;
    UI.renderChrome();
  }
  /* 音樂檔要等使用者按下播放才下載（preload=none，省流量） */
  function playFile(url) {
    if (!audio) {
      audio = document.createElement('audio');
      audio.id = 'bgm';
      audio.preload = 'none';
      audio.loop = true;
      audio.addEventListener('error', () => fail(audio.getAttribute('src')));
      document.body.appendChild(audio);
    }
    if (audio.getAttribute('src') !== url || audio.error) audio.src = url;
    audio.volume = volume() / 100;
    const p = audio.play();
    if (p) p.catch(e => { if (e.name !== 'AbortError') fail(url); });
  }

  function ensure() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return ctx; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = gain();
    master.connect(ctx.destination);
    noise = ctx.createBuffer(1, ctx.sampleRate * 0.1, ctx.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
    return ctx;
  }
  function tone(f, at, len, type, vol, out) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type;
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(vol, at + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, at + len);
    o.connect(g);
    g.connect(out || master);
    o.start(at);
    o.stop(at + len + 0.02);
  }
  function hit(at, hz, vol) {
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noise;
    f.type = 'highpass';
    f.frequency.value = hz;
    g.gain.value = vol;
    s.connect(f); f.connect(g); g.connect(master);
    s.start(at);
  }
  function schedule() {
    while (nextAt < ctx.currentTime + 0.25) {
      const i = step % melody.length, beat = i % 8, bar = Math.floor(i / 8);
      const n = melody[i];
      if (n !== '-' && n !== '.') {
        let len = 1;
        while (melody[i + len] === '-') len++;
        tone(freq(n), nextAt, STEP * len + 0.28, 'triangle', 0.55);
        tone(freq(n) * 2, nextAt, 0.22, 'sine', 0.14);
      }
      const c = ROOT[chords[bar]];
      if (beat === 0) tone(freq(c[0]), nextAt, STEP * 3, 'triangle', 0.6);
      if (beat === 4) tone(freq(c[1]), nextAt, STEP * 3, 'triangle', 0.45);
      if (beat === 2 || beat === 6) tone(freq(c[2]), nextAt, STEP * 1.2, 'square', 0.07);
      if (beat % 2 === 0) hit(nextAt, 7000, beat % 4 === 2 ? 0.2 : 0.09);
      nextAt += STEP;
      step++;
    }
  }
  function start() {
    if (playing || mode() === 'off') return;
    if (mode() === 'upload') { playing = true; source = look().musicUrl; playFile(source); return; }
    if (!ensure()) return;
    playing = true;
    source = 'builtin';
    step = 0;
    nextAt = ctx.currentTime + 0.08;
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.value = gain();
    schedule();
    timer = setInterval(schedule, 80);
  }
  function stop() {
    playing = false;
    clearInterval(timer);
    if (audio) audio.pause();
    if (!ctx) return;
    /* 換一個 master，已排程的音符直接斷開 */
    master.disconnect();
    master = ctx.createGain();
    master.gain.value = gain();
    master.connect(ctx.destination);
  }
  function toggle() {
    if (mode() === 'off') return;
    if (playing) { stop(); Store.setPref('music', 'off'); }
    else { broken = ''; start(); Store.setPref('music', 'on'); }
  }
  /* 老闆改了設定：正在播就換成新的（或停掉）；只是調音量就直接套用 */
  function sync() {
    if (!playing) return;
    if (source !== wanted()) { stop(); start(); return; }
    if (source === 'builtin') master.gain.value = gain(); else audio.volume = volume() / 100;
  }
  function click() {
    if (Store.pref('music') === 'off' || mode() === 'off' || !ensure()) return;
    tone(880, ctx.currentTime, 0.07, 'sine', 0.25);
    tone(1320, ctx.currentTime + 0.03, 0.06, 'sine', 0.15);
  }
  function init() {
    document.addEventListener('click', e => {
      const onToggle = e.target.closest('#musicbtn');
      /* 上次有開音樂：等使用者第一次點擊才接著播 */
      if (!onToggle && !playing && Store.pref('music') === 'on' && mode() !== 'off' && broken !== wanted()) { start(); UI.renderChrome(); }
      if (!onToggle && e.target.closest('button,a,summary,[data-act]')) click();
    }, true);
  }
  return { init, toggle, start, stop, sync, mode, get playing() { return playing; } };
})();
