// mz.js -- the Sharp MZ-80B / MZ-2000 / MZ-2200 (one machine, three models).
//   opt.model: 'mz2000' (default), 'mz2200', 'mz80b'
//   opt.ipl:   the user's IPL ROM (2 KB, Uint8Array).  Without it, the IPL is done here (iplBoot), the same way:
//              read the program to 8000h (in the IPL memory map), then NST -> normal map + CPU reset -> 0000h.
//   opt.planes: graphics planes fitted (MZ-2000 / 2200: 1..3, default 3; MZ-80B: 0..2, default 2)
//   opt.ram:   power-on RAM contents (64 KB); otherwise random (the real RAM is not 00h at power on)
//
//   Hardware notes (see MZPLAYER_START.md): 8255 at E0h-E3h (A out: tape, VID; B in: BREAK, tape, blanking;
//   C out: WDATA, BST, SOUND, NST, VGATE), 8253 at E4h-E7h (CLK0 = 31.25 kHz, OUT0 -> CLK1, OUT1 -> CLK2,
//   gates 0/1 pulsed by writes to F0h-F3h), Z80 PIO at E8h-EBh (A: DISP, C/G, 80 columns, key strobe; B: keys),
//   F4h-F7h graphics, D8h-DDh floppy (data inverted).  No interrupt reaches the CPU.
(function (g) {
  'use strict';
  const Z80 = g.Z80 || require('./z80.js').Z80;
  const FDC = g.FDC || require('./fdc.js').FDC;
  const PIT8253 = g.PIT8253 || require('./pit8253.js').PIT8253;
  const Models = g.MZModels || require('./models.js').MZModels;
  // this core's clock: the three models' rows in models.js (all 4 MHz; PIT_DIV and the screen timing below are made for it)
  const CPU_HZ = Models.cpuHz('mz2000');
  const PIT_DIV = 128;                 // 4 MHz / 128 = 31.25 kHz (a real MZ-2000: CLOCKTST2, 1920 ticks = 63.3 s, i.e. 32.768 ms + hand delay)
  // the screen's timing and the V-RAM wait, in CPU T states (2026-11-30, a real MZ-2000).  TRACETEST (E1h read every 23 T)
  //   shows 4 blank + 7 shown samples, over and over: one line = 253 T (the manual's 15.75 kHz ~ 254 T), 165 T shown.
  //   280 lines a frame (200 shown) fits E1HTEST's longest blank (MAX1 0195h) and KSTEST's frame waits (WORK 0077).
  //   (Until 2026-11-30: 239 T x 284 lines, fitted to E1HTEST's statistics alone, and 188 waiting lines as a fudge.)
  const LINE_T = 253;                  // one line
  const LINES = 280, VIS_LINES = 200;  // 200 shown, 80 in the vertical blanking
  const FRAME_T = LINE_T * LINES;      // 70840 T, about 56.5 Hz
  const HVIS_T = 165;                  // the shown part of a line (E1h bit 0 is 1 in the rest, and in the vertical blanking)
  // the V-RAM wait (TRACETEST, WINTEST, VRAMTEST, LINETEST, KSTEST on a real MZ-2000): an access (at its own M-cycle:
  //   accOffset) in a waiting line outside the free part waits until WAIT_REL, 1 T before the blank starts; the free part
  //   is FREE_LEN T from FREE_FROM.  The first WAIT_LINES lines wait: the 200 shown and 18 more.  This gives VRAMTEST
  //   047D / 0484 / 047F (real 0485 / 047E / 0486), LINETEST's PUSH 11EE / 1295 (real 11EC / 1296), TRACETEST exactly,
  //   KSTEST's stop with E8h = 80h.  A waited IN takes its data IO_LATE T after the wait ends.
  //   Not explained: WINTEST's probes just after a wait (N 0-3, 225-239) wait a whole line on the real machine, and its "7"
  const FREE_FROM = 165, FREE_LEN = 90, WAIT_REL = 164, IO_LATE = 1;
  const WAIT_LINES = 218;

  class MZ {
    constructor(opt) {
      opt = opt || {};
      const self = this;
      this.model = opt.model || Models.DEFAULT;
      this.is80b = Models.family(this.model) === 'mz80b';
      this.cpuHz = CPU_HZ;                     // the player takes the MZ's seconds from here (models.js: cpuHz)
      this.planes = opt.planes !== undefined ? opt.planes : (this.is80b ? 2 : 3);
      this.iplRom = opt.ipl ? new Uint8Array(opt.ipl) : null;
      // with an IPL ROM, a tape and no disk in drive 1: C is held for the ROM until the tape has started (2026-12-01, a
      //   setting, on by default).  The player's own IPL starts such a tape at once; a real IPL ROM waits for C (it looks
      //   for C only in its first 0.5 s and again once its menu is up, about 2.4 s after power on)
      this.romAutoTape = opt.romAutoTape !== undefined ? !!opt.romAutoTape : true;
      this.autoTapeDone = false; this.autoPlaySince = -1;
      // ---- expansion devices (2026-12-01).  None by default: their ports read FFh, as on a bare machine ----
      //   Printer (FEh / FFh; BASIC MZ-1Z001 / SB-5520 PRINT/P): FFh = data, FEh bit 7 = strobe; FEh read: bit 0 BUSY,
      //   bits 2-3 errors (0 = none), bit 1 = 1 (BASIC checks it after ESC 3).  Busy while the strobe is high.
      this.printerOn = !!opt.printer; this.lptData = 0; this.lptStrobe = 0;
      this.onprint = null;                     // (byte) a byte the program printed
      //   MZ-1R12 CMOS RAM, 32 KB (F8h-FAh): F8h write = counter high, read = counter to 0; F9h write = counter low,
      //   read = data and +1; FAh write = data and +1.  The IPL ROMs boot from it with '/' held (first byte 00h, 32 KB
      //   read from 8000h -> 0000h, then NST)
      this.sram = opt.sram || null; this.sramAddr = 0;
      this.onsram = null;                      // () the program wrote to it
      //   MZ-1R13 kanji ROM board (B8h-BBh; MZ-2000 / MZ-2200): B8h / B9h write = address low / high, BAh bit 0 = kanji (1)
      //   or dictionary (0), BBh write = address + 1.  Read at (address << 1) | (port & 1): B8h, B9h (+1 after), BAh and
      //   BBh bit-reversed (BBh +1 after).  Kanji ROM 128 KB, dictionary 16 KB (as Common Source Project's mz1r13.cpp)
      this.kanjiRom = opt.kanji || null; this.dicRom = opt.kanjiDic || null; this.kanjiAddr = 0; this.kanjiSel = 1;
      this.ram = new Uint8Array(65536);
      // G-RAM: MZ-2000/2200 3 x 16 KB (blue, red, green; 640 x 200, 80 bytes a line);
      //        MZ-80B 2 x 8 KB (320 x 200, 40 bytes a line)
      const gsize = this.is80b ? 8192 : 16384;
      this.gram = [new Uint8Array(gsize), new Uint8Array(gsize), new Uint8Array(gsize)];
      this.txt = new Uint8Array(4096);
      this.sos = null;                         // SHEATH (S-OS 互換, sheath.js) while it is on
      this.keys = new Uint8Array(16);          // keys[row] = the bits of the keys held down (1 = down)
      this.dirty = true;
      this.onspeaker = null;                   // (t, v): v = 05h speaker on / 04h off
      this.onreset = null;                     // (kind) 'nst' | 'ipl'
      this.drives = [null, null, null, null];
      this.fdc = new FDC(opt.d88 || null);
      this.fdc.now = () => this.cpu.t;
      this.pit = new PIT8253();
      this.pit.onout = (n, v) => { if (v) { if (n === 0) this.pit.clock(1); else if (n === 1) this.pit.clock(2); } };
      this.pitT = 0;                           // the CPU time the 8253 has been brought up to (a multiple of 128)
      // ports
      this.pa = 0xff; this.pb_in = 0; this.pc = 0; this.ppiMode = 0x82;
      this.e8 = 0; this.f4 = 0; this.f5 = 7; this.f6 = 0; this.f7 = 0;
      this.iplMode = true;
      this.vramWait = opt.vramWait !== false; this.waitT = 0; this.ioWait = opt.ioWait !== false; this.accT = opt.accT !== false; this.grace = opt.grace || 0; this.ioLate = opt.ioLate !== undefined ? opt.ioLate : IO_LATE; this.relT = -1e9; this.waitAt = opt.waitAt !== undefined ? opt.waitAt : 1;
      this.lineT = opt.lineT || LINE_T; this.lines = opt.lines || LINES; this.hvisT = opt.hvisT || HVIS_T; this.waitLines = opt.waitLines || WAIT_LINES;
      const o = (k, d) => opt[k] !== undefined ? opt[k] : d; this.freeFrom = o('freeFrom', FREE_FROM); this.freeLen = o('freeLen', FREE_LEN); this.waitRel = o('waitRel', WAIT_REL);   // screen timing
      this.iplResetAt = -1;                    // the time a BST (PC3 = 0) turns into an IPL reset
      const Tape = g.Tape || require('./tape.js').Tape;
      this.tape = new Tape(); this.tape.is80b = this.is80b;

      const ram = this.ram, gram = this.gram, txt = this.txt, is80b = this.is80b;
      const rom = this.iplRom;
      const mem = {
        rd(a) {
          const e8 = self.e8;
          if (is80b) {
            if (e8 & 0x80) {
              if (e8 & 0x40) {   // the window at 5000h-7FFFh
                if (a >= 0x5000 && a < 0x6000) { self.vwait(); return txt[a & 0x7ff]; }
                if (a >= 0x6000 && a < 0x8000) { self.vwait(); return self.grd(a - 0x6000); }
              } else {
                if (a >= 0xD000 && a < 0xE000) { self.vwait(); return txt[a & 0x7ff]; }
                if (a >= 0xE000) { self.vwait(); return self.grd(a - 0xE000); }
              }
            }
          } else if ((e8 & 0x80) && a >= 0xC000) {
            // the text window is D000h-DFFFh (4 KB, the 2 KB V-RAM twice): MZ-1Z002's CONSOLE C80 clears all of it, and
            //   SPY 0011 (a BASIC program reaching E394h) is wiped if D800h-DFFFh are RAM (2026-11-29; MAME also 4 KB)
            if (e8 & 0x40) { if (a < 0xE000 && a >= 0xD000) { self.vwait(); return txt[a & 0x7ff]; } }
            else { self.vwait(); return self.grd(a - 0xC000); }
          }
          if (self.iplMode) {
            if (a >= 0x8000) return ram[a - 0x8000];
            if (a < 0x800 && rom) return rom[a];
            return 0xff;
          }
          return ram[a];
        },
        wr(a, v) {
          const e8 = self.e8;
          if (is80b) {
            if (e8 & 0x80) {
              if (e8 & 0x40) {
                if (a >= 0x5000 && a < 0x6000) { self.vwait(); txt[a & 0x7ff] = v; self.dirty = true; return; }
                if (a >= 0x6000 && a < 0x8000) { self.vwait(); self.gwr(a - 0x6000, v); return; }
              } else {
                if (a >= 0xD000 && a < 0xE000) { self.vwait(); txt[a & 0x7ff] = v; self.dirty = true; return; }
                if (a >= 0xE000) { self.vwait(); self.gwr(a - 0xE000, v); return; }
              }
            }
          } else if ((e8 & 0x80) && a >= 0xC000) {
            if (e8 & 0x40) { if (a < 0xE000 && a >= 0xD000) { self.vwait(); txt[a & 0x7ff] = v; self.dirty = true; return; } }
            else { self.vwait(); self.gwr(a - 0xC000, v); return; }
          }
          if (self.iplMode) { if (a >= 0x8000) ram[a - 0x8000] = v; return; }
          ram[a] = v;
        }
      };
      const io = {
        // an I/O access puts A (IN A,(n) / OUT (n),A) or B (IN r,(C) ...) on the upper address lines.  On a real MZ-2000
        //   an I/O access whose full 16-bit address is in the open G-RAM / text window waits like a V-RAM access (KSTEST
        //   2026-11-30: with E8h = 80h, `IN A,(E1h)` with A = FCh never saw the display start; BREAK, which turns A into
        //   BCh, let it go on).  Not known for the MZ-80B: not done there
        inp(p) {
          if (self.ioWait && self.inWindow(p)) {
            const t0 = self.cpu.t; self.vwait();
            // a waited IN takes its data a little after the wait ends (T3 after the last wait state): read it then
            if (self.cpu.t !== t0 && self.ioLate) { self.cpu.t += self.ioLate; const v = self.inp(p & 0xff, p); self.cpu.t -= self.ioLate; return v; }
          }
          return self.inp(p & 0xff, p);
        },
        outp(p, v) { if (self.ioWait && self.inWindow(p)) self.vwait(); self.outp(p & 0xff, v, p); }
      };
      this.cpu = new Z80(mem, io);
      if (opt.ram) ram.set(opt.ram);
      else {
        let s = opt.seed || 1;
        for (let i = 0; i < 65536; i++) { s = (Math.imul(s, 1103515245) + 12345) >>> 0; ram[i] = s >>> 24; }
      }
      this.powerOn();
    }

    // ---- graphics RAM through the window ----
    plane() {   // the plane the CPU sees, or -1
      if (this.is80b) return (this.f4 & 1) < this.planes ? this.f4 & 1 : -1;
      const p = this.f7 & 3;
      return p && p <= this.planes ? p - 1 : -1;
    }
    grd(o) { const p = this.plane(); return p < 0 || o >= this.gram[p].length ? 0xff : this.gram[p][o]; }
    gwr(o, v) { const p = this.plane(); if (p >= 0 && o < this.gram[p].length) { this.gram[p][o] = v; this.dirty = true; } }

    // ---- 8253: bring it up to the CPU time ----
    pitSync() {
      const t = this.cpu.t;
      while (this.pitT + PIT_DIV <= t) { this.pitT += PIT_DIV; this.pit.clock(0); }
    }

    // ---- the V-RAM wait: while a line is being shown, a V-RAM access waits for its horizontal blanking;
    //      in the vertical blanking there is no wait (the rule DK's model matched the real MZ-2000 with, to 0.3 %).
    //      Only the first WAIT_LINES lines wait (VRAMTEST) ----
    vwait() {
      if (!this.vramWait) return;
      const c = this.cpu, L = this.lineT;
      let t = c.t;
      if (this.accT && c.inData && !c.iInt) {                            // a data access: its own M-cycle (2026-11-30)
        const o = this.accOffset(c.ipc, c.acc - 1);
        if (o !== null) t = c.t0 + c.wacc + o + this.waitAt;
      }
      const f = t % (L * this.lines), line = (f / L) | 0;
      if (line >= this.waitLines) return;
      const h = f - line * L;
      if ((h - this.freeFrom + L) % L < this.freeLen) return;           // in the free part
      if (this.grace && t - this.relT < this.grace) return;               // just after a wait ended: still free (grace)
      let w = (this.waitRel - h + L) % L; if (w === 0) w = L;            // on at the next WAIT_REL
      c.t += w; c.wacc += w; this.waitT += w; this.relT = t + w; if (this.onwait) this.onwait(w);
    }
    // the byte at a, as the CPU would fetch it, but without a V-RAM wait (to decode the instruction being run)
    peek(a) {
      a &= 0xffff;
      if (this.iplMode) { if (a >= 0x8000) return this.ram[a - 0x8000]; if (a < 0x800 && this.iplRom) return this.iplRom[a]; return 0xff; }
      return this.ram[a];
    }
    // where the k-th data read / write (0 = the first) of the instruction at pc starts, in T from the start of the
    //   instruction (its first prefix), from the Z80's M-cycles.  null = not known (then the end of the instruction is used)
    accOffset(pc, k) {
      let p = 0, op = this.peek(pc), px = 0;
      while (op === 0xDD || op === 0xFD) { px = 1; p++; op = this.peek(pc + p); }
      const b = 4 * p, at = list => (k < list.length ? b + list[k] : null);
      if (op === 0xCB) {
        if (px) { const o2 = this.peek(pc + p + 2); return at((o2 & 0xc0) === 0x40 ? [12] : [12, 16]); }   // (IX+d): d, op, read 4, write
        const o2 = this.peek(pc + p + 1); if ((o2 & 7) !== 6) return null;
        return at((o2 & 0xc0) === 0x40 ? [8] : [8, 12]);
      }
      if (op === 0xED) {
        const o2 = this.peek(pc + p + 1);
        if ((o2 & 0xe4) === 0xa0) return at((o2 & 3) === 0 ? [8, 11] : (o2 & 3) === 1 ? [8] : (o2 & 3) === 2 ? [13] : [9]);   // LDI.., CPI.., INI.., OUTI..
        if ((o2 & 0xc7) === 0x43) return at([14, 17]);                    // LD (nn),rr / LD rr,(nn)
        if (o2 === 0x67 || o2 === 0x6f) return at([8, 15]);               // RRD / RLD
        if ((o2 & 0xc7) === 0x45) return at([8, 11]);                     // RETN / RETI
        return null;
      }
      const hlMem = ((op & 0xc7) === 0x46 && op !== 0x76) || (op >= 0x70 && op <= 0x77 && op !== 0x76) || op === 0x36 ||
        (op & 0xc7) === 0x86 || op === 0x34 || op === 0x35;
      if (px && hlMem) return at(op === 0x34 || op === 0x35 ? [12, 16] : [12]);   // (IX+d): op, d, 5 inside (or n + 2)
      if (hlMem) return at(op === 0x36 ? [7] : op === 0x34 || op === 0x35 ? [4, 8] : [4]);
      if (op === 0x0a || op === 0x1a || op === 0x02 || op === 0x12) return at([4]);
      if (op === 0x3a || op === 0x32) return at([10]);
      if (op === 0x2a || op === 0x22) return at([10, 13]);
      if ((op & 0xcf) === 0xc5) return at([5, 8]);                        // PUSH
      if ((op & 0xcf) === 0xc1) return at([4, 7]);                        // POP
      if (op === 0xcd || (op & 0xc7) === 0xc4) return at([11, 14]);       // CALL
      if ((op & 0xc7) === 0xc7) return at([5, 8]);                        // RST
      if (op === 0xc9) return at([4, 7]);                                 // RET
      if ((op & 0xc7) === 0xc0) return at([5, 8]);                        // RET cc
      if (op === 0xe3) return at([4, 7, 11, 14]);                         // EX (SP),HL
      return null;
    }
    // is the 16-bit address a in the open V-RAM window (MZ-2000 / MZ-2200)?
    inWindow(a) {
      const e8 = this.e8;
      if (this.is80b || !(e8 & 0x80) || a < 0xC000) return false;
      return (e8 & 0x40) ? (a >= 0xD000 && a < 0xE000) : true;
    }
    // ---- timing of the screen ----
    blanking(t) {
      const L = this.lineT, f = t % (L * this.lines), line = Math.floor(f / L);
      if (line >= VIS_LINES) return true;
      return f - line * L >= this.hvisT;
    }

    // ---- I/O ----
    inp(p) {
      if (p >= 0xD8 && p <= 0xDF) return p <= 0xDD ? this.fdc.inp(p) : 0xff;
      if (p >= 0xB8 && p <= 0xBB) return this.kanjiIn(p);
      switch (p) {
        case 0xF8: if (this.sram) this.sramAddr = 0; return 0xff;
        case 0xF9: if (!this.sram) return 0xff; { const v = this.sram[this.sramAddr & 0x7fff]; this.sramAddr = (this.sramAddr + 1) & 0xffff; return v; }
        case 0xFE: return this.printerOn ? 0x02 | (this.lptStrobe ? 1 : 0) : 0xff;
        case 0xE0: return this.pa;
        case 0xE1: return this.portB();
        case 0xE2: return this.pc;
        case 0xE4: case 0xE5: case 0xE6: this.pitSync(); return this.pit.read(p - 0xE4);
        case 0xE8: return this.e8;
        case 0xEA: return this.keyData();
      }
      return 0xff;
    }
    portB() {
      const t = this.cpu.t;
      let v = 0;
      if (!(this.keys[3] & 0x80)) v |= 0x80;            // BREAK (0 = pressed)
      if (this.tape) v |= this.tape.portB(t);           // bits 6..3
      else v |= 0x38;                                   // no tape: not ready, not writable, not at the end
      if (this.blanking(t)) v |= 0x01;
      return v;                                         // bits 2, 1 read 0 (E1HTEST on a real MZ-2000: OR/AND F9h/B8h)
    }
    keyData() {
      const e8 = this.e8, autoC = this.autoTapeKey() ? 0x08 : 0;   // C (row 4 bit 3) for the IPL ROM (romAutoTape)
      if (!(e8 & 0x10) || (e8 & 0x0f) === 0x0f) {        // all rows together
        let k = autoC; for (let r = 0; r < 12; r++) k |= this.keys[r];
        return ~k & 0xff;
      }
      const r = e8 & 0x0f;
      return r < 12 ? ~(this.keys[r] | (r === 4 ? autoC : 0)) & 0xff : 0xff;
    }
    autoTapeKey() {
      if (!this.iplMode || !this.iplRom || !this.romAutoTape || this.autoTapeDone || !this.tape) return false;
      return this.tape.loaded() && !this.fdc.hasDisk(0);
    }
    kanjiIn(p) {
      if (this.is80b || !this.kanjiRom) return 0xff;
      const rom = this.kanjiSel ? this.kanjiRom : this.dicRom;
      const off = ((this.kanjiAddr << 1) | (p & 1)) & (this.kanjiSel ? 0x1ffff : 0x3fff);
      let v = rom && off < rom.length ? rom[off] : 0xff;
      if (p & 1) this.kanjiAddr = (this.kanjiAddr + 1) & 0xffff;
      if (p & 2) { let r = 0; for (let b = 0; b < 8; b++) if (v & (1 << b)) r |= 0x80 >> b; v = r; }
      return v;
    }
    outp(p, v) {
      if (p >= 0xD8 && p <= 0xDD) { this.fdc.out(p, v); return; }
      switch (p) {
        case 0xB8: this.kanjiAddr = (this.kanjiAddr & 0xff00) | v; return;
        case 0xB9: this.kanjiAddr = (this.kanjiAddr & 0x00ff) | (v << 8); return;
        case 0xBA: this.kanjiSel = v & 1; return;
        case 0xBB: this.kanjiAddr = (this.kanjiAddr + 1) & 0xffff; return;
        case 0xF8: this.sramAddr = (this.sramAddr & 0x00ff) | (v << 8); return;
        case 0xF9: this.sramAddr = (this.sramAddr & 0xff00) | v; return;
        case 0xFA: if (this.sram) { this.sram[this.sramAddr & 0x7fff] = v; this.sramAddr = (this.sramAddr + 1) & 0xffff; if (this.onsram) this.onsram(); } return;
        case 0xFE: { const st = v & 0x80 ? 1 : 0; if (st && !this.lptStrobe && this.printerOn && this.onprint) this.onprint(this.lptData); this.lptStrobe = st; return; }
        case 0xFF: this.lptData = v; return;
        case 0xE0: this.setPA(v); return;
        case 0xE2: this.setPC(v); return;
        case 0xE3:
          if (v & 0x80) { this.ppiMode = v; this.setPA(0, true); this.setPC(0); }   // a mode word clears the outputs (not a tape key press)
          else { const b = (v >> 1) & 7; this.setPC(v & 1 ? this.pc | (1 << b) : this.pc & ~(1 << b)); }
          return;
        case 0xE4: case 0xE5: case 0xE6: case 0xE7: this.pitSync(); this.pit.write(p - 0xE4, v); return;
        case 0xE8: if ((this.e8 ^ v) & 0x20) this.dirty = true; this.e8 = v; return;
        case 0xE9: case 0xEB: return;                                         // PIO control words
        case 0xF0: case 0xF1: case 0xF2: case 0xF3:                           // pulse the gates of counters 0 and 1
          this.pitSync(); this.pit.setGate(0, false); this.pit.setGate(1, false); this.pit.setGate(0, true); this.pit.setGate(1, true); return;
        case 0xF4: case 0xF5: case 0xF6: case 0xF7:
          if (this.is80b) this.f4 = v;
          else if (p === 0xF4) this.f4 = v; else if (p === 0xF5) this.f5 = v; else if (p === 0xF6) this.f6 = v; else this.f7 = v;
          this.dirty = true; return;
      }
    }
    setPA(v, modeWord) {
      const old = this.pa; this.pa = v;
      if ((old ^ v) & 0x10) this.dirty = true;
      if (this.tape && !modeWord) this.tape.controls(old, v, this.cpu.t);
    }
    setPC(v) {
      const old = this.pc; this.pc = v;
      const ch = old ^ v;
      if ((ch & 4) && this.onspeaker) this.onspeaker(this.cpu.t, v & 4 ? 0x05 : 0x04);
      if (ch & 1) this.dirty = true;
      if (this.tape && (ch & 0x80)) this.tape.writeBit(!!(v & 0x80), this.cpu.t);
      if (this.tape && (ch & 0x40)) this.tape.setRec(!(v & 0x40));
      if ((ch & 8)) this.iplResetAt = v & 8 ? -1 : this.cpu.t + this.cpuHz / 100;   // BST low for 10 ms -> IPL reset
      if ((ch & 2) && (v & 2)) this.nst();
    }
    // NST: the normal memory map, and the CPU starts again from 0000h
    nst() {
      const fromIpl = this.iplMode;
      this.iplMode = false;
      this.cpu.reset();
      if (fromIpl && this.iplRom && this.tape) {
        // the IPL ROM has just loaded a tape: a file that is not made for the IPL (see Tape.iplStyle) is put where its
        // header says instead and started there, as the player's own IPL does
        const f = this.tape.fileForHeader(this.ram.subarray(0x4F00, 0x4F80));
        if (f && !this.tape.constructor.iplStyle(f)) { if (!this.startSos(f)) { this.runFile(f.name, f.body, f.load, f.exec, 'tape'); this.setPA(this.is80b ? 0x12 : 0xFF, true); } }
      }
      // which software this is (for the per-game keys): the program as the IPL read it (up to 4 KB) and its name.  The size
      //   and the name come from the record 0 / tape header the IPL left at CF00h (4F00h in the normal map), so the IPL ROM
      //   and the built-in IPL give the same id
      if (fromIpl && this.iplMode === false && !(this.bootInfo && this.bootInfo.direct && this.bootInfo.t === this.cpu.t)) {
        const h = this.ram.subarray(0x4F00, 0x4F80), disk = h[0] === 1 && String.fromCharCode(h[1], h[2], h[3], h[4], h[5]) === 'IPLPR';
        const size = disk ? h[0x14] | (h[0x15] << 8) : h[0x12] | (h[0x13] << 8);
        this.gameId = MZ.sig(this.ram.subarray(0, Math.min(size || 0x1000, 0x1000)), h.subarray(disk ? 7 : 1, disk ? 17 : 17));
      }
      if (this.onreset) this.onreset('nst');
    }
    // a short id of some bytes (FNV-1a, 32 bits, two parts): 'g' + 8 hex digits
    static sig(a, b) {
      let x = 0x811c9dc5;
      for (const arr of [a, b || []]) for (let i = 0; i < arr.length; i++) { x ^= arr[i]; x = Math.imul(x, 0x01000193) >>> 0; }
      return 'g' + x.toString(16).padStart(8, '0');
    }
    // the IPL reset (BST, the IPL button) and power on
    powerOn() {
      this.e8 = 0; this.pa = 0xff; this.pc = 0; this.f4 = 0; this.f5 = 7; this.f6 = 0; this.f7 = 0;
      this.iplReset();
    }
    iplReset() {
      this.iplMode = true; this.iplResetAt = -1; this.sos = null;   // SHEATH off
      this.autoTapeDone = false; this.autoPlaySince = -1;
      this.cpu.reset();
      this.dirty = true;
      if (this.onreset) this.onreset('ipl');
      this.iplMenu = 0; this.gameId = null;
      if (!this.iplRom) this.iplPending = true;   // done at the next run (after the disks / tape are set)
    }

    // ---- what the IPL does, without the ROM (the same steps as the real one; see MZPLAYER_START.md) ----
    //   drive: the drive to start from ("Drive No? (1-4)"; chosen = picked there, so no tape instead).  The messages, their places
    //   and the menu follow the MZ-80B and MZ-2200 IPL ROMs (read 2026-11-29)
    iplBoot(drive, chosen) {
      drive = drive || 0;
      this.iplPending = false; this.iplMenu = 0;
      const out = (p, v) => this.outp(p, v), b = this.is80b;
      if (b) {   // the MZ-80B IPL: E0h rests at 12h (its tape lines are high pulses), F4h = 0 (no graphics shown);
                 //   it clears D000h-FFFFh with the window open: the text and graphics plane 1 only
        out(0xE3, 0x82); out(0xE2, 0x58); out(0xE0, 0x12); out(0xF4, 0); this.cpu.sp = 0xFFE0;
        this.txt.fill(0, 0, 0x800); this.gram[0].fill(0, 0, 8000);
      } else {
        out(0xE3, 0x82); out(0xE2, 0x58); this.cpu.sp = 0xFFE0;
        out(0xE0, 0xF7); out(0xE0, 0xFF);
        out(0xF6, 0); out(0xF4, 0); out(0xF7, 1); out(0xF5, 7);
        this.txt.fill(0, 0, 0x800);
        for (let p = 0; p < 3; p++) this.gram[p].fill(0, 0, 16000);
      }
      out(0xE8, 0x13);
      // '/' held and an MZ-1R12 whose first byte is 00h: its 32 KB to 0000h, NST (as the IPL ROMs do: MZ-2000's 0617h-0646h
      //   set the counter to 8000h (= 0000h on the 32 KB card), check the first byte, read 32 KB, F8h <- 0)
      if ((this.keys[4] & 0x01) && this.sram && this.sram[0] === 0x00) {
        this.ram.set(this.sram.subarray(0, 0x8000), 0);
        this.sramAddr = 0x0000;
        this.bootName = 'MZ-1R12'; this.bootInfo = { size: 0x8000, load: 0, exe: 0, from: 'sram' };
        out(0xE3, 0x03); return true;
      }
      const wantTape = (this.keys[4] & 0x08) && this.tape && this.tape.loaded();   // C held: the cassette
      const r0 = !wantTape && this.fdc.hasDisk(drive) ? this.fdc.record(drive, 0) : null;
      if (r0 && r0[0] === 1 && String.fromCharCode.apply(null, r0.subarray(1, 6)) === 'IPLPR') {
        this.ram.set(r0, 0x4F00);            // the IPL reads record 0 to CF00h (8000h-based in the IPL map)
        this.message(0, 'IPL is loading', false, true);
        let name = ''; for (let i = 7; i < 17; i++) { name += String.fromCharCode(r0[i]); this.txt[16 + i - 7] = r0[i]; }
        const size = r0[0x14] | (r0[0x15] << 8);
        let rec = r0[0x1E] | (r0[0x1F] << 8);
        // the IPL's work at FFE0h..FFECh: track / sector now, bytes, track / sector of the start, flags, retries, drive
        {
          let tr = rec >> 4, sec = (rec & 15) + 1;
          const w = 0x7FE0, nsec = (size >> 8) + (size & 0xff ? 1 : 0);
          this.ram[w + 4] = tr; this.ram[w + 5] = sec; this.ram[w + 2] = size & 0xff; this.ram[w + 3] = size >> 8;
          for (let k = 0; k < nsec; k++) if (++sec === 17) { sec = 1; tr++; }
          this.ram[w] = tr; this.ram[w + 1] = sec;
          this.ram.fill(0, w + 6, w + 11); this.ram[w + 11] = 0x0A; this.ram[w + 12] = drive;
        }
        for (let n = 0; n < size && n < 0x7FE0; n += 256, rec++) {
          const r = this.fdc.record(drive, rec);
          this.ram.set(r.subarray(0, Math.min(256, 0x8000 - n)), n);   // CPU 8000h + n in the IPL map (whole sectors, as the IPL reads them)
        }
        this.bootName = name.replace(/[\r\0].*$/, '').trim();
        this.bootInfo = { size, load: r0[0x16] | (r0[0x17] << 8), exe: r0[0x18] | (r0[0x19] << 8), from: 'disk', drive };
        this.fdc.afterBoot(rec, drive);
        out(0xE3, 0x03);     // NST: normal map + CPU reset
        return true;
      }
      // no boot disk: a tape is started at once (a convenience: the real IPLs wait for C)
      if ((!r0 && !chosen) || wantTape) { if (this.tape && this.tape.loaded()) return this.iplTape(); }
      if (r0) this.message(7, b ? 'This diskette is not master' : 'This disk is not master    ', false, true);
      else this.message(10, 'Make ready FD', false, true);
      this.iplShowMenu();
      return false;
    }
    // the tape, as the IPL starts it (Tape.iplBoot); on the MZ-80B an error brings the menu back
    iplTape() {
      if (this.tape.iplBoot(this)) return true;
      this.iplShowMenu();
      return false;
    }
    // the IPL's menu (no boot disk): F = a floppy (then "Drive No? (1-4)"), C = the cassette.  Shown over what is on
    //   the screen.  The keys are watched in run() (iplPoll).  The same on the MZ-80B and the MZ-2200 (their IPL ROMs);
    //   the MZ-2000's IPL ROM is the same 2 KB as the MZ-2200's (the user's two ROMs, byte for byte; 2026-12-01)
    iplShowMenu() {
      this.message(90, 'Press F or C'); this.message(171, this.is80b ? 'F:Floppy diskette' : 'F:Floppy disk    '); this.message(211, 'C:Cassette tape');
      this.iplMenu = 1;
    }
    iplPoll() {
      const k = this.keys;
      if (this.iplMenu === 1) {
        // a tape put in while the menu is shown and no disk in drive 1: start it (as a tape with no disk is started at once)
        if (this.tape && this.tape.loaded() && !this.fdc.hasDisk(0)) { this.iplMenu = 0; this.iplTape(); return; }
        if (k[4] & 0x08) {                                   // C
          if (this.tape && this.tape.loaded()) { this.iplMenu = 0; this.iplTape(); }
          else { this.message(10, 'Make ready CMT', false, true); this.iplMenu = 3; }
        } else if (k[4] & 0x40) { this.message(10, 'Drive No? (1-4)', false, true); this.iplMenu = 2; }   // F
      } else if (this.iplMenu === 2) {
        for (let d = 0; d < 4; d++) if ((k[8] | k[2]) & (2 << d)) { this.iplMenu = 0; this.iplBoot(d, true); return; }   // 1-4 (main keys or the ten-key pad)
      } else if (this.iplMenu === 3) {
        if (this.tape && this.tape.loaded()) { this.iplMenu = 0; this.iplTape(); }
      }
    }
    // ---- files on a disk that is not a boot disk (the Disk BASIC directory: records 16-23, 32 bytes an entry) ----
    // returns [{ mode, name, size, load, exec, rec }]; mode 1 = machine-language program (OBJ)
    diskFiles(drive) {
      const out = [];
      if (!this.fdc.hasDisk(drive)) return out;
      for (let r = 16; r < 24; r++) {
        const d = this.fdc.record(drive, r);
        for (let o = 0; o < 256; o += 32) {
          const mode = d[o];
          if (mode === 0 || mode >= 0x80 || mode === 0xff) continue;
          let name = ''; for (let i = 1; i < 18 && d[o + i] !== 13 && d[o + i]; i++) name += String.fromCharCode(d[o + i]);
          const w = i => d[o + i] | (d[o + i + 1] << 8);
          out.push({ mode, name: name.trim(), size: w(0x14), load: w(0x16), exec: w(0x18), rec: w(0x1E) });
        }
      }
      return out;
    }
    readDiskFile(drive, f) {
      const body = new Uint8Array(f.size);
      for (let n = 0, rec = f.rec; n < f.size; n += 256, rec++) body.set(this.fdc.record(drive, rec).subarray(0, Math.min(256, f.size - n)), n);
      return body;
    }
    // a tape file for S-OS that the IPL is about to start (2026-11-30): without S-OS it would run wild at its first call
    //   ("IPL is loading PAQLEE" and nothing more, after a power on with the tape left in), so start it in SHEATH
    startSos(f) {
      if (!MZ.isSOS || !this.sosStart || !MZ.isSOS(f)) return false;
      this.sosStart(f); return true;
    }
    // put a program where it says and start it (normal map), as a monitor or Disk BASIC would after loading it
    runFile(name, body, load, exec, from) {
      this.iplPending = false;
      this.sos = null;
      if (this.iplMode) {                         // set up the hardware the way the IPL leaves it
        this.outp(0xE3, 0x82); this.outp(0xE2, 0x58); this.outp(0xE8, 0x13);
        this.setPA(this.is80b ? 0x12 : 0xFF, true);   // the IPL ends with port A = FFh (normal screen, not reversed); the MZ-80B's rests at 12h
      }
      for (let k = 0; k < body.length; k++) this.ram[(load + k) & 0xffff] = body[k];
      this.bootName = name;
      this.bootInfo = { size: body.length, load, exe: exec, from, direct: true, t: this.cpu.t };
      this.gameId = MZ.sig(body.subarray ? body.subarray(0, 0x1000) : body.slice(0, 0x1000), Array.from(String(name), c => c.charCodeAt(0) & 255));
      this.iplMode = false; this.cpu.reset(); this.cpu.pc = exec;
      // a stack in plain RAM: just under the program when it sits high (after reset SP is FFFFh, which is V-RAM while
      //   the program has the window open; SPACE INVADER for the MZ-80B crashed on that)
      if (load >= 0x2000) this.cpu.sp = load;
      this.dirty = true;
    }
    message(col, s, raw, clear) {
      if (clear) this.txt.fill(0, 0, 0x800);
      for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (raw && (c === 13 || c === 0)) break; this.txt[col + i] = c; }
      this.dirty = true;
    }

    // run for dt T states
    run(dt) {
      if (this.iplPending) this.iplBoot();
      if (this.iplMenu && this.iplMode && !this.iplRom) this.iplPoll();
      // romAutoTape: once the tape has run for 0.1 s in IPL mode, let C go (a failed load then ends at the ROM's menu, not
      //   in a loop).  Not at the first sign of play: the page's new machine can show it for a moment at power on
      if (this.iplMode && this.tape && this.tape.playing) {
        if (this.autoPlaySince < 0) this.autoPlaySince = this.cpu.t;
        else if (this.cpu.t - this.autoPlaySince >= this.cpuHz / 10) this.autoTapeDone = true;
      } else this.autoPlaySince = -1;
      // the IPL ROM is reading a tape whose file is not made for the IPL (another load address, or longer than it can read:
      // it would write over its own work at FFE0h, or over a monitor already in memory): once the header is in, the file
      // is put where its header says and started, as the player's own IPL does
      if (this.iplMode && this.iplRom && this.tape && this.tape.playing && this.ram[0x4F00] === 1) {
        const f = this.tape.fileForHeader(this.ram.subarray(0x4F00, 0x4F80));
        if (f && !this.tape.constructor.iplStyle(f)) { this.tape.playing = false; this.tape.rewind(); if (this.tape.changed) this.tape.changed(); if (!this.startSos(f)) this.runFile(f.name, f.body, f.load, f.exec, 'tape'); }
      }
      const c = this.cpu, lim = c.t + dt;
      while (c.t < lim) {
        // SHEATH (S-OS 互換, sheath.js): a call into S-OS's table is done by the player
        if (this.sos && c.pc >= 0x1F80 && c.pc < 0x2036 && this.sosCall(c.pc)) continue;
        c.step();
        if (this.iplResetAt >= 0 && c.t >= this.iplResetAt) { this.iplReset(); if (this.iplPending) this.iplBoot(); }
      }
    }
    // a memory image (.dat / .bin, up to 64 KB): into RAM from 0000h, the normal map, the CPU starts at `start` (default 0000h;
    //   the user chooses it: e.g. 1300h = SB-5520's warm entry for a BASIC + program image)
    loadSnapshot(buf, start) {
      const d = new Uint8Array(buf);
      this.sos = null;
      this.ram.set(d.subarray(0, 65536));
      this.iplPending = false; this.iplResetAt = -1; this.iplMenu = 0;
      this.gameId = MZ.sig(d.subarray(0, 0x1000));
      this.iplMode = false; this.cpu.reset(); this.dirty = true;
      if (start) this.cpu.pc = start & 0xffff;
    }
    // EmuZ-2000 TF-Edition's own state save (.mze, 143376 bytes; read from two files saved at BASIC's Ready, 2026-11-29):
    //   "EMUZ", then EmuZ's own data (mostly its internal memory, much of it host addresses); 1000h- the 64 KB of RAM,
    //   11000h- the text V-RAM (4 KB), 12000h / 16000h / 1A000h- the 3 G-RAM planes (16 KB each), 23000h "INFO".
    //   Registers at 8D4h: 10 pairs (little endian), SP at 8E8h, PC at 8EAh, R, then IFF1 / IFF2 / IM at 8EEh-8F0h.
    //   SP / PC / IFF / IM fit both files; which pair is which is a guess (the first pair's high byte fits B, the second D).
    //   E8h is at FF2h (63h in an 80-column file, 43h in a 40-column one).  The other ports are not found in the file: they
    //   are those of MZ-1Z002 at Ready; the planes are shown if they hold anything.
    static isMze(d) { return d.length >= 0x1e000 && d[0] === 0x45 && d[1] === 0x4d && d[2] === 0x55 && d[3] === 0x5a; }
    loadMze(buf) {
      this.sos = null;
      const d = new Uint8Array(buf), w = o => d[o] | (d[o + 1] << 8);
      this.ram.set(d.subarray(0x1000, 0x11000));
      this.txt.set(d.subarray(0x11000, 0x12000));
      let any = false;
      for (let p = 0; p < 3; p++) {
        const g = d.subarray(0x12000 + p * 0x4000, 0x12000 + p * 0x4000 + this.gram[p].length);
        this.gram[p].set(g); if (!any) any = g.some(v => v);
      }
      this.iplPending = false; this.iplResetAt = -1; this.iplMenu = 0; this.iplMode = false;
      this.pa = 0xff; this.pc = 0x58; this.ppiMode = 0x82;
      this.e8 = d[0xff2] & 0x7f; this.f4 = 0; this.f5 = 7; this.f6 = any ? 7 : 0; this.f7 = 1;
      const c = this.cpu; c.reset();
      const pr = (i, hi, lo) => { const v = w(0x8d4 + i * 2); c[hi] = v >> 8; c[lo] = v & 0xff; };
      pr(0, 'b', 'c'); pr(1, 'd', 'e'); pr(2, 'h', 'l'); pr(3, 'a', 'f');
      pr(4, 'b_', 'c_'); pr(5, 'd_', 'e_'); pr(6, 'h_', 'l_'); pr(7, 'a_', 'f_');
      c.ix = w(0x8e4); c.iy = w(0x8e6); c.sp = w(0x8e8); c.pc = w(0x8ea); c.r = d[0x8ec] & 0xff;
      c.iff1 = d[0x8ee] ? 1 : 0; c.iff2 = d[0x8ef] ? 1 : 0; c.im = d[0x8f0] & 3;
      this.gameId = MZ.sig(this.ram.subarray(0, 0x1000));
      this.bootName = null; this.dirty = true;
    }
    key(row, mask, down) { if (down) this.keys[row] |= mask; else this.keys[row] &= ~mask; }

    // ---- the screen: 640 x 400 RGBA (Uint32Array, little endian ABGR) ----
    //   font: { rom: 2048 bytes (8 x 8, bit 7 left) } or { f16: 256 x 16 rows of 16 bits (40 columns) }
    //   mode: 'color' | 'green'
    render400(px, font, mode) {
      mode = mode || 'color';
      const W = 640;
      const COL = [0xff000000, 0xffff0000, 0xff0000ff, 0xffff00ff, 0xff00ff00, 0xffffff00, 0xff00ffff, 0xffffffff];   // BRG: 1 blue 2 red 4 green
      const GREEN_ON = 0xff33ff66, GREEN_OFF = 0xff000000;
      const is80b = this.is80b;
      const w80 = !!(this.e8 & 0x20);
      const cols = w80 ? 80 : 40;
      const rev = !(this.pa & 0x10);
      const vgate = !!(this.pc & 1);
      const gmask = is80b ? (this.f4 >> 1) & 3 : this.f6 & 7;
      const gmono = is80b ? true : !(this.f6 & 8);
      const tcol = is80b ? 7 : this.f5 & 7;
      const gfirst = !is80b && !!(this.f5 & 8);
      const bg = is80b ? 0 : this.f4 & 7;
      const line = new Uint8Array(640), tline = new Uint8Array(640);
      const B = this.gram[0], R = this.gram[1], G = this.gram[2];
      for (let y = 0; y < 200; y++) {
        // graphics: line[x] = colour bits (1 blue, 2 red, 4 green)
        if (is80b) {
          const o = y * 40;
          for (let i = 0; i < 40; i++) {
            const a = (gmask & 1) && this.planes > 0 ? B[o + i] : 0, b = (gmask & 2) && this.planes > 1 ? R[o + i] : 0;
            for (let k = 0; k < 8; k++) { const v = ((a >> k) & 1) | ((b >> k) & 1); line[i * 16 + k * 2] = line[i * 16 + k * 2 + 1] = v ? 7 : 0; }
          }
        } else {
          const o = y * 80;
          for (let i = 0; i < 80; i++) {
            const b = B[o + i], r = this.planes > 1 ? R[o + i] : 0, gg = this.planes > 2 ? G[o + i] : 0;
            for (let k = 0; k < 8; k++) line[i * 8 + k] = (((b >> k) & 1) | (((r >> k) & 1) << 1) | (((gg >> k) & 1) << 2)) & gmask;
          }
        }
        // text
        tline.fill(0);
        const row = y >> 3, fy = y & 7;
        for (let cx = 0; cx < cols; cx++) {
          const ch = this.txt[row * cols + cx];
          if (font.rom) {
            const bits = font.rom[ch * 8 + fy];
            if (!bits) continue;
            if (w80) { for (let k = 0; k < 8; k++) if (bits & (0x80 >> k)) tline[cx * 8 + k] = 1; }
            else { for (let k = 0; k < 8; k++) if (bits & (0x80 >> k)) tline[cx * 16 + k * 2] = tline[cx * 16 + k * 2 + 1] = 1; }
          }
        }
        // compose the two lines of output for this line
        for (let half = 0; half < 2; half++) {
          const oy = (y * 2 + half) * W;
          if (font.f16 && !font.rom) {   // the built-in 16 x 16 font draws per output line (40 columns: 16 x 16 a cell)
            tline.fill(0);
            const fy16 = (y & 7) * 2 + half;
            for (let cx = 0; cx < cols; cx++) {
              const ch = this.txt[row * cols + cx];
              const bits = font.f16[ch * 16 + fy16];
              if (!bits) continue;
              if (w80) { for (let k = 0; k < 8; k++) if (bits & (0xC000 >> (k * 2))) tline[cx * 8 + k] = 1; }   // 80 columns: two dots -> one
              else for (let k = 0; k < 16; k++) if (bits & (0x8000 >> k)) tline[cx * 16 + k] = 1;
            }
          }
          for (let x = 0; x < W; x++) {
            let c;
            if (mode === 'green') {
              const on = vgate ? false : (tline[x] || (gmono && line[x] !== 0));
              c = (on !== rev) ? GREEN_ON : GREEN_OFF;
            } else {
              let ci;
              if (vgate) ci = bg;
              else if (gfirst) ci = line[x] ? line[x] : tline[x] ? tcol : bg;
              else ci = tline[x] ? tcol : line[x] ? line[x] : bg;
              // the real colour monitor shows only black when reversed (E0h bit4 = 0; COLOR BASIC's manual, and the user's
              //   machine): the player shows the colours reversed instead, by the user's choice (2026-11-30)
              if (rev) ci ^= 7;
              c = COL[ci];
            }
            px[oy + x] = c;
          }
        }
      }
    }
  }
  MZ.CPU_HZ = CPU_HZ; MZ.FRAME_T = FRAME_T;
  g.MZ = MZ;
  if (typeof module !== 'undefined' && module.exports) { module.exports = { MZ }; require('./sheath.js'); }
})(typeof globalThis !== 'undefined' ? globalThis : this);
