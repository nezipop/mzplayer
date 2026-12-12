// fdc.js -- the MZ-80B / MZ-2000 floppy controller (MB8877 with the data bus inverted) and up to 4 drives of D88 disks.
//   Every value the CPU writes or reads is inverted here (as the MZ's bus does).
//   ports: D8h command / status, D9h track, DAh sector, DBh data, DCh drive (bits 0-1) and motor (bit 7), DDh side (inverted)
//   D88 track = cylinder * 2 + side (the MZ's side line is inverted: physical side = DDh bit 0 ^ 1, after the bus inversion)
//   Commands are done at once (no rotation timing yet); the status shows BUSY / DRQ the way programs poll it.
(function (g) {
  'use strict';
  const DRQ_DELAY = 400;                // T from a read command to its first byte (100 µs; the real wait to find the sector is longer)
  const S_BUSY = 0x01, S_DRQ = 0x02, S_IDX = 0x02, S_TRK0 = 0x04, S_LOST = 0x04, S_CRC = 0x08, S_RNF = 0x10,
    S_SEEKERR = 0x10, S_HEAD = 0x20, S_DEL = 0x20, S_WP = 0x40, S_NOTRDY = 0x80;

  const isDSK = d => d.length > 0x100 && (String.fromCharCode.apply(null, d.subarray(0, 8)) === 'EXTENDED' || String.fromCharCode.apply(null, d.subarray(0, 8)) === 'MV - CPC');
  // a plain 2D image (.2D, X1 disks; S-OS disks are often kept so): 40 cylinders x 2 sides x 16 sectors x 256 bytes,
  //   cylinder by cylinder, side 0 then 1, no header.  Not a D88 (whose size is in its header)
  const isRaw2D = d => d.length === 327680 && !(d.length >= 0x20 && (d[0x1C] | (d[0x1D] << 8) | (d[0x1E] << 16) | (d[0x1F] << 24)) === d.length);
  class Disk {
    constructor(buf, name) {
      const d = new Uint8Array(buf);
      this.name = name || '';
      if (isDSK(d)) { this.fromDSK(d); return; }
      if (isRaw2D(d)) { this.fromRaw(d); return; }
      const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
      this.label = d.slice(0, 17);
      this.wp = d[0x1A] === 0x10;
      this.type = d[0x1B];                     // 00h 2D, 10h 2DD, 20h 2HD
      this.tracks = [];
      for (let i = 0; i < 164; i++) {
        const o = 0x20 + 4 * i + 4 <= d.length ? dv.getUint32(0x20 + 4 * i, true) : 0;
        const secs = [];
        if (o && o + 16 <= d.length) {
          const n = d[o + 4] | (d[o + 5] << 8);
          let p = o;
          for (let k = 0; k < n && p + 16 <= d.length; k++) {
            const size = d[p + 14] | (d[p + 15] << 8);
            secs.push({ c: d[p], h: d[p + 1], r: d[p + 2], n: d[p + 3], dens: d[p + 6], del: d[p + 7], st: d[p + 8], data: d.slice(p + 16, p + 16 + size) });
            p += 16 + size;
          }
        }
        this.tracks.push(secs);
      }
      this.changed = false;
    }
    // a CPC "DSK" image (EXTENDED or plain, e.g. made with CPDRead from MZ-80B disks): the data are as on the disk, like D88.
    //   Sectors that a reader got past the end of the track (an extra one with a CRC error, or sector 1 read again) are left out.
    fromDSK(d) {
      const ext = d[0] === 0x45, nt = d[0x30], ns = d[0x31], dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
      this.label = new Uint8Array(17); this.wp = false; this.type = 0; this.tracks = [];
      let p = 0x100;
      for (let i = 0; i < nt * ns; i++) {
        const tsize = ext ? d[0x34 + i] * 256 : dv.getUint16(0x32, true);
        if (!tsize) continue;
        if (p + 0x100 > d.length || String.fromCharCode.apply(null, d.subarray(p, p + 10)) !== 'Track-Info') break;
        const cyl = d[p + 0x10], side = d[p + 0x11], n = d[p + 0x15], secs = [], seen = new Set();
        let q = p + 0x100;
        for (let k = 0; k < n; k++) {
          const o = p + 0x18 + 8 * k, N = d[o + 3], st1 = d[o + 4], st2 = d[o + 5];
          let len = ext ? dv.getUint16(o + 6, true) : 128 << d[p + 0x14];
          if (!len) len = 128 << N;
          const data = d.slice(q, q + len); q += len;
          if (seen.has(d[o + 2]) || ((st1 & 0x20) && k >= 16)) continue;
          seen.add(d[o + 2]);
          secs.push({ c: d[o], h: d[o + 1], r: d[o + 2], n: N, dens: 0, del: (st2 & 0x40) ? 0x10 : 0, st: (st1 & 0x20) ? 0xB0 : 0, data });
        }
        this.tracks[cyl * 2 + side] = secs;
        p += tsize;
      }
      for (let i = 0; i < 164; i++) if (!this.tracks[i]) this.tracks[i] = [];
      this.changed = false;
    }
    fromRaw(d) {
      this.label = new Uint8Array(17); this.wp = false; this.type = 0; this.tracks = [];
      for (let t = 0; t < 164; t++) {
        const secs = [];
        if (t < 80) for (let r = 0; r < 16; r++) { const o = (t * 16 + r) * 256; secs.push({ c: t >> 1, h: t & 1, r: r + 1, n: 1, dens: 0, del: 0, st: 0, data: d.slice(o, o + 256) }); }
        this.tracks.push(secs);
      }
      this.changed = false;
    }
    sectors(cyl, side) { return this.tracks[cyl * 2 + side] || []; }
    // the disk as a D88 file again (with what the programs wrote)
    toD88() {
      let size = 0x2B0;
      for (const t of this.tracks) for (const s of t) size += 16 + s.data.length;
      const d = new Uint8Array(size), dv = new DataView(d.buffer);
      d.set(this.label.subarray(0, 17)); d[0x1A] = this.wp ? 0x10 : 0; d[0x1B] = this.type; dv.setUint32(0x1C, size, true);
      let p = 0x2B0;
      this.tracks.forEach((t, i) => {
        if (!t.length) return;
        dv.setUint32(0x20 + 4 * i, p, true);
        for (const s of t) {
          d[p] = s.c; d[p + 1] = s.h; d[p + 2] = s.r; d[p + 3] = s.n; d[p + 4] = t.length & 0xff; d[p + 5] = t.length >> 8;
          d[p + 6] = s.dens || 0; d[p + 7] = s.del || 0; d[p + 8] = s.st || 0; d[p + 14] = s.data.length & 0xff; d[p + 15] = s.data.length >> 8;
          d.set(s.data, p + 16); p += 16 + s.data.length;
        }
      });
      return d;
    }
    // a track written by Write Track (format): find the ID fields and the data fields in the byte stream
    format(cyl, side, bytes) {
      const secs = [];
      for (let i = 0; i < bytes.length; i++) {
        if (bytes[i] === 0xFE && i > 0 && bytes[i - 1] === 0xF5) {
          const id = { c: bytes[i + 1], h: bytes[i + 2], r: bytes[i + 3], n: bytes[i + 4] & 3, dens: 0, del: 0, st: 0 };
          const len = 128 << id.n;
          let j = i + 5;
          while (j < bytes.length && !((bytes[j] === 0xFB || bytes[j] === 0xF8) && bytes[j - 1] === 0xF5)) j++;
          if (j >= bytes.length) break;
          id.del = bytes[j] === 0xF8 ? 0x10 : 0;
          id.data = bytes.slice(j + 1, j + 1 + len);
          if (id.data.length < len) { const x = new Uint8Array(len); x.set(id.data); id.data = x; }
          secs.push(id); i = j + len;
        }
      }
      this.tracks[cyl * 2 + side] = secs; this.changed = true;
      return secs.length;
    }
  }

  class FDC {
    constructor(d88) {
      this.disks = [null, null, null, null];
      if (d88) this.insert(0, d88);
      this.drive = 0; this.motor = 0; this.side = 0; this.sel = true;   // sel: DCh bit 2 (true until a program writes DCh)
      this.cyl = [0, 0, 0, 0];                 // where each drive's head is
      this.trackReg = 0; this.sector = 1; this.data = 0; this.status = 0; this.cmd = 0;
      this.dir = 1; this.type = 1;
      this.buf = null; this.pos = 0; this.multi = false; this.writing = false; this.cur = null; this.drqAt = 0;
      this.reads = 0; this.writes = 0;
      this.onwrite = null;                     // (drive, cyl, side, sector) after a sector was written (sector -1: a track formatted)
      this.now = null;                         // () => CPU T states (for the index pulse)
    }
    insert(drive, buf, name) { this.disks[drive] = buf ? new Disk(buf, name) : null; }
    eject(drive) { this.disks[drive] = null; }
    hasDisk(drive) { return !!this.disks[drive]; }
    // DCh bit 2 selects the drive (the IPL writes 84h + its number); with it 0 (80h: the motor only, or 00h) no drive is
    //   selected and the FDC sees no READY.  Disk Hu-BASIC turns the motor on with 80h and waits for "not ready" before it
    //   selects the drive (6FF1h-7023h of its MZ-2000 version, then 84h + number and a wait for ready, 7032h-7051h); with
    //   READY always there it waited for ever on its first disk access (RUN "Start up.Bas", 2026-12-12)
    disk() { return this.sel ? this.disks[this.drive] : null; }
    // one record (256 bytes, as the program sees it); rec = the record number of the MZ disk format (16 sectors x 2 sides)
    record(drive, rec) {
      const dk = this.disks[drive], out = new Uint8Array(256).fill(0xff);
      if (!dk) return out;
      const s = dk.sectors(rec >> 5, ((rec >> 4) & 1) ^ 1).find(x => x.r === (rec & 15) + 1);
      if (s) for (let i = 0; i < 256 && i < s.data.length; i++) out[i] = ~s.data[i] & 0xff;
      return out;
    }
    // after the IPL (done without the ROM) read up to record rec - 1: leave the head and registers there
    afterBoot(rec, drive) {
      const last = Math.max(0, rec - 1), c = last >> 5;
      this.cyl[drive || 0] = c; this.trackReg = c; this.sector = (last & 15) + 2; this.side = (last >> 4) & 1;
      this.status = 0; this.motor = 0; this.buf = null;
    }
    find(r) {
      const dk = this.disk();
      if (!dk) return null;
      const list = dk.sectors(this.cyl[this.drive], this.side ^ 1);
      return list.find(s => s.r === r && s.c === this.trackReg) || null;
    }
    statusType1() {
      const dk = this.disk();
      let s = this.status & (S_BUSY | S_CRC | S_SEEKERR | S_HEAD);
      if (!dk) return s | S_NOTRDY;
      if (this.cyl[this.drive] === 0) s |= S_TRK0;
      if (dk.wp) s |= S_WP;
      // the index hole: 300 rpm = one turn in 200 ms (800000 T); the pulse lasts about 4 ms
      if (this.motor && this.now && (this.now() % 800000) < 16000) s |= S_IDX;
      return s;
    }
    out(port, v) {
      v = ~v & 0xff;
      switch (port) {
        case 0xD8: this.command(v); return;
        case 0xD9: this.trackReg = v; return;
        case 0xDA: this.sector = v; return;
        case 0xDB:
          this.data = v;
          if (this.writing && this.buf) {
            this.buf[this.pos++] = v;
            if (this.pos >= this.buf.length) this.finishWrite();
          }
          return;
        case 0xDC: this.drive = (~v) & 3; this.motor = (~v) & 0x80; this.sel = !!((~v) & 4); return;   // DCh is not inverted: undo the inversion
        case 0xDD: this.side = v & 1; return;
      }
    }
    command(v) {
      const hi = v >> 4;
      if (hi === 0xD) {   // force interrupt
        this.buf = null; this.writing = false;
        if (this.status & S_BUSY) this.status &= ~S_BUSY; else { this.type = 1; this.status = 0; }
        this.status &= ~S_DRQ;
        return;
      }
      if (this.status & S_BUSY) return;
      this.cmd = v;
      const dk = this.disk();
      if (hi < 8) {   // type I
        this.type = 1;
        const c = this.cyl[this.drive];
        let target;
        if (hi === 0) { this.trackReg = 0xff; this.data = 0; target = 0; }               // restore
        else if (hi === 1) target = c + (this.data - this.trackReg);                    // seek (to the data register)
        else {                                                                          // step, step in, step out
          if (hi >= 4 && hi < 6) this.dir = 1; else if (hi >= 6) this.dir = -1;
          target = c + this.dir;
        }
        if (hi === 0) { this.cyl[this.drive] = 0; this.trackReg = 0; }
        else if (hi === 1) { this.cyl[this.drive] = Math.max(0, Math.min(83, target)); this.trackReg = this.data; }
        else { this.cyl[this.drive] = Math.max(0, Math.min(83, target)); if (v & 0x10) this.trackReg = (this.trackReg + this.dir) & 0xff; }
        this.status = (v & 0x08) ? S_HEAD : 0;
        if ((v & 0x04) && dk) {   // verify
          const ok = dk.sectors(this.cyl[this.drive], this.side ^ 1).some(s => s.c === this.trackReg);
          if (!ok) this.status |= S_SEEKERR;
        }
        return;
      }
      this.type = hi < 0xC ? 2 : 3;
      if (!dk) { this.status = S_NOTRDY; return; }
      if (hi === 8 || hi === 9) { this.multi = hi === 9; this.writing = false; this.load(); return; }
      if (hi === 0xA || hi === 0xB) {
        this.multi = hi === 0xB;
        if (dk.wp) { this.status = S_WP; return; }
        const s = this.find(this.sector);
        if (!s) { this.status = S_RNF; return; }
        this.cur = s; this.buf = new Uint8Array(s.data.length); this.pos = 0; this.writing = true;
        this.status = S_BUSY | S_DRQ; return;
      }
      if (hi === 0xC) {   // read address: C H R N CRC CRC of the first sector under the head
        const list = dk.sectors(this.cyl[this.drive], this.side ^ 1);
        if (!list.length) { this.status = S_RNF; return; }
        this.raIndex = ((this.raIndex || 0) + 1) % list.length;
        const s = list[this.raIndex];
        this.buf = new Uint8Array([s.c, s.h, s.r, s.n, 0, 0]); this.pos = 0; this.writing = false; this.multi = false;
        this.sector = s.c;
        this.status = S_BUSY | S_DRQ; return;
      }
      if (hi === 0xE) {   // read track: the sectors' data one after another (gaps and marks are not made)
        const list = dk.sectors(this.cyl[this.drive], this.side ^ 1);
        let n = 0; for (const s of list) n += s.data.length;
        const b = new Uint8Array(n); let p = 0;
        for (const s of list) { b.set(s.data, p); p += s.data.length; }
        this.buf = b; this.pos = 0; this.writing = false; this.multi = false;
        this.status = S_BUSY | S_DRQ; return;
      }
      // write track (format): the data is taken and dropped (the D88 keeps its sectors)
      if (dk.wp) { this.status = S_WP; return; }
      this.buf = new Uint8Array(6250); this.pos = 0; this.writing = true; this.cur = null; this.fmt = true;
      this.status = S_BUSY | S_DRQ;
    }
    load() {
      const s = this.find(this.sector);
      if (!s || s.st === 0xE0 || s.st === 0xF0) { this.status = S_RNF; this.buf = null; return; }
      const dk = this.disk();
      this.cur = s; this.buf = s.data; this.pos = 0;
      this.status = S_BUSY | S_DRQ | (s.del ? S_DEL : 0);
      // the first byte comes a little after the command (the head has to find the sector): until then there is no DRQ
      //   and a read of DBh gives the old data register.  Disk Hu-BASIC's loader reads DBh once right after the command
      //   to throw away a stale byte; with the byte there at once it lost the first byte of the record (2026-11-29)
      this.drqAt = this.now ? this.now() + DRQ_DELAY : 0;
      this.reads++;
    }
    finishWrite() {
      const dk = this.disk();
      if (this.fmt) {
        this.fmt = false;
        dk.format(this.cyl[this.drive], this.side ^ 1, this.buf);
        if (this.onwrite) this.onwrite(this.drive, this.cyl[this.drive], this.side, -1);
      } else if (this.cur) {
        this.cur.data.set(this.buf); dk.changed = true;
        this.writes++;
        if (this.onwrite) this.onwrite(this.drive, this.cyl[this.drive], this.side, this.sector);
      }
      this.buf = null;
      if (this.multi && this.cur && this.type === 2) {
        this.sector = (this.sector + 1) & 0xff;
        const s = this.find(this.sector);
        if (s) { this.cur = s; this.buf = new Uint8Array(s.data.length); this.pos = 0; this.status = S_BUSY | S_DRQ; return; }
        this.status = S_BUSY;   // until a force interrupt (real: record not found after the last sector)
        this.writing = false; return;
      }
      this.writing = false; this.status = 0;
    }
    // a read command whose first byte has not come yet
    waitingFirst() { return !this.writing && this.pos === 0 && this.type === 2 && this.drqAt && this.now && this.now() < this.drqAt; }
    inp(port) {
      switch (port) {
        case 0xD8: {
          let s;
          if (this.type === 1) s = this.statusType1();
          else s = (this.status & ~S_NOTRDY) | (this.disk() ? 0 : S_NOTRDY);   // (bit 7 follows the READY line, as in type I)
          if ((s & S_DRQ) && this.waitingFirst()) s &= ~S_DRQ;
          return ~s & 0xff;
        }
        case 0xD9: return ~this.trackReg & 0xff;
        case 0xDA: return ~this.sector & 0xff;
        case 0xDB:
          if (this.buf && !this.writing && this.pos < this.buf.length && !this.waitingFirst()) {
            const b = this.buf[this.pos++];
            this.data = b;
            if (this.pos >= this.buf.length) {
              const crc = this.cur && (this.cur.st === 0xB0 || this.cur.st === 0xA0) && this.type === 2;
              if (this.multi && !crc) {
                this.sector = (this.sector + 1) & 0xff;
                this.load();
                if (this.status === S_RNF) this.status = S_BUSY;   // until a force interrupt
              } else { this.buf = null; this.status = crc ? S_CRC : 0; }
            }
            return ~b & 0xff;
          }
          return ~this.data & 0xff;
      }
      return 0xff;
    }
  }
  g.FDC = FDC;
  if (typeof module !== 'undefined' && module.exports) module.exports = { FDC };
})(typeof globalThis !== 'undefined' ? globalThis : this);
