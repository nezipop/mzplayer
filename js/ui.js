// ui.js -- the page of the player: files, drives, tape, ROMs, settings, keys, the screen and the sound.
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const Store = window.MZStore;
  // the key matrix of the machine chosen (keymap.js): the MZ-80B / 2000 / 2200 one, the MZ-80K / 1200 one (2026-12-10) or the
  //   MZ-700 one
  let KEYS = window.MZKEYS;
  const canvas = $('screen'), ctx = canvas.getContext('2d');
  const src = document.createElement('canvas'); src.width = 640; src.height = 400;
  const sctx = src.getContext('2d'), img = sctx.createImageData(640, 400), out32 = new Uint32Array(img.data.buffer);
  const big = document.createElement('canvas'), bctx = big.getContext('2d');
  const msg = $('msg'), baseTitle = document.title;

  // ---- settings ----
  const SETKEY = 'mzplayer-settings';
  // the pause button's pictures: two bars while running, a triangle while paused
  const PAUSE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect class="body" x="6" y="5" width="4" height="14" rx="1"/><rect class="body" x="14" y="5" width="4" height="14" rx="1"/></svg>';
  const PLAY_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="body" d="M7 5v14l12-7z"/></svg>';
  const Models = window.MZModels;   // the machines (models.js): names, families, clocks
  const set = Object.assign({ model: Models.DEFAULT, monitor: 'color', arrowNum: false, padNum: true, kb: 'jis', tapeFast: true, romAutoTape: true, printer: false, sram: false, dots: false, crisp: true, ejectOnStart: false, scan: 'off', vwait: true, drives4: false, padSize: 136, padLeft: 0, sound: true, vol: 0.5, autoSave: true },
    (() => { try { return JSON.parse(localStorage.getItem(SETKEY) || '{}'); } catch (e) { return {}; } })());
  set.model = Models.usable(set.model);   // (a model this page does not know: the default one; one not in the menu, MZ-1200: the MZ-80K)
  const is80k = m => Models.core(m || set.model) === 'mz80k';   // the MZ-80K / MZ-1200 (mz80k.js)
  const is700 = m => Models.core(m || set.model) === 'mz700';   // the MZ-700 (mz700.js)
  //   the 80K line (both): the user's monitor ROM and character ROM, no IPL, no floppy, the tape started by the machine
  const isK = m => is80k(m) || is700(m);
  const keysFor = m => is700(m) && window.MZKEYS700 ? window.MZKEYS700 : is80k(m) && window.MZKEYS80K ? window.MZKEYS80K : window.MZKEYS;
  KEYS = keysFor(set.model);
  let resetting = false;   // 初期に戻す: nothing more is kept from here until the page loads again
  // each game's own settings (2026-12-05; see "each game's own settings" below): gsId = the game whose settings are on now,
  //   gsBase = the player's own values under them (kept as the settings while the game's are on), gsApplying: being put in
  let gsId = null, gsBase = null, gsApplying = false;
  const GSKEY = 'mz2k-game-settings', GS_SET = ['monitor', 'scan', 'dots', 'gpMap'];
  const saveSet = () => {
    if (resetting) return;
    if (gsId && !gsApplying) gsTouched();
    const o = gsBase ? Object.assign({}, set) : set;
    if (gsBase) for (const k of GS_SET) { if (gsBase[k] === undefined) delete o[k]; else o[k] = gsBase[k]; }
    try { localStorage.setItem(SETKEY, JSON.stringify(o)); } catch (e) { /* ignore */ }
  };

  // ---- what is loaded ----
  const media = { drives: [null, null, null, null], tape: [], ipl: null, ipl80b: null, mon80k: null, cg80k: null, mon700: null, cg700: null, font: null, kanji: null, kdic: null, sram: null, lpt: [], demo: null, sos: Object.fromEntries(Models.IPL_FAMILIES.map(f => [f.id, {}])) };   // drive: { name, key, bytes }
  let mz = null, running = false, speed = 1, last = 0, synced = false, paused = false;
  $('subtitle').querySelector('.tLong').textContent = Models.subtitle(); $('subtitle').querySelector('.tShort').textContent = Models.subtitle(true);   // the header's machines, from the table (index.html holds the same text; models_test checks it)
  $('model').innerHTML = Models.MENU.map(m => '<option value="' + m.id + '">' + m.name + '</option>').join('');   // the 機種 menu
  const audio = new window.SpeakerAudio(); audio.setVolume(set.vol);
  window.mzAudio = audio;   // for looking inside from the console
  // how far the sound is made ahead of what is heard (seconds).  The picture shows the newest state, so the sound comes
  //   this much later than the picture: keep it short, and grow it only when the sound runs dry (a slow device)
  const LEAD_MIN = 0.035, LEAD_MAX = 0.15;
  let lead = LEAD_MIN, lastUnder = 0, calmSince = 0;

  // ---- the machine ----
  function build(st, ipl) {
    if (isK()) return build80k(st);
    mz = new window.MZ({ model: set.model, planes: st ? st.meta.planes : undefined, ipl: st ? ipl : iplFor(set.model), vramWait: set.vwait, romAutoTape: set.romAutoTape, seed: (Date.now() & 0x7fffffff) | 1 });
    if (st) window.MZState.apply(mz, st);
    else {
      media.drives.forEach((d, i) => { if (d) mz.fdc.insert(i, d.bytes, d.name); });
      if (media.tape.length) { media.tape.forEach((t, i) => mz.tape.load(t.bytes, i > 0)); }
    }
    mz.fdc.onwrite = drive => diskWritten(drive);
    mz.tape.onsave = () => { $('tapeSave').disabled = false; };
    mz.tape.onchange = () => showTape();
    mz.onspeaker = (t, v) => audio.write(t, v);
    // the expansion devices (2026-12-01): the kanji ROM board when its ROM is in, the printer and the MZ-1R12 when
    //   their boxes are ticked.  A state brings its own MZ-1R12 contents (kept as the card's from then on)
    mz.kanjiRom = media.kanji; mz.dicRom = media.kdic; mz.printerOn = set.printer;
    if (!set.sram) mz.sram = null; else if (st && mz.sram) media.sram = mz.sram; else mz.sram = sramCard();
    mz.onprint = b => lptAdd(b);
    mz.onsram = () => sramWritten();
    window.mz = mz;
    // (window.mz: for looking inside from the console)
    audio.setCpuHz(mz.cpuHz); audio.stop(); audio.level = 0; synced = false;
  }
  // the MZ-80K / MZ-1200 / MZ-700: the user's monitor ROM and character ROM, from the family's ROM rows.  No monitor ROM:
  //   they start with the player's own monitor (MZP-80K, SP-1002's entries: web/js/mon80k.js; MZP-700, the MZ-700's:
  //   web/js/mon700.js)
  const OWN = { mz80k: { mon: 'MZMON80K', font: 'MZFONT80K' }, mz700: { mon: 'MZMON700', font: 'MZFONT700' } };
  const ownMonitor = f => OWN[f.id] && window[OWN[f.id].mon] ? window[OWN[f.id].mon].bytes() : null;
  const ownMonName = f => OWN[f.id] && window[OWN[f.id].mon] ? window[OWN[f.id].mon].name : '';
  //   and without a character ROM, they draw with the player's own characters (web/js/font80k.js, font700.js)
  const ownFont = f => OWN[f.id] && window[OWN[f.id].font] ? window[OWN[f.id].font].bytes() : null;
  function build80k(st) {
    const f = Models.fam(set.model), Core = is700() ? window.MZ700 : window.MZ80K;
    mz = new Core({ model: set.model, monitor: media[f.monSlot] || ownMonitor(f), cg: media[f.cgSlot] || ownFont(f), seed: (Date.now() & 0x7fffffff) | 1 });
    if (st) window.MZState.apply(mz, st);
    else if (media.tape.length) media.tape.forEach((t, i) => mz.tape.load(t.bytes, i > 0));
    mz.tape.onsave = () => { $('tapeSave').disabled = false; };
    mz.tape.onchange = () => showTape();
    mz.onspeaker = (t, v) => audio.write(t, v);
    window.mz = mz;
    audio.setCpuHz(mz.cpuHz); audio.stop(); audio.level = 0; synced = false;
    if (!media[f.monSlot] && !ownMonitor(f)) setTimeout(() => showMsg('<div class="romMissing">' + esc(Models.name(set.model)) + ' のモニター ROM(' + f.monName + '、4 KB)がまだありません。「開く」か ROM の欄から読み込むと、その ROM で起動します。</div>'), 0);
  }
  function powerOn(st, ipl) {
    if (!st) setPaused(false);
    greenSince = -1; greenCheckAt = 0; greenClosed = false; if (greenNote) greenNote.hidden = true;
    auto = null; if ($('autoNote')) $('autoNote').hidden = true;
    setOskMode('');
    // (2026-12-10: the MZ-700's "no monitor ROM" note stayed on after switching to another machine, over its picture)
    if (!msg.hidden && msg.querySelector('.romMissing')) showMsg('');
    build(st, ipl); keysReset(); osk.clear(); syncKeys(); draw(); showDrives(); showTape(); showArt();
    running = true; last = performance.now(); runMs = 0; autoAt = 0; wakeSync();
    if (!looping) { looping = true; requestAnimationFrame(frame); }
    canvas.focus();
  }
  // a disk the program wrote: keep it in the browser (a little later, so that many sectors make one save)
  const pending = new Set(); let saveTimer = 0;
  function diskWritten(drive) {
    pending.add(drive);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      for (const i of pending) {
        const d = media.drives[i], dk = mz && mz.fdc.disks[i];
        if (d && dk) { d.bytes = dk.toD88(); Store.put('disk:' + d.key, d.bytes); }
      }
      pending.clear(); saveSession(); showDrives();
    }, 800);
  }

  // the machine (2026-12-02, the author: the MZ-80B's own monitor is green, so choosing the MZ-80B makes it green; the
  //   MZ-80K too since 2026-12-11; going back to the MZ-2000 / 2200 / 700 brings back the monitor chosen before, unless it was changed while on the MZ-80B)
  function setModel(m) {
    m = Models.usable(m);   // (a state or demo of the MZ-1200: the MZ-80K, the same machine to the program)
    if (m === set.model) return;
    const was = set.model;
    set.model = m; $('model').value = m;
    if (keysFor(m) !== KEYS) { KEYS = keysFor(m); buildNames(); keysReset(); if (mz) syncKeys(); keyTable(); rebuildOsk(); }
    //   (models.js: a family's own monitor; the setting keeps its old name monBefore80b, as saved in browsers)
    const own = Models.fam(m).monitor, wasOwn = Models.fam(was) ? Models.fam(was).monitor : null;
    //   (the MZ-80K / 1200 is green too, 作者 2026-12-11.  Moving between two such families (80B <-> 80K) takes the new
    //   one's monitor and keeps the one to go back to (the one chosen by hand on the first, if it was); within a family (80K <-> 1200) nothing changes)
    if (own && !wasOwn) { set.monBefore80b = set.monitor; set.monitor = own; }
    else if (own && Models.family(m) !== Models.family(was)) { if (!set.monBefore80b) set.monBefore80b = set.monitor; set.monitor = own; }
    else if (wasOwn && !own && set.monBefore80b) { set.monitor = set.monBefore80b; delete set.monBefore80b; }
    $('monitor').value = set.monitor;
    saveSet(); if (mz) draw();
    showArt();
    if (demosShown) showDemos();   // (its demos first)
  }
  let demosShown = false;   // (the demo list is made further down)

  // the machine's picture (2026-12-04, the author's drawings in img/machine/): on the screen while the MZ has not been
  //   powered on yet (the click-to-start screen), changing with the machine chosen; gone once it runs (logos erased,
  //   2026-12-04).  A picture that does not load leaves the plain black screen.
  //   Switching 機種 from the menu while running shows the new machine's picture over the screen for about 3 seconds
  //   (the author, 2026-12-04); the machine runs underneath, and clicks and keys go through.
  const artMissing = {};
  let artFlash = false, artTimer = 0;
  function showArt() {
    const a = $('machineArt'), wrap = $('screenWrap'), m = set.model;
    const on = (!mz || artFlash) && !artMissing[m] && !!Models.get(m).art;
    if (on) {
      if (a.dataset.model !== m) { a.dataset.model = m; a.src = Models.get(m).art; a.alt = Models.name(m) + ' のイラスト'; }
    }
    a.hidden = !on; wrap.classList.toggle('art', on && !mz); a.classList.toggle('flash', on && !!mz);
  }
  function flashArt(ms) {
    const a = $('machineArt');
    clearTimeout(artTimer); a.classList.remove('fade'); artFlash = true; showArt();
    artTimer = setTimeout(() => {
      a.classList.add('fade');   // (0.5 s, index.html)
      artTimer = setTimeout(() => { artFlash = false; a.classList.remove('fade'); showArt(); }, 500);
    }, ms - 500);
  }
  $('machineArt').addEventListener('error', () => { artMissing[$('machineArt').dataset.model] = true; showArt(); });

  // ---- the screen ----
  // whole-number size (2026-12-04, a plan for PC / phone quality): when the picture's real (device) width is close above a
  //   multiple of 640, the screen is made exactly that wide, so that every MZ dot is the same size (no blur, no uneven
  //   dots).  Only a small shrink (at most 15 %) is taken; when a phone's screen is, say, 1.8 times 640, it stays as it is.
  function snapWidth() {
    const wrap = $('screenWrap'), dpr = window.devicePixelRatio || 1;
    wrap.style.width = ''; canvas.style.width = '';
    if (fsEl() === wrap) {   // 全画面: the whole screen, the picture as big as it goes (whole multiples when 整数倍 is on)
      const ar = set.dots ? 16 / 10 : 4 / 3, cw = Math.min(window.innerWidth, window.innerHeight * ar), phys = cw * dpr, n = Math.floor(phys / 640 + 1e-6);
      canvas.style.width = (set.crisp && n >= 1 && n * 640 >= phys * 0.85 ? n * 640 / dpr : cw) + 'px';
      return;
    }
    if (!set.crisp) return;
    const r = wrap.getBoundingClientRect(), phys = r.width * dpr, n = Math.floor(phys / 640 + 1e-6);
    if (n >= 1 && n * 640 >= phys * 0.85 && n * 640 < phys - 0.5) wrap.style.width = (n * 640 / dpr) + 'px';
  }
  // ---- 全画面 (2026-12-05): the MZ's screen alone over the whole display (PC, Android, iPad; not the iPhone, whose Safari
  //   has no full screen for a page: there, ホーム画面に追加 gives the most room).  Esc or the button again leaves it ----
  const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement || null;
  const fsOk = !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);
  function toggleFull() {
    const w = $('screenWrap');
    if (fsEl()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    else { const r = (w.requestFullscreen || w.webkitRequestFullscreen).call(w, { navigationUI: 'hide' }); if (r && r.catch) r.catch(() => {}); }
  }
  function onFull() {
    const on = fsEl() === $('screenWrap');
    $('fsBtn').classList.toggle('on', on); $('fsBtn').title = on ? '全画面をやめる(Esc)' : '全画面(MZ の画面だけを大きく)';
    // the toast inside the screen while it is full (outside it would not show)
    const t = $('toast'); if (on) $('screenWrap').appendChild(t); else $('screenWrap').after(t);
    fit(); canvas.focus();
  }
  document.addEventListener('fullscreenchange', onFull); document.addEventListener('webkitfullscreenchange', onFull);
  function fit() {
    snapWidth();
    const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const k = Math.max(1, Math.ceil(w / 640));
    if (big.width !== 640 * k) { big.width = 640 * k; big.height = 400 * k; }
    present();
  }
  // scan lines (2026-12-02, asked for by a player; the author chose なし / 弱 / 強): the lower half of each MZ line is
  //   darkened in the enlarged picture, before it is shrunk to the screen.  Not when an MZ line has fewer than 2 of the
  //   screen's dots (the stripes would blur into bands).  The saved PNG has them too, when set (a player's report:
//   2026-12-02): there an MZ line is always 2 dots or more
  const SCAN_DARK = { weak: 0.3, strong: 0.6 };
  const scanOn = () => SCAN_DARK[set.scan] && canvas.height / 200 >= 2;
  // the lower half of each of the 200 MZ lines darkened, on a picture w x h (h = 400 x k)
  function scanLines(c2, w, h) {
    const k = h / 400; c2.fillStyle = 'rgba(0,0,0,' + SCAN_DARK[set.scan] + ')';
    for (let y = 0; y < 200; y++) c2.fillRect(0, (2 * y + 1) * k, w, k);
  }
  function present() {
    bctx.imageSmoothingEnabled = false; bctx.drawImage(src, 0, 0, big.width, big.height);
    if (scanOn()) scanLines(bctx, big.width, big.height);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(big, 0, 0, canvas.width, canvas.height);
  }
  function font() { return media.font ? { rom: media.font } : { f16: window.MZFONT16 }; }
  function draw() {
    if (!mz) return;
    mz.render400(out32, font(), set.monitor);
    sctx.putImageData(img, 0, 0); present(); mz.dirty = false;
  }
  // the screen's height in the window (2026-12-02, the author: on a notebook the screen filled the window): --reserve =
  //   what is above it (the header) and below it up to the button row (ステート and the bar), so that all of them fit
  let oskWas = false;
  function reserveScreen() {
    const osk = $('osk').classList.contains('show');
    const tabLand = matchMedia('(pointer: coarse) and (orientation: landscape) and (min-height: 521px)').matches;
    if (osk && !oskWas && (tabLand || matchMedia('(pointer: fine)').matches)) requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, 0)));   // (opening the keyboard: the screen stays in view)
    oskWas = osk;
    document.body.classList.toggle('oskOn', osk);
    // a tablet held sideways (iPad, 2026-12-11): the header, the screen and the button row in the window, as on a PC (the
    //   screen filled the whole height and the buttons were below it); with the keyboard up the CSS lays it over the screen
    // a phone (no mouse): only the screen itself kept in the window (it is small there already)
    if (!matchMedia('(pointer: fine)').matches && !tabLand) { document.documentElement.style.setProperty('--reserve', '0px'); return; }
    if (tabLand && osk) { snapWidth(); return; }
    const wrap = $('screenWrap').getBoundingClientRect(), bar = $('pause').closest('.bar').getBoundingClientRect();
    // (the buttons come right under the screen, then the file button: its row counts; on a wide window the cards are at the right, so nothing counts)
    const sideBy = matchMedia('(min-width: 1100px) and (pointer: fine)').matches, ob = $('openBig').getBoundingClientRect(), stBottom = sideBy || tabLand ? 0 : ob.bottom + 12;
    // (with the screen keyboard up, it too must fit: the screen is made smaller by its height)
    const oskBottom = osk ? $('osk').getBoundingClientRect().bottom : 0;
    const top = wrap.top + window.scrollY, below = Math.max(bar.bottom, osk ? oskBottom : stBottom) - wrap.bottom;
    document.documentElement.style.setProperty('--reserve', Math.ceil(top + below + 10) + 'px');
    snapWidth();   // (the whole-number width follows the new size at once, not at the canvas's next resize)
  }
  reserveScreen();
  window.addEventListener('resize', reserveScreen);
  // a phone turned sideways: back to the top so the screen is whole in view (it can be left scrolled by the portrait page)
  if (window.matchMedia) matchMedia('(orientation: landscape)').addEventListener?.('change', e => { if (e.matches && matchMedia('(pointer: coarse)').matches) window.scrollTo(0, 0); });
  if (window.ResizeObserver) { new ResizeObserver(reserveScreen).observe(document.querySelector('header')); new ResizeObserver(reserveScreen).observe($('osk')); }   // (the keyboard's height differs per tab)
  new MutationObserver(reserveScreen).observe($('osk'), { attributes: true, attributeFilter: ['class'] });
  if (window.ResizeObserver) new ResizeObserver(fit).observe(canvas);
  window.addEventListener('resize', fit);

  // ---- running ----
  let looping = false;
  // the real S-OS (S-OS on the ROM card, an S-OS disk in drive 1, the player typing for it): kept but not shown for now;
  //   SHEATH alone (the user, 2026-12-01).  true brings back the ROM card's S-OS rows and [本物の S-OS で起動].
  const REAL_SOS = false;
  window.mzRealSos = REAL_SOS;   // for the tests
  let auto = null;  // the player typing for the user (autoStart / autoStep)
  let forceSlash = 0;   // '/' held from power on until this T: the IPL then boots the MZ-1R12 (ここから起動)
  let forceC = 0;   // C held from power on until this T: the IPL (the ROM or the player's) then starts the tape (tapeNote)
  const soundNow = () => set.sound && audio.running && !tapeRushing();   // every speed (x N: same pitch, audio.js Stretcher)
  const tapeRushing = () => set.tapeFast && mz && mz.tape.playing && !mz.tape.recording && mz.tape.loaded();
  function frame(now) {
    if (!running) { looping = false; return; }
    const dt = Math.min(now - last, 50); last = now;
    if (paused) { pollPad(); if (mz.dirty) draw(); requestAnimationFrame(frame); return; }
    try {
      if (soundNow()) {
        if (!synced) { audio.resync(mz.cpu.t); synced = true; }
        if (audio.under > lastUnder) { lead = Math.min(LEAD_MAX, lead + 0.01); lastUnder = audio.under; calmSince = now; }
        else if (now - calmSince > 5000 && lead > LEAD_MIN) { lead = Math.max(LEAD_MIN, lead - 0.005); calmSince = now; }
        const need = Math.min(audio.rate * lead - audio.queued, audio.rate * 0.1);
        if (need > 0) { mz.run(need * speed * mz.cpuHz / audio.rate); audio.flush(mz.cpu.t); }
      } else {
        if (synced) { audio.stop(); synced = false; }
        const k = tapeRushing() ? Math.max(20, speed) : speed;
        // run in slices, and stop early if this frame is taking too long (a slow phone at x16)
        const total = dt * (mz.cpuHz / 1000) * k, slice = mz.cpuHz / 100, t0 = performance.now();
        for (let done = 0; done < total; done += slice) {
          mz.run(Math.min(slice, total - done));
          if (performance.now() - t0 > 40) break;
        }
      }
    } catch (e) {
      running = false; looping = false; showMsg('止まりました: ' + e.message); return;
    }
    if (forceC && mz.cpu.t >= forceC) { forceC = 0; syncKeys(); }
    if (forceSlash && mz.cpu.t >= forceSlash) { forceSlash = 0; syncKeys(); }
    if (auto) autoStep();
    if (keyPending) syncKeys();   // English keyboard: a key waiting for its SHIFT (SHIFT_LEAD)
    if (mz.dirty) draw();
    runMs += dt; if (runMs - autoAt >= AUTO_EVERY) autoSave();
    checkGreen();
    if (mz.tape.playing || mz.tape.winding) { showTapePos(); showTapeState(); }
    pollPad();
    if ((mz.gameId || null) !== padId) { padId = mz.gameId || null; demoCarry(padId); padEdit = false; rebuildOsk(); gsSwitch(padId); }
    requestAnimationFrame(frame);
  }
  function showMsg(html) { msg.innerHTML = html; msg.hidden = !html; }

  // ---- the green monitor turned off (2026-11-30, the user's decision) ----
  //   F6h bit 3 = 1 takes the graphics off the green monitor, as on the real machine (games for the colour monitor,
  //   e.g. Inufuto's Aerial / MAZY, write 0Fh).  Drawn the real way, the green screen stays black and looks as if the
  //   file did not load.  When the green screen has been all black with bit 3 set for 3 s of the MZ's time, say so and
  //   offer the colour monitor.  Not on the MZ-80B (no such bit).  [閉じる] keeps it away until the next power on / reset.
  const GREEN_NOTE_S = 3;   // seconds of the MZ's time
  let greenSince = -1, greenCheckAt = 0, greenClosed = false;
  const greenNote = $('greenNote');
  function greenDark() { for (let i = 0; i < out32.length; i++) if (out32[i] !== 0xff000000) return false; return true; }
  function showGreenNote(on) { if (greenNote.hidden === on) greenNote.hidden = !on; }
  function checkGreen() {
    if (!(set.monitor === 'green' && !mz.is80b && (mz.f6 & 8) && !greenClosed)) { greenSince = -1; showGreenNote(false); return; }
    if (mz.cpu.t < greenCheckAt) return;
    greenCheckAt = mz.cpu.t + mz.cpuHz / 10;
    if (!greenDark()) { greenSince = -1; showGreenNote(false); return; }
    if (greenSince < 0) greenSince = mz.cpu.t;
    if (mz.cpu.t - greenSince >= GREEN_NOTE_S * mz.cpuHz) showGreenNote(true);
  }
  $('greenToColor').addEventListener('click', () => { set.monitor = 'color'; $('monitor').value = 'color'; saveSet(); showGreenNote(false); draw(); canvas.focus(); });
  $('greenClose').addEventListener('click', () => { greenClosed = true; showGreenNote(false); canvas.focus(); });

  // ---- keys ----
  //   keysDown: PC key code -> { k: [row, bit] (by position), or c: [row, bit, SHIFT needed] (English keyboard: the
  //   character typed, KEYS.CHAR); down: still held on the PC; seen: the MZ time the key first showed to the MZ }.
  //   (2026-12-01) A key that has shown stays down for MIN_HOLD of the MZ's time even if it was let go sooner: a quick
  //   tap (or a key down and up before the machine ran at all) was missed (test/kb_us_test.js dropped characters when
  //   typing fast).  The English keyboard's character keys go to the MZ one at a time, in the order typed, with
  //   KEY_GAP of no key between them: two at once (a fast typist's overlap, or keys waiting for their SHIFT) made BASIC
  //   drop the newer one.  Keys sent by position (letters, arrows, ...) still go down together, as games need; but one
  //   pressed while character keys are waiting joins their line (q), so SPACE / CR do not overtake what was typed.
  //   English keyboard (2026-11-30, 12-01): the character's own SHIFT.  A key shows only when the MZ's SHIFT already is
  //   what it needs AND has been so for SHIFT_LEAD; after a character key goes, its SHIFT is kept for SHIFT_LEAD more.
  //   Changing SHIFT and the key at one moment could land between BASIC's read of the SHIFT row and its read of the
  //   key's row ('_' for '0' right after '"', ':' as '*'; test/kb_race.js).  Characters needing another SHIFT wait for
  //   the older ones to finish (the oldest key held decides SHIFT).  The times are the MZ's own (cpu.t), so x N keeps it.
  const keysDown = new Map(), osk = new Set(), oskTap = new Map(), gpad = new Set();   // gpad: the keys of an external game controller (gamepad.js)
  //   TAP_CODES (カタカナひらがな, a Mac's かな: their keyup may never come) are let go at once and shown for TAP_HOLD.
  //   (in T states of the machine running: models.js cpuHz)
  const hz = () => mz ? mz.cpuHz : Models.cpuHz(set.model);
  const SHIFT_LEAD = () => 0.02 * hz(), MIN_HOLD = () => 0.03 * hz(), KEY_GAP = () => 0.02 * hz();
  const TAP_HOLD = () => 0.1 * hz();
  let charGapUntil = -Infinity;   // no character key before this T (KEY_GAP after the last one went)
  let shiftHold = null, keyPending = false;   // shiftHold = { want, until } after a character key has gone
  let shiftNow = false, shiftAt = -Infinity;   // the MZ's SHIFT as last set, and since when
  function keysReset() { keysDown.clear(); shiftHold = null; shiftNow = false; shiftAt = -Infinity; charGapUntil = -Infinity; }
  function syncKeys() {
    if (!mz) return;
    const t = mz.cpu.t;
    let pending = false;
    // keys let go: gone once they have shown for MIN_HOLD (a character key leaves its SHIFT for SHIFT_LEAD)
    for (const [code, e] of keysDown) {
      if (e.down) continue;
      if (e.seen !== null && t - e.seen >= (e.tap ? TAP_HOLD() : MIN_HOLD())) {
        keysDown.delete(code);
        if (e.c || e.q) charGapUntil = t + KEY_GAP();
        if (e.c) shiftHold = { want: e.c[2], until: t + SHIFT_LEAD() };
      }
      else pending = true;
    }
    mz.keys.fill(0);
    const SH = KEYS.SHIFT, shOn = () => { mz.keys[SH[0]] |= 1 << SH[1]; }, shOff = () => { mz.keys[SH[0]] &= ~(1 << SH[1]); };
    //   (an rb of 128 and up, or a key [row, bit, 1]: that key with the MZ's SHIFT, the MZ-80K's ↑ ← CLR INST)
    const rbOn = rb => { if (rb >= 128) { rb -= 128; shOn(); } mz.keys[rb >> 3] |= 1 << (rb & 7); };
    let owner = null;
    for (const e of keysDown.values()) {
      if (e.c || e.q) { if (!owner) owner = e; continue; }
      mz.keys[e.k[0]] |= 1 << e.k[1]; if (e.k[2]) shOn(); if (e.seen === null) e.seen = t;
    }
    for (const rb of osk) rbOn(rb);
    for (const rb of gpad) rbOn(rb);
    for (const [rb, until] of oskTap) { if (t >= until) oskTap.delete(rb); else { rbOn(rb); pending = true; } }   // カナ / GRPH taps on the screen
    if (forceSlash && t < forceSlash) mz.keys[4] |= 1;   // '/' (row 4 bit 0) held at power on: the MZ-1R12
    if (forceC && t < forceC) mz.keys[4] |= 8;   // C (row 4 bit 3) held at power on: the tape (tapeNote)
    if (auto && auto.key) { mz.keys[auto.key[0]] |= 1 << auto.key[1]; if (auto.key[2]) shOn(); }   // the player typing (autoStep)
    let shiftWant = null;
    if (shiftHold && t < shiftHold.until) { shiftWant = shiftHold.want; pending = true; }
    else { shiftHold = null; if (owner && owner.c) shiftWant = owner.c[2]; }
    if (shiftWant !== null) { if (shiftWant) shOn(); else shOff(); }   // the symbol's own SHIFT, whatever the PC's SHIFT is
    const sh = !!(mz.keys[SH[0]] & (1 << SH[1]));
    if (sh !== shiftNow) { shiftNow = sh; shiftAt = t; }
    if (owner) {   // the oldest of the line only
      const kk = owner.c || owner.k;
      if (owner.seen !== null || ((owner.q || (owner.c[2] === sh && t - shiftAt >= SHIFT_LEAD())) && t >= charGapUntil)) { mz.keys[kk[0]] |= 1 << kk[1]; if (owner.seen === null) owner.seen = t; }
      for (const e of keysDown.values()) if ((e.c || e.q) && (e !== owner || owner.seen === null)) { pending = true; break; }
    }
    keyPending = pending;
    // カナ / GRPH / SFT LOCK / CR as the MZ sees them pressed: the screen keyboard's labels (setOskMode)
    if (KEYS !== window.MZKEYS) return;   // (the MZ-80K: no カナ / GRPH keys)
    const mk = (mz.keys[11] & 0x0b) | ((mz.keys[3] & 4) << 2), rise = mk & ~modeKeys; modeKeys = mk;
    if (rise) { let m = oskMode; if (rise & 8) m = m === 'kana' ? '' : 'kana'; if (rise & 1) m = m === 'grph' ? '' : 'grph'; if (rise & 2) m = m === 'lock' ? '' : 'lock'; if (rise & 0x10) m = ''; setOskMode(m); }
  }
  let modeKeys = 0;
  const typing = e => /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'checkbox' && e.target.type !== 'range';
  //   Each press of a key in the line is its own entry (the same PC key typed again while the first is still waiting:
  //   '7' then '&', '"' then ''' were taken as one press and the second character was lost); keyup lets go the newest.
  let keySeq = 0;
  function keyDown(code, entry) {
    for (const e of keysDown.values()) if (e.code === code && e.down) return;   // key repeat
    const old = keysDown.get(code);
    if (old && !entry.c && !entry.q && !old.c && !old.q) { old.down = true; syncKeys(); return; }   // pressed again while kept down
    keysDown.set(entry.c || entry.q ? code + '#' + (++keySeq) : code, Object.assign(entry, { code, down: true, seen: null }));
    syncKeys();
  }
  //   A keyup the browser never sends (Cmd held on a Mac: no keyup for the other keys; Alt-Tab or an Alt / menu focus: the
  //   keyup goes to another window; an IME eating a key) left a key down for good.  Every key event now carries the
  //   modifiers as they are: SHIFT / GRPH (Alt) shown down on the MZ but up on the event are let go, and with Cmd (Meta) held
  //   every key is let go (the MZ does not use it).  Also when the page is hidden or the context menu opens.
  function releaseStale(e) {
    const meta = e.metaKey, alt = e.altKey || (e.getModifierState && e.getModifierState('AltGraph'));
    let any = false;
    for (const x of keysDown.values()) {
      if (!x.down || x.tap || x.code === e.code) continue;   // (a key's own keyup is dealt with below)
      if (meta || (!e.shiftKey && (x.code === 'ShiftLeft' || x.code === 'ShiftRight')) || (!alt && (x.code === 'AltLeft' || x.code === 'AltRight'))) { x.down = false; any = true; }
    }
    if (any) syncKeys();
  }
  const releaseAll = () => { for (const x of keysDown.values()) x.down = false; syncKeys(); };
  document.addEventListener('visibilitychange', () => { if (document.hidden) { releaseAll(); padRelease(); autoSave('hide'); } });
  window.addEventListener('pagehide', () => { releaseAll(); padRelease(); autoSave('hide'); });
  window.addEventListener('contextmenu', releaseAll);
  window.addEventListener('keydown', e => {
    if (e.isTrusted) releaseStale(e);
    // the player's own keys: Ctrl+Shift+P pause, Ctrl+Shift+S / L quick state save / load (not sent to the MZ)
    if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && /^Key[PSL]$/.test(e.code) && $('dlg').hidden) {
      e.preventDefault(); e.stopPropagation();
      if (!e.repeat) { if (e.code === 'KeyP') togglePause(); else if (e.code === 'KeyS') saveSlot('q'); else loadSlot('q'); }
      return;
    }
    if (paused) return;   // paused: the MZ gets no keys
    if (typing(e) || e.metaKey || !$('dlg').hidden) return;
    if (set.kb === 'us' && KEYS.US_CHAR_CODES.has(e.code)) {   // English keyboard: by the character typed
      e.preventDefault();
      const c = KEYS.CHAR[e.key];
      if (c) keyDown(e.code, { c });
      return;
    }
    const k = KEYS.lookup(e.code, set.arrowNum, set.kb);
    if (!k) return;
    e.preventDefault();
    if (KEYS.TAP_CODES.has(e.code)) {   // a tap: let go now (held TAP_HOLD of the MZ's time)
      if (e.repeat) return;
      keysDown.delete(e.code); keyDown(e.code, { k, tap: true }); const x = keysDown.get(e.code); if (x) x.down = false; syncKeys();
      return;
    }
    let line = false; if (set.kb === 'us') for (const x of keysDown.values()) if (x.c || x.q) { line = true; break; }
    keyDown(e.code, line ? { k, q: true } : { k });
  });
  window.addEventListener('keyup', e => {
    if (e.isTrusted) releaseStale(e);
    let k = null; for (const x of keysDown.values()) if (x.code === e.code && x.down) k = x;   // the newest press of it
    if (!k) return;
    k.down = false;
    e.preventDefault(); syncKeys();
  });
  window.addEventListener('blur', () => { keysReset(); syncKeys(); });

  // ---- the screen keyboard (phones) ----
  //   "ゲーム": a direction pad (arrows, or the ten-key 8 2 4 6 when that setting is on; slide the finger to change
  //   direction, diagonals press two keys) and big buttons.  "文字" / "機能" (2026-12-01, the author's choice; before,
  //   one "キー全部" face of up to 13 keys a row): the letters, digits and symbols, and the F keys, TAB, SFT LOCK, CLR,
  //   BREAK, arrows and the ten-key (2026-12-12: the MZ-2000's 機能 face became テンキー, the ten-key alone).  SHIFT: a tap holds it until the next key is let go; held, it is down until let go
//   (2026-12-02, the author).  カナ and GRPH are taps (TAP_HOLD,
  //   as the PC's カタカナひらがな): the MZ software keeps their on / off itself, so a button lit "on" was a lie.
  //   Each character key shows what SHIFT makes with it small (OSK_SHIFTED; 2026-12-02, the author: before, its kana).
  //   After カナ is pressed (on the screen or on the PC), the keys show the kana big and the small kana SHIFT makes
  //   (OSK_KANA / OSK_KANA_S, what MZ-1Z001 makes in カナ: the letters only, no ROM inside), until カナ again, GRPH,
  //   SFT LOCK or CR (as the BASIC's own rules; oskMode, followed in syncKeys from the keys the MZ sees).  After GRPH, the
  //   graphic characters likewise (OSK_GRPH / OSK_GRPH_S).  SFT LOCK (2026-12-12, the author) is one of these modes too (the
  //   BASIC's rules: again, カナ, GRPH or CR ends it): the letters show the small letter big (the other way, as the
  //   BASIC types them).  Not lit (2026-12-12, the author): the real keyboard has no lamp; the BASIC's cursor shows it.  While the screen's SHIFT is on (tapped or held), each key shows what it makes
  //   then big and its other character small (a key with nothing for SHIFT stays as it is)
  const nameToRB = {};
  //   (rebuilt when the machine changes; the MZ-80K's keys made with SHIFT (KEYS.COMBO) are 128 + the key under them)
  function buildNames() {
    for (const k in nameToRB) delete nameToRB[k];
    KEYS.NAMES.forEach((r, row) => r.forEach((n, bit) => { if (n && !(n in nameToRB)) nameToRB[n] = row * 8 + bit; }));
    for (const n in (KEYS.COMBO || {})) nameToRB[n] = 128 + KEYS.COMBO[n][0] * 8 + KEYS.COMBO[n][1];
    for (const k in OSK_SHIFTED) delete OSK_SHIFTED[k];
    for (const c in KEYS.CHAR) { const [r, bit, sh] = KEYS.CHAR[c]; if (sh) OSK_SHIFTED[KEYS.NAMES[r][bit]] = c; }
    if (KEYS === window.MZKEYS) for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') OSK_SHIFTED[c] = c.toLowerCase();   // (not on the MZ-80K: its SHIFT + a letter is not a small letter)
  }
  // SFT LOCK is pressed as SHIFT is (2026-12-12, the author): a tap keeps it down until the next key is let go.  MZ-1Z001
  //   switches its lock as the key goes down, so it locks as before; Disk Hu-BASIC reads it held as CTRL (SFT LOCK + C = 3,
  //   + M = 13; a tap alone locks nothing), so one finger types CTRL + a key
  const STICKY = { SHIFT: 1, 'SFT LOCK': 1 }, TAPKEY = { 'カナ': 1, GRPH: 1 };
  const OSK_KANA = { '1': 'ヌ', '2': 'フ', '3': 'ア', '4': 'ウ', '5': 'エ', '6': 'オ', '7': 'ヤ', '8': 'ユ', '9': 'ヨ', '0': 'ワ',
    Q: 'タ', W: 'テ', E: 'イ', R: 'ス', T: 'カ', Y: 'ン', U: 'ナ', I: 'ニ', O: 'ラ', P: 'セ',
    A: 'チ', S: 'ト', D: 'シ', F: 'ハ', G: 'キ', H: 'ク', J: 'マ', K: 'ノ', L: 'リ', ';': 'レ',
    Z: 'ツ', X: 'サ', C: 'ソ', V: 'ヒ', B: 'コ', N: 'ミ', M: 'モ', ',': 'ネ', '.': 'ル', '/': 'メ',
    '-': 'ホ', '^': 'ヘ', '\\': 'ヲ', '@': '゛', '[': '゜', ':': 'ケ', ']': 'ム', '?': 'ロ' };
  const OSK_KANA_S = { E: 'ィ', Z: 'ッ', '.': '。', '0': 'ヲ', '3': 'ァ', '4': 'ゥ', '5': 'ェ', '6': 'ォ', '7': 'ャ', '8': 'ュ', '9': 'ョ', '[': '「', ']': '」' };
  const OSK_SHIFTED = {};   // key name -> the character SHIFT makes (the letters: small letters)
  buildNames();
  // GRPH (2026-12-02, the author): the graphic character each key makes, and with SHIFT (MZ-1Z001 typed on the player:
  //   basic2k/tools/kmodes.json), drawn from the font in use (the player's own, or the font ROM loaded); none: blank
  const OSK_GRPH = {"/":131,"A":152,"B":136,"C":134,"D":154,"E":158,"F":155,"G":153,"H":128,"I":137,"J":144,"K":141,"L":143,"M":145,"N":148,"O":140,"P":139,"Q":151,"R":159,"S":150,"T":156,"U":138,"V":135,"W":149,"X":133,"Y":157,"Z":142,"?":129,",":255};
  const OSK_GRPH_S = {"0":240,"1":241,"2":242,"3":243,"4":244,"5":245,"6":246,"7":247,"8":248,"9":249,"A":225,"B":226,"C":227,"D":228,"E":229,"F":230,"G":231,"H":232,"I":233,"J":234,"K":235,"L":236,"M":237,"N":238,"O":239,"P":250,"Q":251,"R":252,"S":253,"T":254,"U":146,"V":160,"W":164,"X":165,"Y":176,"Z":224};
  let glyphCache = {}, glyphFont = null;
  function glyph(code) {   // -> a data URL of the character (white on clear)
    const f = font();
    if (glyphFont !== (f.rom || f.f16)) { glyphCache = {}; glyphFont = f.rom || f.f16; }
    if (glyphCache[code]) return glyphCache[code];
    const n = f.rom ? 8 : 16, c = document.createElement('canvas'); c.width = c.height = n;
    const g = c.getContext('2d'), im = g.createImageData(n, n);
    for (let y = 0; y < n; y++) {
      const bits = f.rom ? f.rom[code * 8 + y] : f.f16[code * 16 + y];
      for (let x = 0; x < n; x++) if (bits & (1 << (n - 1 - x))) { const o = (y * n + x) * 4; im.data[o] = im.data[o + 1] = im.data[o + 2] = 235; im.data[o + 3] = 255; }
    }
    g.putImageData(im, 0, 0);
    return (glyphCache[code] = c.toDataURL());
  }
  let oskMode = '', oskShift = false;   // oskMode: '' / 'kana' / 'grph' / 'lock'; oskShift: the screen's SHIFT is on
  function chLabel(b) {
    const n = b.dataset.n, kana = oskMode === 'kana' && OSK_KANA[n];
    const sm = document.createElement('small'); sm.className = 'kn';
    if (oskMode === 'grph') {
      b.textContent = '';
      let g = OSK_GRPH[n], gs = OSK_GRPH_S[n];
      if (oskShift && gs !== undefined) [g, gs] = [gs, g];
      const big = document.createElement('span'); big.className = 'gl';
      if (g !== undefined) { const i = document.createElement('img'); i.src = glyph(g); i.alt = ''; big.appendChild(i); } else big.textContent = '\u00a0';
      b.appendChild(big);
      if (gs !== undefined) { const i = document.createElement('img'); i.src = glyph(gs); i.alt = ''; sm.appendChild(i); } else sm.textContent = '\u00a0';
      b.appendChild(sm); return;
    }
    let t = kana ? OSK_KANA[n] : n, ts = (kana ? OSK_KANA_S[n] : OSK_SHIFTED[n]) || '';
    if (oskMode === 'lock' && /^[A-Z]$/.test(n) && ts) [t, ts] = [ts, t];   // SFT LOCK: the letters the other way
    if (oskShift && ts) [t, ts] = [ts, t];
    b.textContent = t;
    sm.textContent = ts || '\u00a0'; b.appendChild(sm);
  }
  // the graphic characters on the real keyboard's letter keys (drawn from the font in use; run when the face is shown)
  function fillRealGlyphs() { $('osk').querySelectorAll('.realKb img[data-code]').forEach(i => { i.src = glyph(+i.dataset.code); }); }
  function setOskMode(m) {
    if (m === oskMode) return;
    oskMode = m; $('osk').classList.toggle('kanaMode', m === 'kana'); $('osk').classList.toggle('grphMode', m === 'grph'); $('osk').classList.toggle('lockMode', m === 'lock');
    $('osk').querySelectorAll('.k.ch').forEach(chLabel);
  }
  const sticky = new Set(), held = {};   // held: SHIFT pressed and not let go yet ({ used: another key pressed meanwhile })
  const press = (n, on) => { const rb = nameToRB[n]; if (rb === undefined || (on && paused)) return; if (on) osk.add(rb); else osk.delete(rb); if (n === 'SHIFT') setOskShift(on); syncKeys(); };
  function setOskShift(on) { if (on === oskShift) return; oskShift = on; $('osk').querySelectorAll('.k.ch').forEach(chLabel); }
  //   plain: the "ゲーム" face's buttons are held while touched, SHIFT / カナ / GRPH too (a game reads them held)
  function keyEl(n, label, grow, plain) {
    const b = document.createElement('span'); b.className = 'k'; b.textContent = label || n;
    if (grow) b.style.flexGrow = grow;
    b.dataset.n = n;
    if (kanaLabels) { b.classList.add('two', 'ch'); chLabel(b); }
    b.addEventListener('pointerdown', e => {
      e.preventDefault(); try { b.setPointerCapture(e.pointerId); } catch (x) { /* no capture */ }
      if (n === 'Fn') { setFRow(!fRow); return; }
      if (STICKY[n] && !plain) {   // a tap: the next key only (again: off); held: down until let go, a normal key
        if (sticky.has(n)) {
          sticky.delete(n); b.classList.remove('on'); press(n, false);
          // SFT LOCK tapped again: let go, then one short press (MZ-1Z001's lock goes off as SHIFT would not)
          if (n === 'SFT LOCK' && mz) setTimeout(() => { if (!paused && mz) { oskTap.set(nameToRB[n], mz.cpu.t + TAP_HOLD()); syncKeys(); } }, 100);
          return;
        }
        held[n] = { used: false }; b.classList.add('on'); press(n, true); return;
      }
      for (const h in held) held[h].used = true;
      if (TAPKEY[n] && !plain) { if (paused || !mz) return; oskTap.set(nameToRB[n], mz.cpu.t + TAP_HOLD()); syncKeys(); b.classList.add('on'); setTimeout(() => b.classList.remove('on'), 150); return; }
      b.classList.add('on'); press(n, true);
    });
    const up = e => {
      if (STICKY[n] && !plain && held[n]) {   // let go: used while held -> up; else it waits for the next key
        e.preventDefault(); const used = held[n].used; delete held[n];
        if (used) { b.classList.remove('on'); press(n, false); } else sticky.add(n);
        return;
      }
      if ((!plain && (STICKY[n] || TAPKEY[n])) || !b.classList.contains('on')) return;
      if (fRow && /^F\d+$/.test(n)) setTimeout(() => setFRow(false), 0);   // an F key from the 文字 face: the digits again
      e.preventDefault(); b.classList.remove('on'); press(n, false);
      // SFT LOCK goes up with the key (left down alone a moment, MZ-1Z001 takes it as pressed again: the lock went off)
      if (sticky.has('SFT LOCK')) { sticky.delete('SFT LOCK'); press('SFT LOCK', false); $('osk').querySelectorAll('.k.on').forEach(k => { if (k.dataset.n === 'SFT LOCK') k.classList.remove('on'); }); }
      if (sticky.size) setTimeout(() => { for (const s of sticky) press(s, false); sticky.clear(); $('osk').querySelectorAll('.k.on').forEach(k => { if (STICKY[k.dataset.n]) k.classList.remove('on'); }); }, 80);
    };
    b.dataset.n = n;
    b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('lostpointercapture', up);
    b.addEventListener('contextmenu', e => e.preventDefault());
    return b;
  }
  // iPhone: a long press or quick taps on the keys bring up the text-selection bar, the magnifier or the callout menu,
  //   and two quick taps zoom.  Pointer events (which the keys use) still come when the touch events are cancelled.
  const noTouchDefault = sel => e => { if (e.target.closest && e.target.closest(sel) && e.cancelable) e.preventDefault(); };
  for (const [id, sel] of [['osk', '.k, .dpad, .side.editing'], ['screenWrap', '*']]) {   // .side.editing: the gaps between the keys being edited too
    const el = $(id);
    el.addEventListener('touchstart', noTouchDefault(sel), { passive: false });
    el.addEventListener('touchend', noTouchDefault(sel), { passive: false });
    el.addEventListener('touchmove', noTouchDefault(sel), { passive: false });
    el.addEventListener('contextmenu', e => e.preventDefault());
    el.addEventListener('selectstart', e => e.preventDefault());
    el.addEventListener('gesturestart', e => e.preventDefault());
  }
  // the demos (the author's own games, in demo/): one list; the pictures in the strip are made from it (img/demo/, taken by tools/demo_thumbs.js).
  //   To add a demo: put the file in demo/, a line here, and run the tool for its picture
  //   (2026-12-10, the author: a new version of a demo just replaces its file) ver: the version shown on its card (optional);
  //   ids: its game ids (MZ.gameId), the newest first.  A new version nearly always has a new id (the id is made from the
  //   program's first 4 KB and its name): put the new one at the front and keep the old ones.  The author's pad (PAD_PRESETS,
  //   under any of them), the player's own pad and settings and 続きから know the versions by these
  const DEMOS = [
    { disk: 'demo/XELABLADE.d88', name: 'XELA BLADE.d88', title: 'XELA BLADE', img: 'xela', ids: ['gdab811b8'] },
    { disk: 'demo/WIREGATE.d88', name: 'WIREGATE.d88', title: 'WIREGATE', img: 'wiregate', ids: ['gc9d8824f'] },
    { disk: 'demo/LIMITOVER.d88', name: 'LIMIT OVER.d88', title: 'LIMIT OVER', img: 'limitover', ids: ['g835734b9'] },
    { disk: 'demo/LIEBEL.d88', name: 'リーベル戦記.d88', title: 'リーベル戦記', img: 'liebel', ids: ['g2c333eaf'] },
    { tape: 'demo/TANUKI_TUMBLE.mzt', name: 'TANUKI_TUMBLE.mzt', title: 'TANUKI TUMBLE', img: 'tanuki', monitor: 'color', ids: ['g260336d9'] },
    { tape: 'demo/ZEROLINE.mzt', name: 'ZEROLINE.mzt', title: 'ZEROLINE', img: 'zeroline', monitor: 'color', ver: 'V0.39', ids: ['g68f1e0eb', 'g8ded1d83'] },
    { tape: 'demo/HAKOYA.mzt', name: 'HAKOYA.mzt', title: 'HAKOYA', img: 'hakoya', model: 'mz80k', ids: ['g1748e885'] },
    { tape: 'demo/STARFORT.mzt', name: 'STARFORT.mzt', title: 'STAR FORT', img: 'starfort', model: 'mz700', ver: 'V1.00', ids: ['g19958433'] },
    { tape: 'demo/STARFORT80K.mzt', name: 'STARFORT80K.mzt', title: 'STAR FORT', img: 'starfort80k', model: 'mz80k', ver: 'V1.01', ids: ['g8fc36364', 'ga2ce6347'] },
  ];
  const demoOf = id => (id && DEMOS.find(d => d.ids && d.ids.includes(id))) || null;   // the demo a game id belongs to
  const demoIds = id => { const d = demoOf(id); return d ? d.ids : id ? [id] : []; };   // that id and its other versions
  // a game of an older or newer version of a demo starts: the player's own pad and settings kept under another version are
  //   copied to it once (so a new version keeps them), unless it has its own already
  function demoCarry(id) {
    const ids = demoIds(id); if (ids.length < 2) return;
    for (const [get, put] of [[padStore, padSave], [gsAll, gsSave]]) {
      const o = get(); if (o[id]) continue;
      const from = ids.find(x => x !== id && o[x]); if (from) { o[id] = JSON.parse(JSON.stringify(o[from])); put(o); }
    }
  }
  // ---- the keys of the "ゲーム" pane, for each game (2026-11-29) ----
  //   A profile: { num: true/false (the pad sends the ten-key 8 2 4 6 / the arrows; absent = the setting),
  //   pad: 'wheel' (default) / 'cross' (four buttons, no diagonals) / 'lr' (two buttons, left and right only) / 'none', rows: [[key, ...], ...] }
  //   where a key is an MZ key name (KEYS.NAMES) or { k: name, l: label, w: width }.  Which is used: the player's own (kept in
  //   this browser) > the author's (PAD_PRESETS, by the game's id: MZ.gameId, from the program as the IPL read it) > PAD_DEFAULT
  // (2026-12-01, the author: games do not need BREAK; it is on the 文字 face)
  // (2026-12-01, the author: games need SHIFT, not BREAK)
  const PAD_DEFAULT = { rows: [[{ k: 'SPACE', w: 2 }, 'CR'], ['1', '2', '3', '4', '5'], ['Z', 'X', { k: 'SHIFT', w: 2 }]] };
  // the MZ-80K / MZ-1200 (2026-12-10, the author: its games move with the digit keys 8 2 4 6 and decide with SPACE, Z, X);
  //   the MZ-700 the same buttons, its directions on its own cursor keys (the author, 2026-12-10)
  const PAD_DEFAULT_80K = { rows: [[{ k: 'SPACE', w: 2 }, 'Z', 'X'], ['CR', { k: 'SHIFT', w: 2 }]] };
  // the keys the pad's directions send: the ten-key 8 2 4 6 (the MZ-80K / 700: the digit keys 8 2 4 6, they have no ten-key) or the arrows
  //   (a game's keys may name its own: dirs: { u, d, l, r }, e.g. WASD when its cursor keys cannot go every diagonal; 2026-12-12)
  const dirKeys = () => padProfile().p.dirs || (padNum() ? (isK() ? { u: '8', d: '2', l: '4', r: '6' } : { u: 'テ8', d: 'テ2', l: 'テ4', r: 'テ6' }) : { u: '↑', d: '↓', l: '←', r: '→' });
  const numName = () => isK() ? '数字キー' : 'テンキー';
  const PAD_PRESETS = {   // the author's own games (2026-11-29, the author's choice): the pad sends the ten-key in all of them
    // (2026-12-05, checked against what each game reads: one button per action; XELA BLADE fires on SPACE, CR, X and ten-key 9 alike,
    //   リーベル戦記 decides on SPACE, CR, Z and ten-key 0 alike, so the second 撃つ (CR) and the unlabelled CR / テ0 went)
    // (2026-12-05, the author's layout: 撃つ 2 x 2 cells from the third column, ⏸ at the right end of the first row, no P)
    gdab811b8: { name: 'XELA BLADE', num: true, keys: [{ k: 'SPACE', l: '撃つ', c: 2, r: 0, w: 2, h: 2 }, { k: 'PAUSE', c: 4, r: 0, w: 1, h: 1 }] },
    // (2026-12-05, the author's layout: ⏸ at column 1 of row 1; 取り消し in columns 2-3 and 決定 in columns 4-5 of row 2, each 2 x 1 cells)
    g2c333eaf: { name: 'リーベル戦記', num: true, pad: 'cross', keys: [{ k: 'PAUSE', c: 0, r: 0, w: 1, h: 1 }, { k: 'テ5', l: '取り消し', c: 1, r: 1, w: 2, h: 1 }, { k: 'SPACE', l: '決定', c: 3, r: 1, w: 2, h: 1 }] },
    // (2026-12-05, the author: the same layout as XELA BLADE; no P, no 音 (Z))
    gc9d8824f: { name: 'WIREGATE', num: true, keys: [{ k: 'SPACE', l: '撃つ', c: 2, r: 0, w: 2, h: 2 }, { k: 'PAUSE', c: 4, r: 0, w: 1, h: 1 }] },
    // a race: left / right only, so a finger a little off does not press up / down too (RACE041, as RACE038: it reads accelerate = SPACE, Z, up;
    //   brake = X, down; steer = left / right, ten-key 4 / 6; its title says "SPACE/Z ACCEL  X BRAKE")
    // (2026-12-05, the author's layout: ブレーキ in column 3, アクセル in column 4, each 1 x 2 cells, ⏸ at the right end of row 1; no P)
    g835734b9: { name: 'LIMIT OVER', num: true, pad: 'lr', keys: [{ k: 'X', l: 'ブレーキ', c: 2, r: 0, w: 1, h: 2 }, { k: 'SPACE', l: 'アクセル', c: 3, r: 0, w: 1, h: 2 }, { k: 'PAUSE', c: 4, r: 0, w: 1, h: 1 }] },
    // TANUKI TUMBLE (the demo tape): it reads left / right / up (vine) / down (kick) from the arrows or the ten-key 4 6 8 2, jump = SPACE
    //   or ten-key 0; four buttons (no diagonals) so a walk does not climb or kick by mistake (2026-12-05)
    // (2026-12-05, the author's layout: ⏸ at column 5 of row 1; 蹴る (= down, ten-key 2) in columns 1-2 and ジャンプ in columns 3-4 of row 2, each 2 x 1)
    g260336d9: { name: 'TANUKI TUMBLE', num: true, pad: 'cross', keys: [{ k: 'PAUSE', c: 4, r: 0, w: 1, h: 1 }, { k: 'テ2', l: '蹴る', c: 0, r: 1, w: 2, h: 1 }, { k: 'SPACE', l: 'ジャンプ', c: 2, r: 1, w: 2, h: 1 }] },
    // ZEROLINE (the demo tape): it reads the arrows or the ten-key 8 2 4 6 (eight ways), fire = SPACE or Z, sweep = X (6 = sound, left out)
    //   (2026-12-05, drafted from the game's own help text; layout as XELA BLADE plus 一掃 under 撃つ)
    g68f1e0eb: { name: 'ZEROLINE', num: true, keys: [{ k: 'SPACE', l: '撃つ', c: 2, r: 0, w: 2, h: 2 }, { k: 'X', l: '一掃', c: 2, r: 2, w: 2, h: 1 }, { k: 'PAUSE', c: 4, r: 0, w: 1, h: 1 }] },   // V0.39 (V0.36 was g8ded1d83: DEMOS ids)
    // HAKOYA (the demo tape, MZ-80K): it reads the cursor keys, the digit keys 8 2 4 6, WASD and IJKL; undo = U or Z, retry = R,
    //   the course on the title = 1 / 2 / 3 (SPACE = 1).  Four buttons (no diagonals): a box pushed one way at a time
    //   (2026-12-11, drafted from the game's README; the author may move them)
    g1748e885: { name: 'HAKOYA', num: true, pad: 'cross', keys: [{ k: 'SPACE', l: '決定', c: 2, r: 0, w: 2, h: 1 }, { k: 'PAUSE', c: 4, r: 0, w: 1, h: 1 }, { k: 'Z', l: '戻す', c: 0, r: 1, w: 2, h: 1 }, { k: 'R', l: 'やり直し', c: 2, r: 1, w: 2, h: 1 }] },
    // STAR FORT (the demo tape, MZ-700): it moves with WASD or the cursor keys (the pad sends the cursor keys: no num), shot = Z / J / SPACE
    //   (held = rapid fire; SPACE also starts the game and skips the songs), missile up / down = X / K
    //   (2026-12-11, drafted from the game's README; layout as ZEROLINE; the author may move them)
    // STAR FORT for MZ-80K (the demo tape): it moves with WASD, IJKL or the cursor keys; shot = SPACE / Z, missile up / down = N / C / X,
    //   sound select on the title = 2 (V1.01; V1.00 was ga2ce6347: DEMOS ids).  The MZ-80K's cursor keys share one SHIFT (↑ = SHIFT ↓, ← = SHIFT →), so they cannot go up-right
    //   or down-left: the pad sends W A S D (dirs).  Layout as the MZ-700 version (2026-12-12)
    g8fc36364: { name: 'STAR FORT (MZ-80K)', num: false, dirs: { u: 'W', d: 'S', l: 'A', r: 'D' }, keys: [{ k: 'SPACE', l: '撃つ', c: 2, r: 0, w: 2, h: 2 }, { k: 'N', l: 'ミサイル', c: 2, r: 2, w: 2, h: 1 }, { k: 'PAUSE', c: 4, r: 0, w: 1, h: 1 }] },
    g19958433: { name: 'STAR FORT', num: false, keys: [{ k: 'SPACE', l: '撃つ', c: 2, r: 0, w: 2, h: 2 }, { k: 'X', l: 'ミサイル', c: 2, r: 2, w: 2, h: 1 }, { k: 'PAUSE', c: 4, r: 0, w: 1, h: 1 }] },
  };
  const PADKEY = 'mz2k-pads';
  const padStore = () => { try { return JSON.parse(localStorage.getItem(PADKEY) || '{}'); } catch (e) { return {}; } };
  const padSave = o => { try { localStorage.setItem(PADKEY, JSON.stringify(o)); } catch (e) { /* ignore */ } };
  let padId = null, padEdit = false;
  function padProfile() {
    const own = padId && padStore()[padId];
    if (own) return { p: own, from: 'own' };
    const pre = demoIds(padId).map(x => PAD_PRESETS[x]).find(Boolean);   // (a version's preset serves its other versions)
    if (pre) return { p: pre, from: 'author' };
    return { p: isK() ? PAD_DEFAULT_80K : PAD_DEFAULT, from: 'default' };
  }
  const padKey = k => typeof k === 'string' ? { k } : k;
  //   (the MZ-700: the arrows unless a game's keys say num; the setting is about the MZ-2000's ten-key)
  const padNum = () => { const n = padProfile().p.num; return n === undefined ? !is700() && set.padNum !== false : n; };

  // ---- an external game controller (USB / Bluetooth pad, the Gamepad API; 2026-12-05) ----
  //   The directions and buttons follow the "ゲーム" pane's profile of the game (padProfile: the player's own > the author's > standard), see
  //   gamepad.js.  Own button map (set.gpMap: { 0: key name, ... }) goes over it.  The keys go in their own set (gpad), so the PC's keyboard
  //   and the screen keyboard still work at the same time.  Not read while paused or while a dialog is open; let go when the tab is hidden
  //   (the browser stops giving the pad then) or the pad is unplugged.  Start = pause / resume.
  const PADBTN = [[0, 'A'], [1, 'B'], [2, 'X'], [3, 'Y'], [4, 'L1'], [5, 'R1']];
  let gpNames = [], gpStart = false, gpSave = false, gpLoad = false;
  function padRelease() { if (gpad.size) { gpad.clear(); syncKeys(); } gpStart = gpSave = gpLoad = false; }
  window.mzPadPlan = () => padPlan();   // (for looking inside from the console and the tests)
  function padPlan() {
    const prof = padProfile(), n = padNum();
    return MZGAMEPAD.plan(padCells(prof.p), prof.p.pad || 'wheel', dirKeys(), prof.from === 'default', set.gpMap);
  }
  function pollPad() {
    if (!navigator.getGamepads || !window.MZGAMEPAD) return;
    const pads = [...navigator.getGamepads()];
    if (!pads.some(p => p && p.connected)) { if (gpad.size) padRelease(); return; }
    if (!mz || document.hidden || !$('dlg').hidden) { padRelease(); return; }
    const r = MZGAMEPAD.read(pads, padPlan());
    const dbg = $('gpDebug'); if (dbg && dbg.offsetParent) dbg.textContent = pads.filter(p => p && p.connected).map(p => p.mapping + ' btn[' + p.buttons.map((b, i) => b.pressed ? i : '').filter(x => x !== '') + '] axes[' + p.axes.map(a => a.toFixed(2)) + ']').join(' | ');
    if (r.start && !gpStart) togglePause();
    gpStart = r.start;
    // Select + L1 / R1: quick save / load (on the press; the load without a question: two buttons held is no slip)
    if (r.save && !gpSave && running) saveSlot('q');
    if (r.load && !gpLoad && running) loadSlot('q');
    gpSave = r.save; gpLoad = r.load;
    const want = new Set(); if (!paused) for (const n of r.keys) if (nameToRB[n] !== undefined) want.add(nameToRB[n]);
    let ch = want.size !== gpad.size; for (const rb of want) if (!gpad.has(rb)) ch = true;
    if (ch) { gpad.clear(); for (const rb of want) gpad.add(rb); syncKeys(); }
  }
  // the screen kept on (2026-12-05): with a pad nobody touches the screen, and the phone / PC dims and locks it in the middle
  //   of a game.  Asked for while a pad is connected, the MZ runs (not paused) and the page is in view; the browser lets
  //   it go by itself when the page is hidden.  (Screen Wake Lock: Chrome, Edge, Safari 16.4+; elsewhere nothing happens)
  let wake = null, wakeBusy = false;
  async function wakeSync() {
    if (!navigator.wakeLock || wakeBusy) return;
    const want = !!(gpNames.length && running && !paused && !document.hidden);
    if (want === !!wake) return;
    wakeBusy = true;
    try {
      if (want) { const w = await navigator.wakeLock.request('screen'); w.addEventListener('release', () => { if (wake === w) { wake = null; wakeSync(); } }); wake = w; }
      else { const w = wake; wake = null; await w.release(); }
    } catch (e) { /* not allowed now (battery saver ...): the next change asks again */ }
    wakeBusy = false;
    const now = !!(gpNames.length && running && !paused && !document.hidden);
    if (now !== !!wake) setTimeout(wakeSync, now ? 5000 : 0);   // changed meanwhile, or refused: again (refused: in a while)
  }
  document.addEventListener('visibilitychange', wakeSync);
  function padStatus() {
    const el = $('gpStatus'); if (!el) return;
    el.textContent = gpNames.length ? '接続中: ' + gpNames.join(' / ') : '未接続(パッドをつないで、どれかのボタンを押すと見つかります)';
  }
  window.addEventListener('gamepadconnected', e => { gpNames = [...new Set([...gpNames, e.gamepad.id.replace(/\s*\(.*$/, '').slice(0, 40)])]; padStatus(); flash('ゲームパッド接続: ' + e.gamepad.id.slice(0, 40)); wakeSync(); });
  window.addEventListener('gamepaddisconnected', e => {
    gpNames = [...navigator.getGamepads()].filter(p => p && p.connected && p.index !== e.gamepad.index).map(p => p.id.replace(/\s*\(.*$/, '').slice(0, 40));
    padRelease(); padStatus(); flash('ゲームパッド切断'); wakeSync();
  });
  (function padUi() {   // 設定: which key each button sends (the default follows the game)
    const box = $('gpMap'); if (!box) return;
    const names = ['SPACE', 'CR', 'Z', 'X', 'C', 'V', 'P', 'SHIFT', 'テ0', 'テ5', 'テ9', '1', '2', '3', '4', '5', 'F1', 'F2'];
    for (const [i, nm] of PADBTN) {
      const lb = document.createElement('label'), sel = document.createElement('select');
      sel.innerHTML = '<option value="">ゲームに合わせる</option><option value="-">なし</option>' + names.map(n => '<option>' + n + '</option>').join('');
      sel.value = set.gpMap && i in set.gpMap ? (set.gpMap[i] || '-') : '';
      sel.addEventListener('change', () => {
        const m = Object.assign({}, set.gpMap); if (sel.value === '') delete m[i]; else m[i] = sel.value === '-' ? '' : sel.value;
        set.gpMap = Object.keys(m).length ? m : undefined; saveSet();
      });
      lb.append(nm + ' ', sel); box.appendChild(lb);
    }
  })();
  // ---- each game's own settings (2026-12-05, the user's choice from the proposals): モニタ, 走査線, ドットの形, 速さ and the
  //   pad's buttons, kept for one game (by MZ.gameId, as the "ゲーム" pane's keys) in localStorage (mz2k-game-settings).
  //   When that game starts they are put on, and a note says so; when another program runs, the player's own come back.
  //   While they are on, what is changed among them is kept for the game, not as the player's own (saveSet keeps gsBase).
  //   設定: このゲームの設定として覚える / 忘れる.  Not the 機種 (changing it starts the machine again)
  const gsAll = () => { try { return JSON.parse(localStorage.getItem(GSKEY) || '{}'); } catch (e) { return {}; } };
  const gsSave = o => { try { localStorage.setItem(GSKEY, JSON.stringify(o)); } catch (e) { /* ignore */ } };
  const gsNow = () => ({ monitor: set.monitor, scan: set.scan, dots: !!set.dots, speed, gpMap: set.gpMap ? Object.assign({}, set.gpMap) : undefined });
  function gsTouched() { const a = gsAll(); a[gsId] = gsNow(); gsSave(a); }
  function gpMapShow() {
    const sels = $('gpMap') ? [...$('gpMap').querySelectorAll('select')] : [];
    sels.forEach((sel, k) => { const i = PADBTN[k][0]; sel.value = set.gpMap && i in set.gpMap ? (set.gpMap[i] || '-') : ''; });
  }
  function gsPut(v) {   // through the controls' own handlers, so that the screen, the sound and the pad follow
    gsApplying = true;
    const pick = (id, val) => { const e = $(id); if (val !== undefined && e.value !== String(val)) { e.value = String(val); e.dispatchEvent(new Event('change')); } };
    pick('monitor', v.monitor); pick('scan', v.scan); pick('speed', v.speed);
    if ($('dots').checked !== !!v.dots) { $('dots').checked = !!v.dots; $('dots').dispatchEvent(new Event('change')); }
    set.gpMap = v.gpMap ? Object.assign({}, v.gpMap) : undefined; gpMapShow();
    gsApplying = false;
  }
  function gsSwitch(id) {
    if (gsId) { const base = gsBase; gsId = null; gsPut(base); gsBase = null; saveSet(); }
    const rec = id && gsAll()[id];
    if (rec) {
      gsBase = gsNow(); gsId = id; gsPut(rec);
      flash('このゲーム用に覚えた設定にしました(' + gsWhat(rec) + ')');
    }
    gsShow();
  }
  const gsWhat = v => [{ color: 'カラー', green: 'グリーン' }[v.monitor], v.scan && v.scan !== 'off' ? '走査線 ' + { weak: '弱', strong: '強' }[v.scan] : '', v.dots ? '正方形のドット' : '',
    v.speed && v.speed !== 1 ? '×' + v.speed : '', v.gpMap ? 'パッドのボタン' : ''].filter(Boolean).join('・');
  function gsShow() {
    const id = mz && mz.gameId, note = $('gsNote'); if (!note) return;
    $('gsKeep').hidden = !id || gsId === id; $('gsForget').hidden = !(id && gsId === id);
    note.textContent = !id ? 'ゲームが動いていないので、ゲームごとの設定は使えません(ゲームを始めると覚えられます)。'
      : gsId === id ? softName() + ' 用に覚えた設定を使っています(' + (gsWhat(gsNow()) || '初めのまま') + ')。ここで変えた分も、このゲーム用に覚えます。'
      : 'モニタ・走査線・ドットの形・速さ・パッドのボタンを、' + softName() + ' 用に覚えられます。';
  }
  $('gsKeep').addEventListener('click', () => {
    const id = mz && mz.gameId; if (!id) return;
    const a = gsAll(); a[id] = gsNow(); gsSave(a);
    gsBase = gsNow(); gsId = id; gsShow(); flash('今の設定を、このゲーム用に覚えました');
  });
  $('gsForget').addEventListener('click', () => {
    const id = gsId; if (!id) return;
    const a = gsAll(); delete a[id]; gsSave(a);
    const base = gsBase; gsId = null; gsPut(base); gsBase = null; saveSet(); gsShow(); flash('このゲーム用の設定を忘れて、いつもの設定に戻しました');
  });
  // the key area is a grid of PAD_C columns x PAD_R rows (2026-12-03, the author: the number and the size of the keys free, in the
  //   space there is).  A key: { k, l, c, r, w, h } (column, row, width, height in cells; k 'PAUSE' = the ⏸ key).  The older profiles
  //   (rows: [[key, ...], ...], a key's w = its share of the row) are turned into cells when they are read, ⏸ at the end of the last row.
  const PAD_C = 5, PAD_R = 4;
  function padCells(p) {
    if (p.keys) return p.keys.map(k => Object.assign({}, k));
    const out = [], rows = p.rows.slice(0, PAD_R).map(r => r.map(padKey));
    const share = (ws, total) => {   // each at least 1 cell, the rest by the largest remainders; sums to total
      const sum = ws.reduce((x, y) => x + y, 0), q = ws.map(w => Math.max(1, Math.floor(w / sum * total)));
      let left = total - q.reduce((x, y) => x + y, 0);
      const rem = ws.map((w, i) => [w / sum * total - Math.floor(w / sum * total), i]).sort((x, y) => y[0] - x[0]);
      for (let i = 0; left > 0; i = (i + 1) % rem.length, left--) q[rem[i][1]]++;
      for (; left < 0; left++) q[q.indexOf(Math.max(...q))]--;
      return q;
    };
    let pause = { k: 'PAUSE' }, pr = Math.max(0, rows.length - 1);
    if (rows.length && rows[pr].length >= PAD_C) { if (rows.length < PAD_R) { rows.push([]); pr++; } else pause = null; }
    if (!rows.length) rows.push([]);
    rows.forEach((row, r) => {
      const items = row.slice(); if (pause && r === pr) items.push(pause);
      if (!items.length) return;
      const ws = items.map(k => k === pause ? 1 : (k.w || 1)), q = items.length === 1 && items[0] === pause ? [1] : share(ws, PAD_C);
      let c = 0;
      items.forEach((k, i) => { out.push({ k: k.k, l: k.l, c, r, w: q[i], h: 1 }); c += q[i]; });
    });
    return out.map(k => { if (k.l === undefined) delete k.l; return k; });
  }
  const padFits = (keys, skip, c, r, w, h) => c >= 0 && r >= 0 && c + w <= PAD_C && r + h <= PAD_R &&
    !keys.some((o, i) => i !== skip && c < o.c + o.w && o.c < c + w && r < o.r + o.h && o.r < r + h);
  function padSetOwn(fn) {   // change this game's own profile (made from what is used now)
    if (!padId) return;
    const st = padStore(), cur = JSON.parse(JSON.stringify(padProfile().p));
    delete cur.name; cur.keys = padCells(cur); delete cur.rows; fn(cur); st[padId] = cur; padSave(st);
    rebuildOsk();
  }
  function rebuildOsk() { const sh = $('osk').classList.contains('show'); buildOsk(); $('osk').classList.toggle('show', sh); }
  // a button of the edit mode (2026-12-05, the author: on iPhone the keys hardly answered and the page behind moved):
  //   one finger (or the mouse) at a time, followed by its pointerId (not hasPointerCapture, which a browser may answer
  //   false for a touch); a tap = up within 10 px, a drag = more (o.move while it goes, o.drop at the end), a cancel = nothing
  function padTouch(el, o) {
    let id = null, sx = 0, sy = 0, drag = false;
    el.addEventListener('pointerdown', e => {
      if (id !== null || (e.pointerType === 'mouse' && e.button !== 0)) return;
      e.preventDefault(); id = e.pointerId; sx = e.clientX; sy = e.clientY; drag = false;
      try { el.setPointerCapture(id); } catch (x) { /* no capture: the moves still come while the finger is on it */ }
    });
    el.addEventListener('pointermove', e => {
      if (e.pointerId !== id) return;
      e.preventDefault();
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (!drag && Math.hypot(dx, dy) < 10) return;
      drag = true; if (o.move) o.move(dx, dy);   // a ＋ does not move: a finger that slid away from it is no tap
    });
    const fin = (e, ok) => {
      if (e.pointerId !== id) return;
      id = null; try { el.releasePointerCapture(e.pointerId); } catch (x) { /* ignore */ }
      if (o.end) o.end();
      if (!ok) return;
      e.preventDefault();
      if (!drag) o.tap(); else if (o.drop) o.drop(e.clientX - sx, e.clientY - sy);
    };
    el.addEventListener('pointerup', e => fin(e, true)); el.addEventListener('pointercancel', e => fin(e, false));
    el.addEventListener('contextmenu', e => e.preventDefault());
  }
  // the key picker (edit mode): an MZ key, a label, or take the button away
  function padPick(title, cur, done, size) {   // size: { w, h, ok(w, h) } -> the width and height can be changed too
    const box = document.createElement('div'); box.id = 'padPick';
    const names = []; KEYS.NAMES.forEach(r => r.forEach(n => { if (n && !names.includes(n)) names.push(n); }));
    for (const n in (KEYS.COMBO || {})) names.push(n);   // (the MZ-80K's ↑ ← CLR INST)
    names.unshift('PAUSE');
    box.innerHTML = '<div class="box"><p></p><div class="grid"></div><label>ボタンの文字 <input type="text" maxlength="6"></label><div class="szs"></div><div class="btns"></div></div>';
    box.querySelector('p').textContent = title;
    let pick = cur ? cur.k : null, w = size ? size.w : 1, h = size ? size.h : 1;
    const grid = box.querySelector('.grid'), inp = box.querySelector('input');
    inp.value = cur && cur.l ? cur.l : ''; inp.placeholder = '(キーの名前)';
    for (const n of names) {
      const b = document.createElement('button'); b.textContent = n === 'PAUSE' ? '⏸ 一時停止' : n; if (n === pick) b.className = 'on';
      b.addEventListener('click', () => { pick = n; grid.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); });
      grid.appendChild(b);
    }
    if (size) {   // the width and the height, in cells (a button that would not fit is dimmed)
      const szs = box.querySelector('.szs'), upd = [];
      const row = (name, get, set1, max) => {
        const d = document.createElement('div'); d.className = 'sz'; const t = document.createElement('span'); t.textContent = name;
        const mn = document.createElement('button'), v = document.createElement('b'), pl = document.createElement('button');
        mn.textContent = '−'; pl.textContent = '＋';
        const refresh = () => { v.textContent = get(); mn.disabled = get() <= 1; pl.disabled = get() >= max || !size.ok(name === '幅' ? w + 1 : w, name === '高さ' ? h + 1 : h); };
        mn.addEventListener('click', () => { set1(get() - 1); upd.forEach(f => f()); });
        pl.addEventListener('click', () => { set1(get() + 1); upd.forEach(f => f()); });
        upd.push(refresh); d.append(t, mn, v, pl); szs.appendChild(d); refresh();
      };
      row('幅', () => w, v => { w = v; }, PAD_C); row('高さ', () => h, v => { h = v; }, PAD_R);
    }
    const btns = box.querySelector('.btns');
    const add = (t, f) => { const b = document.createElement('button'); b.textContent = t; b.addEventListener('click', () => { box.remove(); f(); }); btns.appendChild(b); };
    if (cur) add('このボタンを消す', () => done(null));
    add('やめる', () => {});
    add('決める', () => { if (pick) done(Object.assign({ k: pick }, inp.value.trim() ? { l: inp.value.trim() } : {}, size ? { w, h } : {})); });
    // the page behind stays still (2026-12-05, iPhone): a finger on the dark backdrop moves nothing, and the list of keys
    //   scrolls inside the window without carrying the page along when it reaches its end
    const inner = box.querySelector('.box');
    box.addEventListener('touchmove', e => {
      if (!e.cancelable) return;
      if (!inner.contains(e.target) || inner.scrollHeight <= inner.clientHeight + 1) { if (!(e.target.closest && e.target.closest('input'))) e.preventDefault(); }
    }, { passive: false });
    box.addEventListener('gesturestart', e => e.preventDefault());
    document.body.classList.add('pickOpen');
    new MutationObserver((m, ob) => { if (!box.isConnected) { document.body.classList.remove('pickOpen'); ob.disconnect(); } }).observe(document.body, { childList: true });
    document.body.appendChild(box);
  }

  let kanaLabels = false;   // keyEl makes character keys (chLabel) while this is on
  // the 文字 face's F row: shown in place of the digits; the labels: the DEF KEY texts at 1240h (each to 0Dh, 7Fh = CR)
  //   when a 2K BASIC runs (0000h is its JP 1303h) and that memory reads as 10 such texts, else none
  let fRow = false;
  function fkTexts() {
    if (!mz || mz.ram[0] !== 0xc3 || mz.ram[1] !== 0x03 || mz.ram[2] !== 0x13) return null;   // the 2K BASICs: 0000h JP 1303h
    const out = []; let a = 0x1240;
    for (let i = 0; i < 10; i++) {
      let t = '';
      for (;;) { const c = mz.ram[a++]; if (c === 0x0d) break; if (a > 0x12e0 || t.length > 16 || !(c === 0x7f || (c >= 0x20 && c < 0x7f))) return null; t += c === 0x7f ? '↵' : String.fromCharCode(c); }
      out.push(t);
    }
    return out;
  }
  function setFRow(on) {
    fRow = on;
    const kp = $('osk'), fl = kp.querySelector('.frow'), dl = kp.querySelector('.drow'); if (!fl || !dl) return;
    fl.style.display = on ? '' : 'none'; dl.style.display = on ? 'none' : '';
    kp.querySelectorAll('.k').forEach(k => { if (k.dataset.n === 'Fn') k.classList.toggle('on', on); });
    if (on) {   // each text squeezed sideways to fit its key when longer ("DEF KEY(")
      const t = fkTexts();
      fl.querySelectorAll('.k').forEach((k, i) => {
        const sm = k.querySelector('small'); if (!sm) return;
        sm.textContent = t ? t[i].trim() || '\u00a0' : '\u00a0'; sm.style.transform = '';
        const room = k.clientWidth - 4, w = sm.scrollWidth; if (w > room && room > 0) sm.style.transform = 'scaleX(' + (room / w).toFixed(3) + ')';
      });
    }
  }
  function line(keys) { const d = document.createElement('div'); d.className = 'line'; for (const k of keys) d.appendChild(Array.isArray(k) ? keyEl(k[0], k[1], k[2]) : keyEl(k)); return d; }
  function buildOsk() {
    const box = $('osk'); box.innerHTML = ''; fRow = false;
    const tabs = document.createElement('div'); tabs.className = 'tabs';
    const panes = {};
    const tabBtn = (id, label) => { const t = document.createElement('button'); t.textContent = label; t.addEventListener('click', () => { for (const k in panes) panes[k].classList.toggle('show', k === id); tabs.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === t)); }); tabs.appendChild(t); return t; };
    const t1 = tabBtn('pad', 'ゲーム');
    // (2026-12-04) a mouse PC gets one face laid out as the real MZ-2000 keyboard (実機); a phone or tablet keeps 文字 / 機能
    const k80 = isK();   // the MZ-80K / MZ-1200 / MZ-700 (2026-12-10): its own 文字 / 機能 faces everywhere, no 実機 face yet
    if (!k80) { const tReal = tabBtn('real', '実機'); tReal.classList.add('tabReal'); tReal.addEventListener('click', fillRealGlyphs); }
    // the MZ-2000's third face is the ten-key alone (2026-12-12, the author: its other keys were all on 文字 too)
    const tk = tabBtn('keys', '文字'), tf = tabBtn('fn', k80 ? '機能' : 'テンキー');
    if (!k80) { tk.classList.add('tabTouch'); tf.classList.add('tabTouch'); }
    const prof = padProfile();
    // the explanation is shown only while editing (2026-11-29); a small tag says whose keys these are
    const editWrap = document.createElement('div'); editWrap.className = 'editWrap';
    if (padEdit) {
      const hint = document.createElement('div'); hint.className = 'hint';
      hint.textContent = '編集中: ボタンを押すと、キー・文字・大きさを選べます。ドラッグで動かせます。空いた ＋ でボタンを足します。' +
        (prof.p.dirs ? '十字は ' + ['u', 'l', 'd', 'r'].map(c => prof.p.dirs[c]).join('・') + '。' : { wheel: '十字は ' + (padNum() ? numName() + ' 8・2・4・6' : '矢印キー') + '。', cross: '十字キーは ' + (padNum() ? numName() + ' 8・2・4・6' : '矢印キー') + '。', lr: '左右は ' + (padNum() ? numName() + ' 4・6' : '矢印キー') + '。', none: '' }[prof.p.pad || 'wheel']) + 'このゲームのキー: ' +
        { own: 'あなたの設定', author: '作者のおすすめ' + (prof.p.name ? '(' + prof.p.name + ')' : ''), default: '標準' }[prof.from];
      editWrap.appendChild(hint);
    }
    const tag = document.createElement('span'); tag.className = 'padTag ' + prof.from;
    tag.textContent = { own: 'あなた', author: 'おすすめ', default: '標準' }[prof.from];
    tag.title = 'このゲームの「ゲーム」の面のキー: ' + { own: 'あなたの設定', author: '作者のおすすめ' + (prof.p.name ? '(' + prof.p.name + ')' : ''), default: '標準' }[prof.from];
    if (padId) tabs.appendChild(tag);
    const eb = document.createElement('button'); eb.className = 'padEdit' + (padEdit ? ' on' : ''); eb.textContent = padEdit ? '✓ 編集を終わる' : '✎ 編集';
    eb.title = padId ? 'このゲームの「ゲーム」の面のキーを変える(このブラウザに保存)' : 'ゲームを起動すると、そのゲーム用に変えられます';
    eb.disabled = !padId;
    eb.addEventListener('click', () => { padEdit = !padEdit; rebuildOsk(); });
    tabs.appendChild(eb);
    box.classList.toggle('editing', padEdit);
    box.appendChild(tabs);   // the tabs row on top (the user's choice, 2026-11-29); the edit bar under it while editing
    if (padEdit) {
      const bar = document.createElement('div'); bar.className = 'padbar';
      const sel = document.createElement('select');
      sel.innerHTML = '<option value="">十字: 全体に合わせる(いまは' + (set.arrowNum ? 'テンキー' : '矢印キー') + ')</option><option value="a">十字: 矢印キー</option><option value="n">十字: テンキー</option>';
      sel.value = prof.p.num === undefined ? '' : prof.p.num ? 'n' : 'a';
      sel.addEventListener('change', () => padSetOwn(c => { if (sel.value === '') delete c.num; else c.num = sel.value === 'n'; }));
      bar.appendChild(sel);
      const shp = document.createElement('select');
      shp.innerHTML = '<option value="wheel">形: 十字(ホイール)</option><option value="cross">形: 十字(4 ボタン)</option><option value="lr">形: 左右だけ</option><option value="none">形: なし(ボタンだけ)</option>';
      shp.value = prof.p.pad || 'wheel';
      shp.addEventListener('change', () => padSetOwn(c => { if (shp.value === 'wheel') delete c.pad; else c.pad = shp.value; }));
      bar.appendChild(shp);
      // the pad's size (for every game, the same as in 設定), here too so that it can be set while looking at the pad
      const sz = document.createElement('label'); sz.className = 'padSz';
      sz.title = '十字の大きさ(すべてのゲームで同じ。設定の欄と同じもの)';
      sz.innerHTML = '大きさ <input type="range" min="100" max="168" step="4"> <span></span>';
      const szIn = sz.querySelector('input'), szV = sz.querySelector('span');
      szIn.value = set.padSize; szV.textContent = set.padSize + ' px';
      szIn.addEventListener('input', () => { set.padSize = +szIn.value; szV.textContent = set.padSize + ' px'; padSize(); saveSet(); });
      bar.appendChild(sz);
      // the room left of the pad (2026-12-01, the author: a wheel right at the screen's left edge is hard to hold)
      const lf = document.createElement('label'); lf.className = 'padSz';
      lf.title = '十字の左の空き(すべてのゲームで同じ。設定の欄と同じもの)';
      lf.innerHTML = '左の空き <input type="range" min="0" max="48" step="4"> <span></span>';
      const lfIn = lf.querySelector('input'), lfV = lf.querySelector('span');
      lfIn.value = set.padLeft; lfV.textContent = set.padLeft + ' px';
      lfIn.addEventListener('input', () => { set.padLeft = +lfIn.value; lfV.textContent = set.padLeft + ' px'; padSize(); saveSet(); });
      bar.appendChild(lf);
      if (prof.from === 'own') {
        const rs = document.createElement('button'); rs.textContent = '元に戻す';
        rs.addEventListener('click', () => { const st = padStore(); delete st[padId]; padSave(st); rebuildOsk(); });
        bar.appendChild(rs);
      }
      editWrap.appendChild(bar);
    }
    // the game pane
    const pad = document.createElement('div'); pad.className = 'pane'; panes.pad = pad;
    const pb = document.createElement('div'); pb.className = 'padbox';
    const dp = document.createElement('div'); dp.className = 'dpad';
    dp.innerHTML = '<span class="u" style="left:50%;top:16%">▲</span><span class="d" style="left:50%;top:84%">▼</span><span class="l" style="left:16%;top:50%">◀</span><span class="r" style="left:84%;top:50%">▶</span>';
    let dir = '';
    const dkeys = { u: () => dirKeys().u, d: () => dirKeys().d, l: () => dirKeys().l, r: () => dirKeys().r };
    const setDir = nd => {
      for (const c of 'udlr') { const was = dir.includes(c), now = nd.includes(c); if (was !== now) press(dkeys[c](), now); }
      dir = nd; dp.className = 'dpad' + [...nd].map(c => ' on-' + c).join('');
    };
    const dirAt = e => {
      const r = dp.getBoundingClientRect(), x = e.clientX - (r.left + r.width / 2), y = e.clientY - (r.top + r.height / 2);
      if (Math.hypot(x, y) < r.width * 0.12) return '';
      const a = Math.atan2(y, x) * 180 / Math.PI;   // 0 = right, 90 = down
      const sect = Math.round(a / 45);
      return { 0: 'r', 1: 'dr', 2: 'd', 3: 'dl', 4: 'l', '-4': 'l', '-3': 'ul', '-2': 'u', '-1': 'ur' }[sect];
    };
    let dpDown = false;
    dp.addEventListener('pointerdown', e => { e.preventDefault(); dpDown = true; try { dp.setPointerCapture(e.pointerId); } catch (x) { /* no capture */ } setDir(dirAt(e)); });
    dp.addEventListener('pointermove', e => { if (dpDown) setDir(dirAt(e)); });
    const dup = () => { dpDown = false; setDir(''); };
    dp.addEventListener('pointerup', dup); dp.addEventListener('pointercancel', dup); dp.addEventListener('lostpointercapture', dup);
    const shape = prof.p.pad || 'wheel';
    if (shape === 'wheel') pb.appendChild(dp);
    else if (shape === 'cross') {   // a cross of four buttons: one direction at a time, no diagonals (for menus and maps)
      const cr = document.createElement('div'); cr.className = 'crosspad';
      for (const c of 'udlr') {
        const b = document.createElement('span'); b.className = 'k cr ' + c; b.textContent = { u: '▲', d: '▼', l: '◀', r: '▶' }[c];
        b.addEventListener('pointerdown', e => { e.preventDefault(); try { b.setPointerCapture(e.pointerId); } catch (x) { /* no capture */ } b.classList.add('on'); press(dkeys[c](), true); });
        const up = e => { if (!b.classList.contains('on')) return; e.preventDefault(); b.classList.remove('on'); press(dkeys[c](), false); };
        b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('lostpointercapture', up);
        b.addEventListener('contextmenu', e => e.preventDefault());
        cr.appendChild(b);
      }
      pb.appendChild(cr);
    }
    else if (shape === 'lr') {   // left / right only: two big buttons
      const lr = document.createElement('div'); lr.className = 'lrpad';
      for (const c of 'lr') {
        const b = document.createElement('span'); b.className = 'k lr'; b.textContent = c === 'l' ? '◀' : '▶';
        b.addEventListener('pointerdown', e => { e.preventDefault(); try { b.setPointerCapture(e.pointerId); } catch (x) { /* no capture */ } b.classList.add('on'); press(dkeys[c](), true); });
        const up = e => { if (!b.classList.contains('on')) return; e.preventDefault(); b.classList.remove('on'); press(dkeys[c](), false); };
        b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('lostpointercapture', up);
        b.addEventListener('contextmenu', e => e.preventDefault());
        lr.appendChild(b);
      }
      pb.appendChild(lr);
    }
    const side = document.createElement('div'); side.className = 'side' + (padEdit ? ' editing' : '');
    const cells = padCells(prof.p);
    const place = (el, c, r, w, h) => { el.style.gridColumn = (c + 1) + ' / span ' + w; el.style.gridRow = (r + 1) + ' / span ' + h; };
    side.style.gridTemplateRows = 'repeat(' + (padEdit ? PAD_R : Math.max(0, ...cells.map(k => k.r + k.h))) + ', 52px)';
    cells.forEach((k, ki) => {
      let b;
      if (padEdit) {   // a button that opens the picker (a tap) or moves (a drag) instead of pressing the key
        b = document.createElement('span'); b.className = 'k'; b.textContent = k.k === 'PAUSE' ? '⏸' : (k.l || k.k);
        padTouch(b, {
          move: (dx, dy) => { b.classList.add('drag'); b.style.transform = 'translate(' + dx + 'px,' + dy + 'px)'; },
          end: () => { b.classList.remove('drag'); b.style.transform = ''; },
          drop: (dx, dy) => {
            const rc = side.getBoundingClientRect(), nc = Math.max(0, Math.min(PAD_C - k.w, k.c + Math.round(dx / (rc.width / PAD_C)))), nr = Math.max(0, Math.min(PAD_R - k.h, k.r + Math.round(dy / 52)));
            if ((nc !== k.c || nr !== k.r) && padFits(cells, ki, nc, nr, k.w, k.h)) padSetOwn(c => { c.keys[ki].c = nc; c.keys[ki].r = nr; });
          },
          tap: () => padPick('ボタンを変える', k, nk => padSetOwn(c => { if (!nk) c.keys.splice(ki, 1); else { const o = c.keys[ki]; c.keys[ki] = Object.assign({ c: o.c, r: o.r }, nk); } }),
            { w: k.w, h: k.h, ok: (w, h) => padFits(cells, ki, k.c, k.r, w, h) })
        });
      } else if (k.k === 'PAUSE') {
        b = document.createElement('span'); b.className = 'k pausek'; b.textContent = '⏸'; b.title = '一時停止 / 再開';
        b.addEventListener('pointerdown', e => { e.preventDefault(); togglePause(); });
        b.addEventListener('contextmenu', e => e.preventDefault());
      } else b = keyEl(k.k, k.l, 0, true);
      if (k.k !== 'PAUSE' && k.w === 1 && String(k.l || k.k).length >= 3) b.classList.add('vert');   // 1 cell wide, a long name: written downwards (2026-12-05, the author)
      place(b, k.c, k.r, k.w, k.h); side.appendChild(b);
    });
    if (padEdit) {   // every free cell is a ＋
      for (let r = 0; r < PAD_R; r++) for (let c = 0; c < PAD_C; c++) {
        if (!padFits(cells, -1, c, r, 1, 1)) continue;
        const plus = document.createElement('span'); plus.className = 'k plus'; plus.textContent = '＋'; place(plus, c, r, 1, 1);
        // a tap by pointer events, not 'click': the touch events of the keys are cancelled (no zoom / callout on iPhone),
        //   and a cancelled touchend takes the click away, so a finger on ＋ did nothing (2026-12-05)
        padTouch(plus, { tap: () => padPick('新しいボタン', null, nk => { if (nk) padSetOwn(x => x.keys.push(Object.assign({ c, r }, nk))); },
          { w: 1, h: 1, ok: (w, h) => padFits(cells, -1, c, r, w, h) }) });
        side.appendChild(plus);
      }
    }
    pb.appendChild(side); pad.appendChild(pb); box.appendChild(pad);
    if (k80) { (is700() ? buildOsk700 : buildOsk80)(box, panes, line); if (padEdit) box.insertBefore(editWrap, tabs.nextSibling); t1.click(); showPause(); return; }
    // the letters, digits and symbols (up to 10 keys a row), with their kana small; above them TAB, the arrows, CLR, BREAK
    const kp = document.createElement('div'); kp.className = 'pane kbPane'; panes.keys = kp;
    // the top row (2026-12-02, the author: BASIC needs SHIFT + BREAK and SHIFT + CLR, so these are on this face too;
    //   DEL between CLR and BREAK, TAB moved to the bottom row).  F (2026-12-02, the author): the digits' row becomes
    //   F1-F10 until one of them is pressed, each with what it types small (the 2K BASICs' DEF KEY texts)
    kp.appendChild(line([['Fn', 'F'], '↑', '↓', '←', '→', 'CLR', 'DEL', ['BREAK', 'BREAK', 1.4]]));
    const fl = line(['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10']); fl.classList.add('frow'); fl.style.display = 'none';
    fl.querySelectorAll('.k').forEach(k => { k.classList.add('two'); const sm = document.createElement('small'); sm.className = 'kn fk'; sm.textContent = '\u00a0'; k.appendChild(sm); });
    kp.appendChild(fl);
    kanaLabels = true;
    const dl = line(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']); dl.classList.add('drow'); kp.appendChild(dl);
    kp.appendChild(line(['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P']));
    kp.appendChild(line(['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', ';']));
    kp.appendChild(line(['Z', 'X', 'C', 'V', 'B', 'N', 'M', ',', '.', '/']));
    const sr = line(['-', '^', '\\', '@', '[', ':', ']', '?']);
    kanaLabels = false;
    // SFT LOCK (2026-12-12, the author): at the left of the signs' row, over SHIFT, as on the real MZ-2000 (the A row's left end)
    const sl = keyEl('SFT LOCK', 'SFT\nLOCK', 1.5); sl.classList.add('lk2'); sr.insertBefore(sl, sr.firstChild); kp.appendChild(sr);
    kp.appendChild(line([['SHIFT', 'SHIFT', 1.5], 'カナ', 'GRPH', 'TAB', ['SPACE', 'SPACE', 3], ['CR', 'CR', 1.5]]));
    box.appendChild(kp);
    // the ten-key alone, big (2026-12-12, the author; before, a 機能 face with the F keys, TAB, SFT LOCK, CLR, BREAK and the
    //   arrows too, all of them on the 文字 face as well: F1-F10 there by its F key)
    const fp = document.createElement('div'); fp.className = 'pane tenPane'; panes.fn = fp;
    const tkl = document.createElement('div'); tkl.className = 'tenkey';
    // as on the real MZ-2000 (2026-12-01, the author): 7 8 9 + / 4 5 6 - / 1 2 3 ENT / 0 00 . ENT; ENT (two rows high,
    //   its name written downwards) is CR: table 4-5 has no place of its own for it
    const tg = document.createElement('div'); tg.className = 'tgrid';
    for (const d of ['7', '8', '9', '+', '4', '5', '6', '-', '1', '2', '3', 'ENT', '0', '00', '.']) {
      const k = d === 'ENT' ? keyEl('CR', 'ENT') : keyEl('テ' + d, d);
      k.style.background = '#1d2a33';
      if (d === 'ENT') k.classList.add('ent');
      tg.appendChild(k);
    }
    tkl.appendChild(tg); fp.appendChild(tkl);
    box.appendChild(fp);
    // the real keyboard's face (the owner's picture of the MZ-2000 keyboard): the rows are in tenths of a key (a key is 10 wide),
    //   so the F keys, the arrows, the wide GRPH / SFT LOCK / SHIFT / CR / BREAK and the ten-key stand where they do on the MZ.
    //   Each key shows what it types small at the top left (with SHIFT), its name in the middle, and at the bottom the kana and
    //   (on the letters) the graphic character, drawn from the font in use (fillRealGlyphs).
    const rp = document.createElement('div'); rp.className = 'pane'; panes.real = rp;
    const rk = document.createElement('div'); rk.className = 'realKb';
    const realKey = (n, label, col, span, row, rowSpan) => {
      const k = keyEl(n, label); k.textContent = ''; k.classList.add('rk');
      k.style.gridColumn = col + ' / span ' + span; k.style.gridRow = row + (rowSpan ? ' / span ' + rowSpan : '');
      const lab = String(label || n), wide = lab.length > 3 || lab.includes(' '); if (wide) k.classList.add('wd'); if (lab.includes(' ') && lab !== 'SFT LOCK') k.classList.add('two2');
      const top = OSK_SHIFTED[n] && !/^[A-Z]$/.test(n) ? OSK_SHIFTED[n] : '';
      if (top) { const t = document.createElement('span'); t.className = 'rt'; t.textContent = top; k.appendChild(t); }
      const m = document.createElement('span'); m.className = 'rm'; m.textContent = lab.replace(' ', '\n'); if (lab === 'SFT LOCK') m.textContent = lab; k.appendChild(m);
      const kn = OSK_KANA[n], gc = OSK_GRPH[n];
      if (kn || gc !== undefined) {
        const b = document.createElement('span'); b.className = 'rb';
        const a = document.createElement('span'); a.textContent = kn || ''; b.appendChild(a);
        if (gc !== undefined) { const i = document.createElement('img'); i.dataset.code = gc; i.alt = ''; b.appendChild(i); }
        k.appendChild(b);
      }
      rk.appendChild(k); return k;
    };
    ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10'].forEach((n, i) => realKey(n, n, 1 + i * 11, 10, 1));
    ['←', '→', '↑', '↓'].forEach((n, i) => realKey(n, n, 119 + i * 7, 6, 1));
    realKey('カナ', 'カナ', 1, 10, 2);
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '^', '\\'].forEach((n, i) => realKey(n, n, 11 + i * 10, 10, 2));
    realKey('BREAK', 'BREAK', 141, 12, 2);
    realKey('GRPH', 'GRPH', 1, 15, 3);
    ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'].forEach((n, i) => realKey(n, n, 16 + i * 10, 10, 3));
    realKey('@', '@', 116, 10, 3); realKey('[', '[', 126, 10, 3);
    realKey('CLR', 'CLR HOME', 136, 9, 3); realKey('DEL', 'INST DEL', 145, 9, 3);
    realKey('SFT LOCK', 'SFT LOCK', 1, 18, 4);
    ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'].forEach((n, i) => realKey(n, n, 19 + i * 10, 10, 4));
    realKey(';', ';', 109, 10, 4); realKey(':', ':', 119, 10, 4); realKey(']', ']', 129, 10, 4);
    realKey('CR', 'CR', 139, 15, 4);
    realKey('SHIFT', 'SHIFT', 1, 22, 5);
    ['Z', 'X', 'C', 'V', 'B', 'N', 'M', ',', '.', '/', '?'].forEach((n, i) => realKey(n, n, 23 + i * 10, 10, 5));
    realKey('SHIFT', 'SHIFT', 133, 21, 5);
    realKey('TAB', 'TAB', 34, 10, 6); realKey('SPACE', 'SPACE', 45, 78, 6);
    // the ten-key: 7 8 9 + / 4 5 6 - / 1 2 3 ENT / 0 00 .  (ENT two rows high: it is CR)
    [['7', 2, 0], ['8', 2, 1], ['9', 2, 2], ['+', 2, 3], ['4', 3, 0], ['5', 3, 1], ['6', 3, 2], ['-', 3, 3], ['1', 4, 0], ['2', 4, 1], ['3', 4, 2], ['0', 5, 0], ['00', 5, 1], ['.', 5, 2]]
      .forEach(([d, r, c]) => { const k = realKey('テ' + d, d === '-' ? '−' : d, 165 + c * 10, 10, r); k.classList.add('tk'); });
    { const k = realKey('CR', 'ENT', 195, 10, 4, 2); k.classList.add('tk', 'ent'); }
    rp.appendChild(rk); box.appendChild(rp);
    if (padEdit) box.insertBefore(editWrap, tabs.nextSibling);
    t1.click();
    showPause();
  }
  // the MZ-80K / MZ-1200's 文字 / 機能 faces (2026-12-10): its own keys (keymap.js MZKEYS80K); ↑ ← CLR INST are its
  //   SHIFT + ↓ → HOME DEL.  SHIFT shows what it makes small; no kana labels (its kana come from SML/CAP and the monitor)
  function buildOsk80(box, panes, line) {
    const kp = document.createElement('div'); kp.className = 'pane kbPane'; panes.keys = kp;
    kp.appendChild(line(['↑', '↓', '←', '→', 'HOME', 'CLR', 'DEL', ['BREAK', 'BREAK', 1.4]]));
    kanaLabels = true;
    kp.appendChild(line(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']));
    kp.appendChild(line(['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P']));
    kp.appendChild(line(['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', ';']));
    kp.appendChild(line(['Z', 'X', 'C', 'V', 'B', 'N', 'M', ',', '.', '/']));
    kp.appendChild(line(['-', '=']));
    kanaLabels = false;
    kp.appendChild(line([['SHIFT', 'SHIFT', 1.5], ['SML', 'SML/CAP', 1.5], ['SPACE', 'SPACE', 3], ['CR', 'CR', 1.5]]));
    box.appendChild(kp);
    const fp = document.createElement('div'); fp.className = 'pane kbPane'; panes.fn = fp;
    fp.appendChild(line(['↑', '↓', '←', '→']));
    fp.appendChild(line(['HOME', 'CLR', 'INST', 'DEL']));
    fp.appendChild(line([['BREAK', 'BREAK', 1.5], ['SML', 'SML/CAP', 1.5], ['SHIFT', 'SHIFT', 1.5]]));
    box.appendChild(fp);
  }
  // the MZ-700's 文字 / 機能 faces (2026-12-10): its own keys (keymap.js MZKEYS700): four cursor keys, HOME / CLR are SHIFT +
  //   DEL / INST, 英数 switches the kana in the monitor, CTRL (no PC key for it), F1-F5
  function buildOsk700(box, panes, line) {
    const kp = document.createElement('div'); kp.className = 'pane kbPane'; panes.keys = kp;
    kp.appendChild(line(['↑', '↓', '←', '→', 'HOME', 'CLR', 'DEL', ['BREAK', 'BREAK', 1.4]]));
    kanaLabels = true;
    kp.appendChild(line(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']));
    kp.appendChild(line(['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P']));
    kp.appendChild(line(['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', ';']));
    kp.appendChild(line(['Z', 'X', 'C', 'V', 'B', 'N', 'M', ',', '.', '/']));
    kp.appendChild(line(['-', '=', '+', '*', ':', '@', '(', ')', '?']));
    kanaLabels = false;
    kp.appendChild(line([['SHIFT', 'SHIFT', 1.5], ['英数', '英数', 1.5], ['SPACE', 'SPACE', 3], ['CR', 'CR', 1.5]]));
    box.appendChild(kp);
    const fp = document.createElement('div'); fp.className = 'pane kbPane'; panes.fn = fp;
    fp.appendChild(line(['F1', 'F2', 'F3', 'F4', 'F5']));
    fp.appendChild(line(['↑', '↓', '←', '→']));
    fp.appendChild(line(['HOME', 'CLR', 'INST', 'DEL']));
    fp.appendChild(line([['BREAK', 'BREAK', 1.5], ['CTRL', 'CTRL', 1.5], ['GRAPH', 'GRAPH', 1.5], ['英数', '英数', 1.5], ['SHIFT', 'SHIFT', 1.5]]));
    box.appendChild(fp);
  }
  buildOsk();
  $('landOsk').addEventListener('click', () => $('oskBtn').click());   // the floating button of a phone held sideways
  $('oskBtn').addEventListener('click', () => { const on = $('osk').classList.toggle('show'); $('oskBtn').classList.toggle('on', on); if (on) $('screenWrap').scrollIntoView({ block: 'start', behavior: 'smooth' }); });

  // the key table on the page (Japanese keyboard: by position; English keyboard: the digits and symbols by the character)
  function keyTable() {
    const rev = {};
    for (let [code, rb] of Object.entries(KEYS.K)) {
      if (set.kb === 'us' && KEYS.US_CHAR_CODES.has(code)) continue;
      if (set.kb === 'us' && KEYS.US_KANA[code]) rb = KEYS.US_KANA[code];
      const n = rb[2] ? Object.keys(KEYS.COMBO).find(c => KEYS.COMBO[c][0] === rb[0] && KEYS.COMBO[c][1] === rb[1]) : KEYS.NAMES[rb[0]][rb[1]];
      (rev[n] = rev[n] || []).push(code.replace(/^Key|^Digit/, ''));
    }
    let h = '';
    for (const n of Object.keys(rev)) h += '<tr><td>' + n + '</td><td>' + rev[n].join(', ') + '</td></tr>';
    if (set.kb === 'us') h += '<tr><td>数字・記号</td><td>打った字のとおり(MZ の SHIFT は字に合わせて押す)</td></tr>';
    $('keyTable').innerHTML = h;
  }
  keyTable();

  // ---- a small dialog in the page (prompt() is not allowed everywhere) ----
  //   ask(text, buttons [{label, value}], input default or null) -> Promise of { value, text } (value null = cancelled)
  function ask(text, buttons, input) {
    return new Promise(res => {
      const box = $('dlg'), inp = $('dlgInput'), btns = $('dlgBtns');
      $('dlgText').textContent = text;
      inp.hidden = input === null || input === undefined; inp.value = input || '';
      btns.innerHTML = '';
      const done = v => { box.hidden = true; res({ value: v, text: inp.value }); canvas.focus(); };
      for (const b of buttons) { const e = document.createElement('button'); e.textContent = b.label; e.addEventListener('click', () => done(b.value)); btns.appendChild(e); }
      const c = document.createElement('button'); c.textContent = 'やめる'; c.addEventListener('click', () => done(null)); btns.appendChild(c);
      inp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') done(buttons[0].value); };
      box.onclick = e => { if (e.target === box) done(null); };   // outside the window: the same as やめる
      box.hidden = false; if (!inp.hidden) inp.focus();
    });
  }

  // ---- files ----
  const readFile = f => f.arrayBuffer().then(b => new Uint8Array(b));
  function kindOf(name, bytes) {
    const n = name.toLowerCase();
    if (window.MZState.isState(bytes)) return 'state';
    if (window.MZBackup && window.MZBackup.isBackup(bytes)) return 'backup';
    if (window.MZ.isMze(bytes)) return 'mze';
    if (/\.(d88|d77|2d|d20|dsk)$/.test(n)) return 'disk';
    if (REAL_SOS && sosPart(bytes) && sosPart(bytes).part === 'sos') return 'sos';   // S-OS SWORD itself (-> the ROM card)
    if (/\.(mzt|mzf|m12|mtw)$/.test(n)) return 'tape';
    if (/\.cas$/.test(n)) return 'cas';
    if (Tape.isObj(bytes)) return 'obj';   // THE SENTINEL's S-OS files
    if (/\.wav$/.test(n) || (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46)) return 'wav';   // RIFF (also .mti etc.)
    if (bytes.length === 131072 && /\.rom$|kan|1r13/.test(n)) return 'kanji';   // MZ-1R13's kanji ROM
    if (bytes.length === 16384 && /dic/.test(n)) return 'kdic';                 // and its dictionary
    if (bytes.length === 4096 && window.MZ80K && MZ80K.monitorKind(bytes) === '80k') return 'mon80k';   // an MZ-80K monitor (SP-1002 ...)
    if (bytes.length === 4096 && window.MZ80K && MZ80K.monitorKind(bytes) === '700') return 'mon700';   // an MZ-700 monitor (1Z-013A ...)
    if (bytes.length === 4096 && (is700() || /font|cg|char/.test(n)) && !/\.(mzt|mzf|m12)$/.test(n)) return 'cg700';   // the MZ-700's character ROM (4 KB)
    if (bytes.length === 2048 && iplKind(bytes)) return 'ipl';
    if (bytes.length === 2048 && is80k() && !/ipl|boot/.test(n)) return 'cg80k';   // on the MZ-80K: its character ROM
    if (bytes.length === 2048) return /font|cg|char/.test(n) ? 'font' : /ipl|boot/.test(n) ? 'ipl' : 'rom?';
    if (/\.(dat|bin|mem|ram)$/.test(n) && bytes.length <= 65536) return 'snap';
    if (bytes.length > 0x2b0 && bytes[0x1b] !== undefined && (bytes[0x1c] | bytes[0x1d] << 8 | bytes[0x1e] << 16) === bytes.length) return 'disk';
    return 'tape';
  }
  // ---- a .zip (2026-12-05): the files inside are opened as if chosen one by one.  Only the kinds the player opens
  //   (by their names: not a read-me, a picture or the Mac's __MACOSX); a disk game in parts goes into the drives in
  //   the order of the names (DISK1, DISK2 ...).  With 入れる of a drive / the tape: only disks / only tapes ----
  const ZIP_OPEN = /\.(d88|d77|2d|d20|dsk|mzt|mzf|m12|mtw|cas|wav|mti|obj|mz2ks|mze|dat|bin|mem|ram|rom)$/i;
  const ZIP_DISK = /\.(d88|d77|2d|d20|dsk)$/i, ZIP_TAPE = /\.(mzt|mzf|m12|mtw|cas|wav|mti|obj)$/i;
  async function unzip(list, kind) {
    const out = [];
    for (const f of list) {
      const head = new Uint8Array(await f.slice(0, 4).arrayBuffer());
      if (!window.MZZip || !MZZip.isZip(head)) { out.push(f); continue; }
      let ents;
      try { ents = await MZZip.read(await readFile(f)); } catch (e) { await ask(f.name + ': ' + e.message, [{ label: 'OK', value: 1 }]); continue; }
      const want = kind === 'disk' ? ZIP_DISK : kind === 'tape' ? ZIP_TAPE : ZIP_OPEN;
      const base = n => n.split('/').pop();
      const use = ents.filter(x => !/(^|\/)__MACOSX\//.test(x.name) && !/^\._/.test(base(x.name)) && want.test(x.name))
        .sort((x, y) => base(x.name).localeCompare(base(y.name), 'ja', { numeric: true }));
      if (!use.length) {
        const sk = ents.skipped.filter(x => want.test(x.name));
        await ask(f.name + ': ' + (sk.length ? '中のファイルを取り出せませんでした(' + sk.map(x => base(x.name) + ': ' + x.why).join('、') + ')。'
          : 'この ZIP の中には、開けるファイル(' + (kind === 'disk' ? 'D88・DSK など' : kind === 'tape' ? 'MZT・WAV など' : 'ディスク・テープなど') + ')がありませんでした。'), [{ label: 'OK', value: 1 }]);
        continue;
      }
      for (const x of use) out.push(new File([x.bytes], base(x.name)));
    }
    return out;
  }
  async function openFiles(list, opt) {
    opt = opt || {};
    const tapes = [];
    list = await unzip(list, opt.kind);
    if (list.length) setDemoUrl(null);   // (a file of one's own: the address no longer names a demo)
    if (!folds.ownOpened && list.length) { folds.ownOpened = true; $('foldDemo').open = false; try { localStorage.setItem(FOLDKEY, JSON.stringify(folds)); } catch (e) { /* ignore */ } }   // (the first file of one's own: the demo strip folds to its title)
    let drive = opt.drive;   // (a drive's 入れる: the first disk there, the rest into the free drives)
    for (const f of list) {
      const bytes = await readFile(f), kind = opt.kind || kindOf(f.name, bytes);
      if (kind === 'disk' && isK()) { flash('ディスクは ' + Models.name(set.model) + ' では使えないので、' + Models.name(Models.DEFAULT) + ' に切り替えました'); setModel(Models.DEFAULT); }
      if (kind === 'state') { await loadState(bytes); continue; }
      if (kind === 'backup') { await restoreBackup(bytes); return; }
      if (kind === 'mze') {   // EmuZ-2000 TF-Edition's state: MZ-2000 / MZ-2200 only
        if (Models.family(set.model) !== 'mz2000') setModel('mz2200');
        const nm = f.name.replace(/\.\w+$/, '');
        start(() => { mz.loadMze(bytes); mz.bootName = nm; });
        continue;
      }
      if (kind === 'disk' && !opt.kind && list.length === 1) {   // (2026-12-06, the user's choice) one disk opened by 開く / drag and drop: into drive 1 and started
        if (running && mz && !mz.iplMode) {   // a program is running: do not end it without asking
          const r = await ask('いま動いているものを終了して、「' + f.name + '」をドライブ 1 に入れて起動しますか?(自動セーブは残ります)', [{ label: '入れ替えて起動', value: 1 }]);
          if (!r.value) continue;
        }
        await insertDisk(0, f.name, bytes, true);
        if (!sosNoBoot(0, f.name)) { if (running) powerOn(); else start(); }
        else sheathDiskNote(0, f.name);   // an S-OS disk the IPL cannot boot: the usual question
      }
      else if (kind === 'disk') { await insertDisk(drive !== undefined ? drive : freeDrive(), f.name, bytes, false); drive = undefined; }
      else if (kind === 'wav' || kind === 'cas') {
        // a recording becomes MZT; a .cas BASIC's pulses cannot be found in (its own loader) goes in as the recording itself
        const w = kind === 'cas' ? Tape.casToWAV(bytes) : bytes, m = Tape.parseWAV(w);
        if (m) tapes.push({ name: f.name.replace(/\.\w+$/, '.mzt'), bytes: m });
        else if (kind === 'cas' && Tape.wavPulses(w)) tapes.push({ name: f.name, bytes: w });
        else {   // say why: not a WAV, a kind of WAV not read, or no tape signal found in it
          const info = Tape.wavInfo(w);
          await ask(f.name + (!info ? ': WAV の形になっていませんでした。'
            : !Tape.canReadWAV(w) ? ': この WAV の形式(' + info + ')は読めません。16 ビットなどの普通の WAV で書き出してください。'
            : ': 録音からテープの中身を読み取れませんでした(' + info + ')。音が小さすぎたり、ゆがんでいたりするかもしれません。'), [{ label: 'OK', value: 1 }]);
        }
      }
      else if (kind === 'sos') await setSos(f.name, bytes);
      else if (kind === 'obj') { const m = Tape.objToMZT(bytes, f.name); if (m) tapes.push({ name: f.name.replace(/\.\w+$/, '.mzt'), bytes: m }); else ask(f.name + ' は S-OS のファイル(.obj)の形になっていませんでした。', [{ label: 'OK', value: 1 }]); }
      else if (kind === 'tape') tapes.push({ name: f.name, bytes });
      else if (kind === 'ipl' || kind === 'font' || kind === 'kanji' || kind === 'kdic' || kind === 'mon80k' || kind === 'cg80k' || kind === 'mon700' || kind === 'cg700') await setRom(kind, f.name, bytes);
      else if (kind === 'rom?') {
        const r = await ask(f.name + '(2 KB)はどちらの ROM ですか?', [{ label: 'IPL ROM', value: 'ipl' }, { label: '文字 ROM(2000 / 80B)', value: 'font' }, { label: '文字 ROM(80K / 1200)', value: 'cg80k' }]);
        if (r.value) await setRom(r.value, f.name, bytes);
      } else if (kind === 'snap' && isK()) {
        await ask(f.name + ': メモリの写しは、' + Models.name(set.model) + ' ではまだ読み込めません。', [{ label: 'OK', value: 1 }]);
      } else if (kind === 'snap') {
        const r = await ask(f.name + ': メモリの写しを読み込みます。始める番地(16 進)は?(MZ-80B の BASIC SB-5520 とプログラムの写しなら、BASIC の再開の入口 1300)', [{ label: '読み込む', value: 'ok' }], '0000');
        if (!r.value) continue;
        const at = parseInt(r.text, 16) || 0;
        start(() => { mz.loadSnapshot(bytes, at); });
      }
    }
    // BASIC and a BASIC program chosen together: BASIC first, whatever order the browser gave them in
    const isProg = t => { const f = Tape.parseMZT(t.bytes)[0]; return f && f.attr === 2 ? 1 : 0; };
    tapes.sort((x, y) => isProg(x) - isProg(y));
    if (tapes.length) insertTape(tapes, !!opt.append);
  }
  // the first free drive among those shown (drives 3 and 4 only with the setting on)
  function freeDrive() { const i = media.drives.slice(0, set.drives4 ? 4 : 2).findIndex(d => !d); return i < 0 ? 0 : i; }
  // an S-OS data disk in drive i (files in S-OS's directory, no IPL record): the IPL cannot boot it
  function sosNoBoot(i, name) {
    const t = new window.MZ({ model: set.model, seed: 1 }); t.fdc.insert(i, media.drives[i].bytes, name);
    const n = t.sosDiskFiles(i), r0 = t.fdc.record(i, 0);
    return !!n && !(r0[0] === 1 && String.fromCharCode(...r0.subarray(1, 6)) === 'IPLPR');
  }
  async function insertDisk(i, name, bytes, quiet) {
    const key = Store.hash(bytes);
    const saved = await Store.get('disk:' + key);
    media.drives[i] = { name, key, bytes: saved ? new Uint8Array(saved) : bytes, orig: bytes, saved: !!saved }; media.demo = null;
    if (mz) mz.fdc.insert(i, media.drives[i].bytes, name);
    saveSession(); showDrives();
    if (!quiet && i === 0 && mz && running) { /* a new boot disk: the user presses IPL reset or power */ }
    if (!quiet) sheathDiskNote(i, name);
  }
  // all the disks and the tape out (the BASIC buttons use it, so that what a game left in the drives does not get in the way)
  function ejectAllMedia() {
    media.demo = null;
    for (let i = 0; i < 4; i++) if (media.drives[i]) { media.drives[i] = null; if (mz) mz.fdc.eject(i); }
    media.tape = []; if (mz) mz.tape.eject(); saveSession(); showDrives(); showTape();
  }
  function ejectDisk(i) { media.drives[i] = null; media.demo = null; if (mz) mz.fdc.eject(i); saveSession(); showDrives(); }
  function insertTape(list, append) {
    if (!append) media.tape = [];
    media.demo = null;
    media.tape.push(...list);
    if (mz) { mz.tape.load(list[0].bytes, append); for (let k = 1; k < list.length; k++) mz.tape.load(list[k].bytes, true); }
    saveSession(); showTape();
    // a tape that starts with a BASIC program (mode 2) cannot be started by the IPL ("File mode error"): an MZ-1Z001
    //   program (load address 545Ch) is offered to 2K BASIC; others: say what to do.  Not asked while a program runs
    //   (the user's own BASIC at Ready reads it with LOAD)
    const first = media.tape.length ? Tape.parseMZT(media.tape[0].bytes)[0] : null;
    if (first && first.attr === 2) { if (!(running && !mz.iplMode)) basicNote(first); }
    else if (first && !append && window.MZ.isSOS(first)) sheathNote(list[0].name, first);
    else if (first && first.attr === 1 && !append) tapeNote(list[0].name, first);
  }
  // ---- 2K BASIC (basic2k.js; 2026-12-02): the player's own BASICs: 2K BASIC (MZ-1Z001) and 2K COLOR BASIC
  //   (MZ-1Z002: its colour statements, programs at 655Ch).  A BASIC program tape opened alone: [2K BASIC で動かす]
  //   starts the one it needs (put at 0000h as the IPL would put a BASIC tape) and types LOAD, then RUN.  The
  //   colour one when the program was saved by MZ-1Z002 (655Ch) or uses its statements (80h BCh / BDh / E4h-E6h:
  //   COLOR, CCOLOR, BOX, PAINT, CIRCLE).  The ROM card's 起動 starts one with no typing.
  function needsColor(f) {
    if (f.load === 0x655C) return true;
    const b = f.body || [];
    for (let i = 0; i + 1 < b.length; i++) if (b[i] === 0x80 && [0xBC, 0xBD, 0xE4, 0xE5, 0xE6].includes(b[i + 1])) return true;
    return false;
  }
  async function basicNote(f) {
    const own = 'お手持ちの BASIC の MZT(MZ-2000 / MZ-2200 なら MZ-1Z001 など、MZ-80B なら SB-5510 など)を先に入れて起動し、Ready が出てから' +
      'このテープを入れて LOAD・RUN と打ってください。BASIC とこのテープを一度に選ぶと、1 本のテープとしてつながります(BASIC が先)。';
    const name = f.name.trim();
    // 2K BASIC 80B (SB-5520's statements, 2026-12-02): SB-5520's programs start at 515Ch; on the MZ-80B a tape with
    //   another address (tools give 0 or 8021h) is taken as the MZ-80B's too, unless it is MZ-1Z001's / MZ-1Z002's
    const for80b = !!window.MZBASIC2KB && (f.load === 0x515C || (Models.family(set.model) === 'mz80b' && f.load !== 0x545C && f.load !== 0x655C));
    if (for80b) {
      const r = await ask('「' + name + '」は MZ-80B の BASIC(SB-5520 など)のプログラムのようです。' +
        'プレイヤーに付いている 2K BASIC 80B(SB-5520 と同じように動く BASIC)で動かしますか?\n\n' +
        '2K BASIC 80B を起動して、LOAD と RUN をプレイヤーが打ちます。' + (Models.family(set.model) !== 'mz80b' ? 'MZ-80B に切り替えます。' : '') +
        '\n\nお手持ちの BASIC で動かすときは「やめる」を押して、BASIC の MZT で起動してから LOAD・RUN と打ってください。', [{ label: '2K BASIC 80B で動かす', value: 1 }]);
      if (r.value) basic2kStart(name, '80b');
      return;
    }
    if ((f.load !== 0x545C && f.load !== 0x655C) || !window.MZBASIC2K) {
      ask(isK() ? basicNoteK(name) :
        '「' + name + '」は BASIC のプログラムです。このテープだけでは起動できません(IPL は「File mode error」になります)。' + own, [{ label: 'OK', value: 1 }]);
      return;
    }
    const color = needsColor(f) && !!window.MZBASIC2KC;
    const which = color ? '2K COLOR BASIC(MZ-1Z002 と同じように動く BASIC)' : '2K BASIC(MZ-1Z001 と同じように動く BASIC)';
    const r = await ask('「' + name + '」は MZ-2000 / MZ-2200 の BASIC(' + (color ? 'MZ-1Z002' : 'MZ-1Z001') + ')のプログラムのようです。' +
      'プレイヤーに付いている ' + which + 'で動かしますか?\n\n' +
      (color ? '2K COLOR BASIC' : '2K BASIC') + ' を起動して、LOAD と RUN をプレイヤーが打ちます。' + (Models.family(set.model) !== 'mz2000' ? 'MZ-2000 に切り替えます。' : '') +
      '\n\nお手持ちの BASIC で動かすときは「やめる」を押して、BASIC の MZT で起動してから LOAD・RUN と打ってください。', [{ label: (color ? '2K COLOR BASIC' : '2K BASIC') + ' で動かす', value: 1 }]);
    if (r.value) basic2kStart(name, color);
  }
  // the MZ-80K / MZ-1200 / MZ-700 (2026-12-12): no IPL and no BASIC of the player's own; the monitor does not start a
  //   BASIC program (mz80k.js bootTape starts mode 1 only), so the user's BASIC goes first
  function basicNoteK(name) {
    const m = Models.name(set.model), ex = is700() ? 'MZ-700 なら 1Z-013B など' : Models.name(set.model) + ' なら SP-5030 など';
    return '「' + name + '」は BASIC のプログラムです。' + m + ' には BASIC が入っていないので、このテープだけでは動きません。\n\n' +
      'お手持ちの BASIC の MZT(' + ex + ')を先に入れて起動し、BASIC が立ち上がってから、このテープを入れて LOAD・RUN と打ってください。';
  }
  function basic2kStart(name, color) {   // color: true = 2K COLOR BASIC, '80b' = 2K BASIC 80B (on the MZ-80B)
    const B = color === '80b' ? window.MZBASIC2KB : color ? window.MZBASIC2KC : window.MZBASIC2K; if (!B) return;
    const fam = color === '80b' ? 'mz80b' : 'mz2000';   // (the 2K BASICs: 80B on the MZ-80B, the others on the MZ-2000)
    if (Models.family(set.model) !== fam) setModel(Models.fam(fam).model);
    if (!name) ejectAllMedia();   // started by its own button (not to load a program from the tape): a clean machine
    if (!running && set.sound) audio.start();   // the button press lets the browser play sound
    showMsg(''); powerOn();
    mz.runFile(B.name, B.bytes(), B.load, B.exec, 'basic2k'); draw();
    if (!name) return;
    const lines = () => { const w = mz.e8 & 0x20 ? 80 : 40, out = []; for (let r = 0; r < 25; r++) { let l = ''; for (let c = 0; c < w; c++) { const ch = mz.txt[r * w + c]; l += ch >= 32 && ch < 127 ? String.fromCharCode(ch) : ' '; } if (l.trim()) out.push(l.trim()); } return out; };
    const last = () => { const l = lines(); return l.length ? l[l.length - 1] : ''; };
    autoStart([
      { wait: () => last() === 'Ready', timeout: 10, why: B.name + ' の Ready が出ませんでした' },
      { type: 'LOAD\r' },
      { wait: () => { const l = lines(); if (/Error/.test(l.join('\n'))) return 'fail'; return !mz.tape.playing && last() === 'Ready' && l.indexOf('LOAD') >= 0 && l.indexOf('LOAD') < l.length - 2; }, timeout: 600, why: '「' + name + '」を読めませんでした' },
      { type: 'RUN\r' },
    ], B.name + ' で「' + name + '」を読み込んでいます…');
  }
  $('b2kBoot').addEventListener('click', () => basic2kStart(null, false));
  $('b2kcBoot').addEventListener('click', () => basic2kStart(null, true));
  $('b2kBoot2').addEventListener('click', () => basic2kStart(null, false));   // (the same in the card of the demos: 2026-12-02)
  $('b2kcBoot2').addEventListener('click', () => basic2kStart(null, true));
  $('b2kbBoot').addEventListener('click', () => basic2kStart(null, '80b'));
  $('b2kbBoot2').addEventListener('click', () => basic2kStart(null, '80b'));
  // ---- SHEATH (S-OS 互換, sheath.js; 2026-11-30): a tape for S-OS "SWORD" (MZ.isSOS) -----------------------
  //   Started as it is it would run without S-OS and go wrong, so ask whenever the tape would be started next (not
  //   while a program runs, nor in SHEATH, whose monitor reads it with L).  [SHEATH で起動]: power on, then SHEATH
  //   loads the file and starts it; when it ends, SHEATH's monitor (#).
  async function sheathNote(name, f) {
    if (running && (mz.sos || !mz.iplMode)) return;
    const real = !REAL_SOS ? '' : sosSystem(set.model) ? 'ROM の欄の S-OS(' + Models.fam(set.model).name + ')' : sosDisk() ? 'ドライブ 1 の S-OS のディスク' : '';
    const r = await ask('「' + name + '」は S-OS 用のプログラムのようです。SHEATH(S-OS 互換)で起動しますか?\n\n' +
      'SHEATH は、S-OS の働きをプレイヤーがまねて動かします(S-OS 本体は要りません)。プログラムが終わると SHEATH のモニタ(#)になります。\n\n' +
      (real ? '「本物の S-OS で起動」は、' + real + 'で起動して、読み込みと起動の命令をプレイヤーが代わりに打ちます。\n\n' : '') +
      '「やめる」を押すと、テープを入れただけにします。', [{ label: 'SHEATH で起動', value: 1 }].concat(real ? [{ label: '本物の S-OS で起動', value: 2 }] : []));
    if (r.value === 1) sheathStart(f.name);
    else if (r.value === 2) realSosStart(f);
  }
  // the disk in drive 1 is an S-OS boot disk: its record 0 is an IPL file whose name has "S-OS" or "SWORD"
  function sosDisk() {
    const d = media.drives[0]; if (!d) return false;
    const t = new window.MZ({ model: set.model, seed: 1 }); t.fdc.insert(0, d.bytes, d.name);
    const r0 = t.fdc.record(0, 0), name = String.fromCharCode(...r0.subarray(7, 24));
    return r0[0] === 1 && String.fromCharCode(...r0.subarray(1, 7)) === 'IPLPRO' && /S-OS|SWORD/i.test(name);
  }
  // ---- the real S-OS (2026-11-30, the user's decision): boot the S-OS disk in drive 1 and type what the user would.
  //   MZ-1Z001M's "*": J, then the address #COLD (1FFDh) jumps to (1300h on MZ-2000_S-OS_SWORD_J1300.d88); at "#":
  //   DV T, L name, and when it is in, J exec.  A disk that starts S-OS by itself skips the first part.
  function realSosStart(f) {
    if (!running && set.sound) audio.start();
    showMsg(''); powerOn();
    const sys = sosSystem(set.model);   // S-OS from the ROM card: monitor + S-OS, started as the IPL would start it
    if (sys) mz.runFile('S-OS SWORD', sys, 0, 0, 'sos');
    const name = f.name.trim(), hex4 = v => v.toString(16).toUpperCase().padStart(4, '0');
    const lines = () => { const w = mz.e8 & 0x20 ? 80 : 40, out = []; for (let r = 0; r < 25; r++) { let l = ''; for (let c = 0; c < w; c++) { const ch = mz.txt[r * w + c]; l += ch >= 32 && ch < 127 ? String.fromCharCode(ch) : ' '; } if (l.trim()) out.push(l.trim()); } return out; };
    const last = () => { const l = lines(); return l.length ? l[l.length - 1] : ''; };
    autoStart([
      { wait: () => last() === '*' || last() === '#', timeout: 30, why: 'モニタも S-OS も出てきませんでした' },
      { then: () => {
        if (last() !== '*') return [];
        if (mz.ram[0x1FFD] !== 0xC3) return [{ fail: 'メモリに S-OS が見つかりませんでした' }];
        return [{ type: 'J\r' }, { wait: () => /J-ADR/.test(last()), timeout: 5, why: 'モニタが番地を聞いてきませんでした' }, { type: hex4(mz.ram[0x1FFE] | (mz.ram[0x1FFF] << 8)) + '\r' }];
      } },
      { wait: () => last() === '#', timeout: 10, why: 'S-OS の「#」が出ませんでした' },
      { type: 'DV T\r' }, { wait: () => last() === '#', timeout: 5, why: 'DV T が受け付けられませんでした' },
      { type: 'L ' + name + '\r' },
      { wait: () => { const s = lines().join('\n'); if (/File not Found|Error|Offline|Descripter/.test(s)) return 'fail'; return !mz.tape.playing && last() === '#' && /Loading/.test(s); }, timeout: 600, why: '「' + name + '」を読めませんでした' },
      { type: 'J' + hex4(f.exec) + '\r' },
    ], '本物の S-OS で「' + name + '」を起動しています…');
  }
  // ---- the player typing: steps against the MZ's time (so the speed setting does not matter) ----
  //   { type: 'text' } presses each key (60 ms down, 60 ms up); { wait: fn, timeout: s, why } waits until fn() is true
  //   ('fail' stops); { then: fn } puts the steps fn() returns next; { fail: 'why' } stops.  The note above the screen
  //   says what is going on, with [やめる].
  const autoNote = $('autoNote');
  function autoStart(steps, msg) {
    auto = { steps, i: 0, stepT: mz.cpu.t, q: [], key: null, nextAt: 0 };
    $('autoText').textContent = msg; autoNote.hidden = false;
  }
  function autoEnd(why) {
    auto = null; syncKeys();
    if (why) { $('autoText').textContent = 'うまくいきませんでした: ' + why; setTimeout(() => { if (!auto) autoNote.hidden = true; }, 5000); }
    else autoNote.hidden = true;
  }
  function autoKey(ch) {
    if (ch === '\r') return [3, 2, false]; if (ch === ' ') return [3, 1, false];
    const u = ch.toUpperCase(); if (u >= 'A' && u <= 'Z') { const k = KEYS.K['Key' + u]; return [k[0], k[1], ch !== u]; }
    const c = KEYS.CHAR[ch]; return c ? [c[0], c[1], c[2]] : null;
  }
  function autoStep() {
    const a = auto, t = mz.cpu.t, HZ = mz.cpuHz;
    if (a.key) { if (t >= a.upAt) { a.key = null; a.nextAt = t + 0.06 * HZ; syncKeys(); } return; }
    if (a.q.length) { if (t >= a.nextAt) { a.key = autoKey(a.q.shift()); a.upAt = t + 0.06 * HZ; syncKeys(); } return; }
    const st = a.steps[a.i];
    if (!st) return autoEnd();
    const next = () => { a.i++; a.stepT = t; };
    if (st.fail) return autoEnd(st.fail);
    if (st.type) { a.q = Array.from(st.type).filter(autoKey); return next(); }
    if (st.then) { a.steps.splice(a.i + 1, 0, ...st.then()); return next(); }
    if (st.wait) { const r = st.wait(); if (r === true) return next(); if (r === 'fail' || t - a.stepT > st.timeout * HZ) return autoEnd(st.why); }
  }
  $('autoStop').addEventListener('click', () => { autoEnd(); canvas.focus(); });
  // an S-OS disk (its FAT and directory where S-OS keeps them; X1 S-OS disks, .2D too) that the IPL cannot boot
  //   (2026-12-01): ask whether to open it in SHEATH.  Not while a program runs, nor in SHEATH (its monitor reads the
  //   drives as A: - D:).  An S-OS boot disk (MZ-2000_S-OS_SWORD_J1300.d88) boots the real S-OS by itself: not asked.
  async function sheathDiskNote(i, name) {
    if (running && (mz.sos || !mz.iplMode)) return;
    const t = new window.MZ({ model: set.model, seed: 1 }); t.fdc.insert(i, media.drives[i].bytes, name);
    const n = t.sosDiskFiles(i), r0 = t.fdc.record(i, 0);
    if (!n || (r0[0] === 1 && String.fromCharCode(...r0.subarray(1, 6)) === 'IPLPR')) return;
    const dev = String.fromCharCode(65 + i);
    const r = await ask('「' + name + '」は S-OS のディスクのようです(ファイル ' + n + ' 本)。SHEATH(S-OS 互換)で開きますか?\n\n' +
      'SHEATH のモニタ(#)で、ドライブ ' + (i + 1) + ' を ' + dev + ': として使います。DIR で一覧、L 名前 で読み込み、J 番地 で始めます。\n\n' +
      '「やめる」を押すと、ディスクを入れただけにします。', [{ label: 'SHEATH で開く', value: 1 }]);
    if (!r.value) return;
    if (!running && set.sound) audio.start();
    showMsg(''); powerOn();
    mz.sosStart(null); mz.ram[0x1F5D] = 65 + i; mz.sos.dirFirst = 1; draw();   // the monitor lists the disk first
  }
  function sheathStart(name) {
    if (!running && set.sound) audio.start();   // the button press lets the browser play sound
    showMsg(''); powerOn();
    const file = mz.tape.files.find(x => x.header && x.name === name) || mz.tape.files.find(x => x.header);
    mz.sosStart(file || null); draw(); showTape();
  }
  // ---- a machine-code tape just opened that would not start by itself (2026-11-30, the user's decision) ----
  //   Things left from before made tapes look as if they did not load (Inufuto's Aerial / RUPTUS / MAZY): a disk in
  //   drive 1 starts first, the IPL ROM stops at "Press F or C", a program already running goes on, and a program for
  //   the other machine (Tape.guessModel) shows nothing or stops.  Say which, and offer to start the tape: switch the
  //   machine if needed and power on with C held for 2 s of the MZ's time (both IPLs then take the tape; drive 1 keeps
  //   its disk).  やめる: the tape is only put in, as before.
  async function tapeNote(name, f) {
    if (running && !mz.iplMode) return;   // a program running: it may read the tape itself (the user, 2026-11-30)
    // the MZ-80K / MZ-1200 (2026-12-10): the machine starts the tape's first file itself once its monitor is up (mz80k.js
    //   autoTape); a tape put in later, while the monitor waits, is started now.  A tape that looks made for the MZ-2000 /
    //   MZ-80B is asked about below
    //   (an MZ-80K tape on the MZ-700 too: the 700 runs most 80K programs)
    const g0 = Tape.guessModel(f.body, f.load, f.exec);
    if (isK() && (g0 === null || g0 === Models.family(set.model) || (is700() && g0 === 'mz80k'))) {
      if (running && mz.cpu.t >= 0.8 * mz.cpuHz) { mz.bootTape(); draw(); }
      return;
    }
    // (Tape.guessModel gives a family; switching to it picks the family's own model, models.js)
    const guess = Tape.guessModel(f.body, f.load, f.exec), other = guess && guess !== Models.family(set.model) ? guess : null;
    const why = [];
    if (other) why.push('このテープは ' + Models.name(Models.fam(other).model) + ' 用のようです(いまの機種は ' + Models.name(set.model) + ')。起動するときに ' + Models.name(Models.fam(other).model) + ' に切り替えます。');
    if (media.drives[0]) why.push('ドライブ 1 にディスク(' + media.drives[0].name + ')があるので、そのままではディスクが起動します。ディスクは入れたままにします。');
    if (iplFor(other || set.model) && !set.romAutoTape) why.push('IPL ROM を読み込んであるので、そのままでは「Press F or C」で止まります。');   // with romAutoTape the player holds C for the ROM
    if (!why.length) return;
    const r = await ask('「' + name + '」をテープに入れました。テープから起動しますか?\n\n' + why.map(w => '・' + w).join('\n') +
      '\n\n「やめる」を押すと、テープを入れただけにします。', [{ label: 'テープから起動する', value: 1 }]);
    if (!r.value) return;
    if (other) setModel(Models.fam(other).model);
    if (!isK()) forceC = 2 * Models.cpuHz(set.model);   // the T of the new machine, which starts at 0 (the MZ-80K starts the tape by itself)
    if (!running && set.sound) audio.start();   // the button press lets the browser play sound
    showMsg(''); powerOn();
  }
  // the IPL ROMs (2026-11-30, the user's decision): one for the MZ-2000 / MZ-2200 (media.ipl, 'rom:ipl') and one for the
  //   MZ-80B (media.ipl80b, 'rom:ipl80b'); the machine chosen takes its own, none = the player's IPL.  A ROM opened goes
  //   where its contents say (iplKind); only one that cannot be told is asked about.
  const iplFor = model => media[Models.fam(model).iplSlot];   // (a model or a family)
  // which IPL ROM: 'ipl' (MZ-2000 / MZ-2200), 'ipl80b', or null.  First by its code (2026-12-01): the MZ-2000 / MZ-2200
  //   IPL writes F6h / F7h (graphics planes, the MZ-2000's own ports) and rests port A at FFh (LD A,F7h / FFh; OUT (E0h));
  //   the MZ-80B's writes neither and rests port A at 12h.  Then by its menu ("F:Floppy diskette" on the MZ-80B,
  //   "F:Floppy disk" on the MZ-2000 / MZ-2200).  A user's own IPL (changed to boot an SD card board without '/') went to
  //   the MZ-80B row when only the menu text was looked at.
  function iplKind(bytes) {
    let f67 = 0, a12 = 0, aFF = 0;
    for (let i = 0; i + 3 < bytes.length; i++) {
      if (bytes[i] === 0xD3 && (bytes[i + 1] === 0xF6 || bytes[i + 1] === 0xF7)) f67++;
      if (bytes[i] === 0x3E && bytes[i + 2] === 0xD3 && bytes[i + 3] === 0xE0) { if (bytes[i + 1] === 0x12) a12++; else if (bytes[i + 1] === 0xFF || bytes[i + 1] === 0xF7) aFF++; }
    }
    if (f67 && aFF && !a12) return 'ipl';
    if (!f67 && a12 && !aFF) return 'ipl80b';
    let s = ''; for (const b of bytes) s += b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '\n';
    return /Floppy diskette/.test(s) ? 'ipl80b' : /Floppy disk/.test(s) ? 'ipl' : null;
  }
  // ---- S-OS on the ROM card (2026-11-30, the user's decision): per machine, S-OS SWORD itself (SWORD2000.mzt /
  //   SWORD80B.mzt: 1A00h bytes at 1300h) and the monitor it runs on (MZ-1Z001M / SB-1520: the first 1300h bytes of the
  //   user's BASIC, MZ-1Z001 / SB-5520).  Together, as the archive's README makes a boot tape: monitor + S-OS, the
  //   monitor's 00AEh = JP 1300h -> "本物の S-OS で起動" without a disk.  Kept in this browser only.
  //   Which: S-OS's #VER code LD HL,1120h (MZ-2000) / 1020h (MZ-80B); the monitor's name in the BASIC.
  function sosPart(bytes) {
    if (bytes.length < 128 + 0x1000) return null;
    const h = bytes.subarray(0, 128), size = h[0x12] | (h[0x13] << 8), load = h[0x14] | (h[0x15] << 8), body = bytes.subarray(128, 128 + size);
    if (h[0] !== 1) return null;
    const has = (b, s, n) => { const k = Array.from(s, c => c.charCodeAt(0)); for (let i = 0; i + k.length <= Math.min(b.length, n); i++) { let j = 0; while (j < k.length && b[i + j] === k[j]) j++; if (j === k.length) return true; } return false; };
    if (load === 0x1300 && size >= 0x1000 && size <= 0x2000) {
      for (let i = 0; i + 2 < 256; i++) if (body[i] === 0x21 && body[i + 1] === 0x20) { const f = Models.IPL_FAMILIES.find(f => f.sosVer === body[i + 2]); if (f) return { part: 'sos', fam: f.id, body }; }
      return null;
    }
    if (size > 0x1300 && load === 0) {
      for (const f of Models.IPL_FAMILIES) if (has(body, f.monName, 0x1300)) return { part: 'mon', fam: f.id, body: body.subarray(0, 0x1300) };
    }
    return null;
  }
  function sosSystem(model) {
    const s = media.sos[Models.family(model)]; if (!s.sos || !s.mon) return null;
    const sys = new Uint8Array(0x1300 + s.sos.length); sys.set(s.mon); sys.set(s.sos, 0x1300);
    sys[0xAE] = 0xC3; sys[0xAF] = 0x00; sys[0xB0] = 0x13;   // the monitor starts S-OS (the README's patch)
    return sys;
  }
  async function setSos(name, bytes, row) {
    const p = sosPart(bytes);
    if (!p) { ask(name + ' は、S-OS SWORD(SWORD2000.mzt / SWORD80B.mzt)でも、モニタの元になる BASIC(MZ-1Z001 系 / SB-5520)でもありませんでした。', [{ label: 'OK', value: 1 }]); return; }
    const fam = p.fam, s = media.sos[fam];
    s[p.part] = new Uint8Array(p.body); s[p.part + 'Name'] = name;
    await Store.put('rom:' + p.part + Models.fam(fam).romKey, { name, bytes: s[p.part] });
    showRoms();
    if (row && row !== fam) ask(name + ' は ' + Models.fam(fam).name + ' 用だったので、その行に入れました。', [{ label: 'OK', value: 1 }]);
    else if (!s.sos || !s.mon) ask(name + ' を入れました。' + (s.sos ? 'モニタの元になる BASIC(' + Models.fam(fam).basicName + ')の MZT も' : 'S-OS SWORD の MZT も') + '読み込むと、本物の S-OS で起動できます。', [{ label: 'OK', value: 1 }]);
  }
  async function setRom(kind, name, bytes, slot) {
    const kf = Models.MON_FAMILIES.find(f => f.monSlot === kind || f.cgSlot === kind);
    if (kf) {   // the MZ-80K / MZ-1200's own (2026-12-10), the MZ-700's
      const mon = kind === kf.monSlot, want = mon ? 4096 : kf.cgSize;
      if (bytes.length !== want) { ask(name + ' は ' + bytes.length + ' バイトでした。' + kf.longName + ' の' + (mon ? 'モニター ROM は 4 KB(4096 バイト)' : '文字 ROM は ' + (want >> 10) + ' KB(' + want + ' バイト)') + 'のはずです。', [{ label: 'OK', value: 1 }]); return; }
      if (mon) {
        // a monitor goes to the row of the machine its contents say (the ROM row's 読み込む of the other machine too)
        const mk = MZ80K.monitorKind(bytes), other = Models.MON_FAMILIES.find(f => f !== kf && mk === (f.id === 'mz700' ? '700' : '80k'));
        if (other) { ask(name + ' は ' + other.longName + ' のモニターだったので、その行に入れました。', [{ label: 'OK', value: 1 }]); return setRom(other.monSlot, name, bytes); }
        if (mk !== (kf.id === 'mz700' ? '700' : '80k')) {
          const r = await ask(name + ' は ' + kf.longName + ' のモニター(' + kf.monName + ')に見えません。それでも入れますか?', [{ label: '入れる', value: 1 }]);
          if (!r.value) return;
        }
      }
      media[kind] = bytes; await Store.put('rom:' + kind, { name, bytes });
      showRoms();
      if (isK() && mz && Models.fam(set.model) === kf) {
        if (!mon) { mz.cg = bytes; draw(); }
        else if (running) { showMsg(''); powerOn(); }
      }
      return;
    }
    if (kind === 'ipl') {
      kind = iplKind(bytes);
      if (!kind) {
        const r = await ask(name + ': どちらの機種の IPL ROM ですか?', Models.IPL_FAMILIES.map(f => ({ label: f.longName, value: f.iplSlot })));
        if (!r.value) return;
        kind = r.value;
      } else if (slot && slot !== kind) ask(name + ' は ' + Models.IPL_FAMILIES.find(f => f.iplSlot === kind).longName + ' の IPL ROM だったので、その行に入れました。', [{ label: 'OK', value: 1 }]);
    }
    media[kind] = bytes; await Store.put('rom:' + kind, { name, bytes });
    showRoms();
    if (kind === 'font') draw();
    if (kind === 'kanji' || kind === 'kdic') { if (mz) { mz.kanjiRom = media.kanji; mz.dicRom = media.kdic; } return; }   // the board is in at once
    if (kind !== 'font' && running) showMsg('<div>IPL ROM を読み込みました。その機種で「電源を入れ直す」と使われます。</div>'), setTimeout(() => showMsg(''), 2500);
  }
  // save a file to the viewer's machine.  On a normal page: a download.  Inside a claude.ai artifact the page may only
  //   offer some kinds of files, so the file goes inside a .zip (stored, no compression).
  function zip(name, bytes) {
    const crcT = zip.t || (zip.t = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; }));
    let c = 0xffffffff; for (const x of bytes) c = crcT[(c ^ x) & 255] ^ (c >>> 8); c = (c ^ 0xffffffff) >>> 0;
    const fn = new TextEncoder().encode(name), n = bytes.length;
    const out = new Uint8Array(30 + fn.length + n + 46 + fn.length + 22), dv = new DataView(out.buffer);
    dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(8, 0, true); dv.setUint32(14, c, true); dv.setUint32(18, n, true); dv.setUint32(22, n, true); dv.setUint16(26, fn.length, true);
    out.set(fn, 30); out.set(bytes, 30 + fn.length);
    const cd = 30 + fn.length + n;
    dv.setUint32(cd, 0x02014b50, true); dv.setUint16(cd + 4, 20, true); dv.setUint16(cd + 6, 20, true); dv.setUint32(cd + 16, c, true); dv.setUint32(cd + 20, n, true); dv.setUint32(cd + 24, n, true); dv.setUint16(cd + 28, fn.length, true);
    out.set(fn, cd + 46);
    const end = cd + 46 + fn.length;
    dv.setUint32(end, 0x06054b50, true); dv.setUint16(end + 8, 1, true); dv.setUint16(end + 10, 1, true); dv.setUint32(end + 12, 46 + fn.length, true); dv.setUint32(end + 16, cd, true);
    return out;
  }
  async function download(name, bytes) {
    if (window.claude && window.claude.use) {
      const dl = await window.claude.use('downloads').catch(() => null);
      if (dl) {
        try { await dl.save({ filename: name + '.zip', data: zip(name, bytes) }); }
        catch (e) { if (e && e.code !== 'declined') ask('保存できませんでした(' + (e.code || e) + ')', [{ label: 'OK', value: 1 }]); }
        return;
      }
    }
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([bytes])); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  // what was in the drives last time
  function saveSession() {
    if (resetting) return;
    Store.put('session', { drives: media.drives.map(d => d && { name: d.name, key: d.key, orig: d.orig }), tape: media.tape, demo: media.demo || null });
  }

  // ---- the panels ----
  function showDrives() {
    const box = $('drives'); box.innerHTML = '';
    media.drives.forEach((d, i) => {
      // drives 1 and 2; 3 and 4 too with the setting, or when a disk is in them (a state, say).  The FDC always has four
      if (i >= 2 && !set.drives4 && !d && !(mz && mz.fdc.hasDisk(i))) return;
      const row = document.createElement('div'); row.className = 'row';
      const dk = mz && mz.fdc.disks[i];
      row.innerHTML = '<span>ドライブ ' + (i + 1) + '</span><span class="name">' + (d ? '<b>' + esc(d.name) + '</b>' + (d.saved ? '(書き込みあり)' : '') : 'なし') + '</span><span class="acts"></span>';
      const acts = row.querySelector('.acts');
      const btn = (t, f, dis) => { const b = document.createElement('button'); b.textContent = t; b.disabled = !!dis; b.addEventListener('click', f); acts.appendChild(b); return b; };
      btn('入れる', () => pick(fs => openFiles(fs, { kind: 'disk', drive: i })));
      btn('出す', () => ejectDisk(i), !d);
      // machine-language programs on the disk (the Disk BASIC directory): load one where it says and start it, as the
      // DOS / monitor's run command would.  Memory is kept, so a program that needs the DOS or monitor the disk booted
      // (DISK MONITOR's MIRANDA jumps back to it) works after that boot.
      const objs = dk ? mz.diskFiles(i).filter(f => f.mode === 1) : [];
      if (objs.length) btn('プログラムを起動', async () => {
        const boot = mz.fdc.record(i, 0)[0] === 1;
        const r = await ask((boot ? '起動したあとの DOS・モニタの上で、' : 'このディスクは起動ディスクではありません。') + '中のプログラムを直接読み込んで始めます(RUN の代わり)。メモリの中身はそのままです。', objs.map((f, k) => ({ label: f.name, value: k + 1 })));
        if (!r.value) return;
        const f = objs[r.value - 1];
        mz.runFile(f.name, mz.readDiskFile(i, f), f.load, f.exec, 'disk');
        canvas.focus();
      });
      const wp = btn(dk && dk.wp ? '書き込み禁止中' : '書き込み可', () => { if (dk) { dk.wp = !dk.wp; showDrives(); } }, !dk);
      if (dk && dk.wp) wp.classList.add('on');
      btn('保存', () => { const b = dk ? dk.toD88() : d.bytes; download(d.name.replace(/\.\w+$/, '') + '.d88', b); }, !d);
      btn('元に戻す', async () => { await Store.del('disk:' + d.key); d.bytes = d.orig; d.saved = false; if (mz) mz.fdc.insert(i, d.bytes, d.name); showDrives(); }, !d || !d.saved);
      box.appendChild(row);
    });
  }
  function showTape() {
    const t = mz && mz.tape;
    $('tapeName').innerHTML = media.tape.length ? media.tape.map(x => '<b>' + esc(x.name) + '</b>').join(' + ') : (t && t.inserted ? '空のテープ' : 'なし');
    showTapeState();
    showTapePos();
  }
  // 止 / 再生 / 録音, and 早送り / 巻戻し while the deck winds (FF, REW, APSS; 2026-12-01)
  let tapeStateNow = '';
  function showTapeState() {
    const t = mz && mz.tape; if (t) t.update(mz.cpu.t);
    const s = t ? (t.playing ? (t.recording ? 'rec' : 'play') : t.winding ? (t.windDir > 0 ? 'ff' : 'rew') : 'stop') : 'stop';
    if (s === tapeStateNow) return;
    tapeStateNow = s;
    const st = $('tapeState'); st.className = 'state ' + (s === 'ff' || s === 'rew' ? 'stop' : s); st.textContent = { stop: '止', play: '再生', rec: '録音', ff: '早送り', rew: '巻戻し' }[s];
  }
  function showTapePos() {
    const t = mz && mz.tape; if (!t) return;
    const pos = t.now(mz.cpu.t) / mz.cpuHz, tot = t.track ? t.track.total / mz.cpuHz : 0;
    $('tapeState').title = Math.floor(pos) + ' / ' + Math.floor(tot) + ' 秒';
  }
  function showRoms() {
    document.querySelectorAll('.realSos').forEach(e => { e.hidden = !REAL_SOS; });
    for (const f of Models.IPL_FAMILIES) $(f.iplSlot + 'Name').textContent = media[f.iplSlot] ? '読み込み済み(本物の IPL で起動)' : 'なし(プレイヤーの IPL で起動)';
    for (const f of Models.IPL_FAMILIES) {
      const s = media.sos[f.id], el = $('sos' + f.romKey + 'Name');
      el.parentNode.style.display = REAL_SOS ? '' : 'none';
      el.textContent = s.sos && s.mon ? 'S-OS とモニタあり(本物の S-OS で起動)' : s.sos ? 'S-OS あり・モニタ(BASIC)待ち' : s.mon ? 'モニタあり・S-OS 待ち' : 'なし(SHEATH で起動)';
    }
    $('fontName').textContent = media.font ? '読み込み済み' : 'なし(プレイヤーの文字)';
    for (const f of Models.MON_FAMILIES) {
      $(f.monSlot + 'Name').textContent = media[f.monSlot] ? '読み込み済み' : ownMonitor(f) ? 'なし(プレイヤーのモニター ' + ownMonName(f) + ' で起動)' : 'なし(' + f.longName + ' は起動できません)';
      $(f.cgSlot + 'Name').textContent = media[f.cgSlot] ? '読み込み済み' : ownFont(f) ? 'なし(プレイヤーの文字)' : 'なし(プレイヤーの文字。英数字だけ)';
    }
    $('kanjiName').textContent = media.kanji ? '読み込み済み(' + (media.kanji.length >> 10) + ' KB)' : 'なし';
    $('kdicName').textContent = media.kdic ? '読み込み済み(' + (media.kdic.length >> 10) + ' KB)' + (media.kanji ? '' : '・漢字 ROM も要ります') : 'なし';
  }
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function pick(f, accept) {
    const i = document.createElement('input'); i.type = 'file'; i.multiple = true; if (accept) i.accept = accept;
    i.addEventListener('change', () => { if (i.files.length) f([...i.files]); }); i.click();
  }

  // ---- buttons ----
  $('model').value = set.model; $('monitor').value = set.monitor; showArt();
  $('kb').value = set.kb; $('kb').addEventListener('change', e => { set.kb = e.target.value; saveSet(); keysReset(); syncKeys(); keyTable(); });
  $('autoSave').checked = set.autoSave; $('autoSave').addEventListener('change', e => { set.autoSave = e.target.checked; saveSet(); });
  $('arrowNum').checked = set.arrowNum; $('padNum').checked = set.padNum !== false; $('tapeFast').checked = set.tapeFast; $('dots').checked = set.dots; $('ejectStart').checked = set.ejectOnStart; $('crisp').checked = set.crisp; $('vwait').checked = set.vwait;
  $('screenWrap').classList.toggle('dots', set.dots);
  $('vol').value = Math.round(set.vol * 100);
  // 機種 from the menu (2026-12-04, the author: the game in the drive came back on the new machine, as if still running):
  //   the disks and tapes come out, and the new machine starts empty.  (A demo, a tape for another machine and a state
  //   switch the machine themselves, with their own media: those do not come here.)
  $('model').addEventListener('change', e => {
    const had = media.drives.some(d => d) || media.tape.length > 0;
    setModel(e.target.value);
    if (had) { ejectAllMedia(); flash('機種を変えたので、ディスクとテープを外しました'); }
    if (running) { powerOn(); flashArt(3000); }
  });
  $('monitor').addEventListener('change', e => { set.monitor = e.target.value; delete set.monBefore80b; saveSet(); draw(); });
  $('padNum').addEventListener('change', e => { set.padNum = e.target.checked; saveSet(); syncKeys(); rebuildOsk(); });
  $('arrowNum').addEventListener('change', e => { set.arrowNum = e.target.checked; saveSet(); syncKeys(); const sh = $('osk').classList.contains('show'); buildOsk(); $('osk').classList.toggle('show', sh); });
  $('tapeFast').addEventListener('change', e => { set.tapeFast = e.target.checked; saveSet(); });
  $('romAutoTape').checked = set.romAutoTape;
  $('romAutoTape').addEventListener('change', e => { set.romAutoTape = e.target.checked; saveSet(); if (mz) mz.romAutoTape = set.romAutoTape; });
  $('scan').value = set.scan;
  $('scan').addEventListener('change', e => { set.scan = e.target.value; saveSet(); present(); });
  $('dots').addEventListener('change', e => { set.dots = e.target.checked; saveSet(); $('screenWrap').classList.toggle('dots', set.dots); fit(); });
  $('ejectStart').addEventListener('change', e => { set.ejectOnStart = e.target.checked; saveSet(); });
  $('crisp').addEventListener('change', e => { set.crisp = e.target.checked; saveSet(); fit(); });
  $('vwait').addEventListener('change', e => { set.vwait = e.target.checked; saveSet(); if (mz) mz.vramWait = set.vwait; });
  // the size of the pad of the screen keyboard (the wheel, or the left / right buttons): 100-168 px, kept in this browser
  function padSize() {
    $('osk').style.setProperty('--pad', set.padSize + 'px'); $('padSize').value = set.padSize; $('padSizeV').textContent = set.padSize + ' px';
    $('osk').style.setProperty('--padL', set.padLeft + 'px'); $('padLeft').value = set.padLeft; $('padLeftV').textContent = set.padLeft + ' px';
  }
  padSize();
  $('padSize').addEventListener('input', e => { set.padSize = +e.target.value; padSize(); saveSet(); });
  $('padLeft').addEventListener('input', e => { set.padLeft = +e.target.value; padSize(); saveSet(); });
  $('drives4').checked = set.drives4;
  $('drives4').addEventListener('change', e => { set.drives4 = e.target.checked; saveSet(); showDrives(); });
  // the folded cards (ステート・ROM・設定・使い方): open or closed is kept in this browser; all closed at first
  const FOLDKEY = 'mz2k-fold';
  const folds = (() => { try { return JSON.parse(localStorage.getItem(FOLDKEY) || '{}'); } catch (e) { return {}; } })();
  document.querySelectorAll('details.fold').forEach(d => {
    d.open = d.id in folds ? !!folds[d.id] : d.dataset.open === '1';   // (data-open: open at the very first visit — the demos, the 画面 part)
    d.addEventListener('toggle', () => { folds[d.id] = d.open; try { localStorage.setItem(FOLDKEY, JSON.stringify(folds)); } catch (e) { /* ignore */ } });
  });
  // the quick state buttons in the ステート heading (a click there must not open or close the card)
  // quick load while a game runs asks first (it replaces the game in progress; the button is near the screen keyboard)
  const qLoadAsk = async () => {
    if (mz && running) { const r = await ask('クイック保存した状態を読み込みますか?(今のゲームの続きは消えます)', [{ label: '読み込む', value: 1 }]); if (!r.value) return; }
    loadSlot('q');
  };
  for (const [id, f] of [['qSave', () => saveSlot('q')], ['qLoad', qLoadAsk]])
    $(id).addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); f(); });
  // 使い方 next to the title: open the help at the bottom and go there
  // ? in the header: the explaining notes (class why) shown or hidden; kept like the folds
  const setWhy = on => { document.body.classList.toggle('whyOn', on); $('whyBtn').setAttribute('aria-pressed', on ? 'true' : 'false'); };
  setWhy(!!folds.why);
  $('whyBtn').addEventListener('click', () => { const on = !document.body.classList.contains('whyOn'); setWhy(on); folds.why = on; try { localStorage.setItem(FOLDKEY, JSON.stringify(folds)); } catch (e) { /* ignore */ } });
  $('openBig').addEventListener('click', () => $('file').click());
  $('helpBtn').addEventListener('click', () => { const h = $('help'); h.open = true; h.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
  // 初期に戻す (2026-12-01, the user's choice): the settings, what was in the drives / tape last time and the open or
  //   closed cards go back to a first visit (a private window), then the page loads again.  Kept: the ROMs, the states,
  //   what programs wrote on disks (disk:<hash>, found again when the same disk goes in) and each game's keys (mz2k-pads).
  //   For "it will not open" that comes from something left in this browser (a green monitor, the wrong model ...).
  $('resetAll').addEventListener('click', async () => {
    const r = await ask('設定・前回入れていたディスクとテープ・欄の開閉を、初めて開いたときの状態に戻して、ページを読み込み直します。ROM・ステート・ディスクに書き込んだ中身・ゲームごとのキーの並びは残ります。' + (mz && running ? '今のゲームの続きは消えます。' : ''), [{ label: '初期に戻す', value: 1 }]);
    if (!r.value) return;
    resetting = true; running = false;
    try { localStorage.removeItem(SETKEY); localStorage.removeItem(FOLDKEY); } catch (e) { /* ignore */ }
    await Store.del('session');
    location.reload();
  });
  // the resets: one button that asks first (so that a slip of a finger in a game does not reset it)
  $('resetBtn').addEventListener('click', async () => {
    if (!(mz && running)) { start(); return; }
    const r = await ask('リセットしますか?\n・IPL: メモリを残したまま、IPL から起動し直します(背面の IPL リセットのボタンと同じ)\n・電源: MZ をまるごと初めの状態から起動し直します\n・全排出+電源: ディスクとテープを全部出してから、電源を入れ直します(ディスクに書いた中身は残り、同じディスクを入れ直すと元に戻ります)',
      [{ label: 'IPL', value: 'ipl' }, { label: '電源', value: 'power' }, { label: '全排出+電源', value: 'clean' }]);
    if (r.value === 'ipl') { setPaused(false); mz.iplReset(); canvas.focus(); }
    else if (r.value === 'power') start();
    else if (r.value === 'clean') {
      for (let i = 0; i < media.drives.length; i++) if (media.drives[i]) ejectDisk(i);
      media.tape = []; mz.tape.eject(); saveSession(); showTape();
      start();
    }
  });
  $('speed').addEventListener('change', () => {
    speed = +$('speed').value || 1;
    $('speed').classList.toggle('on', speed !== 1);
    audio.setSpeed(speed); synced = false;   // the sound starts again from now
    last = performance.now();
    if (gsId && !gsApplying) gsTouched();
  });
  // the speaker picture: waves when the sound is on, a cross when it is off; the volume number follows the slider
  const SPK_ON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="body" d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7"/><path d="M19 6a8.5 8.5 0 0 1 0 12"/></svg>';
  const SPK_OFF = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="body" d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 9.5l5 5M22 9.5l-5 5"/></svg>';
  function soundLabel() {
    const b = $('sound'); b.innerHTML = set.sound ? SPK_ON : SPK_OFF; b.classList.toggle('on', set.sound);
    b.title = set.sound ? '音 あり(押すと消します)' : '音 なし(押すと出します)'; b.setAttribute('aria-label', b.title);
    b.closest('.grp').classList.toggle('muted', !set.sound);
    $('volNum').textContent = Math.round(set.vol * 100); $('volMute').textContent = set.sound ? '音を消す' : '音を出す';
  }
  // on a phone held upright, 音 in the bottom bar opens the volume panel; the mute button is inside it (volMute)
  const phoneBar = () => matchMedia('(max-width: 600px) and (orientation: portrait)').matches;
  function closePanels() {
    const bar = $('sound').closest('.bar'); bar.classList.remove('volOpen', 'moreOpen');
    $('moreBtn').classList.remove('on'); $('moreBtn').setAttribute('aria-expanded', 'false');
  }
  function toggleSound() { set.sound = !set.sound; saveSet(); if (set.sound) audio.start(); soundLabel(); }
  $('sound').addEventListener('click', () => {
    if (!phoneBar()) { toggleSound(); return; }
    const bar = $('sound').closest('.bar'), open = !bar.classList.contains('volOpen');
    closePanels(); bar.classList.toggle('volOpen', open);
  });
  $('volMute').addEventListener('click', toggleSound);
  document.addEventListener('pointerdown', e => { if (phoneBar() && !e.target.closest('.bar.main')) closePanels(); });
  $('vol').addEventListener('input', e => { set.vol = e.target.value / 100; audio.setVolume(set.vol); saveSet(); $('volNum').textContent = e.target.value; });
  // − / ＋: 10 at a time (a finger cannot aim at a small slider); a muted sound is turned on again
  function volStep(d) {
    const v = Math.max(0, Math.min(100, Math.round(set.vol * 100 / 10) * 10 + d));
    set.vol = v / 100; audio.setVolume(set.vol); $('vol').value = v;
    if (!set.sound) { set.sound = true; audio.start(); }
    saveSet(); soundLabel(); flash('音量 ' + v);
  }
  $('volDn').addEventListener('click', () => volStep(-10)); $('volUp').addEventListener('click', () => volStep(10));
  soundLabel();
  $('file').addEventListener('change', e => { openFiles([...e.target.files]); e.target.value = ''; });
  $('tapeIn').addEventListener('click', () => pick(fs => openFiles(fs, { kind: 'tape' })));
  $('tapeBlank').addEventListener('click', () => { media.tape = []; if (mz) mz.tape.blank(); saveSession(); showTape(); });
  $('tapeRew').addEventListener('click', () => { if (mz) { mz.tape.stop(mz.cpu.t); mz.tape.rewind(); } showTape(); });
  $('tapeOut').addEventListener('click', () => { media.tape = []; if (mz) mz.tape.eject(); saveSession(); showTape(); });
  $('tapeSave').addEventListener('click', () => {
    if (!mz || !mz.tape.saved.length) return;
    let n = 0; for (const m of mz.tape.saved) n += m.length;
    const all = new Uint8Array(n); let p = 0; for (const m of mz.tape.saved) { all.set(m, p); p += m.length; }
    download('saved.mzt', all);
  });
  for (const { iplSlot: k } of Models.IPL_FAMILIES) {
    $(k + 'File').addEventListener('change', e => { const f = e.target.files[0]; if (f) readFile(f).then(b => setRom('ipl', f.name, b, k)); e.target.value = ''; });
    $(k + 'Del').addEventListener('click', () => { media[k] = null; Store.del('rom:' + k); showRoms(); });
  }
  $('fontFile').addEventListener('change', e => { const f = e.target.files[0]; if (f) readFile(f).then(b => setRom('font', f.name, b)); e.target.value = ''; });
  for (const { id: fam, romKey: k } of Models.IPL_FAMILIES) {
    $('sos' + k + 'File').addEventListener('change', async e => { const fs = Array.from(e.target.files); e.target.value = ''; for (const f of fs) await setSos(f.name, await readFile(f), fam); });
    $('sos' + k + 'Del').addEventListener('click', () => { media.sos[fam] = {}; Store.del('rom:sos' + k); Store.del('rom:mon' + k); showRoms(); });
  }
  $('fontDel').addEventListener('click', () => { media.font = null; Store.del('rom:font'); showRoms(); draw(); });
  for (const f of Models.MON_FAMILIES) for (const k of [f.monSlot, f.cgSlot]) {
    $(k + 'File').addEventListener('change', e => { const x = e.target.files[0]; if (x) readFile(x).then(b => setRom(k, x.name, b)); e.target.value = ''; });
    $(k + 'Del').addEventListener('click', () => { media[k] = null; Store.del('rom:' + k); showRoms(); if (k === f.cgSlot && isK() && mz && Models.fam(set.model) === f) { mz.cg = ownFont(f); draw(); } });
  }
  for (const k of ['kanji', 'kdic']) {
    $(k + 'File').addEventListener('change', e => {
      const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      readFile(f).then(b => {
        const want = k === 'kanji' ? 131072 : 16384;
        if (b.length !== want) { ask(f.name + ' は ' + (b.length >> 10) + ' KB でした。' + (k === 'kanji' ? '漢字 ROM は 128 KB' : '辞書 ROM は 16 KB') + 'のはずです。', [{ label: 'OK', value: 1 }]); return; }
        setRom(k, f.name, b);
      });
    });
    $(k + 'Del').addEventListener('click', () => { media[k] = null; Store.del('rom:' + k); if (mz) { mz.kanjiRom = media.kanji; mz.dicRom = media.kdic; } showRoms(); });
  }

  // ---- the expansion devices (2026-12-01) ----
  // the printer: what the programs print, kept while the page is open.  As text: ESC and the byte after it (the
  //   printer's control codes) left out, CR / LF -> a new line, A1h-DFh as half-width kana (JIS X 0201), other
  //   codes as '・'.  As it is: the bytes.
  function lptText(bytes) {
    let o = '', esc = false, lastCR = false;
    for (const b of bytes) {
      if (esc) { esc = false; continue; }
      if (b === 0x1B) { esc = true; continue; }
      if (b === 0x0A) { if (!lastCR) o += '\n'; lastCR = false; continue; }
      lastCR = b === 0x0D; if (lastCR) { o += '\n'; continue; }
      o += b >= 0x20 && b < 0x7F ? String.fromCharCode(b) : b >= 0xA1 && b <= 0xDF ? String.fromCharCode(0xFF61 + b - 0xA1) : b === 0x09 ? '\t' : '・';
    }
    return o;
  }
  let lptShowAt = 0;
  function lptAdd(b) { media.lpt.push(b); if (!lptShowAt) lptShowAt = setTimeout(showLpt, 100); }
  function showLpt() {
    lptShowAt = 0;
    const out = $('lptOut'), n = media.lpt.length;
    out.hidden = !n; out.textContent = lptText(media.lpt); out.scrollTop = out.scrollHeight;
    $('lptCount').textContent = n ? n + ' バイト' : '';
    $('lptSave').disabled = $('lptRaw').disabled = $('lptClear').disabled = !n;
  }
  $('lptOn').checked = set.printer;
  $('lptOn').addEventListener('change', e => { set.printer = e.target.checked; saveSet(); if (mz) mz.printerOn = set.printer; });
  $('lptSave').addEventListener('click', () => download('printer.txt', new TextEncoder().encode(lptText(media.lpt))));
  $('lptRaw').addEventListener('click', () => download('printer.bin', new Uint8Array(media.lpt)));
  $('lptClear').addEventListener('click', () => { media.lpt = []; showLpt(); });
  // the MZ-1R12: 32 KB kept in this browser ('ext:sram'), saved a moment after the programs write to it
  function sramCard() { if (!media.sram) media.sram = new Uint8Array(32768).fill(0xff); return media.sram; }
  let sramSaveAt = 0;
  function sramWritten() { if (!sramSaveAt) sramSaveAt = setTimeout(() => { sramSaveAt = 0; if (media.sram) Store.put('ext:sram', media.sram.slice()); showSram(); }, 1000); }
  function showSram() {
    const c = media.sram, used = c && c.some(x => x !== 0xff);
    $('sramState').textContent = !used ? '空' : c[0] === 0 ? '中身あり(先頭 00h: 起動できます)' : '中身あり';
    $('sramSave').disabled = $('sramClear').disabled = !used; $('sramBoot').disabled = !(c && c[0] === 0);
  }
  $('sramOn').checked = set.sram;
  $('sramOn').addEventListener('change', e => { set.sram = e.target.checked; saveSet(); if (mz) mz.sram = set.sram ? sramCard() : null; });
  $('sramFile').addEventListener('change', e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    readFile(f).then(async b => {
      if (b.length > 32768) { ask(f.name + ' は ' + b.length + ' バイトで、32 KB(32768 バイト)より大きいので入りません。', [{ label: 'OK', value: 1 }]); return; }
      const c = sramCard(); c.fill(0xff); c.set(b); await Store.put('ext:sram', c.slice());
      if (!set.sram) { set.sram = true; $('sramOn').checked = true; saveSet(); }
      if (mz) mz.sram = c;
      showSram();
    });
  });
  $('sramBoot').addEventListener('click', () => {
    if (!set.sram) { set.sram = true; $('sramOn').checked = true; saveSet(); }
    forceSlash = 2 * Models.cpuHz(set.model);   // the T of the new machine, which starts at 0
    if (!running && set.sound) audio.start();
    showMsg(''); powerOn();
  });
  $('sramSave').addEventListener('click', () => { if (media.sram) download('MZ-1R12.bin', media.sram.slice()); });
  $('sramClear').addEventListener('click', async () => {
    const r = await ask('拡張 SRAM の中身を消しますか?(元に戻せません)', [{ label: '消す', value: 1 }]); if (!r.value) return;
    sramCard().fill(0xff); await Store.del('ext:sram'); showSram();
  });
  // the demos by machine (2026-12-11, 作者 chose plan B): a heading a family, the demos of the machine chosen now first (marked
  //   いまの機種), the others after it in the order of the page's title (80K, 700, 80B, 2000); a family with no demo has no
  //   heading (80B: later).  The groups flow side by side, so the one-demo groups share a line; a long one scrolls sideways.
  //   Made again when the machine changes (setModel), so that its demos come first
  const DEMO_HEAD = { mz2000: 'MZ-2000 / 2200 共通', mz80k: 'MZ-80K', mz700: 'MZ-700', mz80b: 'MZ-80B' };
  const demoFam = d => Models.family(Models.usable(d.model || 'mz2000'));
  const demoFams = [...new Set(Models.TITLE.map(m => m.family))];   // 80K, 700, 80B, 2000
  const demoCard = (d, i) => '<button class="demoCard" type="button" data-demoi="' + i + '" ' + (d.disk ? 'data-demo="' + d.disk + '"' : 'data-demotape="' + d.tape + '"') + ' title="' + d.title + '"><img src="img/demo/' + d.img + '.jpg" alt="" loading="lazy" width="320" height="240"><span>' + d.title + (d.ver ? ' <small class="ver">' + d.ver + '</small>' : '') + '</span></button>';
  function showDemos() {
    const now = Models.family(set.model), el = $('demoGroups');
    const fams = [now, ...demoFams.filter(f => f !== now)].filter(f => DEMOS.some(d => demoFam(d) === f));
    el.innerHTML = fams.map(f => { const ds = DEMOS.map((d, i) => [d, i]).filter(([d]) => demoFam(d) === f);
      return '<div class="demoGrp" data-fam="' + f + '"><div class="demoHead"><b>' + (DEMO_HEAD[f] || Models.fam(f).name) + '</b><small>' + ds.length + ' 本</small>' + (f === now ? '<span class="now">いまの機種</span>' : '') + '</div>'
        + '<div class="demoStrip">' + ds.map(([d, i]) => demoCard(d, i)).join('') + '</div></div>'; }).join('');
  }
  showDemos(); demosShown = true;
  // a demo: a disk goes into drive 1 (the other drives and the tape come out), or a tape goes in (the disks come out);
  //   the machine is the demo's (model: MZ-2000 when not named; HAKOYA is the MZ-80K's, STAR FORT the MZ-700's), and it starts from it (or the start screen asks for the tap first)
  //   resume: the auto save's { name, time }, offered on the start screen beside it (a reload keeps the #name)
  //   (2026-12-10) the file is asked for with cache 'no-cache': the browser checks with the server each time (a short answer
  //   when it is the same), so a new version of a demo shows at once, not after the server's 10 minutes of caching; offline,
  //   the service worker's saved copy.  media.demo: the demo in the drive / tape (anything else going in or out clears it),
  //   kept in the session, so that opening the page again without #name takes the demo afresh, not the old copy kept here
  async function demoMedia(d) {
    const r = await fetch(d.disk || d.tape, { cache: 'no-cache' }); if (!r.ok) throw new Error(r.status);
    const bytes = new Uint8Array(await r.arrayBuffer());
    const model = d.model || 'mz2000';
    if (set.model !== model) setModel(model);
    if (d.disk) {
      for (let i = 1; i < 4; i++) if (media.drives[i]) ejectDisk(i);
      media.tape = []; if (mz) mz.tape.eject(); showTape();
      await insertDisk(0, d.name, bytes, true);
    } else {
      if (d.monitor && set.monitor !== d.monitor) { set.monitor = d.monitor; delete set.monBefore80b; $('monitor').value = set.monitor; saveSet(); }
      for (let i = 0; i < 4; i++) if (media.drives[i]) ejectDisk(i);
      insertTape([{ name: d.name, bytes }], false);
    }
    media.demo = demoKey(d); saveSession();
  }
  async function playDemo(d, resume) {
    try {
      await demoMedia(d);
      if (running) powerOn(); else start(null, resume || null, d.title);
    } catch (e) { ask('デモを読み込めませんでした(' + e.message + ')', [{ label: 'OK', value: 1 }]); }
  }
  $('demoGroups').addEventListener('click', e => {   // (one listener: the cards are made again when the machine changes)
    const b = e.target.closest('[data-demoi]'); if (!b) return;
    const d = DEMOS[+b.dataset.demoi]; setDemoUrl(d); playDemo(d);
  });
  // ---- a demo named in the address (2026-12-10, the author): .../#xela (or ?game=xela) opens the player with that demo in.
  //   Names: the short name (the picture's) or the file's (xelablade); any case.  Clicking a demo puts its name there
  //   (replaceState: no new history entry, so 戻る works as before) for sharing; a file of one's own takes it away ----
  const demoKey = d => d.img;
  function demoByName(n) {
    n = String(n || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
    if (!n) return null;
    return DEMOS.find(d => n === demoKey(d) || n === (d.disk || d.tape).replace(/^.*\//, '').replace(/\.\w+$/, '').toLowerCase().replace(/[\s_-]+/g, '')) || null;
  }
  function urlName() {
    let h = location.hash.replace(/^#/, '');
    try { h = decodeURIComponent(h); } catch (e) { /* as it is */ }
    if (h) return h;
    try { return new URLSearchParams(location.search).get('game') || ''; } catch (e) { return ''; }
  }
  function setDemoUrl(d) {
    try {
      const u = new URL(location.href); u.searchParams.delete('game'); u.hash = d ? demoKey(d) : '';
      const s = u.href.replace(/#$/, '');
      if (s !== location.href) history.replaceState(history.state, '', s);
    } catch (e) { /* ignore */ }
  }
  // the address changed while the page is open (typed, or a link to another demo): that demo
  window.addEventListener('hashchange', () => { const d = demoByName(urlName()); if (d) { setDemoUrl(d); playDemo(d); } });
  // drag and drop anywhere
  let dragN = 0;
  window.addEventListener('dragenter', e => { e.preventDefault(); dragN++; document.body.classList.add('dragging'); });
  window.addEventListener('dragleave', () => { if (--dragN <= 0) { dragN = 0; document.body.classList.remove('dragging'); } });
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => { e.preventDefault(); dragN = 0; document.body.classList.remove('dragging'); if (e.dataTransfer.files.length) openFiles([...e.dataTransfer.files]); });


  // ---- pause: the whole MZ stops (CPU, timers, tape, disk); the screen stays as it is, and the signs are outside it ----
  function setPaused(on) {
    if (paused === on) return;
    paused = on;
    if (on) { audio.stop(); synced = false; }
    keysReset(); osk.clear(); gpad.clear(); syncKeys();
    $('osk').querySelectorAll('.k.on').forEach(k => k.classList.remove('on'));
    last = performance.now();
    showPause(); wakeSync();
  }
  function togglePause() { if (mz && running) setPaused(!paused); }
  function showPause() {
    const b = $('pause'); b.innerHTML = (paused ? PLAY_SVG : PAUSE_SVG) + '<span class="lbl">' + (paused ? '再開' : '一時停止') + '</span>'; b.title = paused ? '再開する(Ctrl+Shift+P)' : 'MZ を止める(Ctrl+Shift+P)'; b.setAttribute('aria-label', paused ? '再開' : '一時停止'); b.classList.toggle('pauseOn', paused);
    $('screenWrap').classList.toggle('paused', paused);
    $('pauseBadge').hidden = !paused;
    document.title = (paused ? '⏸ ' : '') + baseTitle;
    const k = $('osk').querySelector('.pausek'); if (k) { k.classList.toggle('pauseOn', paused); k.textContent = paused ? '▶' : '⏸'; }
  }
  $('pause').addEventListener('click', () => { togglePause(); canvas.focus(); });
  $('fsBtn').hidden = !fsOk; $('fsBtn').addEventListener('click', toggleFull);
  // the … button (narrow screens only): shows / hides speed, save picture, machine and monitor
  $('moreBtn').addEventListener('click', () => {
    const bar = $('moreBtn').closest('.bar'); bar.classList.remove('volOpen'); const on = bar.classList.toggle('moreOpen');
    $('moreBtn').classList.toggle('on', on); $('moreBtn').setAttribute('aria-expanded', String(on));
    fit();
  });

  // ---- names of saved files: ソフト名_年月日-時分秒 ----
  function softName() {
    const d = media.drives[0];
    let n = d ? d.name.replace(/\.\w+$/, '') : '';
    if (!n && mz && mz.tape.files.length && mz.tape.files[0].name) n = mz.tape.files[0].name.replace(/[\r\0].*$/, '').trim();
    if (!n) n = Models.get(set.model) ? Models.name(set.model) : 'MZ';
    return n.replace(/[\/\\:*?"<>|\x00-\x1f]/g, '_').trim() || 'MZ';
  }
  function stamp(t) {
    const d = new Date(t || Date.now()), p = (v, n) => String(v).padStart(n || 2, '0');
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }
  function when(t) { const d = new Date(t), p = v => String(v).padStart(2, '0'); return d.getFullYear() + '/' + p(d.getMonth() + 1) + '/' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()); }
  const toBytes = c => new Promise(res => c.toBlob(b => b.arrayBuffer().then(a => res(new Uint8Array(a))), 'image/png'));

  // ---- the screen as a PNG: 640 x 400 with square dots; with 4:3 dots 1280 x 960 (the 640 x 400 picture doubled
  //      without blurring, then 800 -> 960 lines).  走査線 as set (darkened before the 800 -> 960) ----
  $('shot').addEventListener('click', async () => {
    if (!mz) return;
    draw();
    let c = src;
    const scan = !!SCAN_DARK[set.scan];
    if (set.dots && scan) {
      c = document.createElement('canvas'); c.width = 640; c.height = 400;
      const cc = c.getContext('2d'); cc.drawImage(src, 0, 0); scanLines(cc, 640, 400);
    }
    if (!set.dots) {
      const a = document.createElement('canvas'); a.width = 1280; a.height = 800;
      const ac = a.getContext('2d'); ac.imageSmoothingEnabled = false; ac.drawImage(src, 0, 0, 1280, 800);
      if (scan) scanLines(ac, 1280, 800);
      c = document.createElement('canvas'); c.width = 1280; c.height = 960;
      const cc = c.getContext('2d'); cc.imageSmoothingEnabled = true; cc.imageSmoothingQuality = 'high'; cc.drawImage(a, 0, 0, 1280, 960);
    }
    download(softName() + '_' + stamp() + '.png', await toBytes(c));
  });

  // ---- states: a quick one (q) and slots 1-3 in this browser, and files (.mz2ks) ----
  const SLOTS = [['a', '自動'], ['q', 'クイック'], ['1', 'スロット 1'], ['2', 'スロット 2'], ['3', 'スロット 3']];
  function thumb() {
    const c = document.createElement('canvas'); c.width = 192; c.height = 120;
    const x = c.getContext('2d'); x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, 192, 120);
    return c.toDataURL('image/png');
  }
  async function makeState() {
    const extra = {
      name: softName(),
      drives: media.drives.map((d, i) => { if (!d) return null; const dk = mz.fdc.disks[i]; return { name: d.name, key: d.key, orig: (d.saved || (dk && dk.changed)) ? d.orig : null }; }),
      tapeNames: media.tape.map(t => t.name)
    };
    return { bytes: await window.MZState.save(mz, extra), name: extra.name };
  }
  let busy = false;
  async function saveSlot(id) {
    if (busy) return;
    if (!mz || !running) { flash('動いていないので保存できません(ゲームを始めてから)'); return; }
    busy = true;
    try {
      draw();
      const { bytes, name } = await makeState();
      await Store.put('state:' + id, { name, time: Date.now(), model: mz.model, gameId: mz.gameId || null, thumb: thumb(), bytes });
      keepAsk();
      flash((SLOTS.find(s => s[0] === id) || [0, ''])[1] + 'に保存しました');
      showStates();
    } catch (e) { ask('保存できませんでした: ' + e.message, [{ label: 'OK', value: 1 }]); }
    busy = false;
  }
  // ---- 自動セーブ (2026-12-05, the user's choice): Safari on the iPhone often throws away a tab that went to the back,
  //   and the game was lost with it.  While the MZ runs (not paused), the "自動" slot is written every minute of play,
  //   and when the page is hidden (the home button, another app, another tab; best effort, the browser may freeze the
  //   page before the write ends, so the minute's save is the one to count on).  Not in the first 20 s after power on
  //   or a load, so that opening the page and starting afresh does not at once write over the game left there.
  //   The next visit offers 続きから on the start screen.  Off: 設定 → 自動セーブ.
  const AUTO_EVERY = 60000, AUTO_FIRST = 20000;
  let runMs = 0, autoAt = 0;   // ms the MZ has run since power on / a load; runMs at the last auto save
  async function autoSave(why) {
    if (!set.autoSave || busy || !mz || !running || paused && why !== 'hide') return;
    if (runMs < AUTO_FIRST || runMs - autoAt < (why === 'hide' ? 3000 : AUTO_EVERY)) return;
    autoAt = runMs; busy = true;
    try {
      draw();
      const { bytes, name } = await makeState();
      await Store.put('state:a', { name, time: Date.now(), model: mz.model, gameId: mz.gameId || null, thumb: thumb(), bytes });
      keepAsk();
      if (why !== 'hide') showStates();
    } catch (e) { /* the next one */ }
    busy = false;
  }
  async function loadSlot(id) {
    if (busy) return;
    const r = await Store.get('state:' + id);
    if (!r) { flash((SLOTS.find(s => s[0] === id) || [0, ''])[1] + 'は空です'); return; }
    await loadState(new Uint8Array(r.bytes));
  }
  async function exportSlot(id) {
    const r = await Store.get('state:' + id); if (!r) return;
    download(r.name + '_' + stamp(r.time) + '.mz2ks', new Uint8Array(r.bytes));
  }
  async function loadState(bytes) {
    if (busy) return;
    busy = true;
    try {
      const st = await window.MZState.read(bytes);
      let ipl = null;
      if (st.meta.ipl) {
        const mine = iplFor(st.meta.model);
        if (mine && window.MZState.hash(mine) === st.meta.ipl) ipl = mine;
        else ask('このステートは IPL ROM を使っていましたが、同じ ROM が読み込まれていません。続きはそのまま動きますが、IPL リセットや電源を入れ直したときはプレイヤーの IPL で起動します。', [{ label: 'OK', value: 1 }]);
      }
      if (set.model !== st.meta.model) setModel(st.meta.model);
      // the drives and the tape as the page shows them
      const ex = st.extra || {}, fd = st.s.fdc.disks;
      for (let i = 0; i < 4; i++) {
        const d = ex.drives && ex.drives[i];
        if (!fd[i] || !d) { media.drives[i] = null; continue; }
        const bytes = fd[i].d88, orig = d.orig || bytes;
        media.drives[i] = { name: d.name, key: d.key, bytes, orig, saved: !!d.orig };
        if (d.orig) await Store.put('disk:' + d.key, bytes); else await Store.del('disk:' + d.key);
      }
      media.tape = (st.s.tape.src || []).map((b, i) => ({ name: (ex.tapeNames && ex.tapeNames[i]) || 'tape' + (i + 1) + '.mzt', bytes: b }));
      const sdemo = demoOf(st.s.mz && st.s.mz.gameId); media.demo = sdemo ? demoKey(sdemo) : null;   // (a demo's state: the page opened again takes that demo afresh)
      saveSession();
      if (!running) { if (set.sound) audio.start(); showMsg(''); after = null; }
      powerOn(st, ipl);
      $('tapeSave').disabled = !mz.tape.saved.length;
      flash('ステートを読み込みました' + (ex.name ? '(' + ex.name + ')' : ''));
    } catch (e) { ask('ステートを読み込めませんでした: ' + e.message, [{ label: 'OK', value: 1 }]); }
    busy = false;
  }
  async function showStates() {
    const box = $('states'), rows = [];
    for (const [id, label] of SLOTS) {
      const r = await Store.get('state:' + id);
      const row = document.createElement('div'); row.className = 'srow' + (r ? '' : ' empty');
      row.innerHTML = (r ? '<img class="thumb" alt="">' : '<span class="thumb none">空</span>') +
        '<span class="info"><b>' + esc(label) + (r ? ': ' + esc(r.name) : '') + '</b>' + (r ? esc(when(r.time)) + ' ・ ' + esc(Models.name(r.model)) + ' ・ ' + Math.max(1, Math.round(r.bytes.byteLength / 1024)) + ' KB' : '') + '</span><span class="acts"></span>';
      if (r) row.querySelector('img').src = r.thumb;
      const acts = row.querySelector('.acts');
      const btn = (t, f, dis) => { const b = document.createElement('button'); b.textContent = t; b.disabled = !!dis; b.addEventListener('click', f); acts.appendChild(b); };
      if (id !== 'a') btn('保存', () => saveSlot(id));
      // an empty slot: only 保存 (the greyed 読み込む / 書き出す / 消す were 12 buttons that could not be pressed; 2026-12-06)
      if (r) {
        btn('読み込む', () => loadSlot(id));
        btn('書き出す', () => exportSlot(id));
        btn('消す', async () => { await Store.del('state:' + id); showStates(); });
      } else if (id === 'a') row.querySelector('.info').insertAdjacentHTML('beforeend', '<span>まだありません(遊ぶと自動で入ります)</span>');
      rows.push(row);
    }
    box.innerHTML = ''; rows.forEach(x => box.appendChild(x));
    const q = await Store.get('state:q');
    $('qLoad').disabled = !q;
    // say why the button is grey (a tooltip does not show on a phone, and not on a disabled button)
    $('qNote').textContent = q ? 'クイック保存: ' + when(q.time).slice(5, 16) : 'クイック保存はまだありません';
    $('qLoad').title = q ? 'クイック保存を読み込む(Ctrl+Shift+L)' : 'まだクイック保存がありません。先に「クイック保存」を押してください';
  }
  $('stateFile').addEventListener('click', () => pick(fs => { if (fs[0]) readFile(fs[0]).then(loadState); }, '.mz2ks'));

  // ---- keeping what is saved (2026-12-05) ----
  //   keepAsk: ask the browser not to throw this site's data away when space runs short (navigator.storage.persist).
  //   Chrome and Safari answer by themselves (by how the site is used; installed to the home screen helps), Firefox may
  //   ask the user.  Asked once a visit, when there is something worth keeping (a state, a ROM, a written disk).
  let keepAsked = false;
  function keepAsk() {
    if (keepAsked || !navigator.storage || !navigator.storage.persist) return;
    keepAsked = true;
    navigator.storage.persisted().then(p => p || navigator.storage.persist()).then(showKeep, () => {});
  }
  async function showKeep() {
    const el = $('keepNote'); if (!el) return;
    let t = '';
    try {
      const st = navigator.storage;
      const p = st && st.persisted ? await st.persisted() : false;
      const e = st && st.estimate ? await st.estimate() : null;
      t = (e && e.usage ? '使用中 ' + (e.usage >= 1048576 ? (e.usage / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(e.usage / 1024)) + ' KB') + '。' : '') +
        (p ? 'ブラウザに「消さない」と認められています。' : 'ブラウザの都合(空きが足りない・しばらく開かない など)で消えることがあります。');
    } catch (err) { t = ''; }
    el.textContent = t + '大事なものはバックアップを書き出しておいてください。';
  }
  //   The backup: all of IndexedDB (ROMs, disks, states, last time's drives, the MZ-1R12) and the settings / keys / cards.
  const LOCALS = [SETKEY, PADKEY, FOLDKEY, GSKEY];
  $('backupOut').addEventListener('click', async () => {
    try {
      const entries = await Store.all(), local = {};
      for (const k of LOCALS) { const v = localStorage.getItem(k); if (v !== null) local[k] = v; }
      local[SETKEY] = JSON.stringify(set);   // the settings as they are now, the defaults too (nothing may have been changed yet)
      const bytes = await window.MZBackup.make(entries, local);
      download('MZ-2K_backup_' + stamp() + '.mz2kb', bytes);
    } catch (e) { ask('書き出せませんでした: ' + e.message, [{ label: 'OK', value: 1 }]); }
  });
  $('backupIn').addEventListener('click', () => pick(fs => { if (fs[0]) readFile(fs[0]).then(restoreBackup); }, '.mz2kb'));
  async function restoreBackup(bytes) {
    let b;
    try { b = await window.MZBackup.read(bytes); } catch (e) { ask('読み込めませんでした: ' + e.message, [{ label: 'OK', value: 1 }]); return; }
    const r = await ask(when(b.meta.time) + ' のバックアップ(' + b.entries.length + ' 件)から戻します。ROM・ステート・ディスクに書き込んだ中身・設定・ゲームごとのキーのうち、同じものは上書きされます(バックアップに無いものは残ります)。そのあとページを読み込み直します。',
      [{ label: '戻す', value: 1 }]);
    if (!r.value) return;
    resetting = true; running = false;   // nothing more of this visit is written over what comes back
    for (const [k, v] of b.entries) await Store.put(k, v);
    try { for (const k of LOCALS) if (typeof b.local[k] === 'string') localStorage.setItem(k, b.local[k]); } catch (e) { /* ignore */ }
    location.reload();
  }
  // a short note at the bottom of the window (not over the MZ's screen)
  let flashTimer = 0;
  function flash(text) {
    const t = $('toast'); t.textContent = text; t.hidden = false;
    clearTimeout(flashTimer); flashTimer = setTimeout(() => { t.hidden = true; }, 1800);
  }

  // ---- start: the first click or key (browsers play sound only after one) ----
  let after = null;
  // resume: the auto save left last time ({ name, time }); the start screen then offers 続きから beside the fresh start
  // title: the demo that is in (named on the start screen)
  // the auto save is of an older version of a demo (its game id is not the newest of the demo's ids; 2026-12-10): said on 続きから.
  //   The state holds the disk / tape it was made with, so it goes on in that version; a fresh start takes the new one
  const resumeOld = r => { const d = r && demoOf(r.gameId); return !!(d && r.gameId !== d.ids[0]); };
  function start(then, resume, title) {
    if (running) { powerOn(); if (then) then(); return; }
    after = then || null;
    showArt();
    const t = title ? esc(title) + ' を' : '';
    showMsg('<div class="go"><b>▶ <span class="pc">クリックで' + t + '始める</span><span class="touch">タップで' + t + '始める</span></b><span class="pc">(どのキーでも始まります)</span>' +
      (resume ? '<button id="resumeBtn" class="resume">続きから: ' + esc(resume.name) + (resumeOld(resume) ? '(旧版)' : '') + '<small>' + esc(when(resume.time).slice(5, 16)) + ' の自動セーブ' + (resumeOld(resume) ? '・旧版のまま続きます' : '') + '</small></button>' : '') + '</div>');
    // (the finger: go() below takes it at pointerdown, as the screen cancels touchend and so the click; Enter / Space: the click)
    if (resume) $('resumeBtn').addEventListener('click', e => { e.stopPropagation(); if (e.detail === 0 && !running) { if (set.sound) audio.start(); loadSlot('a'); } });
  }
  function go(e) {
    if (running || msg.hidden) return;
    if (e.type === 'keydown' && (e.ctrlKey || e.metaKey || e.altKey)) return;
    // 続きから: on the screen, where touchend is cancelled (no click comes on a phone), so it is taken here.  The sound starts
    //   now, within the touch (the state is read after awaits, too late for the browser to allow it)
    if (e.type === 'pointerdown' && e.target.closest && e.target.closest('#resumeBtn')) {
      e.preventDefault(); e.stopPropagation();
      if (set.sound) audio.start();
      loadSlot('a'); return;
    }
    if (e.target.closest && e.target.closest('button, select, input, label, summary, #dlg') && e.target !== canvas) return;
    e.preventDefault();
    if (set.sound) audio.start();
    showMsg(''); powerOn();
    if (after) { after(); after = null; }
  }
  window.addEventListener('pointerdown', go, true); window.addEventListener('keydown', go, true);
  // iOS Safari allows sound only inside touchend / click (pointerdown is not enough), so the start tap alone may leave the
  //   sound locked.  Until the context runs, every later gesture tries again (the mute setting is kept: only with sound on).
  const relock = () => { if (set.sound && audio.locked) audio.start(); };
  for (const ev of ['pointerup', 'touchend', 'click', 'keydown']) window.addEventListener(ev, relock, true);

  // ---- open: the ROMs and what was in the drives last time ----
  (async function () {
    const ipl = await Store.get('rom:ipl'), fnt = await Store.get('rom:font');
    for (const { iplSlot: k } of Models.IPL_FAMILIES) { const r = k === 'ipl' ? ipl : await Store.get('rom:' + k); if (r) media[k] = new Uint8Array(r.bytes); }
    for (const { id: fam, romKey: k } of Models.IPL_FAMILIES) for (const part of ['sos', 'mon']) {
      const r = await Store.get('rom:' + part + k); if (r) { media.sos[fam][part] = new Uint8Array(r.bytes); media.sos[fam][part + 'Name'] = r.name; }
    }
    // before 2026-11-30 there was one IPL slot: an MZ-80B ROM kept there moves to its own (if that is free)
    if (media.ipl && iplKind(media.ipl) === 'ipl80b') {
      if (!media.ipl80b) { media.ipl80b = media.ipl; await Store.put('rom:ipl80b', ipl); }
      media.ipl = null; await Store.del('rom:ipl');
    }
    if (fnt) media.font = new Uint8Array(fnt.bytes);
    for (const f of Models.MON_FAMILIES) for (const k of [f.monSlot, f.cgSlot]) { const r = await Store.get('rom:' + k); if (r) media[k] = new Uint8Array(r.bytes); }
    const kan = await Store.get('rom:kanji'), kdic = await Store.get('rom:kdic'), sr = await Store.get('ext:sram');
    if (kan) media.kanji = new Uint8Array(kan.bytes);
    if (kdic) media.kdic = new Uint8Array(kdic.bytes);
    if (sr) media.sram = new Uint8Array(sr);
    const s = await Store.get('session');
    if (s && !set.ejectOnStart) {   // (the setting 起動時にディスクとテープを外す: the drives start empty; the saved disk contents stay)
      for (let i = 0; i < 4; i++) { const d = s.drives && s.drives[i]; if (d && d.orig) await insertDisk(i, d.name, new Uint8Array(d.orig), true); }
      if (s.tape && s.tape.length) media.tape = s.tape.map(t => ({ name: t.name, bytes: new Uint8Array(t.bytes) }));
      media.demo = s.demo || null;
    }
    showRoms(); showDrives(); showTape(); showStates(); showLpt(); showSram(); fit(); showKeep(); gsShow();
    // a demo named in the address: it goes in, and the start screen names it (続きから too, if there is an auto save:
    //   a reload after clicking a demo keeps its #name, and must not lose the game played since)
    const a = set.autoSave && await Store.get('state:a'), resume = a ? { name: a.name, time: a.time, gameId: a.gameId || null } : null;
    const un = urlName(), ud = un && demoByName(un);
    // a demo left in the drive / tape last time: taken afresh (a new version replaces the copy kept here; offline with no
    //   saved copy: the kept one stays)
    const sd = !ud && media.demo && demoByName(media.demo);
    if (sd) { try { await demoMedia(sd); } catch (e) { /* the copy kept here */ } }
    if (ud) { setDemoUrl(ud); await playDemo(ud, resume); return; }
    if (un) { flash('「' + un.slice(0, 40) + '」というデモはありません'); setDemoUrl(null); }
    start(null, resume);
  })();
})();
