// Quality gate: deterministic data, explainable scores, and minimum detection quality on unseen seeds.
const assert = require('assert');
const E = require('../public/engine.js');
const a = E.generate({ seed: 7 }), b = E.generate({ seed: 7 });
assert.strictEqual(a.txns.length, b.txns.length, 'generator must be deterministic');
const r = E.run(a, 50);
for (const id of r.flagged) {
  const s = r.scores.get(id);
  assert.ok(s.reasons.some((x) => x.pts > 0), `alert ${id} must carry at least one reason code`);
}
let P = 0, R = 0, bankR = 0, n = 0;
for (let seed = 501; seed < 511; seed++) {
  const d = E.generate({ seed });
  const m = E.run(d, 50).metrics;
  P += m.precision; R += m.recall; bankR += E.run(d, 50, 'bank').metrics.recall; n++;
  assert.strictEqual(m.hubFP, 0, `seed ${seed}: no merchant/payroll false positives expected`);
}
P /= n; R /= n; bankR /= n;
console.log(`unseen seeds 501-510: precision ${P.toFixed(3)} recall ${R.toFixed(3)} | single-bank recall ${bankR.toFixed(3)}`);
assert.ok(P >= 0.85, 'precision gate'); assert.ok(R >= 0.75, 'recall gate'); assert.ok(R - bankR >= 0.15, 'consortium must beat single-bank');
const id = E.injectRing(a, 'collector', 99);
const after = E.run(a, 50);
const ring = a.rings.find((x) => x.id === id);
assert.ok(ring.members.filter((m) => after.flagged.has(m)).length / ring.members.length >= 0.5, 'injected ring should be mostly caught');
// trained GraphSAGE (public/model) runs in JS: it only adds G1, keeps quality, and never flags hubs
const gnn = { consortium: require('../public/model/gnn.json'), bank: require('../public/model/gnn-bank.json') };
let gP = 0, gR = 0, gMap = 0, bMap = 0;
for (let seed = 501; seed < 506; seed++) {
  const d = E.generate({ seed });
  const plain = E.score(d, 'consortium');
  const r2 = E.run(d, 50, 'consortium', { gnn: gnn.consortium });
  for (const s of r2.scores.values()) {
    assert.ok(s.score >= plain.get(s.id).score, 'GNN must never lower a rule score');
    for (const x of s.reasons) assert.ok(E.REASONS[x.code], `unknown reason ${x.code}`);
  }
  assert.strictEqual(r2.metrics.hubFP, 0, 'GNN blend: no hub false positives');
  gP += r2.metrics.precision; gR += r2.metrics.recall; gMap += r2.metrics.ringMapping;
  bMap += E.run(d, 50, 'bank', { gnn: gnn.bank }).metrics.ringMapping;
}
gP /= 5; gR /= 5; gMap /= 5; bMap /= 5;
console.log(`rules+GNN seeds 501-505: precision ${gP.toFixed(3)} recall ${gR.toFixed(3)} | ring mapping consortium ${gMap.toFixed(3)} vs single bank ${bMap.toFixed(3)}`);
assert.ok(gP >= 0.9 && gR >= 0.95, 'GNN blend quality gate'); assert.ok(gMap - bMap >= 0.4, 'consortium must map rings better');
console.log('all tests passed');
