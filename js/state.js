// state.js -- the whole machine at one moment, saved and loaded again (state save / load).
//   MZState.save(mz, extra) -> Promise<Uint8Array>   (extra: what the page wants back with it, JSON with typed arrays)
//   MZState.read(bytes)     -> Promise<state>         (state.meta: model, planes, ipl hash, time ...; state.extra)
//   MZState.apply(mz, state)                          (mz: a new MZ of the same model, made with the same IPL ROM or none)
//
//   File: "MZ2KST" 1Ah, version (1 byte), then gzip of { u32 length of the JSON, the JSON, the bytes of the arrays }.
//   In the JSON an array of bytes / numbers is { "$": type, "o": offset, "n": length } into the bytes after it.
//   Kept: the CPU (all registers), RAM, text V-RAM, G-RAM, the ports and modes, the 8253, the FDC (in the middle of a
//   command too) with the disks as they are now (D88), the tape (its files, where the head is, the motor, what was
//   recorded).  Not kept: the player's settings, and the ROMs (only whether the IPL ROM was used, and its hash).
(function (g) {
  'use strict';
  const MAGIC = [0x4D, 0x5A, 0x32, 0x4B, 0x53, 0x54, 0x1A], VERSION = 1;
  const TYPES = { Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array };

  // ---- JSON with typed arrays ----
  function encode(v, blobs) {
    if (v === null || typeof v !== 'object') return v;
    if (ArrayBuffer.isView(v)) { const o = blobs.n; const b = new Uint8Array(v.buffer, v.byteOffset, v.byteLength); blobs.list.push(b); blobs.n += b.length; return { $: v.constructor.name, o, n: v.length }; }
    if (Array.isArray(v)) return v.map(x => encode(x, blobs));
    const out = {}; for (const k of Object.keys(v)) { const x = v[k]; if (typeof x !== 'function' && x !== undefined) out[k] = encode(x, blobs); } return out;
  }
  function decode(v, bytes) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(x => decode(x, bytes));
    if (typeof v.$ === 'string' && TYPES[v.$]) {
      const T = TYPES[v.$], n = v.n * T.BYTES_PER_ELEMENT, a = new T(v.n);
      new Uint8Array(a.buffer).set(bytes.subarray(v.o, v.o + n)); return a;
    }
    const out = {}; for (const k of Object.keys(v)) out[k] = decode(v[k], bytes); return out;
  }
  // the plain fields of an object (numbers, flags, strings, typed arrays, plain objects / arrays of them), but not `skip`
  function fields(o, skip) {
    const out = {};
    for (const k of Object.keys(o)) {
      if (skip.includes(k)) continue;
      const v = o[k];
      if (typeof v === 'function' || v === undefined) continue;
      if (v !== null && typeof v === 'object' && !ArrayBuffer.isView(v) && !Array.isArray(v) && Object.getPrototypeOf(v) !== Object.prototype) continue;   // another part of the machine
      out[k] = v;
    }
    return out;
  }
  // put the fields back.  Arrays the machine already has are filled in place (the memory functions hold on to them).
  function put(o, f) {
    for (const k of Object.keys(f)) {
      const v = f[k], cur = o[k];
      if (ArrayBuffer.isView(v) && ArrayBuffer.isView(cur) && cur.length === v.length && cur.constructor === v.constructor) cur.set(v);
      else if (Array.isArray(v) && Array.isArray(cur) && v.length === cur.length && v.every((x, i) => ArrayBuffer.isView(x) && ArrayBuffer.isView(cur[i]) && x.length === cur[i].length)) v.forEach((x, i) => cur[i].set(x));
      else o[k] = v;
    }
  }

  // ---- gzip (the browsers' and node's own) ----
  async function pipe(bytes, stream) {
    const s = new Blob([bytes]).stream().pipeThrough(stream);
    return new Uint8Array(await new Response(s).arrayBuffer());
  }

  // ---- the machine -> plain data ----
  function snapshot(mz) {
    const s = {};
    s.mz = fields(mz, ['cpu', 'fdc', 'pit', 'tape', 'iplRom', 'vramWait', 'dirty', 'keys', 'romAutoTape', 'kanjiRom', 'dicRom', 'printerOn', 'monitor', 'cg']);   // (MZ-80K: its ROMs are the user's and stay out)
    s.cpu = fields(mz.cpu, ['m', 'io']);
    s.pit = mz.pit.c.map(c => fields(c, []));
    const fdc = mz.fdc;
    s.fdc = fields(fdc, ['disks', 'cur', 'buf', 'onwrite', 'now']);
    s.fdc.disks = fdc.disks.map(d => d && { d88: d.toD88(), name: d.name, wp: d.wp, changed: !!d.changed });
    // the sector the FDC is in the middle of, as drive / track / index; its buffer as it is (or "the sector's own data")
    s.fdc.cur = null;
    if (fdc.cur) fdc.disks.forEach((d, i) => { if (!d) return; d.tracks.forEach((t, ti) => { const si = t.indexOf(fdc.cur); if (si >= 0) s.fdc.cur = [i, ti, si]; }); });
    s.fdc.buf = fdc.buf ? (fdc.cur && fdc.buf === fdc.cur.data ? 'cur' : fdc.buf.slice()) : null;
    const tp = mz.tape;
    s.tape = fields(tp, ['files', 'track', 'onchange', 'onsave', 'src']);
    s.tape.src = (tp.src || []).slice();
    return s;
  }
  async function save(mz, extra) {
    const s = snapshot(mz);
    const meta = { app: 'MZ-2K Player', version: VERSION, model: mz.model, planes: mz.planes, ipl: mz.iplRom ? hash(mz.iplRom) : null, time: Date.now() };
    const blobs = { list: [], n: 0 };
    const json = new TextEncoder().encode(JSON.stringify({ meta, s: encode(s, blobs), extra: encode(extra || null, blobs) }));
    const body = new Uint8Array(4 + json.length + blobs.n);
    new DataView(body.buffer).setUint32(0, json.length, true); body.set(json, 4);
    let p = 4 + json.length; for (const b of blobs.list) { body.set(b, p); p += b.length; }
    const z = await pipe(body, new CompressionStream('gzip'));
    const out = new Uint8Array(MAGIC.length + 1 + z.length);
    out.set(MAGIC); out[MAGIC.length] = VERSION; out.set(z, MAGIC.length + 1);
    return out;
  }
  const isState = b => b && b.length > 8 && MAGIC.every((x, i) => b[i] === x);
  async function read(bytes) {
    bytes = new Uint8Array(bytes);
    if (!isState(bytes)) throw new Error('MZ-2K Player のステートではありません');
    if (bytes[MAGIC.length] !== VERSION) throw new Error('このプレイヤーでは読めない版のステートです(版 ' + bytes[MAGIC.length] + ')');
    const body = await pipe(bytes.subarray(MAGIC.length + 1), new DecompressionStream('gzip'));
    const n = new DataView(body.buffer, body.byteOffset).getUint32(0, true);
    const j = JSON.parse(new TextDecoder().decode(body.subarray(4, 4 + n))), data = body.subarray(4 + n);
    return { meta: j.meta, s: decode(j.s, data), extra: decode(j.extra, data) };
  }
  // the data -> a machine made with new MZ({ model: meta.model, planes: meta.planes, ipl: (the same ROM or none) })
  function apply(mz, st) {
    const s = st.s;
    if (mz.model !== st.meta.model) throw new Error('機種が違います');
    put(mz, s.mz);
    put(mz.cpu, s.cpu);
    s.pit.forEach((c, i) => put(mz.pit.c[i], c));
    const fdc = mz.fdc, F = Object.assign({}, s.fdc);
    s.fdc.disks.forEach((d, i) => {
      if (!d) { fdc.eject(i); return; }
      fdc.insert(i, d.d88, d.name); const dk = fdc.disks[i]; dk.wp = d.wp; dk.changed = d.changed;
    });
    delete F.disks; delete F.cur; delete F.buf;
    put(fdc, F);
    fdc.cur = s.fdc.cur ? fdc.disks[s.fdc.cur[0]].tracks[s.fdc.cur[1]][s.fdc.cur[2]] : null;
    fdc.buf = s.fdc.buf === 'cur' ? (fdc.cur ? fdc.cur.data : null) : s.fdc.buf;
    const tp = mz.tape, T = Object.assign({}, s.tape);
    tp.eject();
    s.tape.src.forEach((b, i) => tp.load(b, i > 0));
    delete T.src;
    put(tp, T);
    mz.keys.fill(0);
    mz.dirty = true;
    if (tp.changed) tp.changed();
  }
  function hash(bytes) {
    let a = 0x811c9dc5; for (let i = 0; i < bytes.length; i++) a = Math.imul(a ^ bytes[i], 0x01000193);
    return (a >>> 0).toString(16).padStart(8, '0');
  }
  g.MZState = { save, read, apply, isState, hash, snapshot };
  if (typeof module !== 'undefined' && module.exports) module.exports = g.MZState;
})(typeof globalThis !== 'undefined' ? globalThis : this);
