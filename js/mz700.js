// mz700.js -- the Sharp MZ-700, with the user's own monitor ROM and character ROM (2026-12-10).
//   The MZ-80K core (mz80k.js) with the MZ-700's differences: its clock, the colour V-RAM, the character ROM of 512
//   characters, the interrupt mask, the horizontal blanking in E008h.  mz.js (MZ-80B / 2000 / 2200) is not touched.
//
//   opt.monitor: the monitor ROM, 4 KB at 0000h (1Z-009A / 1Z-013A or a compatible one, or the player's own MZP-700:
//                web/js/mon700.js, which the page gives when the user has none).  Without it 0000h-0FFFh read FFh
//   opt.cg:      the character ROM, 4 KB: 512 characters of 8 x 8 dots, a byte a row, bit 7 at the left.  Characters
//                100h-1FFh are the second set (colour byte bit 7).  Without it: the player's own font (see MZ80K.FALLBACK)
//   opt.ram, opt.seed, opt.autoTape: as mz80k.js
//
//   Hardware (the Japanese MZ-700; MAME's mz700 driver, and the monitor ROM itself, 2026-12-10):
//     CPU Z80A at 3.579545 MHz (NTSC; the monitor's note table is made for counter 0 at 3.579545 MHz / 4 = 894.9 kHz:
//       its A is 1016 = 880.8 Hz).  The PAL machines (MAME's mz700) run at 3.546894 MHz.
//     0000h-0FFFh monitor ROM, 1000h-CFFFh RAM, D000h-D7FFh V-RAM (characters; 40 x 25 used), D800h-DFFFh colour V-RAM
//       (bit 7: the second character set; bits 6-4 the dots' colour, bits 2-0 the background's: G R B),
//     E000h-E008h as the MZ-80K (8255, 8253, E008h), with:
//       8255 C bit 2 (out) INTMSK: 1 = OUT2 of the 8253 reaches INT
//       8253 CLK0 = CPU / 4 (the speaker), CLK1 = the line frequency, 15.7 kHz (CPU / 228).  The speaker is counter 0's
//         square wave as it is (mz80k.js soundSync, with hw.pit0Hz): the monitor's bell (1016) is 880 Hz and its MELODY
//         plays A at 440 Hz.  (MAME halves it with a flip-flop on OUT0; the monitor's own tables say it is not halved)
//       E008h read: bit 0 TEMPO, bit 7 = 1 while a line is drawn (0 in the horizontal blanking); bits 1-4 the joystick
//         port (MZ-1X03: JA1 JA2 JB1 JB2).  None is plugged in here, and an empty port reads 1 (the inputs float high).
//         Games look for the joystick this way: Baryon (2026-12-10) takes bits 1-2 at 0 just after the vertical
//         blanking for an MZ-1X03 and then reads no keys.  (MAME gives 0 here; that made the game ignore the keyboard)
//     Bank switching (OUT, MAME's mz700_bank_*_w): E0h 0000h-0FFFh RAM, E2h back to the ROM; E1h D000h-FFFFh RAM, E3h back
//       to the V-RAM and I/O; E4h all back as at power on (and the lock off); E5h locks D000h-FFFFh (nothing there; E1h /
//       E3h do nothing), E6h unlocks it.  RESET also puts them back.
(function (g) {
  'use strict';
  const MZ80K = g.MZ80K || require('./mz80k.js').MZ80K;
  const Tape = g.Tape || require('./tape.js').Tape;

  const CPU_HZ = 3579545;
  const JOY_NONE = 0x1e;                                   // E008h bits 1-4 with no joystick plugged in
  const HW_700 = {
    cpuHz: CPU_HZ, pit0Hz: CPU_HZ / 4, pit1Div: 228,       // counter 1 counts the lines (15.7 kHz)
    lineT: 228, lines: 262, visLines: 200,                 // 59.9 frames a second
    hDrawT: 160,                                           // 320 dots of a line at twice the CPU clock; the rest is blank
    vramWait: true,                                        // the V-RAM's and the ROM's waits (vwait)
    tempoHalf: Math.round(CPU_HZ / 34), blinkHalf: Math.round(CPU_HZ / 3),
  };
  // the eight colours (G R B in the colour byte): 0 black, 1 blue, 2 red, 3 magenta, 4 green, 5 cyan, 6 yellow, 7 white
  //   as ABGR (little-endian RGBA in a Uint32Array), and the same as levels of green for the green monitor
  const RGB = [0x000000, 0x0000ff, 0xff0000, 0xff00ff, 0x00ff00, 0x00ffff, 0xffff00, 0xffffff];
  const abgr = rgb => (0xff000000 | ((rgb & 0xff) << 16) | (rgb & 0xff00) | (rgb >> 16)) >>> 0;
  const COLOR = RGB.map(abgr);
  const GREEN = RGB.map(rgb => {
    const y = (0.30 * (rgb >> 16) + 0.59 * ((rgb >> 8) & 0xff) + 0.11 * (rgb & 0xff)) / 255;
    return y ? abgr(Math.round(0x33 * y) << 16 | Math.round(0xff * y) << 8 | Math.round(0x66 * y)) : 0xff000000;
  });

  class MZ700 extends MZ80K {
    constructor(opt) {
      opt = Object.assign({}, opt || {}, { hw: HW_700 });
      super(opt);
      this.model = 'mz700';
      this.family = 'mz700';
      this.vramWait = opt.vramWait !== undefined ? !!opt.vramWait : HW_700.vramWait; this.waitT = 0;   // vwait
      this.tape.timing = Tape.TIMING_700;   // the deck works as the MZ-80K's (motor by M-ON pulses), with the 700's pulses
    }
    // the V-RAM is 4 KB here: characters at 0-7FFh, colours at 800h-FFFh.  The base class made 1 KB and filled it;
    //   this is called by the base constructor before powerOn (see init700)
    // the memory map, with the banks: romOn (0000h-0FFFh the monitor ROM; else RAM), vioOn (D000h-FFFFh the V-RAM and
    //   the I/O; else RAM), lock (OUT E5h: D000h-FFFFh is nothing until OUT E6h).  Writes to 0000h-0FFFh always go to the
    //   RAM under it (MAME: the bank is switched for reads only)
    rd(a) {
      if (a < 0x1000) {
        if (!this.romOn) return this.ram[a];
        if (this.vramWait) { this.cpu.t++; this.waitT++; }   // the ROM's wait (vwait)
        return this.monitor ? this.monitor[a] : 0xff;
      }
      if (a < 0xD000) return this.ram[a];
      if (this.lock) return 0xff;
      if (!this.vioOn) return this.ram[a];
      if (a < 0xE000) { this.vwait(); return this.vram[a & 0xfff]; }
      if (a <= 0xE008) return this.ioRead(a & 0x0f);
      return 0xff;
    }
    wr(a, v) {
      if (a < 0xD000) { this.ram[a] = v; return; }
      if (this.lock) return;
      if (!this.vioOn) { this.ram[a] = v; return; }
      if (a < 0xE000) { this.vwait(); this.vram[a & 0xfff] = v; this.dirty = true; return; }
      if (a <= 0xE008) this.ioWrite(a & 0x0f, v);
    }
    // the waits, measured on a real MZ-700 (seiji's, 2026-12-11, test/hw/VWAIT700: the player now gives the same numbers):
    //   V-RAM: the CPU touches D000h-DFFFh only in a line's horizontal blanking (the service manual: "Accessing of the VRAM
    //     is carried out within the blanking period (BLNK = H). If BLNK = L, then WAIT is applied to the CPU").  Every
    //     line, the vertical blanking's too: a read or write while a line's dots run (h < hDrawT) waits until they end.
    //     (Writing in the vertical blanking is no faster: VWAIT700's 3 = 3720, against 9048 for the RAM.)  This is what
    //     made STAR FORT's BGM slow down with many enemies on the real machine and not in the player.
    //   ROM: 1 T more for each byte read from the monitor ROM, its own code's fetches too: VWAIT700's 4 = 33792 against the
    //     RAM's 36550 (8 LD A,(HL) a turn), 7 = 13466 against 13884 (8 CALLs to a RET in the ROM / in the RAM).  So a
    //     monitor's delay loops run slower than their T counts say (the own MZP-700's are counted with it)
    //   The time is the instruction's (cpu.t), not its own M-cycle: a few T off, which does not change the speed.
    //   opt.vramWait false (mz.vramWait = false): no waits (tests)
    vwait() {
      if (!this.vramWait) return;
      const hw = this.hw, c = this.cpu, h = c.t % hw.lineT;
      if (h < hw.hDrawT) { const w = hw.hDrawT - h; c.t += w; this.waitT += w; }
    }
    // OUT E0h-E6h switch the banks (the byte written does not matter)
    outp(p) {
      switch (p) {
        case 0xE0: this.romOn = false; return;
        case 0xE1: if (!this.lock) this.vioOn = false; return;
        case 0xE2: this.romOn = true; return;
        case 0xE3: if (!this.lock) this.vioOn = true; return;
        case 0xE4: this.banksReset(); return;
        case 0xE5: this.lock = true; return;
        case 0xE6: this.lock = false; return;
      }
    }
    banksReset() { this.romOn = true; this.vioOn = true; this.lock = false; this.dirty = true; }
    reset() { this.banksReset(); super.reset(); }
    powerOn() {
      // (first call, from the base constructor: make the 4 KB V-RAM.  The characters at random, as the base class does;
      //   the colours white on blue (71h), the MZ-700's own screen: a monitor that does not write colours (as the one
      //   tested here, 2026-12-10) shows its text in them.  On a real machine they are whatever the RAM held)
      if (this.vram.length !== 4096) {
        const v = new Uint8Array(4096); let s = 0x5eed ^ (this.ram[0x1234] << 8 | this.ram[0x4321]);
        for (let i = 0; i < 0x800; i++) { s = (Math.imul(s, 1103515245) + 12345) >>> 0; v[i] = s >>> 24; }
        v.fill(0x71, 0x800);
        this.vram = v;
      }
      this.banksReset();
      super.powerOn();
    }
    // INTMSK (8255 C bit 2) between OUT2 and INT
    pitInt(v) { this.cpu.irq(v && (this.pc & 4) ? 0xff : false); }
    setPC(v) {
      const old = this.pc; super.setPC(v);
      if ((old ^ this.pc) & 4) this.pitInt(this.pit.c[2].out);
    }
    ioRead(r) {
      if (r === 8) {
        const hw = this.hw, t = this.cpu.t;
        return (Math.floor(t / hw.tempoHalf) & 1) | JOY_NONE | ((t % hw.lineT) < hw.hDrawT ? 0x80 : 0);
      }
      return super.ioRead(r);
    }

    // ---- the screen: 640 x 400 RGBA, each dot as 2 x 2; in colour, or in levels of green ('green') ----
    render400(px, font, mode) {
      const pal = mode === 'green' ? GREEN : COLOR, W = 640;
      if (!(this.pc & 1)) { px.fill(0xff000000); return; }   // V-GATE low: blank
      const cg = this.cg, f16 = font && font.f16, vram = this.vram, FALLBACK = MZ80K.FALLBACK;
      for (let y = 0; y < 200; y++) {
        const row = y >> 3, fy = y & 7;
        for (let half = 0; half < 2; half++) {
          const oy = (y * 2 + half) * W;
          for (let cx = 0; cx < 40; cx++) {
            const i = row * 40 + cx, ch = vram[i], at = vram[0x800 + i];
            const fg = pal[(at >> 4) & 7], bg = pal[at & 7];
            let bits = 0, wide = false;
            if (cg) bits = cg[(((at & 0x80) << 1 | ch) * 8 + fy) & 0xfff];
            else if (f16 && !(at & 0x80)) { const a = FALLBACK[ch]; if (a && a !== 0x20) { bits = f16[a * 16 + fy * 2 + half]; wide = true; } }
            const o = oy + cx * 16;
            if (wide) for (let k = 0; k < 16; k++) px[o + k] = bits & (0x8000 >> k) ? fg : bg;
            else for (let k = 0; k < 8; k++) px[o + 2 * k] = px[o + 2 * k + 1] = bits & (0x80 >> k) ? fg : bg;
          }
        }
      }
    }
    // the screen as text (the first character set only; '.' for the rest), for tests and messages
    screenText() {
      let t = '';
      for (let r = 0; r < 25; r++) {
        let l = '';
        for (let c = 0; c < 40; c++) {
          const i = r * 40 + c, a = this.vram[0x800 + i] & 0x80 ? 0 : MZ80K.FALLBACK[this.vram[i]];
          l += a ? String.fromCharCode(a) : '.';
        }
        t += l.replace(/\s+$/, '') + '\n';
      }
      return t;
    }
  }
  MZ700.CPU_HZ = CPU_HZ; MZ700.HW = HW_700; MZ700.FRAME_T = HW_700.lineT * HW_700.lines; MZ700.COLOR = COLOR; MZ700.GREEN = GREEN;
  MZ700.sig = MZ80K.sig;
  g.MZ700 = MZ700;
  if (typeof module !== 'undefined' && module.exports) module.exports = { MZ700 };
})(typeof globalThis !== 'undefined' ? globalThis : this);
