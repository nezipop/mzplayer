// tape.js -- the MZ-80B / MZ-2000 cassette deck (data recorder).
//   The tape is made from MZT files (128-byte header + body; several files one after another), as the pulses
//   BASIC writes (MZ-1Z001's SAVE):
//     1 bit = high then low.  0 = short (667 + 660 T), 1 = long (1332 + 1330 T).
//     header: 10000 short, 40 long, 40 short, 1 long, [128 bytes, checksum (2 bytes, high first), 1 long], 256 short, [the same again]
//     body:   11000 short, 20 long, 20 short, 1 long, [body, checksum, 1 long], 256 short, [the same again]
//     1 byte = 1 long (start) + 8 bits from the top.  checksum = the number of 1 bits.
//   8255 port A (E0h): bit 3 STOP, bit 2 PLAY, bit 1 FF, bit 0 REW (pulses; the deck acts on the rising edge).  port C (E2h): bit 7 WDATA, bit 6 REC (low).
//   MZ-2000 / MZ-2200 also (levels, low = on; the owner's manual): bit 7 APSS (FF / REW stop at the next / previous
//   program), bit 6 auto play when a rewind (or an APSS search) ends, bit 5 auto rewind when playing reaches the end.
//   8255 port B (E1h): bit 6 RDATA, bit 5 = 0 a tape is in, bit 4 = 0 it can be written, bit 3 = 0 at the end.
(function (g) {
  'use strict';
  const SH = 667, SL = 660, LH = 1332, LL = 1330;     // T states of the halves (measured on what BASIC writes)
  const GAP_T = 4000000;                               // 1 s of silence between files
  const RAW_QUIET = 20000;                             // a half longer than 5 ms in a recording is silence
  // the tape's timing, in T states of the machine's CPU (tape.timing).  MZ-80B / MZ-2000 / MZ-2200: the above.
  //   MZ-80K / MZ-1200 (2 MHz; the monitor SP-1002's own write routine, 2026-12-10): short 480 + 540 T, long 940 + 1000 T,
  //   the header's leader 22000 short (10000 on the MZ-2000).  recLong: a written high longer than this is a long pulse.  A recording (.mtw, its pulses in 4 MHz T states) is scaled
  //   to the machine's clock.
  const TIMING_2000 = { hz: 4000000, SH, SL, LH, LL, lgap: 10000, sgap: 11000, recLong: 1000 };
  const TIMING_80K = { hz: 2000000, SH: 480, SL: 540, LH: 940, LL: 1000, lgap: 22000, sgap: 11000, recLong: 710 };
  //   MZ-700 (3.579545 MHz; what the user's monitor ROM writes, 2026-12-10): short 816 + 890 T (228 + 249 us), long
  //   1612 + 1670 T (450 + 467 us); the leaders as the MZ-80K's (22000 / 11000 short; that ROM writes shorter ones, and
  //   reads either)
  const TIMING_700 = { hz: 3579545, SH: 816, SL: 890, LH: 1612, LL: 1670, lgap: 22000, sgap: 11000, recLong: 1200 };

  // MZT files one after another.  An .mtw is MZT files followed by a recording (RIFF WAVE) of the rest of the tape;
  //   that recording is kept as it is (pulse by pulse), since such tapes go on in their own formats.
  function parseMZT(buf) {
    const d = new Uint8Array(buf), files = [];
    let p = 0;
    while (p + 128 <= d.length) {
      if (d[p] === 0x52 && d[p + 1] === 0x49 && d[p + 2] === 0x46 && d[p + 3] === 0x46) {
        const raw = wavPulses(d.subarray(p));
        if (raw) files.push({ raw, name: '(録音)', size: 0, load: 0, exec: 0, attr: 0, body: new Uint8Array(0) });
        break;
      }
      const h = d.slice(p, p + 128), size = h[0x12] | (h[0x13] << 8);
      const body = d.slice(p + 128, Math.min(d.length, p + 128 + size));
      let name = ''; for (let i = 1; i < 18 && h[i] !== 0x0d; i++) name += String.fromCharCode(h[i]);
      files.push({ header: h, body, name, attr: h[0], size, load: h[0x14] | (h[0x15] << 8), exec: h[0x16] | (h[0x17] << 8) });
      p += 128 + size;
      if (size === 0) break;
    }
    return files;
  }
  function makeMZT(files) {
    let n = 0; for (const f of files) n += 128 + f.body.length;
    const out = new Uint8Array(n); let p = 0;
    for (const f of files) { out.set(f.header, p); out.set(f.body, p + 128); p += 128 + f.body.length; }
    return out;
  }

  // the tape as a list of pulses: kind 0 short, 1 long, 2 silence (len T), 3 a pulse from a recording (high hi T, then low)
  class Track {
    constructor(tm) { this.tm = tm || TIMING_2000; this.k = []; this.len = []; this.hi = []; this.total = 0; this.fileAt = []; this.fileEnd = []; }
    pulse(bit, n) { const tm = this.tm, L = bit ? tm.LH + tm.LL : tm.SH + tm.SL; for (let i = 0; i < (n || 1); i++) { this.k.push(bit); this.len.push(L); this.hi.push(0); this.total += L; } }
    gap(t) { this.k.push(2); this.len.push(t); this.hi.push(0); this.total += t; }
    raw(r) {
      const n = r.hi.length, sc = this.tm.hz / 4000000;
      for (let i = 0; i < n; i++) {
        const h = Math.round(r.hi[i] * sc), l = Math.round(r.lo[i] * sc);
        if (h > RAW_QUIET * sc) this.gap(h + l);              // a long high is silence (the level is read as low)
        else { this.k.push(3); this.len.push(h + l); this.hi.push(h); this.total += h + l; }
      }
    }
    byte(v) { this.pulse(1); for (let b = 7; b >= 0; b--) this.pulse((v >> b) & 1); }
    block(data) {
      let ones = 0; for (const v of data) { let x = v; while (x) { ones += x & 1; x >>= 1; } }
      for (const v of data) this.byte(v);
      this.byte((ones >> 8) & 0xff); this.byte(ones & 0xff); this.pulse(1);
    }
    file(f) {
      this.fileAt.push(this.total);
      // a recording is followed by the gap a real tape has there (256 short, before BASIC's second copy): recordings are
      //   often cut right after the first copy, and a loader that waits for one more edge after the last bit (MONITOR TS-2000
      //   of BUG FIRE) would wait for ever
      if (f.raw) { this.raw(f.raw); this.pulse(0, 256); this.fileEnd.push(this.total); return; }
      this.pulse(0, this.tm.lgap); this.pulse(1, 40); this.pulse(0, 40); this.pulse(1);
      this.block(f.header); this.pulse(0, 256); this.block(f.header);
      this.pulse(0, this.tm.sgap); this.pulse(1, 20); this.pulse(0, 20); this.pulse(1);
      this.block(f.body); this.pulse(0, 256); this.block(f.body);
      this.fileEnd.push(this.total);
      this.gap(GAP_T * this.tm.hz / 4000000);
    }
  }

  const REW_SPEED = 8;     // rewinding (and fast forward) is this many times faster than playing
  const APSS_LEAD = 2000000;   // APSS stops this much (0.5 s of tape) before a program, in the gap (not in its leader)
  class Tape {
    constructor() {
      this.files = [];
      this.track = null;
      this.pos = 0;          // tape time (T states of motor running) at the head
      this.playing = false; this.since = 0;   // motor on since CPU time
      this.idx = 0; this.idxStart = 0;        // the pulse under the head, and the tape time it starts
      this.writable = true;
      this.recording = false; this.recEdges = []; this.recLevel = 0;
      this.onchange = null;  // (state) for the screen of the player
      this.inserted = false; // a cassette is in the deck (it may be blank)
      this.lines = 0xff;     // port A as last written (APSS / auto play / auto rewind levels; MZ-2000 / MZ-2200)
      this.is80b = false;    // the MZ-80B: none of those, and FF is not acted on
      this.timing = TIMING_2000;   // the pulses' lengths in the machine's T states (MZ-80K: Tape.TIMING_80K)
      this.saved = [];       // files the programs wrote (MZT bytes), newest last
      this.onsave = null;
    }
    load(buf, append) {
      const f = parseMZT(buf);
      if (!append) { this.files = []; this.src = []; }
      (this.src = this.src || []).push(new Uint8Array(buf));   // what was put in (kept with a state save)
      this.files.push(...f);
      this.build(); this.inserted = true;
      if (!append) this.rewind();
      return f;
    }
    build() { const t = new Track(this.timing); for (const f of this.files) t.file(f); this.track = t; }
    loaded() { return this.files.length > 0; }
    blank() { this.files = []; this.src = []; this.track = null; this.inserted = true; this.rewind(); }
    eject() { this.files = []; this.src = []; this.track = null; this.inserted = false; this.rewind(); this.playing = false; }
    rewind() { this.pos = 0; this.idx = 0; this.idxStart = 0; this.winding = false; }
    // ---- winding: REW (windDir -1) and FF (+1), REW_SPEED times the play speed, from pos (kept while winding) to windTo,
    //   where the deck stops by itself (the start, the end, or an APSS place); windPlay = play from there (auto play).
    //   Worked out when the tape is next looked at (update), at the time it really ended.
    //   (A state from before 2026-12-01 has only winding / windSince: a rewind to the start.)
    windTarget() { return this.windTo !== undefined ? this.windTo : 0; }
    windEndT() { return this.windSince + Math.abs(this.windTarget() - this.pos) / REW_SPEED; }
    windPos(t) {
      const d = this.windDir || -1, to = this.windTarget(), p = this.pos + d * (t - this.windSince) * REW_SPEED;
      return d < 0 ? Math.max(to, p) : Math.min(to, p);
    }
    wind(dir, t, apss, play) {
      this.stop(t);
      const tr = this.track, total = tr ? tr.total : 0;
      let to = dir < 0 ? 0 : total;
      if (apss && tr) {   // the program starts, APSS_LEAD into the gap before each
        const at = tr.fileAt.map(x => Math.max(0, x - APSS_LEAD));
        if (dir > 0) { const n = at.find(x => x > this.pos + 4000); to = n !== undefined ? n : total; }
        else { const b = at.filter(x => x < this.pos - 4000); to = b.length ? b[b.length - 1] : 0; }
      }
      this.winding = true; this.windSince = t; this.windDir = dir; this.windTo = to; this.windPlay = !!play;
      this.changed();
    }
    // the end of winding (STOP / PLAY / REW / FF pressed): the head is where it got to
    endWind(t) {
      if (!this.winding) return;
      this.winding = false;
      this.pos = this.windPos(t);
      this.idx = 0; this.idxStart = 0;
    }
    // what happened by itself by time t: a wind that reached its place (then auto play), playing that reached the end
    //   with auto rewind on (then the rewind)
    update(t) {
      for (let n = 0; n < 4; n++) {
        if (this.winding) {
          const te = this.windEndT();
          if (t < te) return;
          this.winding = false; this.pos = this.windTarget(); this.idx = 0; this.idxStart = 0;
          if (this.windPlay && this.track && this.pos < this.track.total) { this.playing = true; this.since = te; }
          this.changed();
          continue;
        }
        if (this.playing && !this.recording && this.track && !this.is80b && !(this.lines & 0x20)) {   // AREW (low)
          const te = this.since + (this.track.total - this.pos);
          if (t < te) return;
          this.playing = false; this.pos = this.track.total;
          this.wind(-1, te, false, !(this.lines & 0x40));
          continue;
        }
        return;
      }
    }
    // the tape time now
    now(t) { this.update(t); return this.playing ? this.pos + (t - this.since) : this.winding ? this.windPos(t) : this.pos; }
    seek(tt) {
      const tr = this.track; if (!tr) return;
      if (tt < this.idxStart) { this.idx = 0; this.idxStart = 0; }
      while (this.idx < tr.k.length && this.idxStart + tr.len[this.idx] <= tt) { this.idxStart += tr.len[this.idx]; this.idx++; }
    }
    level(t) {
      this.update(t);
      if (!this.playing || !this.track || this.recording) return 0;
      const tt = this.now(t);
      this.seek(tt);
      const tr = this.track;
      if (this.idx >= tr.k.length) { this.stop(t); return 0; }
      const k = tr.k[this.idx], off = tt - this.idxStart;
      if (k === 2) return 0;
      if (k === 3) return off < tr.hi[this.idx] ? 1 : 0;
      return off < (k ? tr.tm.LH : tr.tm.SH) ? 1 : 0;
    }
    atEnd(t) { return !this.track || this.now(t) >= this.track.total; }
    portB(t) {
      if (!this.inserted) return 0x38;   // no cassette: not ready, not writable, not at the end
      let v = 0;
      if (this.level(t)) v |= 0x40;
      if (!this.inserted) v |= 0x20;
      if (!this.writable || !this.inserted) v |= 0x10;
      if (!this.atEnd(t)) v |= 0x08;
      return v;
    }
    play(t) { if (!this.inserted) return; if (!this.playing) { this.playing = true; this.since = t; this.changed(); } }
    stop(t) {
      if (this.playing) { this.pos = this.now(t); this.playing = false; }
      if (this.recording) this.endRecording();
      this.changed();
    }
    changed() { if (this.onchange) this.onchange(this.playing ? (this.recording ? 'rec' : 'play') : 'stop'); }
    // port A changed.  The deck acts when a control line goes from 0 to 1: the MZ-2000 makes low pulses (FFh -> FBh -> FFh),
    //   the MZ-80B high pulses from its resting value 12h (12h -> 1Ah).  FF (bit 1) is not acted on (it rests at 1 on the MZ-80B).
    controls(old, v, t) {
      this.update(t);
      this.lines = v;
      const rose = ~old & v, ffOn = !this.is80b;
      if (rose & (ffOn ? 0x0F : 0x0D)) this.endWind(t);
      if (rose & 0x08) {
        // STOP wins: when the lines come back together (the 8255 mode word set port A to 0, then a program writes FFh),
        //   every button "rises" at once; the deck must not start (XEVIOUS did that at start-up and ran with the tape
        //   playing, so the page fast-forwarded it 20 times)
        this.stop(t); return;
      }
      // REW winds back until STOP or PLAY (BASIC SB-5520 rewinds a little after LOAD, so the next LOAD starts in the gap
      //   before the next file); with no STOP it goes to the start (the IPL ROM after loading)
      //   MZ-2000 / MZ-2200: FF winds forward the same way; with APSS (bit 7 low) both stop at the next / previous
      //   program, and with auto play (bit 6 low) the deck plays from where it stopped
      if (rose & 0x01) this.wind(-1, t, ffOn && !(v & 0x80), ffOn && !(v & 0x40));
      else if (ffOn && (rose & 0x02)) this.wind(1, t, !(v & 0x80), !(v & 0x40));
      if (rose & 0x04) {
        if (this.recArmed && !this.recording) { this.recording = true; this.recEdges = []; this.recStart = t; }
        this.play(t);
      }
    }
    setRec(armed) { this.recArmed = armed; }   // port C bit 6 low = REC
    writeBit(level, t) { if (this.recording && this.playing) this.recEdges.push(t, level ? 1 : 0); }
    // decode what was written: pulses -> bits -> blocks -> MZT
    endRecording() {
      this.recording = false;
      const e = this.recEdges; this.recEdges = [];
      const bits = [];
      for (let i = 0; i + 2 < e.length; i += 2) {
        if (e[i + 1] !== 1) continue;
        // a rising edge at e[i]; the high lasts until the next edge
        const hi = e[i + 2] - e[i];
        bits.push(hi > this.timing.recLong ? 1 : 0);
      }
      const s = bits.join(''), blocks = [];
      let p = 0;
      for (;;) {
        const j = s.indexOf('1'.repeat(20) + '0'.repeat(20), p);
        if (j < 0) break;
        let k = j + 20; while (k < s.length && s[k] === '0') k++;
        k++;
        const data = [];
        while (k + 9 <= s.length && s[k] === '1') { data.push(parseInt(s.slice(k + 1, k + 9), 2)); k += 9; }
        blocks.push(data); p = k;
      }
      // header, its copy, body, its copy ...
      const out = [];
      for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        if (b.length === 130 || b.length === 131) {   // (+1: the closing long and the zeros after it read as a 00h)
          const h = new Uint8Array(b.slice(0, 128)), size = h[0x12] | (h[0x13] << 8);
          const nb = blocks.slice(i + 1).find(x => x.length === size + 2 || x.length === size + 3);
          if (nb) { out.push({ header: h, body: new Uint8Array(nb.slice(0, size)) }); }
        }
      }
      for (const f of out) { const m = makeMZT([f]); this.saved.push(m); if (this.onsave) this.onsave(m, f); }
    }
    // THE SENTINEL's S-OS files (.obj, 2026-11-30): a text header "_SOS aa llll eeee" + LF (attribute, load, exec in hex;
    //   18 bytes), then the body.  -> an MZT named after the file (no extension, '_' -> space, upper case, up to 16 characters)
    static isObj(d) { return d.length > 18 && d[0] === 0x5F && d[1] === 0x53 && d[2] === 0x4F && d[3] === 0x53 && d[4] === 0x20; }
    static objToMZT(d, fileName) {
      let i = 0; while (i < 40 && i < d.length && d[i] !== 0x0A) i++;
      const m = /^_SOS\s+([0-9A-F]{1,2})\s+([0-9A-F]{1,4})\s+([0-9A-F]{1,4})\s*$/i.exec(String.fromCharCode(...d.subarray(0, i)));
      if (!m) return null;
      const body = d.subarray(i + 1), attr = parseInt(m[1], 16), load = parseInt(m[2], 16), exec = parseInt(m[3], 16);
      const name = String(fileName || 'S-OS').replace(/\.\w+$/, '').replace(/_/g, ' ').toUpperCase().slice(0, 16);   // '_' in the file name stands for a space (MIS_COMMANDER.obj)
      const h = new Uint8Array(128); h[0] = attr;
      for (let k = 0; k < 17; k++) h[1 + k] = k < name.length ? name.charCodeAt(k) & 255 : 13;
      h[0x12] = body.length & 255; h[0x13] = body.length >> 8; h[0x14] = load & 255; h[0x15] = load >> 8; h[0x16] = exec & 255; h[0x17] = exec >> 8;
      const out = new Uint8Array(128 + body.length); out.set(h); out.set(body, 128); return out;
    }
    // which machine a machine-code file seems to be for (2026-11-30): 'mz2000' (MZ-2000 / MZ-2200), 'mz80b', or null.
    //   From the immediate OUTs in it: F6h (graphics shown, green monitor) and F7h (the plane the CPU sees) are the
    //   MZ-2000's own; the MZ-80B does both with F4h.  So F6h or F7h -> MZ-2000; F4h without them -> MZ-80B; else null.
    //   Right for the 11 machine-code tapes at hand (Aerial, MAZY, HYDLIDE, MZ-1Z001 x2, MZ-1Z002, Super Color BASIC /
    //   RUPTUS, SB-5510, SB-5520, SPACE INVADER); COPE's code has none of them (null).  Only a guess: the player asks.
    //   MZ-80K / MZ-1200 (2026-12-10): 'mz80k' when the code has no OUT to the MZ-2000 / 80B's ports (E0h-EBh, F4h-F7h)
    //   but reaches the 80K's memory-mapped 8255 / 8253 (LD (E00xh),A / LD A,(E00xh) / LD HL,E00xh) or calls its
    //   monitor's entries (CALL 0003h ... 0047h) at least twice.
    //   MZ-700 (2026-12-10): as the 80K, and also switches its banks (OUT E0h-E6h) or writes its colour V-RAM (LD HL / DE /
    //   BC / (nn),A / A,(nn) with D800h-DFFFh) -> 'mz700'.  (An 80K program runs on the 700 too.)
    //   2026-12-12 (seiji: 80K tapes, UCHOTOS and SHOOTER 80K, were called 700 ones): those patterns were found in the
    //   bytes of other instructions (LD (IX+1),E0h + DD.. = DD 36 [01 E0 DD]; ADD A,21h + LD (43DCh),A = C6 [21 32 DC];
    //   LD A,1 + CALL 2EDAh = 3E [01 CD DA]).  So the MZ-700's two signs are now looked for only in the code itself:
    //   the instructions reached from the start address (load / exec of the header), following JP / JR / CALL / DJNZ
    //   (Tape.codeFrom).  Code reached only through JP (HL) or a table is not seen: then no 700 sign, no warning.
    static guessModel(body, load = 0, exec = load) {
      let f4 = 0, f67 = 0, outs = 0, k80 = 0, b700 = 0, col = 0;
      const ENTRY = new Set([0x03, 0x06, 0x09, 0x0C, 0x0F, 0x12, 0x15, 0x18, 0x1B, 0x1E, 0x21, 0x24, 0x27, 0x2A, 0x2D, 0x30, 0x33, 0x3B, 0x3E, 0x41, 0x44, 0x47]);
      for (let i = 0; i + 1 < body.length; i++) {
        const o = body[i], p = body[i + 1];
        if (o === 0xD3) { if (p === 0xF4) f4++; else if (p === 0xF6 || p === 0xF7) f67++; if ((p >= 0xE0 && p <= 0xEB) || (p >= 0xF4 && p <= 0xF7)) outs++; }
        if ((o === 0x32 || o === 0x3A || o === 0x21) && p <= 0x08 && body[i + 2] === 0xE0) k80++;
        if (o === 0xCD && ENTRY.has(p) && body[i + 2] === 0x00) k80++;
      }
      if (f67) return 'mz2000';
      if (f4) return 'mz80b';
      // OUTs to E0h-E6h only (the 700's banks; E0h-EBh / F4h-F7h are the MZ-2000 / 80B's ports): else not an 80K / 700 program
      let outs700 = 0;
      for (let i = 0; i + 1 < body.length; i++) if (body[i] === 0xD3 && body[i + 1] >= 0xE0 && body[i + 1] <= 0xE6) outs700++;
      if (k80 < 2 || outs !== outs700) return null;
      for (const i of Tape.codeFrom(body, load, exec)) {
        const o = body[i], p = body[i + 1];
        if (o === 0xD3 && p >= 0xE0 && p <= 0xE6) b700++;
        if ((o === 0x21 || o === 0x11 || o === 0x01 || o === 0x32 || o === 0x3A) && body[i + 2] >= 0xD8 && body[i + 2] <= 0xDF) col++;
      }
      if (b700 || col) return 'mz700';
      return outs ? null : 'mz80k';   // OUT (E0h)-like bytes that the code does not reach: cannot tell
    }
    // the offsets in body of the instructions reached from exec (body read to load): JP / JR / CALL / DJNZ / RST are
    //   followed, RET / JP (HL) / JP (IX) / RETI / RETN end a path, a jump out of the body (a monitor call) is not followed.
    static codeFrom(body, load, exec) {
      const seen = new Uint8Array(body.length), out = [], todo = [exec - load];
      const L3 = new Set([0x01, 0x11, 0x21, 0x31, 0x22, 0x2A, 0x32, 0x3A, 0xC2, 0xC3, 0xC4, 0xCA, 0xCC, 0xCD, 0xD2, 0xD4, 0xDA, 0xDC,
        0xE2, 0xE4, 0xEA, 0xEC, 0xF2, 0xF4, 0xFA, 0xFC]);
      const L2 = new Set([0x06, 0x0E, 0x16, 0x1E, 0x26, 0x2E, 0x36, 0x3E, 0x10, 0x18, 0x20, 0x28, 0x30, 0x38,
        0xC6, 0xCE, 0xD6, 0xDE, 0xE6, 0xEE, 0xF6, 0xFE, 0xD3, 0xDB, 0xCB]);
      const IXD = new Set([0x34, 0x35, 0x36, 0x46, 0x4E, 0x56, 0x5E, 0x66, 0x6E, 0x7E, 0x70, 0x71, 0x72, 0x73, 0x74, 0x75, 0x77,
        0x86, 0x8E, 0x96, 0x9E, 0xA6, 0xAE, 0xB6, 0xBE]);
      const len1 = o => (L3.has(o) ? 3 : L2.has(o) ? 2 : 1);
      while (todo.length) {
        let i = todo.pop();
        while (i >= 0 && i < body.length && !seen[i]) {
          seen[i] = 1; out.push(i);
          const o = body[i], p = body[i + 1], nn = p | body[i + 2] << 8;
          let n;
          if (o === 0xED) n = (p & 0xC7) === 0x43 ? 4 : 2;
          else if (o === 0xDD || o === 0xFD) n = p === 0xCB ? 4 : 1 + len1(p) + (IXD.has(p) ? 1 : 0);
          else n = len1(o);
          if (o === 0xC3) { i = nn - load; continue; }                                             // JP nn
          if (o === 0x18) { i = i + 2 + (p << 24 >> 24); continue; }                               // JR e
          if (o === 0xC9 || o === 0xE9 || ((o === 0xDD || o === 0xFD) && p === 0xE9) || (o === 0xED && (p === 0x45 || p === 0x4D))) break;
          if (o === 0xCD || (o & 0xC7) === 0xC2 || (o & 0xC7) === 0xC4) todo.push(nn - load);      // CALL / JP cc / CALL cc
          if (o === 0x10 || o === 0x20 || o === 0x28 || o === 0x30 || o === 0x38) todo.push(i + 2 + (p << 24 >> 24));   // DJNZ / JR cc
          if ((o & 0xC7) === 0xC7) todo.push((o & 0x38) - load);                                     // RST
          i += n;
        }
      }
      return out.sort((a, b) => a - b);
    }
    // a file the IPL can start as it is: read to 0000h and started at 0000h, and short enough
    //   Also a file whose header addresses cannot be meant (the start is not inside the body where the header puts it,
    //   but it is inside the body read to 0000h): MONITOR TS-2000 of BUG FIRE says C000h / 0123h and is code for 0000h.
    static iplStyle(f) {
      if (f.body.length > 0x7FE0) return false;
      if ((f.load === 0x0000 || f.load === 0x8000) && f.exec === 0x0000) return true;
      const inside = f.exec >= f.load && f.exec < f.load + f.body.length;
      return !inside && f.exec < f.body.length;
    }
    // the file on this tape whose header is h (128 bytes, as the IPL read it)
    fileForHeader(h) {
      if (h[0] !== 1 || String.fromCharCode(h[1], h[2], h[3], h[4], h[5]) === 'IPLPR') return null;
      return this.files.find(f => f.header && f.header.every((b, i) => i >= 0x40 || b === h[i])) || null;
    }
    // what the IPL does when it starts from the tape (without the ROM)
    iplBoot(mz) {
      const tr = this.track;
      let i = 0;
      // the next file from where the head is
      while (i < tr.fileAt.length && tr.fileAt[i] + 1 < this.pos) i++;
      const f = this.files[i];
      // the messages and their places as in the MZ-80B and MZ-2200 IPL ROMs (read 2026-11-29)
      if (!f) { mz.message(10, 'Loading error', false, true); return false; }
      mz.ram.set(f.header, 0x4F00);                // CF00h in the IPL map
      if (f.attr !== 1) { mz.message(10, 'File mode error', false, true); return false; }
      mz.message(0, 'IPL is loading', false, true);
      for (let k = 0; k < 16; k++) mz.txt[16 + k] = f.header[1 + k];   // the 16 bytes of the name, as they are
      // The IPL rewinds the tape after loading (REW): the head is at the end of the file and starts winding back.  A program
      //   that goes on reading the tape (its own loader, F2 GRAND PRIX) presses STOP / PLAY at once and goes on from
      //   there; otherwise PLAY later finds the tape wound back to the start (endWind).
      this.playing = false; this.pos = tr.fileEnd[i]; this.idx = 0; this.idxStart = 0;
      this.winding = true; this.windSince = mz.cpu.t; this.windDir = -1; this.windTo = 0; this.windPlay = false; this.changed();
      mz.bootName = f.name;
      // The real IPL always reads to 8000h (IPL map) and starts at 0000h; it ignores the load / start addresses.
      // Some MZT files are not made for that: their header says another place (DOOR DOOR: 7000h, start B000h), or the body
      // is longer than the IPL can read (UNDERGROUND CITY: 46592 bytes).  Those are put where the header says, in the
      // normal map, and started at the header's start address (what emulators do with such files).
      if (Tape.iplStyle(f)) {
        for (let k = 0; k < f.body.length; k++) mz.ram[k] = f.body[k];
        mz.bootInfo = { size: f.size, load: f.load, exe: f.exec, from: 'tape' };
        mz.outp(0xE3, 0x03);
      } else {
        if (!(mz.startSos && mz.startSos(f))) mz.runFile(f.name, f.body, f.load, f.exec, 'tape');   // an S-OS program: in SHEATH
      }
      return true;
    }
  }
  // a recording of a cassette (.wav: PCM 8 / 16 / 24 / 32 bit or float, any rate, the loudest channel) -> MZT bytes
  //   (null if nothing could be read).
  //   Pulse lengths are measured edge to edge (both polarities are tried); the short / long threshold comes from the
  //   recording itself, so a tape that ran a little fast or slow is read too.  Blocks with a bad checksum are skipped
  //   (BASIC writes each block twice, the second copy is used then).
  function parseWAV(buf) {
    const pcm = readPCM(buf); if (!pcm) return null;
    const { smp, rate } = pcm, ns = smp.length;
    let best = null;
    for (const pol of [1, -1]) {
      const per = [];
      let last = -1;
      for (let i = 1; i < ns; i++) if ((pol > 0) ? (smp[i - 1] < 0 && smp[i] >= 0) : (smp[i - 1] >= 0 && smp[i] < 0)) { if (last >= 0) per.push(i - last); last = i; }
      // the most common short period (under 0.5 ms), long ones are about twice that
      const hist = new Map(); for (const p of per) if (p < rate / 2000) hist.set(p, (hist.get(p) || 0) + 1);
      let sp = 0, sc = 0; for (const [k, c] of hist) if (c > sc) { sc = c; sp = k; }
      if (!sp) continue;
      const th = sp * 1.5;
      let b = ''; for (const p of per) b += p > th ? '1' : '0';
      const files = decodeBits(b);
      if (!best || files.length > best.length) best = files;
    }
    return best && best.length ? makeMZT(best) : null;
  }
  // a recording -> its pulses as they are: { hi, lo } (T states of the high and the low half of each pulse), or null.
  //   The level is read with a little hysteresis (noise near the middle does not make pulses).  Which way up the
  //   recording is, is found from the pulses themselves: a pulse is high then low of about the same length (short
  //   or long), so the halves are paired both ways and the way where the pairs agree is taken.
  function wavPulses(buf) {
    const pcm = readPCM(buf); if (!pcm) return null;
    const { smp, rate, full } = pcm, hy = full / 32;
    const runs = []; let lv = smp[0] >= 0 ? 1 : 0, n = 0;
    for (let i = 0; i < smp.length; i++) {
      const v = smp[i], nl = lv ? (v < -hy ? 0 : 1) : (v > hy ? 1 : 0);
      if (nl === lv) n++; else { runs.push(lv ? n : -n); lv = nl; n = 1; }
    }
    runs.push(lv ? n : -n);
    if (runs.length < 100) return null;
    const hist = new Map(); for (const r of runs) { const a = Math.abs(r); if (a < rate / 2000) hist.set(a, (hist.get(a) || 0) + 1); }
    let sp = 0, sc = 0; for (const [k, c] of hist) if (c > sc) { sc = c; sp = k; }
    const th = sp * 1.5;
    let best = null;
    for (const up of [1, -1]) {
      let i = 0; while (i < runs.length && Math.sign(runs[i]) !== up) i++;
      let bad = 0; const hi = [], lo = [];
      for (; i + 1 < runs.length; i += 2) {
        const a = Math.abs(runs[i]), b = Math.abs(runs[i + 1]);
        if (a < rate / 1000 && b < rate / 1000 && (a > th) !== (b > th)) bad++;
        hi.push(a); lo.push(b);
      }
      if (!best || bad < best.bad) best = { bad, hi, lo };
    }
    const k = 4000000 / rate, n2 = best.hi.length, hi = new Int32Array(n2), lo = new Int32Array(n2);
    for (let i = 0; i < n2; i++) { hi[i] = Math.round(best.hi[i] * k); lo[i] = Math.round(best.lo[i] * k); }
    return { hi, lo };
  }
  // EmuZ-2200's .cas -> a recording (RIFF WAVE, 8 bit, 48000 Hz), so it is read like any other recording.
  //   One byte per run of the same level: bit 7 = the level, bits 0-6 = the length in 1/48000 s
  //   (a short half of BASIC's pulse is 8, a long one 16; 7Fh after 7Fh is a long silence).
  function casToWAV(buf) {
    const d = new Uint8Array(buf);
    let n = 0; for (let i = 0; i < d.length; i++) n += d[i] & 0x7f;
    const out = new Uint8Array(44 + n), dv = new DataView(out.buffer);
    const put = (o, s) => { for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i); };
    put(0, 'RIFF'); dv.setUint32(4, 36 + n, true); put(8, 'WAVEfmt '); dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, 48000, true); dv.setUint32(28, 48000, true);
    dv.setUint16(32, 1, true); dv.setUint16(34, 8, true); put(36, 'data'); dv.setUint32(40, n, true);
    let o = 44;
    for (let i = 0; i < d.length; i++) { const v = d[i] & 0x80 ? 0xe0 : 0x20; out.fill(v, o, o + (d[i] & 0x7f)); o += d[i] & 0x7f; }
    return out;
  }
  // a WAV's samples, one channel, as 16-bit numbers: PCM 8 / 16 / 24 / 32 bit or 32 / 64-bit float, plain or
  //   WAVE_FORMAT_EXTENSIBLE (what iPhone apps often write).  Of two or more channels the loudest is taken (a deck
  //   recorded on one side only).  null if not a WAV that can be read
  // what kind of WAV it is, for the message when it cannot be read: '44100 Hz・16 ビット・ステレオ' ('' if not a WAV)
  function wavInfo(buf) {
    const d = new Uint8Array(buf), dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
    const str = (o, n) => String.fromCharCode.apply(null, d.subarray(o, o + n));
    if (d.length < 44 || str(0, 4) !== 'RIFF' || str(8, 4) !== 'WAVE') return '';
    for (let o = 12; o + 24 <= d.length;) {
      const n = dv.getUint32(o + 4, true);
      if (str(o, 4) === 'fmt ') {
        let tag = dv.getUint16(o + 8, true); const ch = dv.getUint16(o + 10, true);
        if (tag === 0xfffe && n >= 40) tag = dv.getUint16(o + 32, true);
        return dv.getUint32(o + 12, true) + ' Hz・' + dv.getUint16(o + 22, true) + ' ビット' + (tag === 3 ? '(小数)' : tag !== 1 ? '(圧縮 ' + tag + ')' : '') + '・' + (ch === 1 ? 'モノラル' : ch === 2 ? 'ステレオ' : ch + ' チャンネル');
      }
      o += 8 + n + (n & 1);
    }
    return 'WAV';
  }
  function readPCM(buf) {
    const d = new Uint8Array(buf), dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
    const str = (o, n) => String.fromCharCode.apply(null, d.subarray(o, o + n));
    if (d.length < 44 || str(0, 4) !== 'RIFF' || str(8, 4) !== 'WAVE') return null;
    let o = 12, ch = 1, bits = 8, rate = 0, tag = 1, data = null;
    while (o + 8 <= d.length) {
      const id = str(o, 4), n = dv.getUint32(o + 4, true);
      if (id === 'fmt ') {
        tag = dv.getUint16(o + 8, true); ch = dv.getUint16(o + 10, true); rate = dv.getUint32(o + 12, true); bits = dv.getUint16(o + 22, true);
        if (tag === 0xfffe && n >= 40) tag = dv.getUint16(o + 32, true);   // EXTENSIBLE: the sub-format's first 2 bytes
      }
      else if (id === 'data') { data = [o + 8, Math.min(n, d.length - o - 8)]; if (n > d.length) break; }
      o += 8 + n + (n & 1);
    }
    const flt = tag === 3;
    if (!data || !rate || !ch || (flt ? bits !== 32 && bits !== 64 : tag !== 1 || ![8, 16, 24, 32].includes(bits))) return null;
    const bps = bits / 8, step = ch * bps, ns = Math.floor(data[1] / step);
    const get = q => flt ? (bits === 32 ? dv.getFloat32(q, true) : dv.getFloat64(q, true)) * 32767
      : bits === 8 ? (d[q] - 128) * 256 : bits === 16 ? dv.getInt16(q, true) : bits === 24 ? (dv.getInt16(q + 1, true) * 256 + d[q]) / 256 : dv.getInt32(q, true) / 65536;
    let c0 = 0;
    if (ch > 1) {   // the loudest channel (a quick look at up to 200,000 samples)
      let best = -1; const lim = Math.min(ns, 200000);
      for (let c = 0; c < ch; c++) { let e = 0; for (let i = 0, q = data[0] + c * bps; i < lim; i++, q += step) e += Math.abs(get(q)); if (e > best) { best = e; c0 = c; } }
    }
    const smp = new Int16Array(ns);
    for (let i = 0, q = data[0] + c0 * bps; i < ns; i++, q += step) { const v = Math.round(get(q)); smp[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v; }
    return { smp, rate, full: 32768 };
  }
  function decodeBits(b) {
    const files = [];
    // the marks, i.e. every match of /1{15,}0{15,}1/g, found by run lengths (that regex is quadratic on a long run of 1s: a minute for a noisy WAV)
    let scan = 0;
    const nextMark = () => {
      const n = b.length;
      while (scan < n) {
        let i = scan; while (i < n && b[i] !== '1') i++;
        let j = i; while (j < n && b[j] === '1') j++;
        let k = j; while (k < n && b[k] === '0') k++;
        if (j - i >= 15 && k - j >= 15 && k < n) { scan = k + 1; return { index: i, longs: j - i, end: k + 1 }; }
        scan = Math.max(k, i + 1);
      }
      return null;
    };
    const read = (p, n) => { const out = new Uint8Array(n); for (let i = 0; i < n; i++, p += 9) { if (p + 9 > b.length || b[p] !== '1') return null; out[i] = parseInt(b.substr(p + 1, 8), 2); } return out; };
    const ones = (a, n) => { let c = 0; for (let i = 0; i < n; i++) for (let v = a[i]; v; v &= v - 1) c++; return c & 0xffff; };   // 2 bytes: a big body wraps
    let hdr = null, got = true, m;
    while ((m = nextMark())) {
      const longs = m.longs, end = m.end;
      // the data start after the 1 long that ends the mark; some recordings (MZ-80K style: no extra long) start at that long
      const try2 = (n, ok) => { for (const p of [end, end - 1]) { const x = read(p, n); if (x && ok(x)) return x; } return null; };
      if (longs >= 30) {                                   // header block
        const h = try2(130, h => ((h[128] << 8) | h[129]) === ones(h, 128));
        if (h && (got || !hdr || h.some((v, i) => i < 128 && v !== hdr[i]))) { hdr = h.slice(0, 128); got = false; }
      } else if (hdr && !got) {                            // body block
        const size = hdr[0x12] | (hdr[0x13] << 8), x = try2(size + 2, x => ((x[size] << 8) | x[size + 1]) === ones(x, size));
        if (x) { files.push({ header: hdr, body: x.slice(0, size) }); got = true; }
      }
    }
    return files;
  }
  Tape.TIMING_2000 = TIMING_2000; Tape.TIMING_80K = TIMING_80K; Tape.TIMING_700 = TIMING_700;
  Tape.parseMZT = parseMZT; Tape.makeMZT = makeMZT; Tape.parseWAV = parseWAV; Tape.wavPulses = wavPulses; Tape.wavInfo = wavInfo; Tape.canReadWAV = b => !!readPCM(b); Tape.casToWAV = casToWAV;
  g.Tape = Tape;
  if (typeof module !== 'undefined' && module.exports) module.exports = { Tape };
})(typeof globalThis !== 'undefined' ? globalThis : this);
