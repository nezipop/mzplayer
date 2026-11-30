// z80.js -- a complete Z80 core with T-state counting (all documented and undocumented instructions,
//   undocumented flags (bits 3 and 5), MEMPTR (WZ), R and I, interrupts IM 0/1/2 and NMI).
//   mem: { rd(a), wr(a,v) }   io: { inp(port16), outp(port16,v) }   (port16 = the full 16-bit address on the bus)
//   s.t = T states since power on.  During an I/O access, s.t is the time of the access (IN A,(n) / OUT (n),A: start + 8).  step() runs one instruction (or one HALT cycle).
//   irq(v): raise / lower the INT line (v = data byte on the bus for IM 0/2, or false to release).  nmi(): one NMI.
(function (g) {
  'use strict';
  const FC = 1, FN = 2, FP = 4, FX = 8, FH = 16, FY = 32, FZ = 64, FS = 128;
  const SZ = new Uint8Array(256), SZP = new Uint8Array(256), PAR = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    let p = i; p ^= p >> 4; p ^= p >> 2; p ^= p >> 1;
    PAR[i] = p & 1 ? 0 : FP;
    SZ[i] = (i & (FS | FY | FX)) | (i === 0 ? FZ : 0);
    SZP[i] = SZ[i] | PAR[i];
  }
  // base T states of the unprefixed instructions (conditional ones: the "not taken" time; extra is added in code)
  const CYC = new Uint8Array([
    4, 10, 7, 6, 4, 4, 7, 4, 4, 11, 7, 6, 4, 4, 7, 4,
    8, 10, 7, 6, 4, 4, 7, 4, 12, 11, 7, 6, 4, 4, 7, 4,
    7, 10, 16, 6, 4, 4, 7, 4, 7, 11, 16, 6, 4, 4, 7, 4,
    7, 10, 13, 6, 11, 11, 10, 4, 7, 11, 13, 6, 4, 4, 7, 4,
    4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
    4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
    4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
    7, 7, 7, 7, 7, 7, 4, 7, 4, 4, 4, 4, 4, 4, 7, 4,
    4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
    4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
    4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
    4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
    5, 10, 10, 10, 10, 11, 7, 11, 5, 10, 10, 0, 10, 17, 7, 11,
    5, 10, 10, 11, 10, 11, 7, 11, 5, 4, 10, 11, 10, 0, 7, 11,
    5, 10, 10, 19, 10, 11, 7, 11, 5, 4, 10, 4, 10, 0, 7, 11,
    5, 10, 10, 4, 10, 11, 7, 11, 5, 6, 10, 4, 10, 0, 7, 11
  ]);

  class Z80 {
    constructor(mem, io) {
      this.m = mem; this.io = io;
      this.t = 0; this.ipc = 0; this.t0 = 0; this.acc = 0; this.wacc = 0; this.inData = false; this.iInt = true;
      this.reset();
      this.a = this.f = this.b = this.c = this.d = this.e = this.h = this.l = 0;
      this.a_ = this.f_ = this.b_ = this.c_ = this.d_ = this.e_ = this.h_ = this.l_ = 0;
      this.ix = this.iy = 0; this.sp = 0;
    }
    // the /RESET line: PC, I, R, IFF, IM are cleared.  (AF and SP become FFFFh on a real chip; other registers keep their value)
    reset() {
      this.pc = 0; this.i = 0; this.r = 0; this.iff1 = 0; this.iff2 = 0; this.im = 0;
      this.halted = false; this.wz = 0; this.eiDelay = false;
      this.intLine = false; this.intData = 0xff; this.nmiPending = false;
      this.a = 0xff; this.f = 0xff; this.sp = 0xffff;
    }
    irq(v) { if (v === false || v === undefined || v === null) this.intLine = false; else { this.intLine = true; this.intData = v === true ? 0xff : v & 0xff; } }
    nmi() { this.nmiPending = true; }

    // data reads / writes (not opcode or operand fetches): count them within the instruction, so the machine can tell
    //   where in the instruction the access falls (mz.js accOffset; the V-RAM wait).  ipc / t0 = the instruction's address
    //   and start time, wacc = the waits already taken in it
    rb(a) { this.acc++; this.inData = true; const v = this.m.rd(a & 0xffff); this.inData = false; return v; }
    wb(a, v) { this.acc++; this.inData = true; this.m.wr(a & 0xffff, v & 0xff); this.inData = false; }
    rw(a) { return this.rb(a) | (this.rb(a + 1) << 8); }
    ww(a, v) { this.wb(a, v); this.wb(a + 1, v >> 8); }
    fetch() { const v = this.m.rd(this.pc); this.pc = (this.pc + 1) & 0xffff; return v; }
    fop() { this.r = (this.r & 0x80) | ((this.r + 1) & 0x7f); const v = this.m.rd(this.pc); this.pc = (this.pc + 1) & 0xffff; return v; }
    fw() { const lo = this.fetch(); return lo | (this.fetch() << 8); }
    fd() { const d = this.fetch(); return d > 127 ? d - 256 : d; }
    push(v) { this.sp = (this.sp - 1) & 0xffff; this.wb(this.sp, v >> 8); this.sp = (this.sp - 1) & 0xffff; this.wb(this.sp, v); }
    pop() { const v = this.rw(this.sp); this.sp = (this.sp + 2) & 0xffff; return v; }
    get hl() { return (this.h << 8) | this.l; }
    set hl(v) { this.h = (v >> 8) & 0xff; this.l = v & 0xff; }
    get de() { return (this.d << 8) | this.e; }
    set de(v) { this.d = (v >> 8) & 0xff; this.e = v & 0xff; }
    get bc() { return (this.b << 8) | this.c; }
    set bc(v) { this.b = (v >> 8) & 0xff; this.c = v & 0xff; }
    get af() { return (this.a << 8) | this.f; }
    set af(v) { this.a = (v >> 8) & 0xff; this.f = v & 0xff; }

    // ---- 8-bit arithmetic ----
    add8(a, b, c) {
      const r = a + b + c, rr = r & 0xff;
      this.f = SZ[rr] | ((a ^ b ^ rr) & FH) | (((a ^ ~b) & (a ^ rr) & 0x80) ? FP : 0) | (r > 0xff ? FC : 0);
      return rr;
    }
    sub8(a, b, c) {
      const r = a - b - c, rr = r & 0xff;
      this.f = SZ[rr] | ((a ^ b ^ rr) & FH) | (((a ^ b) & (a ^ rr) & 0x80) ? FP : 0) | FN | (r < 0 ? FC : 0);
      return rr;
    }
    alu(op, v) {
      const a = this.a;
      switch (op) {
        case 0: this.a = this.add8(a, v, 0); break;
        case 1: this.a = this.add8(a, v, this.f & FC); break;
        case 2: this.a = this.sub8(a, v, 0); break;
        case 3: this.a = this.sub8(a, v, this.f & FC); break;
        case 4: this.a = a & v; this.f = SZP[this.a] | FH; break;
        case 5: this.a = a ^ v; this.f = SZP[this.a]; break;
        case 6: this.a = a | v; this.f = SZP[this.a]; break;
        default: this.sub8(a, v, 0); this.f = (this.f & ~(FX | FY)) | (v & (FX | FY));   // CP: bits 3/5 from the operand
      }
    }
    inc8(v) {
      const r = (v + 1) & 0xff;
      this.f = (this.f & FC) | SZ[r] | (((v ^ r) & FH)) | (v === 0x7f ? FP : 0);
      return r;
    }
    dec8(v) {
      const r = (v - 1) & 0xff;
      this.f = (this.f & FC) | SZ[r] | (((v ^ r) & FH)) | (v === 0x80 ? FP : 0) | FN;
      return r;
    }
    // ---- 16-bit arithmetic ----
    add16(a, b) {
      const r = a + b;
      this.f = (this.f & (FS | FZ | FP)) | (((a ^ b ^ r) >> 8) & FH) | ((r >> 8) & (FX | FY)) | (r > 0xffff ? FC : 0);
      this.wz = (a + 1) & 0xffff;
      return r & 0xffff;
    }
    adc16(b) {
      const a = this.hl, r = a + b + (this.f & FC), rr = r & 0xffff;
      this.f = ((rr >> 8) & (FS | FX | FY)) | (rr === 0 ? FZ : 0) | (((a ^ b ^ rr) >> 8) & FH) |
        (((a ^ ~b) & (a ^ rr) & 0x8000) ? FP : 0) | (r > 0xffff ? FC : 0);
      this.wz = (a + 1) & 0xffff; this.hl = rr;
    }
    sbc16(b) {
      const a = this.hl, r = a - b - (this.f & FC), rr = r & 0xffff;
      this.f = ((rr >> 8) & (FS | FX | FY)) | (rr === 0 ? FZ : 0) | (((a ^ b ^ rr) >> 8) & FH) |
        (((a ^ b) & (a ^ rr) & 0x8000) ? FP : 0) | FN | (r < 0 ? FC : 0);
      this.wz = (a + 1) & 0xffff; this.hl = rr;
    }
    // ---- rotates and shifts (CB) ----
    rot(y, v) {
      let c, r;
      switch (y) {
        case 0: c = v >> 7; r = ((v << 1) | c) & 0xff; break;          // RLC
        case 1: c = v & 1; r = (v >> 1) | (c << 7); break;             // RRC
        case 2: c = v >> 7; r = ((v << 1) | (this.f & FC)) & 0xff; break;   // RL
        case 3: c = v & 1; r = (v >> 1) | ((this.f & FC) << 7); break;      // RR
        case 4: c = v >> 7; r = (v << 1) & 0xff; break;                // SLA
        case 5: c = v & 1; r = (v >> 1) | (v & 0x80); break;           // SRA
        case 6: c = v >> 7; r = ((v << 1) | 1) & 0xff; break;          // SLL (undocumented)
        default: c = v & 1; r = v >> 1;                                // SRL
      }
      this.f = SZP[r] | c; return r;
    }
    bit(y, v, xy) {
      const b = v & (1 << y);
      this.f = (this.f & FC) | FH | (b ? 0 : (FZ | FP)) | (b & FS) | (xy & (FX | FY));
    }
    daa() {
      const a = this.a, f = this.f;
      let corr = 0, c = f & FC;
      if ((f & FH) || (a & 0x0f) > 9) corr |= 0x06;
      if (c || a > 0x99) { corr |= 0x60; c = FC; }
      let r, h;
      if (f & FN) { r = (a - corr) & 0xff; h = (f & FH) && (a & 0x0f) < 6 ? FH : 0; }
      else { r = (a + corr) & 0xff; h = (a & 0x0f) > 9 ? FH : 0; }
      this.a = r; this.f = SZP[r] | h | (f & FN) | c;
    }
    cond(i) {
      const f = this.f;
      switch (i) {
        case 0: return !(f & FZ);
        case 1: return !!(f & FZ);
        case 2: return !(f & FC);
        case 3: return !!(f & FC);
        case 4: return !(f & FP);
        case 5: return !!(f & FP);
        case 6: return !(f & FS);
        default: return !!(f & FS);
      }
    }
    // px: 0 = HL, 1 = IX, 2 = IY
    getr(i, px) {
      switch (i) {
        case 0: return this.b;
        case 1: return this.c;
        case 2: return this.d;
        case 3: return this.e;
        case 4: return px === 1 ? this.ix >> 8 : px === 2 ? this.iy >> 8 : this.h;
        case 5: return px === 1 ? this.ix & 0xff : px === 2 ? this.iy & 0xff : this.l;
        default: return this.a;   // 6 is handled by the caller
      }
    }
    setr(i, v, px) {
      v &= 0xff;
      switch (i) {
        case 0: this.b = v; break;
        case 1: this.c = v; break;
        case 2: this.d = v; break;
        case 3: this.e = v; break;
        case 4:
          if (px === 1) this.ix = (this.ix & 0xff) | (v << 8);
          else if (px === 2) this.iy = (this.iy & 0xff) | (v << 8);
          else this.h = v;
          break;
        case 5:
          if (px === 1) this.ix = (this.ix & 0xff00) | v;
          else if (px === 2) this.iy = (this.iy & 0xff00) | v;
          else this.l = v;
          break;
        default: this.a = v;
      }
    }
    getrp(i, px) {
      if (i === 0) return (this.b << 8) | this.c;
      if (i === 1) return (this.d << 8) | this.e;
      if (i === 2) return px === 1 ? this.ix : px === 2 ? this.iy : (this.h << 8) | this.l;
      return this.sp;
    }
    setrp(i, v, px) {
      v &= 0xffff;
      if (i === 0) { this.b = v >> 8; this.c = v & 0xff; }
      else if (i === 1) { this.d = v >> 8; this.e = v & 0xff; }
      else if (i === 2) {
        if (px === 1) this.ix = v; else if (px === 2) this.iy = v; else { this.h = v >> 8; this.l = v & 0xff; }
      } else this.sp = v;
    }
    // the address of (HL) / (IX+d) / (IY+d); reads d for IX/IY (and adds its 8 T)
    maddr(px) {
      if (px === 0) return (this.h << 8) | this.l;
      const d = this.fd();
      const a = ((px === 1 ? this.ix : this.iy) + d) & 0xffff;
      this.wz = a; this.t += 8;
      return a;
    }

    // ---- one instruction ----
    step() {
      this.ipc = this.pc; this.t0 = this.t; this.acc = 0; this.wacc = 0; this.iInt = true;
      if (this.nmiPending) { this.takeNmi(); return; }
      if (this.intLine && this.iff1 && !this.eiDelay) { this.takeInt(); return; }
      this.eiDelay = false;
      if (this.halted) { this.r = (this.r & 0x80) | ((this.r + 1) & 0x7f); this.t += 4; return; }
      this.iInt = false;
      let op = this.fop(), px = 0;
      while (op === 0xDD || op === 0xFD) {
        px = op === 0xDD ? 1 : 2; this.t += 4; op = this.fop();
      }
      if (op === 0xCB) { if (px) this.cbx(px); else this.cb(); return; }
      if (op === 0xED) { this.ed(); return; }
      this.t += CYC[op];
      this.main(op, px);
    }
    takeNmi() {
      this.nmiPending = false;
      if (this.halted) { this.halted = false; }
      this.r = (this.r & 0x80) | ((this.r + 1) & 0x7f);
      this.iff1 = 0;
      this.push(this.pc); this.pc = 0x66; this.wz = 0x66; this.t += 11;
    }
    takeInt() {
      if (this.halted) { this.halted = false; }
      this.r = (this.r & 0x80) | ((this.r + 1) & 0x7f);
      this.iff1 = this.iff2 = 0;
      if (this.im === 2) {
        this.push(this.pc);
        const v = (this.i << 8) | (this.intData & 0xff);
        this.pc = this.rw(v); this.t += 19;
      } else if (this.im === 1) {
        this.push(this.pc); this.pc = 0x38; this.t += 13;
      } else {
        // IM 0: only RST n (the usual case) is supported; any other byte is treated as RST 38h
        const d = this.intData;
        this.push(this.pc); this.pc = (d & 0xc7) === 0xc7 ? d & 0x38 : 0x38; this.t += 13;
      }
      this.wz = this.pc;
    }
    main(op, px) {
      const x = op >> 6, y = (op >> 3) & 7, z = op & 7;
      if (x === 1) {
        if (op === 0x76) { this.halted = true; return; }
        if (y === 6) { const a = this.maddr(px); this.wb(a, this.getr(z, 0)); return; }
        if (z === 6) { const a = this.maddr(px); this.setr(y, this.rb(a), 0); return; }
        this.setr(y, this.getr(z, px), px); return;
      }
      if (x === 2) {
        const v = z === 6 ? this.rb(this.maddr(px)) : this.getr(z, px);
        this.alu(y, v); return;
      }
      if (x === 0) {
        switch (z) {
          case 0:
            if (y === 0) return;
            if (y === 1) {
              let v = this.a; this.a = this.a_; this.a_ = v; v = this.f; this.f = this.f_; this.f_ = v; return;
            }
            if (y === 2) {
              const e = this.fd();
              this.b = (this.b - 1) & 0xff;
              if (this.b) { this.pc = (this.pc + e) & 0xffff; this.wz = this.pc; this.t += 5; }
              return;
            }
            {
              const e = this.fd();
              if (y === 3 || this.cond(y - 4)) { this.pc = (this.pc + e) & 0xffff; this.wz = this.pc; if (y !== 3) this.t += 5; }
            }
            return;
          case 1:
            if ((y & 1) === 0) { this.setrp(y >> 1, this.fw(), px); return; }
            this.setrp(2, this.add16(this.getrp(2, px), this.getrp(y >> 1, px)), px); return;
          case 2:
            switch (y) {
              case 0: { const a = this.bc; this.wb(a, this.a); this.wz = ((a + 1) & 0xff) | (this.a << 8); return; }
              case 1: { const a = this.bc; this.a = this.rb(a); this.wz = (a + 1) & 0xffff; return; }
              case 2: { const a = this.de; this.wb(a, this.a); this.wz = ((a + 1) & 0xff) | (this.a << 8); return; }
              case 3: { const a = this.de; this.a = this.rb(a); this.wz = (a + 1) & 0xffff; return; }
              case 4: { const a = this.fw(); this.ww(a, this.getrp(2, px)); this.wz = (a + 1) & 0xffff; return; }
              case 5: { const a = this.fw(); this.setrp(2, this.rw(a), px); this.wz = (a + 1) & 0xffff; return; }
              case 6: { const a = this.fw(); this.wb(a, this.a); this.wz = ((a + 1) & 0xff) | (this.a << 8); return; }
              default: { const a = this.fw(); this.a = this.rb(a); this.wz = (a + 1) & 0xffff; return; }
            }
          case 3:
            this.setrp(y >> 1, this.getrp(y >> 1, px) + ((y & 1) === 0 ? 1 : -1), px); return;
          case 4:
          case 5:
            if (y === 6) {
              const a = this.maddr(px);
              const v = this.rb(a);
              this.wb(a, z === 4 ? this.inc8(v) : this.dec8(v));
              return;
            }
            this.setr(y, z === 4 ? this.inc8(this.getr(y, px)) : this.dec8(this.getr(y, px)), px); return;
          case 6:
            if (y === 6) {
              let a;
              if (px) { const d = this.fd(); a = ((px === 1 ? this.ix : this.iy) + d) & 0xffff; this.wz = a; this.t += 5; }
              else a = this.hl;
              this.wb(a, this.fetch()); return;
            }
            this.setr(y, this.fetch(), px); return;
          default: {
            const a = this.a, f = this.f;
            let r;
            switch (y) {
              case 0: r = ((a << 1) | (a >> 7)) & 0xff; this.f = (f & (FS | FZ | FP)) | (r & (FX | FY)) | (a >> 7); this.a = r; return;
              case 1: r = (a >> 1) | ((a & 1) << 7); this.f = (f & (FS | FZ | FP)) | (r & (FX | FY)) | (a & 1); this.a = r; return;
              case 2: r = ((a << 1) | (f & FC)) & 0xff; this.f = (f & (FS | FZ | FP)) | (r & (FX | FY)) | (a >> 7); this.a = r; return;
              case 3: r = (a >> 1) | ((f & FC) << 7); this.f = (f & (FS | FZ | FP)) | (r & (FX | FY)) | (a & 1); this.a = r; return;
              case 4: this.daa(); return;
              case 5: this.a = a ^ 0xff; this.f = (f & (FS | FZ | FP | FC)) | FH | FN | (this.a & (FX | FY)); return;
              case 6: this.f = (f & (FS | FZ | FP)) | (a & (FX | FY)) | FC; return;
              default: this.f = ((f & (FS | FZ | FP | FC)) | ((f & FC) << 4) | (a & (FX | FY))) ^ FC; return;
            }
          }
        }
      }
      // x === 3
      switch (z) {
        case 0:
          if (this.cond(y)) { this.pc = this.pop(); this.wz = this.pc; this.t += 6; }
          return;
        case 1:
          if ((y & 1) === 0) {
            const p = y >> 1, v = this.pop();
            if (p === 3) { this.a = v >> 8; this.f = v & 0xff; } else this.setrp(p, v, px);
            if (px && p === 2) this.t += 0;   // POP IX/IY: 10 + 4 (prefix) = 14
            return;
          }
          if (y === 1) { this.pc = this.pop(); this.wz = this.pc; return; }
          if (y === 3) {
            let v;
            v = this.b; this.b = this.b_; this.b_ = v; v = this.c; this.c = this.c_; this.c_ = v;
            v = this.d; this.d = this.d_; this.d_ = v; v = this.e; this.e = this.e_; this.e_ = v;
            v = this.h; this.h = this.h_; this.h_ = v; v = this.l; this.l = this.l_; this.l_ = v;
            return;
          }
          if (y === 5) { this.pc = this.getrp(2, px); return; }
          this.sp = this.getrp(2, px); return;
        case 2: {
          const a = this.fw(); this.wz = a;
          if (this.cond(y)) this.pc = a;
          return;
        }
        case 3:
          switch (y) {
            case 0: { const a = this.fw(); this.pc = a; this.wz = a; return; }
            case 2: { const n = this.fetch(); this.t -= 3; this.io.outp((this.a << 8) | n, this.a); this.t += 3; this.wz = ((n + 1) & 0xff) | (this.a << 8); return; }
            case 3: { const n = this.fetch(), p = (this.a << 8) | n; this.t -= 3; this.a = this.io.inp(p) & 0xff; this.t += 3; this.wz = (p + 1) & 0xffff; return; }
            case 4: {
              const v = this.rw(this.sp); this.ww(this.sp, this.getrp(2, px)); this.setrp(2, v, px); this.wz = v; return;
            }
            case 5: { let v = this.d; this.d = this.h; this.h = v; v = this.e; this.e = this.l; this.l = v; return; }
            case 6: this.iff1 = this.iff2 = 0; return;
            default: this.iff1 = this.iff2 = 1; this.eiDelay = true; return;
          }
        case 4: {
          const a = this.fw(); this.wz = a;
          if (this.cond(y)) { this.push(this.pc); this.pc = a; this.t += 7; }
          return;
        }
        case 5:
          if ((y & 1) === 0) {
            const p = y >> 1;
            this.push(p === 3 ? (this.a << 8) | this.f : this.getrp(p, px)); return;
          }
          { const a = this.fw(); this.wz = a; this.push(this.pc); this.pc = a; return; }   // CALL nn (y === 1)
        case 6: this.alu(y, this.fetch()); return;
        default: this.push(this.pc); this.pc = y * 8; this.wz = this.pc; return;
      }
    }
    cb() {
      const op = this.fop(), x = op >> 6, y = (op >> 3) & 7, z = op & 7;
      if (z === 6) {
        const a = this.hl, v = this.rb(a);
        if (x === 1) { this.bit(y, v, this.wz >> 8); this.t += 12; return; }
        this.t += 15;
        this.wb(a, x === 0 ? this.rot(y, v) : x === 2 ? v & ~(1 << y) : v | (1 << y));
        return;
      }
      this.t += 8;
      const v = this.getr(z, 0);
      if (x === 0) this.setr(z, this.rot(y, v), 0);
      else if (x === 1) this.bit(y, v, v);
      else if (x === 2) this.setr(z, v & ~(1 << y), 0);
      else this.setr(z, v | (1 << y), 0);
    }
    // DD CB d op / FD CB d op.  The result also goes to a register when z != 6 (undocumented)
    cbx(px) {
      const d = this.fd(), op = this.fetch();
      const x = op >> 6, y = (op >> 3) & 7, z = op & 7;
      const a = ((px === 1 ? this.ix : this.iy) + d) & 0xffff, v = this.rb(a);
      this.wz = a;
      if (x === 1) { this.bit(y, v, a >> 8); this.t += 16; return; }   // 4 (prefix) + 16 = 20
      this.t += 19;                                                   // 4 + 19 = 23
      const r = x === 0 ? this.rot(y, v) : x === 2 ? v & ~(1 << y) : v | (1 << y);
      this.wb(a, r);
      if (z !== 6) this.setr(z, r, 0);
    }
    ed() {
      const op = this.fop(), x = op >> 6, y = (op >> 3) & 7, z = op & 7;
      if (x === 1) {
        switch (z) {
          case 0: {   // IN r,(C)
            this.t += 8; const p = this.bc, v = this.io.inp(p) & 0xff; this.t -= 8;
            this.f = (this.f & FC) | SZP[v];
            if (y !== 6) this.setr(y, v, 0);
            this.wz = (p + 1) & 0xffff; this.t += 12; return;
          }
          case 1: {   // OUT (C),r
            const p = this.bc;
            this.t += 8; this.io.outp(p, y !== 6 ? this.getr(y, 0) : 0); this.t -= 8;
            this.wz = (p + 1) & 0xffff; this.t += 12; return;
          }
          case 2:
            if ((y & 1) === 0) this.sbc16(this.getrp(y >> 1, 0)); else this.adc16(this.getrp(y >> 1, 0));
            this.t += 15; return;
          case 3: {
            const a = this.fw();
            if ((y & 1) === 0) this.ww(a, this.getrp(y >> 1, 0)); else this.setrp(y >> 1, this.rw(a), 0);
            this.wz = (a + 1) & 0xffff; this.t += 20; return;
          }
          case 4: this.a = this.sub8(0, this.a, 0); this.t += 8; return;   // NEG (and its duplicates)
          case 5:   // RETN / RETI (and duplicates): IFF1 = IFF2
            this.pc = this.pop(); this.wz = this.pc; this.iff1 = this.iff2; this.t += 14;
            if (this.onreti && y === 1) this.onreti();
            return;
          case 6: this.im = [0, 0, 1, 2, 0, 0, 1, 2][y]; this.t += 8; return;
          default:
            switch (y) {
              case 0: this.i = this.a; this.t += 9; return;
              case 1: this.r = this.a; this.t += 9; return;
              case 2: this.a = this.i; this.f = (this.f & FC) | SZ[this.a] | (this.iff2 ? FP : 0); this.t += 9; return;
              case 3: this.a = this.r; this.f = (this.f & FC) | SZ[this.a] | (this.iff2 ? FP : 0); this.t += 9; return;
              case 4: {   // RRD
                const a = this.hl, v = this.rb(a);
                this.wb(a, ((this.a << 4) | (v >> 4)) & 0xff);
                this.a = (this.a & 0xf0) | (v & 0x0f);
                this.f = (this.f & FC) | SZP[this.a]; this.wz = (a + 1) & 0xffff; this.t += 18; return;
              }
              case 5: {   // RLD
                const a = this.hl, v = this.rb(a);
                this.wb(a, ((v << 4) | (this.a & 0x0f)) & 0xff);
                this.a = (this.a & 0xf0) | (v >> 4);
                this.f = (this.f & FC) | SZP[this.a]; this.wz = (a + 1) & 0xffff; this.t += 18; return;
              }
              default: this.t += 8; return;   // ED 77 / ED 7F: NOP
            }
        }
      }
      if (x === 2 && y >= 4 && z <= 3) { this.block(y, z); return; }
      this.t += 8;   // other ED codes: a NOP of 8 T
    }
    // LDI/LDD/LDIR/LDDR, CPI.., INI.., OUTI..
    block(y, z) {
      const dec = y & 1, rep = y >= 6, step = dec ? -1 : 1;
      if (z === 0) {   // LD
        const v = this.rb(this.hl);
        this.wb(this.de, v);
        this.hl = this.hl + step; this.de = this.de + step;
        const bc = (this.bc - 1) & 0xffff; this.bc = bc;
        const n = (v + this.a) & 0xff;
        this.f = (this.f & (FS | FZ | FC)) | (bc ? FP : 0) | (n & FX) | ((n << 4) & FY);
        if (rep && bc) { this.pc = (this.pc - 2) & 0xffff; this.wz = (this.pc + 1) & 0xffff; this.t += 21; }
        else this.t += 16;
        return;
      }
      if (z === 1) {   // CP
        const v = this.rb(this.hl), r = (this.a - v) & 0xff;
        const h = (this.a ^ v ^ r) & FH;
        this.hl = this.hl + step;
        const bc = (this.bc - 1) & 0xffff; this.bc = bc;
        const n = (r - (h ? 1 : 0)) & 0xff;
        this.f = (this.f & FC) | (r & FS) | (r === 0 ? FZ : 0) | h | FN | (bc ? FP : 0) | (n & FX) | ((n << 4) & FY);
        this.wz = (this.wz + step) & 0xffff;
        if (rep && bc && r !== 0) { this.pc = (this.pc - 2) & 0xffff; this.wz = (this.pc + 1) & 0xffff; this.t += 21; }
        else this.t += 16;
        return;
      }
      if (z === 2) {   // IN
        this.t += 9; const p = this.bc, v = this.io.inp(p) & 0xff; this.t -= 9;
        this.wz = (p + step) & 0xffff;
        this.wb(this.hl, v);
        this.hl = this.hl + step;
        this.b = (this.b - 1) & 0xff;
        const k = v + ((this.c + step) & 0xff);
        this.f = SZ[this.b] | ((v >> 6) & FN) | (k > 0xff ? (FH | FC) : 0) | PAR[(k & 7) ^ this.b];
        if (rep && this.b) { this.pc = (this.pc - 2) & 0xffff; this.t += 21; }
        else this.t += 16;
        return;
      }
      // OUT
      const v = this.rb(this.hl);
      this.b = (this.b - 1) & 0xff;
      const p = this.bc;
      this.t += 12; this.io.outp(p, v); this.t -= 12;
      this.wz = (p + step) & 0xffff;
      this.hl = this.hl + step;
      const k = v + this.l;
      this.f = SZ[this.b] | ((v >> 6) & FN) | (k > 0xff ? (FH | FC) : 0) | PAR[(k & 7) ^ this.b];
      if (rep && this.b) { this.pc = (this.pc - 2) & 0xffff; this.t += 21; }
      else this.t += 16;
    }
  }
  g.Z80 = Z80;
  if (typeof module !== 'undefined' && module.exports) module.exports = { Z80 };
})(typeof globalThis !== 'undefined' ? globalThis : this);
