// audio.js -- the MZ-2000 speaker as sound.
//   The game drives the speaker through the 8255 port C bit 2 (port E3h: 05h = on, 04h = off), switching it
//   tens of thousands of times a second; three voices and their loudness come from how long it stays on.
//   SpeakerSampler: the speaker writes (with their T state) -> samples (the share of time the speaker was on,
//   over a window of one 172 T loop), then the steady part is taken away (DC blocker).
//   SpeakerAudio: plays the samples in the browser (AudioWorklet; ScriptProcessor if there is none).
(function (g) {
  'use strict';
  const Models = g.MZModels || (typeof require === 'function' ? require('./models.js').MZModels : null);
  // the MZ's clock when none is given: the default model's (models.js).  The player sets the running machine's (setCpuHz)
  const DEFAULT_HZ = Models.cpuHz(Models.DEFAULT);

  // For any program (not one player loop): the share of time the speaker was on is taken over sub-samples 4 times
  // as fine as the output, then a low-pass FIR (cut at about 0.4 x the output rate) keeps what is above half of the
  // output rate from folding down into the hearing range, and every 4th value is kept.
  const OS = 4, TAPS = 48;
  function firTaps(fc) {          // fc in cycles per sub-sample
    const h = new Float64Array(TAPS); let sum = 0;
    for (let i = 0; i < TAPS; i++) {
      const m = i - (TAPS - 1) / 2, x = 2 * Math.PI * fc * m;
      const sinc = m === 0 ? 2 * Math.PI * fc : Math.sin(x) / m;
      const w = 0.42 - 0.5 * Math.cos(2 * Math.PI * i / (TAPS - 1)) + 0.08 * Math.cos(4 * Math.PI * i / (TAPS - 1));   // Blackman
      h[i] = sinc * w; sum += h[i];
    }
    for (let i = 0; i < TAPS; i++) h[i] /= sum;
    return h;
  }
  class SpeakerSampler {
    constructor(rate, cpuHz) {
      this.rate = rate; this.tps = (cpuHz || DEFAULT_HZ) / rate;    // T states per sample
      this.sub = this.tps / OS; this.h = firTaps(0.4 / OS);
      this.ring = new Float64Array(TAPS); this.ri = 0; this.k = 0;
      this.level = 0; this.raw = false;              // raw: no DC blocker (for the checks)
      this.out = new Float32Array(16384); this.n = 0;
      this.evT = []; this.evL = []; this.p = 0;
      this.reset(0);
    }
    reset(t) {
      this.next = t; this.base = this.level;         // base: the level before the first kept change
      this.evT.length = 0; this.evL.length = 0; this.p = 0;
      this.xp = 0; this.yp = 0; this.n = 0;
    }
    push(x) {
      let y = x;
      if (!this.raw) { y = x - this.xp + 0.995 * this.yp; this.xp = x; this.yp = y; }
      if (this.n === this.out.length) { const o = new Float32Array(this.out.length * 2); o.set(this.out); this.out = o; }
      this.out[this.n++] = y;
    }
    // make every sample whose time is before t (no change before t is still to come)
    emit(t) {
      const evT = this.evT, evL = this.evL;
      const W = this.sub, h = this.h, ring = this.ring;
      while (this.next < t) {
        const b = this.next, a = b - W;
        while (this.p < evT.length && evT[this.p] <= a) { this.base = evL[this.p]; this.p++; }
        let l = this.base, pos = a, acc = 0;
        for (let i = this.p; i < evT.length && evT[i] < b; i++) { acc += l * (evT[i] - pos); pos = evT[i]; l = evL[i]; }
        acc += l * (b - pos);
        ring[this.ri] = acc / W; this.ri = (this.ri + 1) % TAPS;
        if (++this.k === OS) {
          this.k = 0;
          let y = 0; for (let i = 0, j = this.ri; i < TAPS; i++, j = (j + 1) % TAPS) y += h[i] * ring[j];
          this.push(y);
        }
        this.next += W;
      }
      if (this.p > 4096) { evT.splice(0, this.p); evL.splice(0, this.p); this.p = 0; }
    }
    // a write to port E3h: an 8255 bit set / reset; only bit 2 (PC2) is the speaker
    //   a mode word (bit 7 = 1, e.g. 82h at start) clears port C, so the speaker goes off
    static levelAfter(level, v) {
      if (v & 0x80) return 0;
      return ((v >> 1) & 7) === 2 ? v & 1 : level;
    }
    write(t, v) {
      const l = SpeakerSampler.levelAfter(this.level, v);
      if (l === this.level) return;
      this.emit(t);
      this.evT.push(t); this.evL.push(l); this.level = l;
    }
    // the samples up to T state t; the returned array is reused at the next call
    take(t) {
      this.emit(t + 1e-9);
      const r = this.out.subarray(0, this.n); this.n = 0; return r;
    }
  }

  // Faster than x1 with the same pitch (WSOLA, as the time-stretch of video players): the sound is cut into overlapping
  //   pieces of about 21 ms; for x N the pieces are taken N times further apart, each shifted a little (at most 8 ms)
  //   to where it best continues the last one, and joined with a Hann window.  Chosen by the user after listening to
  //   both ways at every speed (2026-11-30).  At x1 the samples pass through unchanged.
  class Stretcher {
    constructor(rate) {
      this.W = 2 * Math.round(rate * 0.0107); this.Hs = this.W / 2; this.tol = Math.round(rate * 0.008);
      this.win = new Float32Array(this.W);
      for (let i = 0; i < this.W; i++) this.win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / this.W);
      this.speed = 1; this.reset();
    }
    reset() {
      this.buf = new Float32Array(1 << 16); this.len = 0; this.base = 0;   // buf[0] is sample number base
      this.pos = 0; this.prev = -1; this.ola = new Float32Array(this.W);
    }
    setSpeed(n) { if (n !== this.speed) { this.speed = n; this.reset(); } }
    // x: new input samples; returns the output samples made so far (a new array)
    process(x) {
      if (this.speed === 1) return x;
      const W = this.W, Hs = this.Hs, tol = this.tol, Ha = Hs * this.speed, win = this.win;
      if (this.len + x.length > this.buf.length) {
        const b = new Float32Array(Math.max(this.buf.length * 2, this.len + x.length)); b.set(this.buf.subarray(0, this.len)); this.buf = b;
      }
      this.buf.set(x, this.len); this.len += x.length;
      const buf = this.buf, out = [];
      for (;;) {
        const target = this.pos;
        if (target + tol + W > this.base + this.len) break;
        let best = target;
        if (this.prev >= 0) {
          const nat = this.prev + Hs - this.base; let bc = -Infinity;
          for (let d = -tol; d <= tol; d += 2) {
            const p = target + d - this.base; if (p < 0) continue;
            let c = 0, e = 1e-9;
            for (let j = 0; j < W; j += 4) { const v = buf[p + j]; c += v * buf[nat + j]; e += v * v; }
            const sc = c / Math.sqrt(e); if (sc > bc) { bc = sc; best = target + d; }
          }
        }
        const o = best - this.base, ola = this.ola;
        for (let j = 0; j < W; j++) ola[j] += buf[o + j] * win[j];
        for (let j = 0; j < Hs; j++) out.push(ola[j]);
        ola.copyWithin(0, Hs); ola.fill(0, W - Hs);
        this.prev = best; this.pos += Ha;
      }
      // drop what no later piece can use
      const keep = Math.min(this.pos - tol, this.prev + Hs) - this.base;
      if (keep > 8192) { buf.copyWithin(0, keep, this.len); this.len -= keep; this.base += keep; }
      return Float32Array.from(out);
    }
  }

  // the worklet: plays the chunks it is sent, one after another; tells how many samples it has played
  const WORKLET = `
class MZSpeaker extends AudioWorkletProcessor {
  constructor() {
    super(); this.q = []; this.pos = 0; this.played = 0; this.under = 0; this.calls = 0; this.vol = 0.5;
    this.port.onmessage = e => {
      const d = e.data;
      if (d.buf) this.q.push(d.buf);
      else if (d.clear) { this.q = []; this.pos = 0; }
      else if (d.vol !== undefined) this.vol = d.vol;
    };
  }
  process(inputs, outputs) {
    const out = outputs[0][0], vol = this.vol;
    for (let i = 0; i < out.length; i++) {
      if (!this.q.length) { out[i] = 0; if (this.played) this.under++; continue; }
      const b = this.q[0];
      out[i] = b[this.pos++] * vol; this.played++;
      if (this.pos >= b.length) { this.q.shift(); this.pos = 0; }
    }
    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(out);
    if (++this.calls % 4 === 0) this.port.postMessage([this.played, this.under]);
    return true;
  }
}
registerProcessor('mz-speaker', MZSpeaker);
`;

  class SpeakerAudio {
    constructor() {
      this.ctx = null; this.node = null; this.ready = false; this.failed = false;
      this.sampler = null; this.sent = 0; this.played = 0; this.under = 0; this.vol = 0.5;
      this.onflush = null;                     // (samples) for checks
      this.queue = [];                         // for the ScriptProcessor fallback
      this.active = false;                     // false: only follow the speaker, make no samples
      this.level = 0;
      this.stretch = null; this.speed = 1;     // x N: the samples go through the Stretcher
      this.cpuHz = DEFAULT_HZ;                 // the clock of the machine whose T states write() and flush() get
    }
    // the machine's clock (models.js): a new one makes a new sampler (the player resyncs after a new machine anyway)
    setCpuHz(hz) {
      if (!hz || hz === this.cpuHz) return;
      this.cpuHz = hz;
      if (this.sampler) { this.sampler = new SpeakerSampler(this.ctx.sampleRate, hz); this.active = false; }
    }
    get rate() { return this.ctx ? this.ctx.sampleRate : 48000; }
    // must be called from a key press or a click (browsers allow sound only after one)
    start() {
      if (this.ctx) { if (this.ctx.state !== 'running') { this.ctx.resume().catch(() => {}); this.kick(); } return; }
      const AC = g.AudioContext || g.webkitAudioContext;
      if (!AC) { this.failed = true; return; }
      try { this.ctx = new AC({ latencyHint: 'interactive' }); } catch (e) { this.failed = true; return; }
      this.sampler = new SpeakerSampler(this.ctx.sampleRate, this.cpuHz); this.stretch = new Stretcher(this.ctx.sampleRate); this.stretch.setSpeed(this.speed);
      const done = () => { this.ready = true; };
      if (this.ctx.audioWorklet && g.AudioWorkletNode) {
        const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
        this.ctx.audioWorklet.addModule(url).then(() => {
          this.node = new AudioWorkletNode(this.ctx, 'mz-speaker', { outputChannelCount: [1] });
          this.node.port.onmessage = e => { this.played = e.data[0]; this.under = e.data[1]; };
          this.node.port.postMessage({ vol: this.vol });
          this.node.connect(this.ctx.destination); done();
        }).catch(() => this.fallback(done));
      } else this.fallback(done);
      if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
      this.kick();
    }
    // iOS Safari: a one-sample silent buffer started inside the gesture is what really unlocks the output
    kick() {
      try { const s = this.ctx.createBufferSource(); s.buffer = this.ctx.createBuffer(1, 1, this.ctx.sampleRate); s.connect(this.ctx.destination); s.start(0); } catch (e) {}
    }
    // true while the context was made but the browser keeps it silent (suspended / interrupted) -> try again at the next gesture
    get locked() { return !!this.ctx && this.ctx.state !== 'running'; }
    fallback(done) {
      try {
        const sp = this.ctx.createScriptProcessor(1024, 0, 1);
        let pos = 0;
        sp.onaudioprocess = e => {
          const out = e.outputBuffer.getChannelData(0);
          for (let i = 0; i < out.length; i++) {
            if (!this.queue.length) { out[i] = 0; continue; }
            const b = this.queue[0]; out[i] = b[pos++] * this.vol; this.played++;
            if (pos >= b.length) { this.queue.shift(); pos = 0; }
          }
        };
        sp.connect(this.ctx.destination); this.node = null; done();
      } catch (e) { this.failed = true; }
    }
    get running() { return this.ready && this.ctx.state === 'running'; }
    setVolume(v) { this.vol = v; if (this.node) this.node.port.postMessage({ vol: v }); }
    // samples waiting to be played
    get queued() { return this.sent - this.played; }
    // start again from T state t with nothing waiting (after a pause, a reset or fast forward)
    resync(t) {
      if (!this.sampler) return;
      this.sampler.level = this.level; this.sampler.reset(t); this.active = true;
      if (this.stretch) this.stretch.reset();
      if (this.node) this.node.port.postMessage({ clear: true }); else this.queue = [];
      this.sent = this.played;
    }
    stop() { this.active = false; }
    setSpeed(n) { this.speed = n; if (this.stretch) this.stretch.setSpeed(n); }
    write(t, v) {
      this.level = SpeakerSampler.levelAfter(this.level, v);
      if (this.active) this.sampler.write(t, v);
    }
    flush(t) {
      let s = this.sampler.take(t);
      if (this.stretch && this.speed !== 1) s = this.stretch.process(s);
      if (!s.length) return;
      const buf = s.slice();
      if (this.onflush) this.onflush(buf);
      if (this.node) this.node.port.postMessage({ buf }, [buf.buffer]); else this.queue.push(buf);
      this.sent += s.length;
    }
  }

  g.SpeakerSampler = SpeakerSampler; g.SpeakerAudio = SpeakerAudio; g.Stretcher = Stretcher;
  if (typeof module !== 'undefined' && module.exports) module.exports = { SpeakerSampler, SpeakerAudio, Stretcher };
})(typeof globalThis !== 'undefined' ? globalThis : this);
