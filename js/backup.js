// backup.js -- everything this player keeps in the browser, as one file, and back again (2026-12-05).
//   What the browser keeps (IndexedDB: the ROMs, the disks with what programs wrote, the states, the tapes of last time,
//   the MZ-1R12) can be lost: Safari drops a site's data after some weeks without a visit, any browser may when the
//   disk is full, and "clear the history" does.  The user writes it out with this and reads it in again.
//   MZBackup.make(entries, local) -> Promise<Uint8Array>   entries: [[key, value], ...] from MZStore.all(); local: { key: string }
//   MZBackup.read(bytes)          -> Promise<{ meta, entries, local }>
//   File (.mz2kb): "MZ2KBK" 1Ah, version (1 byte), then gzip of { u32 length of the JSON, the JSON, the bytes of the arrays }.
//   In the JSON a typed array / ArrayBuffer is { "$": type, "o": offset, "n": length } into the bytes after it (as state.js).
(function (g) {
  'use strict';
  const MAGIC = [0x4D, 0x5A, 0x32, 0x4B, 0x42, 0x4B, 0x1A], VERSION = 1;
  const TYPES = { Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array };
  function encode(v, blobs) {
    if (v === null || typeof v !== 'object') return v;
    if (v instanceof ArrayBuffer) { const o = blobs.n, b = new Uint8Array(v); blobs.list.push(b); blobs.n += b.length; return { $: 'ArrayBuffer', o, n: b.length }; }
    if (ArrayBuffer.isView(v)) { const o = blobs.n, b = new Uint8Array(v.buffer, v.byteOffset, v.byteLength); blobs.list.push(b); blobs.n += b.length; return { $: v.constructor.name, o, n: v.length }; }
    if (Array.isArray(v)) return v.map(x => encode(x, blobs));
    const out = {}; for (const k of Object.keys(v)) { const x = v[k]; if (typeof x !== 'function' && x !== undefined) out[k] = encode(x, blobs); } return out;
  }
  function decode(v, bytes) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(x => decode(x, bytes));
    if (v.$ === 'ArrayBuffer') return bytes.slice(v.o, v.o + v.n).buffer;
    if (typeof v.$ === 'string' && TYPES[v.$]) {
      const T = TYPES[v.$], n = v.n * T.BYTES_PER_ELEMENT, a = new T(v.n);
      new Uint8Array(a.buffer).set(bytes.subarray(v.o, v.o + n)); return a;
    }
    const out = {}; for (const k of Object.keys(v)) out[k] = decode(v[k], bytes); return out;
  }
  async function pipe(bytes, stream) {
    const s = new Blob([bytes]).stream().pipeThrough(stream);
    return new Uint8Array(await new Response(s).arrayBuffer());
  }
  async function make(entries, local) {
    const blobs = { list: [], n: 0 };
    const meta = { app: 'MZ-2K Player', kind: 'backup', version: VERSION, time: Date.now(), count: entries.length };
    const json = new TextEncoder().encode(JSON.stringify({ meta, entries: encode(entries, blobs), local: local || {} }));
    const body = new Uint8Array(4 + json.length + blobs.n);
    new DataView(body.buffer).setUint32(0, json.length, true); body.set(json, 4);
    let p = 4 + json.length; for (const b of blobs.list) { body.set(b, p); p += b.length; }
    const z = await pipe(body, new CompressionStream('gzip'));
    const out = new Uint8Array(MAGIC.length + 1 + z.length);
    out.set(MAGIC); out[MAGIC.length] = VERSION; out.set(z, MAGIC.length + 1);
    return out;
  }
  const isBackup = b => !!b && b.length > 8 && MAGIC.every((x, i) => b[i] === x);
  async function read(bytes) {
    bytes = new Uint8Array(bytes);
    if (!isBackup(bytes)) throw new Error('MZ-2K Player のバックアップではありません');
    if (bytes[MAGIC.length] !== VERSION) throw new Error('このプレイヤーでは読めない版のバックアップです(版 ' + bytes[MAGIC.length] + ')');
    const body = await pipe(bytes.subarray(MAGIC.length + 1), new DecompressionStream('gzip'));
    const n = new DataView(body.buffer, body.byteOffset).getUint32(0, true);
    const j = JSON.parse(new TextDecoder().decode(body.subarray(4, 4 + n))), data = body.subarray(4 + n);
    return { meta: j.meta, entries: decode(j.entries, data), local: j.local || {} };
  }
  g.MZBackup = { make, read, isBackup };
  if (typeof module !== 'undefined' && module.exports) module.exports = g.MZBackup;
})(typeof globalThis !== 'undefined' ? globalThis : this);
