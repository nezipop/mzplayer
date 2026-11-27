// pit8253.js -- the Intel 8253 timer (3 counters, modes 0-5, binary / BCD, LSB / MSB / both, latch).
//   Driven clock by clock: clock(n) gives counter n one CLK pulse.  out[n] is the OUT pin (true = high).
//   onout(n, level) is called when an OUT pin changes (the MZ wires OUT0 -> CLK1, OUT1 -> CLK2).
(function (g) {
  'use strict';
  class Counter {
    constructor() {
      this.mode = 0; this.rl = 3; this.bcd = false;
      this.cr = 0;          // count register (what the CPU wrote)
      this.ce = 0;          // counting element (what counts down)
      this.ol = 0; this.latched = false;
      this.rlow = true;     // read: next byte is the low one (rl = 3)
      this.wlow = true;     // write: next byte is the low one (rl = 3)
      this.out = true;
      this.gate = true;
      this.state = 0;       // 0 = no count yet, 1 = load at the next CLK, 2 = counting, 3 = waiting for a gate trigger
      this.strobe = false;  // mode 4/5: OUT went low for one clock
      this.ph = 0;          // mode 3: clocks left in this half
    }
  }
  class PIT8253 {
    constructor() {
      this.c = [new Counter(), new Counter(), new Counter()];
      this.onout = null;
    }
    setOut(n, v) {
      const k = this.c[n];
      if (k.out === v) return;
      k.out = v;
      if (this.onout) this.onout(n, v);
    }
    // ---- CPU side ----
    write(port, v) {   // port 0..3
      if (port === 3) {
        const n = v >> 6;
        if (n === 3) return;   // not on the 8253 (read-back is an 8254 command)
        const k = this.c[n], rl = (v >> 4) & 3;
        if (rl === 0) { if (!k.latched) { k.ol = k.ce; k.latched = true; } return; }   // counter latch
        k.rl = rl; k.mode = (v >> 1) & 7; if (k.mode > 5) k.mode -= 4; k.bcd = !!(v & 1);
        k.latched = false; k.rlow = true; k.wlow = true; k.state = 0; k.strobe = false;
        this.setOut(n, k.mode !== 0);
        return;
      }
      const k = this.c[port];
      if (k.rl === 1) k.cr = v;                 // LSB only: the MSB is 0
      else if (k.rl === 2) k.cr = v << 8;       // MSB only: the LSB is 0
      else {
        if (k.wlow) { k.cr = (k.cr & 0xff00) | v; k.wlow = false; if (k.mode === 0) { this.setOut(port, false); k.state = 0; } return; }
        k.cr = (k.cr & 0x00ff) | (v << 8); k.wlow = true;
      }
      this.loaded(port);
    }
    loaded(n) {
      const k = this.c[n];
      switch (k.mode) {
        case 0: this.setOut(n, false); k.state = 1; break;
        case 1: case 5: if (k.state === 0) k.state = 3; break;     // waits for a gate trigger
        case 2: case 3: if (k.state === 0) k.state = 1; break;     // a new count while counting is used at the next reload
        case 4: k.state = 1; break;
      }
    }
    read(port) {
      if (port === 3) return 0xff;
      const k = this.c[port];
      const val = k.latched ? k.ol : k.ce;
      let r;
      if (k.rl === 1) { r = val & 0xff; k.latched = false; }
      else if (k.rl === 2) { r = val >> 8; k.latched = false; }
      else if (k.rlow) { r = val & 0xff; k.rlow = false; }
      else { r = val >> 8; k.rlow = true; k.latched = false; }
      return r;
    }
    setGate(n, v) {
      const k = this.c[n];
      if (k.gate === v) return;
      k.gate = v;
      if (v) {   // rising edge
        if (k.mode === 1 || k.mode === 5) { if (k.state !== 0) k.state = 1; }
        else if (k.mode === 2 || k.mode === 3) { if (k.state !== 0) k.state = 1; }
      } else if (k.mode === 2 || k.mode === 3) this.setOut(n, true);
    }
    // ---- one CLK pulse ----
    dec(k, by) {
      if (!k.bcd) { k.ce = (k.ce - by) & 0xffff; return; }
      let v = 0, m = 1, x = k.ce;
      // BCD: to binary, subtract, back
      let b = 0; for (let i = 0; i < 4; i++) { b += ((x >> (4 * i)) & 15) * m; m *= 10; }
      b = (b - by + 10000) % 10000;
      for (let i = 0; i < 4; i++) { v |= (b % 10) << (4 * i); b = Math.floor(b / 10); }
      k.ce = v;
    }
    clock(n) {
      const k = this.c[n];
      if (k.state === 0 || k.state === 3) return;
      switch (k.mode) {
        case 0:
          if (k.state === 1) { k.ce = k.cr; k.state = 2; return; }
          if (!k.gate) return;
          this.dec(k, 1);
          if (k.ce === 0) this.setOut(n, true);
          return;
        case 1:
          if (k.state === 1) { k.ce = k.cr; k.state = 2; this.setOut(n, false); return; }
          this.dec(k, 1);
          if (k.ce === 0) this.setOut(n, true);
          return;
        case 2:
          if (!k.gate) return;
          if (k.state === 1) { k.ce = k.cr; k.state = 2; this.setOut(n, true); return; }
          this.dec(k, 1);
          if (k.ce === 1) this.setOut(n, false);
          else if (k.ce === 0) { k.ce = k.cr; this.setOut(n, true); }
          return;
        case 3: {   // square wave: high for (N+1)/2 clocks, low for N/2 (N = 0 means 65536)
          if (!k.gate) return;
          const N = k.cr || 0x10000;
          if (k.state === 1) { k.ce = k.cr & 0xfffe; k.ph = (N + 1) >> 1; k.state = 2; this.setOut(n, true); return; }
          k.ce = (k.ce - 2) & 0xffff;
          if (--k.ph <= 0) {
            const hi = !k.out;
            this.setOut(n, hi);
            k.ph = hi ? (N + 1) >> 1 : N >> 1;
            k.ce = k.cr & 0xfffe;
          }
          return;
        }
        case 4: case 5:
          if (k.strobe) { k.strobe = false; this.setOut(n, true); }
          if (k.state === 1) { k.ce = k.cr; k.state = 2; return; }
          if (k.mode === 4 && !k.gate) return;
          this.dec(k, 1);
          if (k.ce === 0 && k.state === 2) { this.setOut(n, false); k.strobe = true; k.state = k.mode === 4 ? 4 : 3; }
          return;
      }
      // state 4 (mode 4 after the strobe): keeps counting, OUT stays high
    }
  }
  g.PIT8253 = PIT8253;
  if (typeof module !== 'undefined' && module.exports) module.exports = { PIT8253 };
})(typeof globalThis !== 'undefined' ? globalThis : this);
