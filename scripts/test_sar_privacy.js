/* Tests for the SAR drafting and privacy helper modules. Run: node scripts/test_sar_privacy.js */
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const path = require('path');

const pub = (f) => path.join(__dirname, '..', 'public', f);
for (const f of ['sar.js', 'privacy.js']) execFileSync(process.execPath, ['--check', pub(f)]);

const E = require(pub('engine.js'));
const P = require(pub('privacy.js'));
const SAR = require(pub('sar.js'));

// sha256 matches Node's crypto
for (const s of ['', 'abc', 'FRN-8056', 'mulescope-consortium-v1:AST-1234', '₹ lakh / crore ✓', 'x'.repeat(55), 'y'.repeat(56), 'z'.repeat(64), 'q'.repeat(1000)]) {
  assert.strictEqual(P.sha256Hex(s), crypto.createHash('sha256').update(s, 'utf8').digest('hex'), 'sha256 mismatch for ' + JSON.stringify(s.slice(0, 20)));
}

const data = E.generate({ seed: 2029 });
let gnn = null;
try { gnn = require(pub('model/gnn.json')); } catch (e) { gnn = null; }
const result = E.run(data, 50, 'consortium', gnn ? { gnn } : {});
assert.ok(result.clusters.length, 'expected clusters');

// tokens: deterministic, well-formed, distinct across accounts
const scored = data.accounts.filter((a) => !a.system);
const toks = new Set();
for (const a of scored) {
  const t = P.token(a.id);
  assert.match(t, /^TKN-[0-9A-F]{6}$/);
  assert.strictEqual(t, P.token(a.id));
  toks.add(t);
}
assert.strictEqual(toks.size, scored.length, 'tokens collide across accounts');
assert.notStrictEqual(P.token(scored[0].id), P.token(scored[0].id, 'other-salt'), 'salt must change the token');

// proof
const pr = P.proof(scored[0]);
assert.match(pr.customerRef, /^CUST_\d{4}$/);
assert.strictEqual(pr.hash, 'sha256:' + crypto.createHash('sha256').update(P.DEFAULT_SALT + scored[0].bank + scored[0].id).digest('hex').slice(0, 16));
assert.ok(pr.line.startsWith(pr.customerRef + ' → sha256:'));
assert.strictEqual(pr.token, P.token(scored[0].id));
assert.ok(pr.explanation.length > 20);

// bankView
for (const b of E.BANKS) {
  const v = P.bankView(data, b.code);
  assert.strictEqual(v.severedEdges + v.keptEdges, data.txns.length, 'edge counts must add up for ' + b.code);
  assert.strictEqual(v.visibleIds.size + v.maskedIds.size, data.accounts.length);
  assert.ok(v.severedEdges > 0 && v.keptEdges > 0);
}

// SAR for the largest cluster and for one flagged account
const big = result.clusters.slice().sort((a, b) => b.size - a.size)[0];
const now = new Date('2026-01-01T09:30:00Z');
const cl = SAR.build({ data, result, engine: E, ids: big.members, clusterName: big.name, scope: result.scope, model: result.model, now });
const lone = [...result.flagged].sort((a, b) => result.scores.get(b).score - result.scores.get(a).score)[0];
const one = SAR.build({ data, result, engine: E, ids: [lone], scope: result.scope, model: result.model, now });

for (const r of [cl, one]) {
  const md = r.markdown;
  assert.ok(r.title && md.length > 500);
  assert.match(md, /DRAFT - for analyst review, not filed/);
  assert.match(md, /Chain: TKN-[0-9A-F]{6}/, 'token chain');
  assert.match(md, /## 2\. Banks involved/);
  assert.match(md, /## 3\. Value at risk/);
  assert.match(md, /## 4\. Velocity/);
  assert.match(md, /Model signal \(G1 GraphSAGE\)/);
  assert.match(md, /Deterministic rules \(R1-R8\)/);
  assert.match(md, /## 6\. Recommended action/);
  assert.ok(/Freeze and escalate|Enhanced due diligence|Monitor/.test(md), 'action');
  assert.match(md, /compliance officer/);
  assert.match(md, /₹/);
  assert.ok(!/undefined|NaN/.test(md), 'no undefined/NaN in report');
  for (const id of (r === cl ? big.members : [lone])) assert.ok(md.includes(P.token(id)), 'subject token missing');
}
assert.strictEqual(cl.facts.order.length, big.members.length);
for (const code of big.banks) assert.ok(cl.markdown.includes(code));
// deterministic report id, independent of member order
const again = SAR.build({ data, result, engine: E, ids: big.members.slice().reverse(), clusterName: big.name, now });
assert.strictEqual(again.reportId, cl.reportId);
assert.strictEqual(again.markdown, cl.markdown);
// scoring untouched
const result2 = E.run(data, 50, 'consortium', gnn ? { gnn } : {});
for (const [id, s] of result.scores) assert.strictEqual(result2.scores.get(id).score, s.score);
// INR formatting
assert.strictEqual(SAR.formatINR(23900000), '₹2.39 Cr');
assert.strictEqual(SAR.formatINR(450000), '₹4.5 L');
assert.strictEqual(SAR.formatINR(45999), '₹45,999');

console.log(cl.markdown);
console.log('\n--- single account ---\n' + one.markdown.split('\n').slice(0, 12).join('\n'));
console.log(`\nmodel=${result.model} cluster=${big.name} size=${big.size} action="${cl.action}"`);
console.log('sar/privacy tests passed');
