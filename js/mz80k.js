// mz80k.js -- the Sharp MZ-80K / MZ-1200 (the "80K family"), with the user's own monitor ROM and character ROM.
//   A core of its own: mz.js (MZ-80B / 2000 / 2200) is not touched.  The MZ-700 is meant to come in later as a
//   difference on this core (colour V-RAM, bank switching, its clock).
//
//   opt.model:   'mz80k' (default) or 'mz1200' (the same machine to the program)
//   opt.monitor: the monitor ROM, 4 KB at 0000h (SP-1002, or a compatible one such as 80ktc, or the player's own
//                MZP-80K: web/js/mon80k.js, which the page gives when the user has none).  Without it 0000h-0FFFh read FFh
//   opt.cg:      the character ROM, 2 KB: 256 characters of 8 x 8 dots, a byte a row, bit 7 at the left.  Without it the
//                screen is drawn with the player's own font (letters, digits and signs only; see FALLBACK)
//   opt.ram:     power-on RAM (64 KB image; 1000h-CFFFh is used); otherwise random, as on a real machine
//
//   Hardware (the monitor SP-1002 and the MAME/MESS mz80 driver, 2026-12-10):
//     0000h-0FFFh monitor ROM, 1000h-CFFFh RAM (48 KB), D000h-D3FFh V-RAM (1 KB; seen again up to DFFFh),
//     E000h-E003h 8255:  A out: bits 0-3 the key row (0-9), bit 7 restarts the cursor blink (556);
//                        B in:  the keys of that row, 0 = down;
//                        C out: bit 0 V-GATE (0 = the screen is blank; the monitor blanks it while it scrolls),
//                               bit 1 WDATA (tape), bit 2 (the monitor sets it by the small-letter key; not used here),
//                               bit 3 M-ON (a pulse 0 -> 1 turns the tape motor on / off);
//                        C in:  bit 4 the motor runs, bit 5 RDATA, bit 6 the cursor blink (556), bit 7 = 1 while the
//                               screen is drawn, 0 in the vertical blanking (the monitor writes V-RAM just after 1 -> 0)
//     E004h-E007h 8253:  CLK0 1 MHz -> the speaker (gate: E008h bit 0); CLK1 31.25 kHz; OUT1 -> CLK2; OUT2 -> INT
//                        (the monitor's clock: counter 1 divides by 31250, counter 2 counts the seconds of 12 hours)
//     E008h:             write bit 0 = the speaker's gate; read bit 0 = TEMPO (a 556, about 17 Hz: MELODY counts it)
//     No other ports.  The CPU is a Z80 at 2 MHz; IM 1 (0038h jumps to 1038h, where the monitor puts its clock routine).
(function (g) {
  'use strict';
  const Z80 = g.Z80 || require('./z80.js').Z80;
  const PIT8253 = g.PIT8253 || require('./pit8253.js').PIT8253;
  const Tape = g.Tape || require('./tape.js').Tape;
  const Models = g.MZModels || require('./models.js').MZModels;

  // the machine's timing (an instance's this.hw; the MZ-700 core (mz700.js) passes its own as opt.hw):
  //   cpuHz the Z80's clock; pit0Hz counter 0's clock (the speaker); pit1Div counter 1's clock = cpuHz / pit1Div;
  //   the screen: 60 frames a second, `lines` lines of lineT T, visLines of them drawn (25 rows of 8 dots);
  //   tempoHalf TEMPO (E008h bit 0) changes every tempoHalf T; blinkHalf the cursor blink (C bit 6)
  const HW_80K = {
    cpuHz: 2000000, pit0Hz: 1000000, pit1Div: 64,          // 2 MHz / 64 = 31.25 kHz (counter 1)
    lineT: 127, lines: 262, visLines: 200,                 // 15.75 kHz lines, 33274 T a frame
    tempoHalf: Math.round(2000000 / 34),                   // TEMPO changes 34 times a second (MAME: a 34 Hz timer flips it)
    blinkHalf: Math.round(2000000 / 3),                    // the cursor blinks about 1.5 times a second
  };
  const CPU_HZ = HW_80K.cpuHz, FRAME_T = HW_80K.lineT * HW_80K.lines;

  // the player's own font for the screen without a character ROM: display codes -> ASCII for the letters, digits and
  //   signs whose place in the display code is plain (00h space, 01h-1Ah A-Z, 20h-29h 0-9, 2Ah-2Fh - = ; / . ,).
  //   Everything else is drawn as a blank until the player has its own 8 x 8 font (design: stage C)
  const FALLBACK = new Uint8Array(256);
  for (let i = 1; i <= 26; i++) FALLBACK[i] = 0x40 + i;
  for (let i = 0; i < 10; i++) FALLBACK[0x20 + i] = 0x30 + i;
  '-=;/.,'.split('').forEach((c, i) => { FALLBACK[0x2A + i] = c.charCodeAt(0); });
  FALLBACK[0] = 0x20;

  class MZ80K {
    constructor(opt) {
      opt = opt || {};
      const self = this;
      this.model = opt.model || 'mz80k';
      this.family = 'mz80k';
      const hw = this.hw = Object.assign({}, HW_80K, opt.hw);
      hw.frameT = hw.lineT * hw.lines;
      this.cpuHz = hw.cpuHz;
      this.monitor = opt.monitor ? new Uint8Array(opt.monitor).subarray(0, 0x1000) : null;
      this.cg = opt.cg ? new Uint8Array(opt.cg) : null;
      this.ram = new Uint8Array(65536);          // 1000h-CFFFh used (kept 64 KB: the same index as the address)
      this.vram = new Uint8Array(1024);
      this.keys = new Uint8Array(16);            // keys[row] = the bits held down (1 = down), rows 0-9
      this.dirty = true;
      this.onspeaker = null;                     // (t, v): 05h speaker on, 04h off (as mz.js)
      this.pit = new PIT8253();
      this.pit.onout = (n, v) => {
        if (n === 1 && v) this.pit.clock(2);
        else if (n === 2) this.pitInt(v);
      };
      this.pitT = 0;
      this.pa = 0xff; this.pc = 0; this.ppiMode = 0x9b;
      this.e008 = 0;
      this.blinkFrom = 0;                        // the time the cursor blink last restarted (A bit 7)
      this.motor = false;                        // the motor flip-flop (C bit 3 pulses)
      // the cassette deck (tape.js with the 80K's pulse lengths).  Its PLAY is held down whenever a cassette is in, so
      //   the program alone starts and stops the motor (M-ON pulses).  Putting a cassette in also turns the motor on, as
      //   pressing PLAY does: the monitor, after asking for PLAY, waits for the motor without pulsing M-ON again.
      //   A program that writes (WDATA changes while the motor runs) records: REC is taken as pressed then
      this.tape = new Tape(); this.tape.is80b = true; this.tape.timing = Tape.TIMING_80K;
      this.tapeIn = false; this.recKept = [];
      // the speaker: counter 0 (1 MHz) through the gate E008h bit 0, made into on / off changes for audio.js (onspeaker)
      this.snd = { on: false, level: 0, next: 0, half: 0 };
      this.gameId = null; this.bootName = null;
      // a program of the user's is running (the page asks before ending it): the CPU has run code at 1200h or above.
      //   iplMode (the name the page uses for "nothing started yet", as on the MZ-2000) is its opposite
      this.started = false;
      // autoTape: with a cassette in at power on, its first file is started once the monitor is ready (as the player's IPL
      //   does on the MZ-2000): put where its header says and run, the tape left after it (see bootTape)
      this.autoTape = opt.autoTape !== false; this.autoTapeDone = false;
      // what the page expects of every machine but the 80K has not: no floppy, no expansion boards
      this.fdc = { disks: [], insert() {}, eject() {}, hasDisk() { return false; }, record() { return [[]]; }, onwrite: null };
      this.sram = null; this.kanjiRom = null; this.dicRom = null; this.printerOn = false; this.sos = null; this.is80b = false;

      const ram = this.ram, vram = this.vram;
      // the memory map is the methods rd / wr (the MZ-700 core puts its own in their place)
      const mem = { rd(a) { return self.rd(a); }, wr(a, v) { self.wr(a, v); } };
      const io = { inp(p) { return self.inp(p & 0xff); }, outp(p, v) { self.outp(p & 0xff, v); } };
      this.cpu = new Z80(mem, io);
      if (opt.ram) ram.set(new Uint8Array(opt.ram).subarray(0, 65536));
      else {
        let s = opt.seed || 1;
        for (let i = 0; i < 65536; i++) { s = (Math.imul(s, 1103515245) + 12345) >>> 0; ram[i] = s >>> 24; }
        for (let i = 0; i < 1024; i++) { s = (Math.imul(s, 1103515245) + 12345) >>> 0; vram[i] = s >>> 24; }
      }
      this.powerOn();
    }

    rd(a) {
      if (a < 0x1000) return this.monitor ? this.monitor[a] : 0xff;
      if (a < 0xD000) return this.ram[a];
      if (a < 0xE000) return this.vram[a & 0x3ff];
      if (a <= 0xE008) return this.ioRead(a & 0x0f);
      return 0xff;
    }
    wr(a, v) {
      if (a < 0x1000) return;
      if (a < 0xD000) { this.ram[a] = v; return; }
      if (a < 0xE000) { this.vram[a & 0x3ff] = v; this.dirty = true; return; }
      if (a <= 0xE008) this.ioWrite(a & 0x0f, v);
    }
    pitInt(v) { this.cpu.irq(v ? 0xff : false); }   // OUT2 is the INT line
    inp() { return 0xff; }   // nothing on the I/O ports
    outp() {}

    powerOn() {
      this.cpu.reset(); this.cpu.irq(false);
      this.pa = 0xff; this.pc = 0; this.ppiMode = 0x9b; this.e008 = 0;
      this.pit = Object.assign(new PIT8253(), { onout: this.pit.onout });
      this.pitT = this.cpu.t; this.blinkFrom = this.cpu.t; this.motor = false;
      this.dirty = true;
    }
    reset() { this.cpu.reset(); this.pitInt(this.pit.c[2].out); this.started = false; }
    get iplMode() { return !this.started; }
    // the next file on the tape, from where the head is, started as the monitor's LOAD would start it: the header at
    //   10F0h, the body at its load address, run from its start address (SP 10F0h).  The tape is left just after the file,
    //   stopped (a program that reads more from the tape goes on from there).  false: no file there
    bootTape() {
      const tp = this.tape, tr = tp.track; if (!tr || !tp.files.length) return false;
      const pos = tp.now(this.cpu.t);
      //   (the file under the head, or the next one: a cassette put in before power on has been playing since, so the
      //   head is already in the first file's leader when the monitor is ready.  Taking the next file after fileAt missed it)
      let i = 0; while (i < tr.fileEnd.length && tr.fileEnd[i] <= pos) i++;
      const f = tp.files[i]; if (!f || !f.header || f.attr !== 1) return false;
      tp.stop(this.cpu.t); tp.pos = tr.fileEnd[i]; tp.idx = 0; tp.idxStart = 0; tp.changed();
      //   (the motor stays off: a cassette put in just now, by the page before the machine's next run, is taken as
      //   already seen, or tapeSync would take it as PLAY pressed and turn the motor on under the program.  The page then
      //   ran the program at the tape's fast speed, without sound, the tape starting and stopping at its end: 2026-12-10)
      this.motor = false; this.tapeIn = tp.inserted;
      this.ram.set(f.header, 0x10F0);
      for (let k = 0; k < f.body.length; k++) { const a = (f.load + k) & 0xffff; if (a >= 0x1000 && a < 0xD000) this.ram[a] = f.body[k]; else this.cpu.m.wr(a, f.body[k]); }
      this.gameId = MZ80K.sig(f.body.subarray(0, 0x1000), Array.from(String(f.name), c => c.charCodeAt(0) & 255));
      this.bootName = f.name;
      const c = this.cpu; c.sp = 0x10F0; c.pc = f.exec; c.halted = false;
      this.started = true; this.dirty = true;
      return true;
    }
    // a program from the page (a tape file the page starts by itself): as bootTape, from the bytes
    runFile(name, body, load, exec) {
      const h = new Uint8Array(128); h[0] = 1;
      for (let k = 0; k < 17; k++) h[1 + k] = k < name.length ? name.charCodeAt(k) & 255 : 13;
      h[0x12] = body.length & 255; h[0x13] = body.length >> 8; h[0x14] = load & 255; h[0x15] = load >> 8; h[0x16] = exec & 255; h[0x17] = exec >> 8;
      this.ram.set(h, 0x10F0);
      for (let k = 0; k < body.length; k++) { const a = (load + k) & 0xffff; if (a >= 0x1000 && a < 0xD000) this.ram[a] = body[k]; }
      this.gameId = MZ80K.sig(body.subarray ? body.subarray(0, 0x1000) : body.slice(0, 0x1000), Array.from(String(name), c => c.charCodeAt(0) & 255));
      this.bootName = name; this.cpu.sp = 0x10F0; this.cpu.pc = exec; this.cpu.halted = false; this.started = true; this.dirty = true;
    }

    // ---- 8253: counter 1 is clocked at 31.25 kHz (counter 2 by OUT1, wired in onout).  Counter 0 (the speaker) is not
    //      clocked here: the sound is made from its count (a later step) ----
    pitSync() {
      const t = this.cpu.t;
      const d = this.hw.pit1Div;
      while (this.pitT + d <= t) { this.pitT += d; this.pit.clock(1); }
    }

    // where the beam is: true while the 200 lines are drawn
    drawing(t) { const hw = this.hw; return (t % hw.frameT) < hw.visLines * hw.lineT; }
    blink(t) { return Math.floor((t - this.blinkFrom) / this.hw.blinkHalf) & 1; }

    portC() {
      const t = this.cpu.t;
      let v = this.pc & 0x0f;
      if (this.motorOn()) v |= 0x10;
      if (this.rdata(t)) v |= 0x20;
      if (this.blink(t)) v |= 0x40;
      if (this.drawing(t)) v |= 0x80;
      return v;
    }
    // the tape: the motor runs (C bit 4), and the level read from the tape (C bit 5)
    motorOn() { return this.motor && this.tape.inserted; }
    rdata(t) { return this.tape.playing ? this.tape.level(t) : 0; }
    // start / stop the tape with the motor
    tapeSync() {
      const tp = this.tape, t = this.cpu.t;
      if (tp.inserted && !this.tapeIn) this.motor = true;   // a cassette was put in: PLAY pressed
      this.tapeIn = tp.inserted;
      const on = this.motorOn();
      if (on && !tp.playing) tp.play(t);
      else if (!on && tp.playing) {
        // the monitor writes the header and the body with the motor stopped in between (WRINF, then WRDAT): what was
        //   written is kept over the stop, and made into files once a header and its body are both in
        if (tp.recording) {
          const edges = this.recKept.concat(tp.recEdges), n = tp.saved.length;
          tp.recEdges = edges; tp.stop(t);
          this.recKept = tp.saved.length > n || edges.length > 4e6 ? [] : edges;   // (never more than ~2 M pulses)
        } else tp.stop(t);
      }
    }

    ioRead(r) {
      switch (r) {
        case 0: return this.pa;
        case 1: { const row = this.pa & 0x0f; return row < 10 ? ~this.keys[row] & 0xff : 0xff; }
        case 2: return this.portC();
        case 3: return 0xff;
        case 4: case 5: case 6: this.pitSync(); return this.pit.read(r - 4);
        case 7: return 0xff;
        case 8: return 0x7e | (Math.floor(this.cpu.t / this.hw.tempoHalf) & 1);
      }
      return 0xff;
    }
    ioWrite(r, v) {
      switch (r) {
        case 0: this.setPA(v); return;
        case 1: return;   // port B is an input
        case 2: this.setPC((this.pc & 0xf0) | (v & 0x0f)); return;
        case 3:
          if (v & 0x80) { this.ppiMode = v; this.setPA(0); this.setPC(0); }   // a mode word clears the outputs
          else { const b = (v >> 1) & 7; if (b < 4) this.setPC(v & 1 ? this.pc | (1 << b) : this.pc & ~(1 << b)); }
          return;
        case 4: case 5: case 6: case 7: this.pitSync(); this.pit.write(r - 4, v); if (r === 4 || r === 7) this.soundSync(); return;
        case 8: this.pitSync(); this.e008 = v & 1; this.pit.setGate(0, !!(v & 1)); this.soundSync(); return;
      }
    }
    setPA(v) {
      const old = this.pa; this.pa = v;
      if ((old & 0x80) && !(v & 0x80)) this.blinkFrom = this.cpu.t;   // the 556 is held in reset while bit 7 is 0
    }
    setPC(v) {
      const old = this.pc; this.pc = v & 0x0f;
      if ((old ^ v) & 1) this.dirty = true;                             // V-GATE
      if ((old ^ v) & 2) this.writeData(!!(v & 2));
      if (!(old & 8) && (v & 8)) { this.tapeSync(); this.motor = !this.motor; this.tapeSync(); }
    }
    writeData(level) {
      const tp = this.tape, t = this.cpu.t;
      this.tapeSync();
      if (!tp.playing) return;
      if (!tp.recording) { tp.recording = true; tp.recEdges = []; tp.recStart = t; tp.changed(); }
      tp.writeBit(level, t);
    }

    // the speaker: while the gate is open and counter 0 has a count in mode 2 or 3, a square wave of 1 MHz / count
    //   (mode 2's short pulses are heard at the same pitch).  Before a count is written after a control word, the level
    //   of OUT0 itself: a control word sets OUT0 (mode 0 low, the others high) whatever E008h is (it is the 8253's GATE0,
    //   which only starts and stops the counting), so a program can play by writing control words alone (STAR FORT's
    //   chords on the MZ-700: 36h / 30h tens of thousands of times a second with E008h at 0, 2026-12-12).  Otherwise off
    soundSync() {
      const k = this.pit.c[0], s = this.snd, t = this.cpu.t;
      const on = !!(this.e008 & 1) && (k.mode === 2 || k.mode === 3) && k.state !== 0 && k.wlow;
      const half = on ? (k.cr || 0x10000) * (this.hw.cpuHz / this.hw.pit0Hz) / 2 : 0;
      if (on && (!s.on || half !== s.half)) { if (!s.on) { s.next = t; } s.half = half; }
      s.on = on;
      if (!on) { const l = k.state === 0 && k.out ? 1 : 0; if (l !== (s.level ? 1 : 0)) this.speaker(t, l); }
    }
    speaker(t, l) { this.snd.level = l; if (this.onspeaker) this.onspeaker(t, l ? 0x05 : 0x04); }

    key(row, mask, down) { if (down) this.keys[row] |= mask; else this.keys[row] &= ~mask; }

    // run for dt T states
    run(dt) {
      const c = this.cpu, lim = c.t + dt, s = this.snd, div = this.hw.pit1Div;
      // the monitor is ready (0.8 s after power on: its prompt is up) and a cassette is in: start its first file
      if (this.autoTape && !this.autoTapeDone && !this.started && c.t >= 0.8 * this.hw.cpuHz) {
        this.autoTapeDone = true;
        if (this.monitor && this.tape.inserted) this.bootTape();
      }
      this.tapeSync();
      while (c.t < lim) {
        c.step();
        if (!this.started && c.pc >= 0x1200 && c.pc < 0xD000) this.started = true;
        if (c.t - this.pitT >= div) this.pitSync();
        if (s.on) while (s.next <= c.t) { this.speaker(s.next, !s.level); s.next += s.half; }
      }
    }

    // ---- the screen: 640 x 400 RGBA (Uint32Array, little endian ABGR), each dot of the 320 x 200 screen as 2 x 2 ----
    //   font: the page's font object ({ f16 } = the player's 16 x 16 font, used only without a character ROM)
    //   mode: 'green' (green on black) or anything else (white on black)
    render400(px, font, mode) {
      const ON = mode === 'green' ? 0xff33ff66 : 0xffffffff, OFF = 0xff000000, W = 640;
      if (!(this.pc & 1)) { px.fill(OFF); return; }   // V-GATE low: blank
      const cg = this.cg, f16 = font && font.f16;
      const line = new Uint8Array(640);
      for (let y = 0; y < 200; y++) {
        const row = y >> 3, fy = y & 7;
        for (let half = 0; half < 2; half++) {
          line.fill(0);
          for (let cx = 0; cx < 40; cx++) {
            const ch = this.vram[row * 40 + cx];
            if (cg) {
              const bits = cg[(ch * 8 + fy) & 0x7ff];
              if (bits) for (let k = 0; k < 8; k++) if (bits & (0x80 >> k)) line[cx * 16 + k * 2] = line[cx * 16 + k * 2 + 1] = 1;
            } else if (f16) {
              const a = FALLBACK[ch]; if (!a || a === 0x20) continue;
              const bits = f16[a * 16 + fy * 2 + half];
              if (bits) for (let k = 0; k < 16; k++) if (bits & (0x8000 >> k)) line[cx * 16 + k] = 1;
            }
          }
          const oy = (y * 2 + half) * W;
          for (let x = 0; x < W; x++) px[oy + x] = line[x] ? ON : OFF;
        }
      }
    }
    // the screen as text (display codes -> ASCII where plain; '.' for the rest), for tests and messages
    screenText() {
      let t = '';
      for (let r = 0; r < 25; r++) {
        let l = '';
        for (let c = 0; c < 40; c++) { const ch = this.vram[r * 40 + c], a = FALLBACK[ch]; l += a ? String.fromCharCode(a) : '.'; }
        t += l.replace(/\s+$/, '') + '\n';
      }
      return t;
    }
  }
  MZ80K.sig = function (a, b) {   // the same game id as mz.js (MZ.sig): FNV-1a of the first 4 KB and the name
    let x = 0x811c9dc5;
    for (const arr of [a, b || []]) for (let i = 0; i < arr.length; i++) { x ^= arr[i]; x = Math.imul(x, 0x01000193) >>> 0; }
    return 'g' + x.toString(16).padStart(8, '0');
  };
  MZ80K.CPU_HZ = CPU_HZ; MZ80K.FRAME_T = FRAME_T; MZ80K.HW = HW_80K; MZ80K.FALLBACK = FALLBACK;
  // which monitor ROM a 4 KB image looks like: '80k' (SP-1002 or one made like it: its entry table at 0000h-002Fh is
  //   mostly JP's and 0038h jumps to 1038h), '700' (the same table, and OUT to E0h-E6h somewhere: the MZ-700's bank
  //   switching), or null.  Only a guess, to say which machine a ROM is for (the page asks when it is not sure).
  MZ80K.monitorKind = function (rom) {
    const d = new Uint8Array(rom);
    if (d.length !== 4096) return null;
    let jp = 0; for (let a = 0; a < 0x30; a += 3) if (d[a] === 0xC3) jp++;
    if (jp < 12) return null;                    // (80ktc has a JR at 0006h)
    if (!(d[0x38] === 0xC3 && d[0x39] === 0x38 && d[0x3A] === 0x10)) return null;
    for (let i = 0; i + 1 < d.length; i++) if (d[i] === 0xD3 && d[i + 1] >= 0xE0 && d[i + 1] <= 0xE6) return '700';
    return '80k';
  };
  g.MZ80K = MZ80K;
  if (typeof module !== 'undefined' && module.exports) module.exports = { MZ80K };
})(typeof globalThis !== 'undefined' ? globalThis : this);
