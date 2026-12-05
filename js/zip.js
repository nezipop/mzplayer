// zip.js -- the files inside a .zip, for opening a game as it is often handed out (2026-12-05).
//   MZZip.isZip(bytes) -> true for "PK" 03 04 (or an empty archive's 05 06)
//   MZZip.read(bytes)  -> Promise<[{ name, bytes }]>, the files in the order of the archive (folders and what cannot be
//                         read are left out; skipped: [{ name, why }] in .skipped)
//   Read from the central directory at the end (the sizes there are right even when a writer left them out of the
//   local headers).  Stored (0) and deflate (8, the browser's own DecompressionStream 'deflate-raw') only; no
//   encryption, no ZIP64.  A name not marked UTF-8 is read as Shift_JIS (zips made on Japanese Windows), else Latin-1.
(function (g) {
  'use strict';
  const isZip = b => !!b && b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && ((b[2] === 3 && b[3] === 4) || (b[2] === 5 && b[3] === 6));
  const u16 = (b, p) => b[p] | b[p + 1] << 8, u32 = (b, p) => (b[p] | b[p + 1] << 8 | b[p + 2] << 16 | b[p + 3] << 24) >>> 0;
  function decodeName(raw, utf8) {
    if (utf8 || raw.every(c => c < 0x80)) return new TextDecoder('utf-8').decode(raw);
    try { return new TextDecoder('shift_jis', { fatal: true }).decode(raw); } catch (e) { return String.fromCharCode(...raw); }
  }
  async function inflate(bytes) {
    const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(s).arrayBuffer());
  }
  async function read(bytes) {
    const b = new Uint8Array(bytes);
    let e = -1;
    for (let p = b.length - 22; p >= Math.max(0, b.length - 22 - 65535); p--) if (u32(b, p) === 0x06054b50) { e = p; break; }
    if (e < 0) throw new Error('ZIP の終わりの目次が見つかりません(壊れているか、途中までしかありません)');
    const count = u16(b, e + 10), out = [], skipped = [];
    let p = u32(b, e + 16);
    if (p === 0xffffffff || count === 0xffff) throw new Error('この ZIP(ZIP64)は読めません');
    for (let i = 0; i < count; i++) {
      if (u32(b, p) !== 0x02014b50) throw new Error('ZIP の目次が壊れています');
      const flags = u16(b, p + 8), method = u16(b, p + 10), csize = u32(b, p + 20), size = u32(b, p + 24);
      const nlen = u16(b, p + 28), xlen = u16(b, p + 30), clen = u16(b, p + 32), local = u32(b, p + 42);
      const name = decodeName(b.subarray(p + 46, p + 46 + nlen), flags & 0x800);
      p += 46 + nlen + xlen + clen;
      if (name.endsWith('/')) continue;   // a folder
      if (flags & 1) { skipped.push({ name, why: 'パスワード付き' }); continue; }
      if (method !== 0 && method !== 8) { skipped.push({ name, why: '読めない圧縮方式(' + method + ')' }); continue; }
      if (u32(b, local) !== 0x04034b50) { skipped.push({ name, why: '壊れている' }); continue; }
      const at = local + 30 + u16(b, local + 26) + u16(b, local + 28), data = b.subarray(at, at + csize);
      let body;
      try { body = method === 0 ? data.slice() : await inflate(data); } catch (err) { skipped.push({ name, why: '展開できない' }); continue; }
      if (body.length !== size) { skipped.push({ name, why: '大きさが合わない' }); continue; }
      out.push({ name, bytes: body });
    }
    out.skipped = skipped;
    return out;
  }
  g.MZZip = { isZip, read };
  if (typeof module !== 'undefined' && module.exports) module.exports = g.MZZip;
})(typeof globalThis !== 'undefined' ? globalThis : this);
