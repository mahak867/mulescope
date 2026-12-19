// decision audit log: chain verifies (JS and Web Crypto agree), any edit or deletion breaks it,
// tamper test flags the edited record, exports carry every record
const assert = require('assert');
const A = require('../public/audit.js');
if (!globalThis.crypto) globalThis.crypto = require('crypto').webcrypto;
(async () => {
  let t = 0; const log = A.create({ now: () => `2026-12-19T10:00:0${t++}.000Z` });
  log.add({ accountToken: 'TKN-AAAAAA', action: 'Ring injected', modelMode: 'Rules + GNN', detail: 'fan-out ring' });
  log.add({ accountToken: 'TKN-BBBBBB', action: 'Flagged', score: 87.34, threshold: 60, reasonCodes: ['R1', 'G1'], modelMode: 'Rules + GNN' });
  log.add({ accountToken: 'TKN-BBBBBB', action: 'Lien', score: 87.3, threshold: 60, reasonCodes: 'R1', modelMode: 'Hardened', detail: 'Lien on ₹12,000 only, "traced"' });
  const list = log.entries();
  assert.strictEqual(list.length, 3);
  assert.deepStrictEqual(Object.keys(list[1]), A.FIELDS);
  assert.strictEqual(list[0].prevHash, A.GENESIS);
  assert.strictEqual(list[1].prevHash, list[0].hash);
  assert.strictEqual(list[1].score, 87.3);
  assert.deepStrictEqual(A.verify(list), { ok: true, at: null });
  const v = await A.verifyAsync(list);
  assert.strictEqual(v.ok, true); assert.strictEqual(v.n, 3); assert.strictEqual(v.engine, 'Web Crypto');
  assert.throws(() => { 'use strict'; list[1].action = 'Released'; });
  const edited = list.map((e) => ({ ...e })); edited[1].action = 'Released';
  assert.deepStrictEqual(A.verify(edited), { ok: false, at: 2 });
  assert.strictEqual((await A.verifyAsync(edited)).at, 2);
  assert.strictEqual(A.verify([list[0], list[2]]).ok, false);
  const tp = A.tamper(list);
  assert.strictEqual(tp.at, 2); assert.strictEqual(tp.field, 'score'); assert.notStrictEqual(tp.to, tp.from);
  const tv = await A.verifyAsync(tp.list);
  assert.deepStrictEqual([tv.ok, tv.at], [false, 2]);
  assert.strictEqual(A.verify(list).ok, true); // original untouched
  const html = A.toHTML(tp.list, 14, { tampered: tp, badge: tv });
  assert.ok(html.includes('✕ Broken at record #2')); assert.ok(html.includes('class="tampered"')); assert.ok(html.includes('data-audit="restore"'));
  assert.ok(A.toHTML(list, 14, { badge: v }).includes('✓ Chain intact · 3 records verified'));
  assert.ok(/sha256:[0-9a-f]{4}…[0-9a-f]{4}/.test(A.toHTML(list)));
  const csv = A.toCSV(list).trim().split('\n');
  assert.strictEqual(csv.length, 4); assert.ok(csv[3].includes('"Lien on ₹12,000 only, ""traced"""'));
  const js = JSON.parse(A.toJSON(list)); assert.strictEqual(js.verified, true); assert.strictEqual(js.entries.length, 3);
  assert.ok(A.toHTML(list).includes('Chain intact · 3 records'));
  assert.ok(A.toHTML([]).includes('No decisions yet'));
  console.log('audit log: chain, Web Crypto verify, tamper test and export checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
