/*
 * MuleScope privacy helpers: pseudonymous tokens and what crosses bank boundaries.
 * Pure JS, synchronous, identical in the browser (window.MulePrivacy) and in Node (require).
 * Display only: nothing here reads or changes risk scores.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MulePrivacy = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT_SALT = 'mulescope-consortium-v1';

  // ---------- SHA-256 (FIPS 180-4), UTF-8 input, hex output ----------
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);

  function utf8(str) {
    const out = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        const d = str.charCodeAt(i + 1);
        if (d >= 0xdc00 && d <= 0xdfff) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; }
      }
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }

  function sha256Hex(str) {
    const bytes = utf8(String(str));
    const bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    const hi = Math.floor(bitLen / 0x100000000), lo = bitLen >>> 0;
    bytes.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255, (lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
    const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    const w = new Uint32Array(64);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let off = 0; off < bytes.length; off += 64) {
      for (let i = 0; i < 16; i++) {
        const j = off + i * 4;
        w[i] = (bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3];
      }
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + w[i]) | 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
    }
    let hex = '';
    for (let i = 0; i < 8; i++) hex += H[i].toString(16).padStart(8, '0');
    return hex;
  }

  // ---------- pseudonymous tokens ----------
  const cache = new Map();
  function token(id, salt = DEFAULT_SALT) {
    const key = salt + '\u0000' + id;
    let t = cache.get(key);
    if (!t) {
      t = 'TKN-' + sha256Hex(salt + ':' + id).slice(0, 6).toUpperCase();
      cache.set(key, t);
    }
    return t;
  }

  // what one bank shares with the consortium for an account: a salted hash, never the customer record
  function proof(account, salt = DEFAULT_SALT) {
    const id = typeof account === 'string' ? account : account.id;
    const bank = typeof account === 'string' ? String(id).split('-')[0] : account.bank;
    // fake internal customer number derived from the id (synthetic, no real PII)
    const num = parseInt(sha256Hex('cust:' + id).slice(0, 8), 16) % 10000;
    const customerRef = 'CUST_' + String(num).padStart(4, '0');
    const hash16 = sha256Hex(salt + bank + id).slice(0, 16);
    const hash = 'sha256:' + hash16;
    return {
      customerRef,
      token: token(id, salt),
      hash,
      line: `${customerRef} → ${hash}…`,
      explanation: `${customerRef} stays inside ${bank}; only the salted hash ${hash}… crosses the bank boundary, so peers can join flows without seeing who the customer is.`,
    };
  }

  // what a single bank sees on its own: its accounts plus shared system endpoints; cross-bank edges are severed
  function bankView(data, bankCode) {
    const visibleIds = new Set(), maskedIds = new Set();
    for (const a of data.accounts) {
      if (a.bank === bankCode || a.system) visibleIds.add(a.id);
      else maskedIds.add(a.id);
    }
    // an edge is severed when either endpoint sits in another bank's book (shared system endpoints stay visible)
    const other = (id) => !visibleIds.has(id);
    let severedEdges = 0, keptEdges = 0;
    for (const x of data.txns) {
      if (other(x.src) || other(x.dst)) severedEdges++;
      else keptEdges++;
    }
    return { visibleIds, maskedIds, severedEdges, keptEdges };
  }

  return { DEFAULT_SALT, sha256Hex, token, proof, bankView };
});
