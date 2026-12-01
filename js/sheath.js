// sheath.js -- SHEATH (S-OS 互換): S-OS "SWORD" programs without S-OS (2026-11-30, the user's decision and name).
//   S-OS (Oh!MZ) is a common OS for many Japanese 8-bit machines: a program calls the jump table at 1F80h-2035h and
//   reads the work area at 1F5Bh-1F7Fh, and runs on any machine S-OS was written for.  SHEATH puts its own table and
//   work area in memory and does each call here, in the player (as the built-in IPL does the IPL): no S-OS code is used.
//   While SHEATH is on (mz.sos), MZ.run() hands the CPU here whenever it reaches a table entry that still holds
//   SHEATH's mark (JP to itself), does the call, and returns to the caller (RET).
//   The table and work area follow S-OS SWORD (the subroutine list of the PC-6001 version's page, and the MZ-2000
//   version's own values for the work area: cursor at 11D1h, key buffer 1A0Bh, file block 1140h, stack 1140h ...).
//   Times: about those of the MZ-2000 S-OS (#PRINT 1,200 T, #GETKY 2,800 T, #LOC 180 T, #BRKEY 155 T, #VER 73 T a call,
//   measured with its J1300 disk), so programs that time themselves by the calls run at the speed they had.
//   Calls that wait (#INKEY, #GETL, #FLGET, #PAUSE, the monitor) leave the CPU at the entry and let the MZ's time pass,
//   so the page keeps running, the keys keep coming and the state can be saved while they wait.
//   Done: screen and keys (all), hex, special work, the tape (#FILE #ROPEN #FCB #RDD #WOPEN #WRD, monitor L / S),
//   the monitor (#HOT: J L S DV W M ?), and (2026-12-01) the disks A: - D: = the player's drives 1-4.
//   S-OS disks (as the MZ-2000 S-OS's own J1300 disk, and X1 S-OS disks): record n = cylinder n / 32, physical side
//   (n / 16) & 1, sector n % 16 + 1, and the bytes as they are in the D88 (the MZ-2000 S-OS undoes the MZ's inverted
//   data bus, so its disks hold the same bytes as the X1's; the side count is the other way round from the IPL's:
//   S-OS's directory record 16 is the IPL's record 0, and its first entry is the IPL's boot header, inverted).
//   FAT = record #FATPS (14): one byte a cluster (16 records), 00h free, the next cluster, or 80h + (records used - 1)
//   for the last; 8Fh past the disk's end.  Directory = records #DIRPS (16) on, 32 bytes an entry: +0 attribute (01h
//   machine code, 04h text; +40h write-protected "*"; FFh = the end), +1 name 13, +14 extension 3, +17 space,
//   +18 size, +20 load, +22 start, +30 first cluster.  The answers (flags, error numbers, the file block at 1140h,
//   what #FCB walks) are the real MZ-2000 S-OS's, compared call by call (test/sheath_disk_test.js).
(function (g) {
  'use strict';
  function install(MZ) {
    if (!MZ || MZ.prototype.sosStart) return;
    const P = MZ.prototype;
    const T0 = 0x1F80, T1 = 0x2036;           // the table: 1F80h #GETPC, 1F81h [HL], 1F8Eh-1FFDh, 2000h-2033h
    const XY = 0x11D1, PRCNT = 0x11F2, KBF = 0x1A0B, IBF = 0x1140, STK = 0x1140;
    const ERR = ['', 'Device I/O Error', 'Device Offline', 'Bad File Descripter', 'Write Protected', 'Bad Record',
      'Bad File Mode', 'Bad Allocation Table', 'File not Found', 'Device Full', 'File Already Exists', 'Reserved Feature',
      'File not Open', 'Syntax Error', 'Bad Data'];
    // the keys -> S-OS codes (ASCII; cursor 1Ch → 1Dh ← 1Eh ↑ 1Fh ↓, CR 0Dh, BREAK 1Bh, DEL 08h)
    const KEYS = [], KEYS_S = [];
    const put = (r, b, c, s) => { KEYS[r * 8 + b] = c; KEYS_S[r * 8 + b] = s === undefined ? c : s; };
    [[3, 0, 9], [3, 1, 32], [3, 2, 13], [3, 3, 0x1E], [3, 4, 0x1F], [3, 5, 0x1D], [3, 6, 0x1C], [3, 7, 0x1B], [10, 2, 0x0C], [10, 3, 8]].forEach(k => put(k[0], k[1], k[2]));
    for (let i = 0; i < 26; i++) { const r = 4 + ((i + 1) >> 3), b = (i + 1) & 7; put(r, b, 65 + i, 97 + i); }
    put(4, 0, 47, 47);
    '01234567'.split('').forEach((c, i) => put(8, i, c.charCodeAt(0), '_!"#$%&\''.charCodeAt(i)));
    put(9, 0, 56, 40); put(9, 1, 57, 41); put(9, 2, 58, 42); put(9, 3, 59, 43); put(9, 4, 45, 61); put(9, 5, 64, 96); put(9, 6, 91, 123); put(10, 0, 93, 125);
    put(7, 3, 94, 126); put(7, 4, 92, 124); put(7, 5, 63, 63); put(7, 6, 46, 62); put(7, 7, 44, 60);
    for (let i = 0; i < 8; i++) put(2, i, 48 + i); put(1, 2, 56); put(1, 3, 57); put(1, 4, 48); put(1, 5, 46); put(1, 6, 43); put(1, 7, 45);

    // ---- start ----
    // turn SHEATH on: normal memory map, the table and work area, a clear 40-column screen.  file: a tape file to load
    //   and start ({ name, body, load, exec }); without it the monitor's prompt comes up.
    P.sosStart = function (file) {
      const m = this.ram;
      this.iplPending = false; this.iplResetAt = -1; this.iplMenu = 0;
      if (this.iplMode) { this.outp(0xE3, 0x82); this.outp(0xE2, 0x58); this.setPA(this.is80b ? 0x12 : 0xFF, true); }
      this.iplMode = false;
      this.outp(0xE8, 0x13);                                   // window closed, 40 columns
      if (!this.is80b) { this.outp(0xF4, 0); this.outp(0xF5, 7); this.outp(0xF6, 0); } else this.outp(0xF4, 0);
      m.fill(0, 0x1000, 0x3000);
      for (let a = T0; a < T1; a++) m[a] = 0;
      for (let a = 0x1F8E; a <= 0x1FFD; a += 3) this.sosMark(a);
      for (let a = 0x2000; a <= 0x2033; a += 3) this.sosMark(a);
      m[0x1F80] = 0xE1; m[0x1F81] = 0xE9;                      // #GETPC = POP HL, [HL] = JP (HL): the real S-OS's own two bytes, run by the CPU (2026-12-01; E-MATE)
      const w = (a, v) => { m[a] = v & 255; m[a + 1] = v >> 8; };
      w(0x1F7E, 0x1FFA); m[0x1F7D] = 0; m[0x1F7C] = 0; w(0x1F7A, PRCNT); w(0x1F78, XY); w(0x1F76, KBF); w(0x1F74, IBF);
      w(0x1F72, 0); w(0x1F70, 0); w(0x1F6E, 0); w(0x1F6C, STK); w(0x1F6A, 0xFFFF); w(0x1F68, 0x4000); m[0x1F67] = 0;
      m[0x1F66] = 0x50; w(0x1F64, 0x2F00); w(0x1F62, 0x2E00); w(0x1F60, 0x0010); w(0x1F5E, 0x000E);
      m[0x1F5D] = 0x54; m[0x1F5C] = 40; m[0x1F5B] = 25;        // device T (the tape), 40 x 25
      this.sos = { on: 1, wait: 0, line: [], blink: 0, under: -1, prev: 0, ti: 0, open: -1, bell: 0, wk: new Uint8Array(0x4000) };
      this.txt.fill(0); m[XY] = 0; m[XY + 1] = 0; m[PRCNT] = 0;
      this.cpu.reset(); this.cpu.sp = STK; this.dirty = true;
      this.bootName = 'SHEATH'; this.bootInfo = { from: 'sheath', t: this.cpu.t };
      if (file) {
        for (let k = 0; k < file.body.length; k++) m[(file.load + k) & 0xffff] = file.body[k];
        this.sosSetFile(file); this.sos.ti = (this.tape ? this.tape.files.indexOf(file) : -1) + 1;
        this.bootName = file.name; this.bootInfo = { size: file.body.length, load: file.load, exe: file.exec, from: 'sheath', t: this.cpu.t };
        this.gameId = MZ.sig(file.body.subarray ? file.body.subarray(0, 0x1000) : file.body.slice(0, 0x1000), Array.from(String(file.name), c => c.charCodeAt(0) & 255));
        this.cpu.push(0x1FFA);                                 // a RET from the program goes to the monitor
        this.cpu.pc = file.exec;
      } else { this.cpu.pc = 0x1FFA; }
    };
    P.sosMark = function (a) { this.ram[a] = 0xC3; this.ram[a + 1] = a & 255; this.ram[a + 2] = a >> 8; };
    // a program that looks written for S-OS: from a tape file (machine code, outside S-OS's own area), at least 3 calls
    //   or jumps into the table, to 2 entries or more
    MZ.isSOS = function (f) {
      if (!f || f.attr !== 1 || f.load < 0x3000 && f.load + f.size > 0x1F5B) return false;
      const b = f.body, seen = new Set(); let n = 0;
      for (let i = 0; i + 2 < b.length; i++) {
        const op = b[i]; if (op !== 0xCD && op !== 0xC3) continue;
        const a = b[i + 1] | (b[i + 2] << 8);
        if ((a >= 0x1F8E && a <= 0x1FFD && (a - 0x1F8E) % 3 === 0) || (a >= 0x2000 && a <= 0x2033 && (a - 0x2000) % 3 === 0)) { n++; seen.add(a); }
      }
      return n >= 3 && seen.size >= 2;
    };

    // ---- the call ----
    // the CPU is at pc (an entry): do it.  true = done here (the CPU was moved on or waits); false = run the CPU as usual
    P.sosCall = function (pc) {
      const m = this.ram, c = this.cpu, s = this.sos;
      if (pc === 0x1F80) { if (m[pc] !== 0xC3) return false; c.hl = this.sosPeekW(c.sp); return this.sosRet(20); }
      if (pc === 0x1F81) { if (m[pc] !== 0xE9) return false; c.pc = c.hl; c.t += 4; return true; }
      if (m[pc] !== 0xC3 || m[pc + 1] !== (pc & 255) || m[pc + 2] !== pc >> 8) return false;
      switch (pc) {
        case 0x1FFD: return this.sosCold();                                   // #COLD
        case 0x1FFA: return this.sosMonitor();                                // #HOT
        case 0x1FF7: c.h = this.is80b ? 0x10 : 0x11; c.l = 0x20; return this.sosRet(20);   // #VER
        case 0x1FF4: this.sosPut(c.a); return this.sosRet(10);               // #PRINT
        case 0x1FF1: this.sosPut(32); return this.sosRet(10);                // #PRNTS
        case 0x1FEE: this.sosPut(13); return this.sosRet(10);                // #LTNL
        case 0x1FEB: if (m[XY]) this.sosPut(13); return this.sosRet(40);     // #NL
        case 0x1FE8: { let a = c.de, i = 0; for (; i < 4096 && m[a] !== 13; i++, a = (a + 1) & 0xffff) this.sosPut(m[a]); return this.sosRet(60); }   // #MSG
        case 0x1FE5: { let a = c.de, i = 0; for (; i < 4096 && m[a]; i++, a = (a + 1) & 0xffff) this.sosPut(m[a]); return this.sosRet(60); }         // #MSX
        case 0x1FE2: { let a = c.pop(), i = 0; for (; i < 4096 && m[a]; i++, a = (a + 1) & 0xffff) this.sosPut(m[a]); c.pc = (a + 1) & 0xffff; c.t += 60; return true; }   // #MPRNT
        case 0x1FDF: { while (m[XY] < c.b && m[XY] < this.sosW() - 1) this.sosPut(32); return this.sosRet(400); }   // #TAB
        case 0x1FDC: return this.sosRet(100);                                 // #LPRNT (no printer)
        case 0x1FD9: m[0x1F7C] = 1; return this.sosRet(20);                   // #LPTON
        case 0x1FD6: m[0x1F7C] = 0; return this.sosRet(20);                   // #LPTOF
        case 0x1FD3: return this.sosGetl(c.de, () => this.sosRet(100));        // #GETL
        case 0x1FD0: c.a = this.sosKey(); s.prev = c.a; return this.sosRet(2740);   // #GETKY
        case 0x1FCD: c.f = (c.f & ~0x40) | (this.keys[3] & 0x80 ? 0x40 : 0); return this.sosRet(100);   // #BRKEY: Z = BREAK
        case 0x1FCA: return this.sosWaitKey(k => { c.a = k; return this.sosRet(100); });   // #INKEY
        case 0x1FC7: return this.sosWaitKey(k => {                            // #PAUSE: SPACE goes on, BREAK jumps
          const r = c.pop();
          if (k === 0x1B) { c.pc = this.sosPeekW(r); c.t += 50; return true; }
          if (k !== 32) { c.push(r); return null; }
          c.pc = (r + 2) & 0xffff; c.t += 50; return true;
        });
        case 0x1FC4: this.sosBell(); return this.sosRet(100);                // #BELL
        case 0x1FC1: this.sosHex(c.a, 2); return this.sosRet(100);            // #PRTHX
        case 0x1FBE: this.sosHex(c.hl, 4); return this.sosRet(200);          // #PRTHL
        case 0x1FBB: c.a = '0123456789ABCDEF'.charCodeAt(c.a & 15); return this.sosRet(40);   // #ASC
        case 0x1FB8: { const v = hexv(c.a); if (v < 0) return this.sosErr(0, 40); c.a = v; return this.sosOk(40); }   // #HEX
        case 0x1FB5: { const v = hexn(m, c.de, 2); if (v < 0) return this.sosErr(0, 80); c.a = v; c.de = (c.de + 2) & 0xffff; return this.sosOk(80); }   // #2HEX
        case 0x1FB2: { const v = hexn(m, c.de, 4); if (v < 0) return this.sosErr(0, 160); c.hl = v; c.de = (c.de + 4) & 0xffff; return this.sosOk(160); }   // #HLHEX
        case 0x1FAF: return this.sosWopen();                                  // #WOPEN
        case 0x1FAC: return this.sosWrd();                                    // #WRD
        case 0x1FA9: return this.sosFcb();                                    // #FCB
        case 0x1FA6: return this.sosRdd();                                    // #RDD
        case 0x1FA3: this.sosFileName(c.a, c.de); return this.sosOk(200);     // #FILE
        case 0x1FA0: return this.sosSame() ? this.sosZ(true, 200) : this.sosZ(false, 200);   // #FSAME
        case 0x1F9D: this.sosFprnt(); return this.sosRet(400);                // #FPRNT
        case 0x1F9A: s.wk[c.hl & 0x3fff] = c.a; return this.sosRet(40);        // #POKE
        case 0x1F97: for (let i = 0; i < c.bc; i++) s.wk[(c.de + i) & 0x3fff] = m[(c.hl + i) & 0xffff]; return this.sosRet(40 + c.bc * 21);   // #POKE@
        case 0x1F94: c.a = s.wk[c.hl & 0x3fff]; return this.sosRet(40);        // #PEEK
        case 0x1F91: for (let i = 0; i < c.bc; i++) m[(c.hl + i) & 0xffff] = s.wk[(c.de + i) & 0x3fff]; return this.sosRet(40 + c.bc * 21);   // #PEEK@
        case 0x1F8E: return this.sosMonitor();                                // #MON (no machine monitor: SHEATH's)
        case 0x2000: return this.sosDrdsb(false);                             // #DRDSB
        case 0x2003: return this.sosDrdsb(true);                              // #DWTSB
        case 0x2006: return this.sosDir() ? this.sosOk(4000) : this.sosErr(2, 400);   // #DIR
        case 0x200C: return isDisk(m[0x1F5D]) ? this.sosDiskProtect(true) : this.sosErr(2, 200);    // #SET
        case 0x200F: return isDisk(m[0x1F5D]) ? this.sosDiskProtect(false) : this.sosErr(2, 200);   // #RESET
        case 0x2012: return isDisk(m[0x1F5D]) ? this.sosDiskName() : this.sosErr(2, 200);           // #NAME
        case 0x2015: return isDisk(m[0x1F5D]) ? this.sosDiskKill() : this.sosErr(2, 200);           // #KILL
        case 0x2009: return this.sosRopen();                                  // #ROPEN
        case 0x2018: c.l = m[XY]; c.h = m[XY + 1]; return this.sosRet(40);    // #CSR
        case 0x201B: c.a = this.txt[(c.h * this.sosW() + c.l) & 0xfff]; return this.sosRet(60);   // #SCRN
        case 0x201E: m[XY] = Math.min(c.l, this.sosW() - 1); m[XY + 1] = Math.min(c.h, 24); m[PRCNT] = m[XY]; return this.sosRet(115);   // #LOC
        case 0x2021: return this.sosWaitKey(k => { c.a = k; return this.sosRet(100); });   // #FLGET
        case 0x2024: c.a = m[0x1F5D]; return this.sosRet(20);                 // #RDVSW
        case 0x2027: m[0x1F5D] = c.a; return this.sosRet(20);                 // #SDVSW
        case 0x202A: c.a = c.io.inp((c.b << 8) | c.c) & 255; return this.sosRet(30);   // #INP
        case 0x202D: c.io.outp((c.b << 8) | c.c, c.a); return this.sosRet(30); // #OUT
        case 0x2030: this.sosWidth(c.a > 40 ? 80 : 40); return this.sosRet(2000);   // #WIDCH
        case 0x2033: this.sosMsgErr(c.a); return this.sosRet(400);            // #ERROR
      }
      return false;
    };
    P.sosRet = function (t) { const c = this.cpu; c.pc = c.pop(); c.t += t + 10; return true; };
    P.sosOk = function (t) { this.cpu.f &= ~1; return this.sosRet(t); };
    P.sosNz = function (t) { this.cpu.f &= ~0x41; return this.sosRet(t); };   // CY = 0 and NZ (the real S-OS's #KILL #SET #RESET #NAME #DRDSB)
    P.sosErr = function (code, t) { const c = this.cpu; if (code) c.a = code; c.f = (c.f & ~0x40) | 1; return this.sosRet(t); };   // CY = 1 and NZ, as the real S-OS
    P.sosZ = function (z, t) { const c = this.cpu; c.f = (c.f & ~0x41) | (z ? 0x40 : 0); return this.sosRet(t); };
    P.sosPeekW = function (a) { return this.ram[a & 0xffff] | (this.ram[(a + 1) & 0xffff] << 8); };
    P.sosW = function () { return this.e8 & 0x20 ? 80 : 40; };
    const hexv = a => a >= 48 && a <= 57 ? a - 48 : a >= 65 && a <= 70 ? a - 55 : a >= 97 && a <= 102 ? a - 87 : -1;
    const hexn = (m, a, n) => { let v = 0; for (let i = 0; i < n; i++) { const d = hexv(m[(a + i) & 0xffff]); if (d < 0) return -1; v = v * 16 + d; } return v; };

    // ---- the screen ----
    // what the MZ-2000 S-OS (SWORD, J1300) writes to the text V-RAM for each code printed (read from it, 2026-11-30):
    //   the same code, except { -> 1Fh and } -> 1Eh (the MZ's checker blocks), 7Fh -> FFh, _ ` | ~ -> space,
    //   80h-A0h / A5h / B0h / E0h-FFh -> space, A4h -> ','
    const CONV = new Uint8Array(256);
    for (let i = 0; i < 256; i++) CONV[i] = i;
    for (const i of [0x5F, 0x60, 0x7C, 0x7E, 0xA0, 0xA5, 0xB0]) CONV[i] = 32;
    for (let i = 0x80; i < 0xA0; i++) CONV[i] = 32;
    for (let i = 0xE0; i < 0x100; i++) CONV[i] = 32;
    CONV[0x7B] = 0x1F; CONV[0x7D] = 0x1E; CONV[0x7F] = 0xFF; CONV[0xA4] = 0x2C;
    P.sosPut = function (ch) {
      const m = this.ram, w = this.sosW(), t = this.txt;
      let x = m[XY], y = m[XY + 1];
      ch &= 255;
      if (ch === 13) { x = 0; y++; }
      else if (ch === 0x0C) { t.fill(0, 0, 0x800); x = 0; y = 0; }
      else if (ch === 0x1C) { if (++x >= w) { x = 0; y++; } }
      else if (ch === 0x1D) { if (x > 0) x--; else if (y > 0) { x = w - 1; y--; } }
      else if (ch === 0x1E) { if (y > 0) y--; }
      else if (ch === 0x1F) { if (y < 24) y++; }
      else if (ch === 8) { if (x > 0) x--; else if (y > 0) { x = w - 1; y--; } t[y * w + x] = 0; }
      else if (ch === 0x0B) { x = 0; y = 0; }
      else if (ch >= 32) { t[y * w + x] = CONV[ch]; if (++x >= w) { x = 0; y++; } }
      if (y > 24) { t.copyWithin(0, w, w * 25); t.fill(0, w * 24, w * 25); y = 24; }
      m[XY] = x; m[XY + 1] = y; m[PRCNT] = x; this.dirty = true;
      // the MZ-2000 S-OS's #PRINT, measured in the player (2026-12-01, with the V-RAM waits as on the real machine since
      //   v8 r6): about 1,285 T a character on average (965-1,722 by when the screen is drawn), 0Ch (clear) about 60,400 T.
      //   (1,200 T in 2026-11-30 was measured before the screen timing was put right; Invader game.Sos ran 7 % fast)
      this.cpu.t += ch === 0x0C ? 60390 : 1265;
    };
    P.sosText = function (str) { for (let i = 0; i < str.length; i++) this.sosPut(str.charCodeAt(i)); };
    P.sosHex = function (v, n) { for (let i = n - 1; i >= 0; i--) this.sosPut('0123456789ABCDEF'.charCodeAt((v >> (i * 4)) & 15)); };
    P.sosMsgErr = function (code) { this.sosText(ERR[code] || ('Error ' + code)); this.sosPut(13); };
    P.sosWidth = function (w) {
      this.outp(0xE8, (this.e8 & ~0x20) | (w === 80 ? 0x20 : 0));
      this.ram[0x1F5C] = w; this.sosPut(0x0C);
    };
    // the cursor while waiting: '_' blinking (2 times a second) over the character under it
    P.sosCursor = function (show) {
      const s = this.sos, m = this.ram, i = m[XY + 1] * this.sosW() + m[XY];
      if (s.under >= 0 && (s.underAt !== i || !show)) { this.txt[s.underAt] = s.under; s.under = -1; this.dirty = true; }
      if (!show) return;
      const on = Math.floor(this.cpu.t / 2000000) & 1;
      if (on && s.under < 0) { s.under = this.txt[i]; s.underAt = i; this.txt[i] = 0x5F; this.dirty = true; }
      else if (!on && s.under >= 0) { this.txt[i] = s.under; s.under = -1; this.dirty = true; }
    };
    P.sosBell = function () {
      const c = this.cpu;
      for (let i = 0; i < 160; i++) { this.setPC(i & 1 ? this.pc & ~4 : this.pc | 4); c.t += 2272; }   // 880 Hz, 0.09 s
      this.setPC(this.pc & ~4);
    };

    // ---- the keys ----
    P.sosKey = function () {
      const k = this.keys, sh = (k[11] & 4) !== 0;
      for (let r = 0; r < 11; r++) {
        const v = k[r]; if (!v) continue;
        for (let b = 0; b < 8; b++) if (v & (1 << b)) { const ch = (sh ? KEYS_S : KEYS)[r * 8 + b]; if (ch) return ch; }
      }
      return 0;
    };
    // wait for a new key press (not one held from before), then done(k); done returns true (finished) or null (go on waiting)
    P.sosWaitKey = function (done) {
      const s = this.sos, k = this.sosKey();
      if (k && k !== s.prev) { s.prev = k; this.sosCursor(false); const r = done(k); if (r) return true; }
      else s.prev = k;
      this.sosCursor(true); this.cpu.t += 800; return true;
    };
    // a line into memory at de (ends with 00h; BREAK: 1Bh 00h), with the cursor, DEL and CR
    P.sosGetl = function (de, done) {
      const s = this.sos;
      return this.sosWaitKey(k => {
        if (k === 13 || k === 0x1B) {
          const line = k === 0x1B ? [0x1B] : s.line;
          for (let i = 0; i < line.length; i++) this.ram[(de + i) & 0xffff] = line[i];
          this.ram[(de + line.length) & 0xffff] = 0;
          s.line = []; this.sosPut(13); return done(line);
        }
        if (k === 8) { if (s.line.length) { s.line.pop(); this.sosPut(8); } return null; }
        if (k >= 32 && s.line.length < 79) { s.line.push(k); this.sosPut(k); }
        return null;
      });
    };

    // ---- the monitor (#HOT): "#" and a command.  J addr / L [name] / S name start end [exec] / DV dev / W 40|80 / M / ?
    P.sosCold = function () { this.sosWidth(40); return this.sosMonitorEnter(); };
    P.sosMonitor = function () { return this.sos.wait === 1 ? this.sosMonitorStep() : this.sosMonitorEnter(); };
    P.sosMonitorEnter = function () {
      const c = this.cpu, s = this.sos;
      s.wait = 1; s.line = []; c.sp = STK; c.pc = 0x1FFA;
      if (this.ram[XY]) this.sosPut(13);
      if (s.dirFirst) { s.dirFirst = 0; this.sosDir(); }   // opened from an S-OS disk: its list first
      this.sosText('#'); c.t += 400; return true;
    };
    P.sosMonitorStep = function () {
      return this.sosGetl(KBF, line => {
        const s = this.sos, c = this.cpu;
        const str = String.fromCharCode(...line).trim(), cmd = str.split(/\s+/)[0].toUpperCase(), arg = str.slice(cmd.length).trim();
        s.wait = 0;
        if (!str || line[0] === 0x1B) return this.sosMonitorEnter();
        if (cmd === 'J' || cmd[0] === 'J' && /^J[0-9A-F]+$/i.test(cmd)) {
          const a = parseInt(cmd.length > 1 ? cmd.slice(1) : arg, 16);
          if (isNaN(a)) { this.sosMsgErr(13); return this.sosMonitorEnter(); }
          c.sp = STK; c.push(0x1FFA); c.pc = a & 0xffff; c.t += 400; return true;
        }
        if (cmd === 'DIR') {
          if (/^[A-D]:?$/i.test(arg)) this.ram[0x1F5D] = arg.toUpperCase().charCodeAt(0);
          if (!this.sosDir()) this.sosMsgErr(2);
          return this.sosMonitorEnter();
        }
        if (cmd === 'L' && (isDisk(this.ram[0x1F5D]) || /^[A-D]:/i.test(arg))) {   // from a disk: "Loading NAME         .EXT"
          const t = 0x1A80; for (let i = 0; i < arg.length && i < 60; i++) this.ram[t + i] = arg.charCodeAt(i); this.ram[t + Math.min(arg.length, 60)] = 13;
          this.sosFileName(1, t);
          const d = this.sosDiskNo(), x = this.fdc.disks[d] ? this.sosFind(d) : null;
          if (!this.fdc.disks[d]) { this.sosMsgErr(2); return this.sosMonitorEnter(); }
          if (!x) { this.sosMsgErr(8); return this.sosMonitorEnter(); }
          this.sosText('Loading ' + String.fromCharCode(...x.e.subarray(1, 14)) + '.' + String.fromCharCode(...x.e.subarray(14, 17)).trimEnd()); this.sosPut(13);
          this.sosSetFromEntry(x.e); this.sos.dopen = { d, cl: w16(x.e, 30) };
          const recs = this.sosChain(d, w16(x.e, 30)), ad = w16(x.e, 20), n = w16(x.e, 18);
          if (!recs) { this.sosMsgErr(7); return this.sosMonitorEnter(); }
          for (let k = 0, q = 0; q < n && k < recs.length; k++, q += 256) { const r = this.sosReadRec(d, recs[k]); if (r) for (let i = 0; i < 256 && q + i < n; i++) this.ram[(ad + q + i) & 0xffff] = r[i]; }
          return this.sosMonitorEnter();
        }
        if (cmd === 'L') { const f = this.sosTapeFind(arg); if (!f) { this.sosMsgErr(8); return this.sosMonitorEnter(); }
          this.sosText('Loading ' + f.name); this.sosPut(13);
          for (let k = 0; k < f.body.length; k++) this.ram[(f.load + k) & 0xffff] = f.body[k];
          this.sosSetFile(f); return this.sosMonitorEnter(); }
        // S name:start:end[:exec] (the real S-OS's form; "S name start end [exec]" too) -> "Complete !"
        if (cmd === 'S') {
          let dev = null, rest = arg;
          if (/^[A-DTS]:/i.test(rest)) { dev = rest[0].toUpperCase(); rest = rest.slice(2); }
          const p = rest.includes(':') ? rest.split(':') : rest.split(/\s+/);
          const nm = (p[0] || '').trim(), st = parseInt(p[1], 16), en = parseInt(p[2], 16), ex = p[3] !== undefined && p[3].trim() ? parseInt(p[3], 16) : st;
          if (!nm || isNaN(st) || isNaN(en) || en < st || isNaN(ex)) { this.sosMsgErr(13); return this.sosMonitorEnter(); }
          if (dev) this.ram[0x1F5D] = dev.charCodeAt(0);
          if (isDisk(this.ram[0x1F5D])) {
            const t = 0x1A80; for (let i = 0; i < nm.length && i < 40; i++) this.ram[t + i] = nm.charCodeAt(i); this.ram[t + Math.min(nm.length, 40)] = 13;
            this.sosFileName(1, t);
            const e = new Uint8Array(32); e.set(this.ram.subarray(IBF, IBF + 18)); const n = en - st + 1;
            e[18] = n & 255; e[19] = n >> 8; e[20] = st & 255; e[21] = st >> 8; e[22] = ex & 255; e[23] = ex >> 8;
            const data = new Uint8Array(Math.max(1, Math.ceil(n / 256)) * 256); for (let i = 0; i < data.length; i++) data[i] = this.ram[(st + i) & 0xffff];
            const err = this.sosDiskWrite(this.sosDiskNo(), e, data);
            if (err) { this.sosMsgErr(err); return this.sosMonitorEnter(); }
          } else this.sosTapeWrite(nm, 1, this.ram.slice(st, en + 1), st, ex);
          this.sosText('Complete !'); this.sosPut(13); return this.sosMonitorEnter();
        }
        // K name (kill) / N old:new (rename): disks only; nothing is printed when it went well (as the real S-OS)
        if (cmd === 'K' || cmd === 'N') {
          let rest = arg; if (/^[A-D]:/i.test(rest)) { this.ram[0x1F5D] = rest.toUpperCase().charCodeAt(0); rest = rest.slice(2); }
          if (!isDisk(this.ram[0x1F5D])) { this.sosMsgErr(2); return this.sosMonitorEnter(); }
          const parts = cmd === 'N' ? rest.split(':') : [rest];
          if (!parts[0] || (cmd === 'N' && !parts[1])) { this.sosMsgErr(13); return this.sosMonitorEnter(); }
          const t = 0x1A80, put = (at, str) => { for (let i = 0; i < str.length && i < 40; i++) this.ram[at + i] = str.charCodeAt(i); this.ram[at + Math.min(str.length, 40)] = 13; };
          put(t, parts[0].trim()); this.sosFileName(1, t);
          const c2 = this.cpu, sp = c2.sp, pc = c2.pc;
          c2.push(0x1FFA);
          if (cmd === 'N') { put(t + 0x40, parts[1].trim()); c2.de = t + 0x40; this.sosDiskName(); } else this.sosDiskKill();
          c2.sp = sp; c2.pc = pc;
          if (c2.f & 1) this.sosMsgErr(c2.a);
          return this.sosMonitorEnter();
        }
        if (cmd === 'DV') { const d = arg.toUpperCase().replace(':', ''); if (!d) { this.sosMsgErr(3); return this.sosMonitorEnter(); }
          this.ram[0x1F5D] = d.charCodeAt(0); return this.sosMonitorEnter(); }
        if (cmd === 'W') { this.sosWidth(arg === '80' ? 80 : 40); return this.sosMonitorEnter(); }
        if (cmd === '?' || cmd === 'M') {
          this.sosText('SHEATH (S-OS compatible) on MZ-2K Player'); this.sosPut(13);
          this.sosText('J addr  L [d:]name  S [d:]name:start:end[:exec]'); this.sosPut(13);
          this.sosText('K name  N old:new  DIR [d:]  DV dev  W 40/80'); this.sosPut(13); return this.sosMonitorEnter();
        }
        this.sosMsgErr(13); return this.sosMonitorEnter();
      });
    };

    // ---- the disks (A: - D:) ----
    const isDisk = d => (d & 0xDF) >= 0x41 && (d & 0xDF) <= 0x44;
    P.sosDiskNo = function () { return (this.ram[0x1F5D] & 0xDF) - 0x41; };
    P.sosSector = function (drive, rec) {
      const dk = this.fdc.disks[drive]; if (!dk || rec < 0 || (rec >> 4) >= (this.ram[0x1F66] || 80)) return null;   // not past #MXTRK tracks (Bad Record, as the real S-OS)
      return dk.sectors(rec >> 5, (rec >> 4) & 1).find(x => x.r === (rec & 15) + 1 && x.data.length >= 256) || null;
    };
    P.sosReadRec = function (drive, rec) { const x = this.sosSector(drive, rec); return x ? x.data.subarray(0, 256) : null; };
    P.sosWriteRec = function (drive, rec, bytes) {
      const x = this.sosSector(drive, rec); if (!x) return false;
      x.data.set(bytes.subarray(0, 256)); this.fdc.disks[drive].changed = true;
      if (this.fdc.onwrite) this.fdc.onwrite(drive, rec >> 5, ((rec >> 4) & 1) ^ 1, (rec & 15) + 1);
      return true;
    };
    const w16 = (m, a) => m[a] | (m[a + 1] << 8);
    P.sosFatRec = function () { return w16(this.ram, 0x1F5E); };   // #FATPS
    P.sosDirRec = function () { return w16(this.ram, 0x1F60); };   // #DIRPS
    // the directory entries: { i, rec, off, e (32 bytes) } up to the end mark (FFh) or the end of the directory (16 records)
    P.sosDirList = function (drive) {
      const out = [], d0 = this.sosDirRec();
      for (let r = 0; r < 16; r++) {
        const d = this.sosReadRec(drive, d0 + r); if (!d) return out;
        for (let o = 0; o < 256; o += 32) { if (d[o] === 0xFF) return out; out.push({ i: r * 8 + (o >> 5), rec: d0 + r, off: o, e: d.slice(o, o + 32) }); }
      }
      return out;
    };
    const entName = e => String.fromCharCode(...e.subarray(1, 17));
    P.sosFind = function (drive) {
      const want = String.fromCharCode(...this.ram.subarray(IBF + 1, IBF + 17));
      return this.sosDirList(drive).find(x => x.e[0] !== 0 && x.e[0] !== 0xFE && entName(x.e) === want) || null;
    };
    // the records of a file, from its first cluster down the FAT (null: a bad FAT)
    P.sosChain = function (drive, cl) {
      const fat = this.sosReadRec(drive, this.sosFatRec()); if (!fat) return null;
      const recs = [];
      for (let n = 0; n < 256; n++) {
        const v = fat[cl];
        if (v >= 0x80) { for (let k = 0; k <= (v & 15); k++) recs.push(cl * 16 + k); return recs; }
        if (v === 0) return null;
        for (let k = 0; k < 16; k++) recs.push(cl * 16 + k);
        cl = v;
      }
      return null;
    };
    P.sosDrdsb = function (write) {
      const c = this.cpu, m = this.ram, d = this.sosDiskNo();
      if (!isDisk(m[0x1F5D]) || !this.fdc.disks[d]) return this.sosErr(2, 400);
      if (write && this.fdc.disks[d].wp) return this.sosErr(4, 400);
      for (let k = 0; k < c.a; k++) {
        const a = (c.hl + k * 256) & 0xffff, rec = c.de + k;
        if (write) { if (!this.sosWriteRec(d, rec, m.slice(a, a + 256))) return this.sosErr(5, 400); }
        else { const r = this.sosReadRec(d, rec); if (!r) return this.sosErr(5, 400); for (let i = 0; i < 256; i++) m[(a + i) & 0xffff] = r[i]; }
      }
      const n = c.a; c.a = 0xFF; return this.sosNz(2000 + n * 3000);
    };
    // #DIR: as the real S-OS lists it: "Bin* A:NAME         .EXT:SSSS:EEEE:XXXX"
    const KIND = a => ({ 1: 'Bin', 2: 'Bas', 4: 'Asc' })[a & 0x3F] || 'Dat';
    const h4 = v => v.toString(16).toUpperCase().padStart(4, '0');
    P.sosDir = function () {
      const m = this.ram, d = this.sosDiskNo();
      if (!isDisk(m[0x1F5D]) || !this.fdc.disks[d]) return false;
      // only the clusters on the disk (#MXTRK, 1 cluster = 1 track): a disk made under X1 Hu-BASIC has 00h past them in the
      //   FAT, not 8Fh (testsw/x1sword/X1Sword.d88: the real S-OS says $4B, counting all 256 said $CB)
      const fat = this.sosReadRec(d, this.sosFatRec()), ncl = Math.min(256, this.ram[0x1F66] || 80); let free = 0; if (fat) for (let k = 0; k < ncl; k++) if (fat[k] === 0) free++;
      this.sosText('$' + free.toString(16).toUpperCase().padStart(2, '0') + ' Clusters Free'); this.sosPut(13);
      for (const x of this.sosDirList(d)) {
        const e = x.e; if (e[0] === 0 || e[0] === 0xFE) continue;
        const size = w16(e, 18), load = w16(e, 20), exe = w16(e, 22);
        this.sosText(KIND(e[0]) + (e[0] & 0x40 ? '*' : ' ') + ' ' + String.fromCharCode(m[0x1F5D] & 0xDF) + ':' + String.fromCharCode(...e.subarray(1, 14)) + '.' + String.fromCharCode(...e.subarray(14, 17)) +
          ':' + h4(load) + ':' + h4((load + size - 1) & 0xffff) + ':' + h4(exe));
        this.sosPut(13);
      }
      return true;
    };
    P.sosSetFromEntry = function (e) {
      const m = this.ram;
      for (let i = 0; i < 32; i++) m[IBF + i] = e[i];
      m[0x1F72] = e[18]; m[0x1F73] = e[19]; m[0x1F70] = e[20]; m[0x1F71] = e[21]; m[0x1F6E] = e[22]; m[0x1F6F] = e[23];
    };
    P.sosDiskRopen = function () {
      const m = this.ram, d = this.sosDiskNo(), s = this.sos;
      if (!this.fdc.disks[d]) return this.sosErr(2, 400);
      const x = this.sosFind(d); if (!x) return this.sosErr(8, 4000);
      if ((x.e[0] & 0x3F) !== (m[IBF] & 0x3F)) return this.sosErr(6, 4000);
      this.sosSetFromEntry(x.e); s.dopen = { d, cl: w16(x.e, 30) }; s.fcb = 0;
      c0(this); return this.sosZ(true, 8000);
    };
    const c0 = mz => { mz.cpu.a = 0; };
    P.sosDiskRdd = function () {
      const m = this.ram, s = this.sos;
      if (!s.dopen) return this.sosErr(12, 400);
      const recs = this.sosChain(s.dopen.d, s.dopen.cl); if (!recs) return this.sosErr(7, 400);
      const ad = w16(m, 0x1F70), n = w16(m, 0x1F72);
      for (let k = 0, p = 0; p < n && k < recs.length; k++, p += 256) {
        const r = this.sosReadRec(s.dopen.d, recs[k]); if (!r) return this.sosErr(5, 400);
        for (let i = 0; i < 256 && p + i < n; i++) m[(ad + p + i) & 0xffff] = r[i];
      }
      c0(this); return this.sosZ(true, 4000 + n * 25);
    };
    // #FCB on a disk: the next directory entry (from the first, the IPL's header entry) into the file block
    P.sosDiskFcb = function () {
      const s = this.sos, d = this.sosDiskNo();
      if (!this.fdc.disks[d]) return this.sosErr(2, 400);
      const list = this.sosDirList(d), i = s.fcb || 0;
      if (i >= list.length) { s.fcb = 0; return this.sosErr(8, 2000); }
      s.fcb = i + 1; this.sosSetFromEntry(list[i].e); s.dopen = { d, cl: w16(list[i].e, 30) };
      c0(this); return this.sosZ(true, 2000);
    };

    // #WOPEN / #WRD on a disk (as the real S-OS: the free clusters from the first, the FAT chain with 80h + records - 1 at
    //   the end, the entry in the first free place of the directory; whole records from memory)
    P.sosDiskWopen = function () {
      const d = this.sosDiskNo(), dk = this.fdc.disks[d];
      if (!dk) return this.sosErr(2, 400);
      if (dk.wp) return this.sosErr(4, 400);
      const old = this.sosFind(d);
      if (old && (old.e[0] & 0x40)) { this.sos.wo = 0; return this.sosErr(4, 4000); }   // a write-protected file of that name
      this.sos.wo = { d }; c0(this); return this.sosZ(true, 8000);
    };
    // free a file's clusters in the FAT (fat: the FAT record, changed in place)
    const freeChain = (fat, cl) => { for (let n = 0; n < 256 && cl < 256; n++) { const v = fat[cl]; fat[cl] = 0; if (v >= 0x80 || v === 0) return; cl = v; } };
    P.sosDirPut = function (d, x, e) { const dr = this.sosReadRec(d, x.rec).slice(); dr.set(e, x.off); return this.sosWriteRec(d, x.rec, dr); };
    // #KILL / #SET / #RESET / #NAME: the file named by #FILE (as the real S-OS: not found 8, write-protected 4)
    P.sosDiskKill = function () {
      const d = this.sosDiskNo(), dk = this.fdc.disks[d]; if (!dk) return this.sosErr(2, 400);
      const x = this.sosFind(d); if (!x) return this.sosErr(8, 4000);
      if ((x.e[0] & 0x40) || dk.wp) return this.sosErr(4, 4000);
      const fat = this.sosReadRec(d, this.sosFatRec()).slice(); freeChain(fat, w16(x.e, 30)); this.sosWriteRec(d, this.sosFatRec(), fat);
      const e = x.e.slice(); e[0] = 0; this.sosDirPut(d, x, e);
      return this.sosNz(8000);
    };
    P.sosDiskProtect = function (on) {
      const d = this.sosDiskNo(), dk = this.fdc.disks[d]; if (!dk) return this.sosErr(2, 400);
      const x = this.sosFind(d); if (!x) return this.sosErr(8, 4000);
      if (dk.wp) return this.sosErr(4, 400);
      const e = x.e.slice(); e[0] = on ? e[0] | 0x40 : e[0] & ~0x40; this.sosDirPut(d, x, e);
      return this.sosNz(6000);
    };
    P.sosDiskName = function () {
      const m = this.ram, d = this.sosDiskNo(), dk = this.fdc.disks[d]; if (!dk) return this.sosErr(2, 400);
      const x = this.sosFind(d); if (!x) return this.sosErr(8, 4000);
      if ((x.e[0] & 0x40) || dk.wp) return this.sosErr(4, 4000);
      const keep = m.slice(IBF, IBF + 18); this.sosFileName(x.e[0], this.cpu.de);   // the new name, in #FILE's way
      if (!isDisk(m[0x1F5D])) m[0x1F5D] = 0x41 + d;
      const nn = m.slice(IBF + 1, IBF + 18), clash = this.sosFind(d); m.set(keep, IBF);
      if (clash) return this.sosErr(10, 4000);
      const e = x.e.slice(); e.set(nn, 1); this.sosDirPut(d, x, e);
      return this.sosNz(6000);
    };
    P.sosDiskWrite = function (d, entry, data) {   // entry: 32 bytes without the cluster; data: the bytes (whole records are written)
      const dk = this.fdc.disks[d]; if (!dk) return 2;
      if (dk.wp) return 4;
      const fr = this.sosReadRec(d, this.sosFatRec()); if (!fr) return 7;
      const fat = fr.slice();
      const dir = this.sosDirList(d), same = dir.find(x => x.e[0] !== 0 && x.e[0] !== 0xFE && entName(x.e) === String.fromCharCode(...entry.subarray(1, 17)));
      if (same && (same.e[0] & 0x40)) return 4;
      if (same) freeChain(fat, w16(same.e, 30));                     // the same name: the old file goes, its place is used
      let slot = same ? same.i : dir.findIndex(x => x.e[0] === 0);    // else a deleted entry, or the end mark's place
      if (slot < 0) slot = dir.length;
      if (slot >= 128) return 9;
      const nrec = Math.max(1, Math.ceil(data.length / 256)), ncl = Math.ceil(nrec / 16), free = [];
      for (let k = 0, top = Math.min(256, this.ram[0x1F66] || 80); k < top && free.length < ncl; k++) if (fat[k] === 0) free.push(k);   // clusters on the disk only (as DIR)
      if (free.length < ncl) return 9;
      const f2 = fat;
      for (let k = 0; k < ncl; k++) f2[free[k]] = k + 1 < ncl ? free[k + 1] : 0x80 + ((nrec - 1) & 15);
      for (let r = 0; r < nrec; r++) {
        const buf = new Uint8Array(256); buf.set(data.subarray(r * 256, r * 256 + 256));
        if (!this.sosWriteRec(d, free[r >> 4] * 16 + (r & 15), buf)) return 5;
      }
      this.sosWriteRec(d, this.sosFatRec(), f2);
      const e = entry.slice(); e[30] = free[0]; e[31] = 0;
      const rec = this.sosDirRec() + (slot >> 3), dr = this.sosReadRec(d, rec).slice(); dr.set(e, (slot & 7) * 32);
      this.sosWriteRec(d, rec, dr);
      return 0;
    };
    P.sosDiskWrd = function () {
      const m = this.ram, s = this.sos;
      if (!s.wo || s.wo.d === undefined) { this.cpu.a = 12; this.cpu.f |= 0x41; return this.sosRet(400); }   // no #WOPEN (or it failed): File not Open (CY and Z, as the real S-OS)
      const d = s.wo.d;
      const ad = w16(m, 0x1F70), n = w16(m, 0x1F72), nrec = Math.max(1, Math.ceil(n / 256));
      const e = new Uint8Array(32); e.set(m.subarray(IBF, IBF + 18)); e[18] = m[0x1F72]; e[19] = m[0x1F73]; e[20] = m[0x1F70]; e[21] = m[0x1F71]; e[22] = m[0x1F6E]; e[23] = m[0x1F6F];
      const data = new Uint8Array(nrec * 256); for (let i = 0; i < data.length; i++) data[i] = m[(ad + i) & 0xffff];
      const err = this.sosDiskWrite(d, e, data); s.wo = 0;
      if (err) return this.sosErr(err, 4000);
      c0(this); return this.sosZ(true, 8000 + nrec * 3000);
    };

    // does drive `drive` hold an S-OS disk?  (FAT and directory where S-OS keeps them, and they look right)  -> files, or 0
    P.sosDiskFiles = function (drive) {
      const fat = this.sosReadRec(drive, 14); if (!fat || !fat[0] || !fat[1]) return 0;
      for (let k = 0; k < 80; k++) { const v = fat[k]; if (v !== 0 && !(v >= 0x80 && v <= 0x8F) && v >= 80) return 0; }
      let n = 0;
      for (let r = 16; r < 32; r++) {
        const d = this.sosReadRec(drive, r); if (!d) return 0;
        for (let o = 0; o < 256; o += 32) {
          const a = d[o]; if (a === 0xFF) return n;
          if (a === 0 || (a === 0xFE && r === 16 && o === 0)) continue;
          if ([1, 2, 4].indexOf(a & 0x3F) < 0 || (a & 0x80)) return 0;
          for (let i = 1; i < 17; i++) if (d[o + i] < 0x20 || d[o + i] > 0x7E) return 0;
          n++;
        }
      }
      return n;
    };

    // ---- files: the tape (T / S) ----
    const fname = (m, a) => { let n = ''; for (let i = 0; i < 16; i++) { const ch = m[(a + i) & 0xffff]; if (ch === 13 || ch === 0) break; n += String.fromCharCode(ch); } return n.trimEnd(); };
    const isTape = d => d === 0x54 || d === 0x53 || d === 0x74 || d === 0x73;   // T: S:
    //   #FILE (as the real MZ-2000 S-OS): "D:" in front sets the device.  A disk: the name in +1..+13 and the
    //   extension (after '.') in +14..+16, spaces after each, +17 a space (a name longer than 13 runs on into the
    //   extension's place, 16 in all).  The tape: the name as it is, then 0Dh to +17.
    P.sosFileName = function (attr, de) {
      const m = this.ram; let a = de, dev = m[0x1F5D];
      if (m[(a + 1) & 0xffff] === 0x3A) { dev = m[a] & 0xDF; a += 2; m[0x1F5D] = dev; }   // "T:NAME"
      m[IBF] = attr;
      const ch = i => m[(a + i) & 0xffff], end = c => c === 13 || c === 0;
      if (isDisk(dev)) {
        for (let i = 1; i <= 17; i++) m[IBF + i] = 32;
        let i = 0, p = 1;
        for (; !end(ch(i)) && ch(i) !== 0x2E && p <= 16; i++) m[IBF + p++] = ch(i);
        while (!end(ch(i)) && ch(i) !== 0x2E) i++;
        if (ch(i) === 0x2E && p <= 14) { i++; for (let q = 14; q <= 16 && !end(ch(i)); q++, i++) m[IBF + q] = ch(i); }
      } else {
        let i = 0; for (; i < 16 && !end(ch(i)); i++) m[IBF + 1 + i] = ch(i);
        for (; i < 17; i++) m[IBF + 1 + i] = 13;
      }
    };
    P.sosSetFile = function (f) {
      const m = this.ram;
      m[IBF] = f.attr; for (let i = 0; i < 16; i++) m[IBF + 1 + i] = i < f.name.length ? f.name.charCodeAt(i) & 255 : 32; m[IBF + 17] = 13;
      m[0x1F72] = f.size & 255; m[0x1F73] = f.size >> 8; m[0x1F70] = f.load & 255; m[0x1F71] = f.load >> 8; m[0x1F6E] = f.exec & 255; m[0x1F6F] = f.exec >> 8;
    };
    P.sosSame = function () {
      const f = this.sos.open >= 0 && this.tape ? this.tape.files[this.sos.open] : null;
      return !!f && f.attr === this.ram[IBF] && f.name.trimEnd() === fname(this.ram, IBF + 1);
    };
    P.sosFprnt = function () { const f = this.sos.open >= 0 && this.tape ? this.tape.files[this.sos.open] : null; this.sosText(f ? f.name : fname(this.ram, IBF + 1)); this.sosPut(13); };
    // the next file on the tape (files of the player's tape, in order; the recordings are skipped)
    P.sosTapeNext = function () {
      const t = this.tape, s = this.sos;
      if (!t || !t.files.length) return null;
      while (s.ti < t.files.length && !t.files[s.ti].header) s.ti++;
      if (s.ti >= t.files.length) { s.ti = 0; return null; }
      s.open = s.ti++; return t.files[s.open];
    };
    P.sosTapeFind = function (name) {
      const t = this.tape; if (!t || !t.files.length) return null;
      name = (name || '').replace(/^[TS]:/i, '').trim();
      for (let n = 0; n <= t.files.length; n++) { const f = this.sosTapeNext(); if (!f) continue; if (!name || f.name.trimEnd() === name) return f; }   // once round the tape
      return null;
    };
    P.sosRopen = function () {
      if (isDisk(this.ram[0x1F5D])) return this.sosDiskRopen();
      if (!isTape(this.ram[0x1F5D])) return this.sosErr(2, 200);
      const f = this.sosTapeNext(); if (!f) return this.sosErr(2, 200);
      const want = fname(this.ram, IBF + 1), ok = f.name.trimEnd() === want && f.attr === this.ram[IBF];
      if (ok) this.sosSetFile(f);
      return this.sosZ(ok, 2000);
    };
    P.sosFcb = function () {
      if (isDisk(this.ram[0x1F5D])) return this.sosDiskFcb();
      if (!isTape(this.ram[0x1F5D])) return this.sosErr(2, 200);
      const f = this.sosTapeNext(); if (!f) return this.sosErr(8, 200);
      this.sosSetFile(f); return this.sosOk(2000);
    };
    P.sosRdd = function () {
      const m = this.ram, s = this.sos;
      if (isDisk(m[0x1F5D])) return this.sosDiskRdd();
      if (!isTape(m[0x1F5D])) return this.sosErr(2, 200);
      const f = s.open >= 0 && this.tape ? this.tape.files[s.open] : null; if (!f) return this.sosErr(12, 200);
      const ad = m[0x1F70] | (m[0x1F71] << 8), n = Math.min(f.body.length, m[0x1F72] | (m[0x1F73] << 8) || f.body.length);
      for (let k = 0; k < n; k++) m[(ad + k) & 0xffff] = f.body[k];
      return this.sosOk(4000 + n * 20);
    };
    P.sosWopen = function () { if (isDisk(this.ram[0x1F5D])) return this.sosDiskWopen(); if (!isTape(this.ram[0x1F5D])) return this.sosErr(2, 200); this.sos.wo = 1; return this.sosOk(2000); };
    P.sosWrd = function () {
      const m = this.ram; if (isDisk(m[0x1F5D])) return this.sosDiskWrd();
      if (!isTape(m[0x1F5D])) return this.sosErr(2, 200);
      const ad = m[0x1F70] | (m[0x1F71] << 8), n = m[0x1F72] | (m[0x1F73] << 8), ex = m[0x1F6E] | (m[0x1F6F] << 8);
      this.sosTapeWrite(fname(m, IBF + 1), m[IBF] || 1, m.slice(ad, ad + n), ad, ex); this.sos.wo = 0;
      return this.sosOk(4000 + n * 20);
    };
    // a file written: an MZT on the tape's saved list (the page offers it as a download)
    P.sosTapeWrite = function (name, attr, body, load, exec) {
      const t = this.tape; if (!t) return;
      const h = new Uint8Array(128); h[0] = attr; for (let i = 0; i < 17; i++) h[1 + i] = i < name.length ? name.charCodeAt(i) & 255 : 13;
      h[0x12] = body.length & 255; h[0x13] = body.length >> 8; h[0x14] = load & 255; h[0x15] = load >> 8; h[0x16] = exec & 255; h[0x17] = exec >> 8;
      const mzt = new Uint8Array(128 + body.length); mzt.set(h); mzt.set(body, 128);
      t.saved.push(mzt); if (t.onsave) t.onsave(mzt, { name, attr, body, load, exec });
    };
  }
  if (g.MZ) install(g.MZ);
  if (typeof module !== 'undefined' && module.exports) module.exports = install;
})(typeof globalThis !== 'undefined' ? globalThis : this);
