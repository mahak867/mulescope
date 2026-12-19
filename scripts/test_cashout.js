// Cash-out timing module: invariants, no side effects on data or engine output, HTML helper.
const assert = require('assert');
const E = require('../public/engine.js');
const C = require('../public/cashout.js');
const gnn = require('../public/model/gnn.json');

const d = E.generate({ seed: 2029 });
const nTx = d.txns.length;
const before = E.run(d, 50, 'consortium', { gnn });
const res = C.analyze(E, d, { step: 12 });

// data and engine output untouched
assert.strictEqual(d.txns.length, nTx, 'analyze must not change the transaction list');
const after = E.run(d, 50, 'consortium', { gnn });
assert.strictEqual(after.flagged.size, before.flagged.size, 'engine output must be unchanged');
assert.strictEqual(after.metrics.precision, before.metrics.precision);
assert.strictEqual(d.accounts.filter((a) => !a.system).length, 612);
assert.strictEqual(before.flagged.size, 64);

// truncation keeps only the past, in original order
const tr = C.truncate(d, 100);
assert.ok(tr.txns.every((x) => x.t <= 100) && tr.txns.length === d.txns.filter((x) => x.t <= 100).length);

assert.strictEqual(res.rings.length, d.rings.length);
for (const x of res.rings) {
  assert.ok(x.entered > 0, `${x.id}: laundered inflow expected`);
  assert.ok(x.exited > 0, `${x.id}: cash-out expected`);
  assert.ok(x.exitedBeforeFlag <= x.exited && x.exitedBeforeFlag <= x.exitedBeforeMajority, `${x.id}: exits monotone in time`);
  assert.ok(x.holdable >= 0 && x.holdable <= x.entered);
  assert.ok(x.stopped <= x.exited);
  for (const k of ['savedPct', 'savedAtMajorityPct', 'stoppedPct']) assert.ok(x[k] >= 0 && x[k] <= 1, `${x.id}.${k} in [0,1]`);
  if (x.firstFlag != null) {
    assert.strictEqual(x.firstFlag % 12 === 0 || x.firstFlag === E.HOURS, true, 'flags land on replay steps');
    if (x.majorityFlag != null) assert.ok(x.majorityFlag >= x.firstFlag);
    assert.ok(x.hoursToFirst >= 0);
  }
  const ch = Object.values(x.channels).reduce((s, v) => s + v, 0);
  assert.ok(Math.abs(ch - x.exited) <= Object.keys(x.channels).length, `${x.id}: channels sum to exits`);
}
const t = res.totals;
assert.strictEqual(t.ringsFlagged, 8, 'all rings flagged during replay');
assert.ok(t.savedPct > 0.9, 'most laundered value still inside at first alert');
assert.ok(t.falseAlerts <= 10, 'streaming replay stays precise');
assert.ok(res.baseline && res.compare, 'legacy comparison present');
assert.ok(res.compare.extraProtected > 0, 'earlier alerts than the legacy rule');
assert.ok(res.baseline.totals.falseAlerts > t.falseAlerts * 10, 'legacy rule is noisier');

// deterministic
const res2 = C.analyze(E, d, { step: 12 });
assert.deepStrictEqual(res2.totals, res.totals);

// injected ring is picked up
const d2 = E.generate({ seed: 2029 });
const id = E.injectRing(d2, 'layering', 7);
const r3 = C.analyze(E, d2, { step: 24, baseline: false });
assert.ok(r3.rings.find((x) => x.id === id), 'injected ring analysed');
assert.ok(!r3.baseline);

// HTML helper
const html = C.toHTML(res);
assert.ok(html.includes('cashout-kpis') && html.includes('cashout-table') && html.includes('cashout-compare'));
assert.strictEqual((html.match(/<tr class=/g) || []).length, 8);
assert.ok(C.toHTML(null).includes('cashout-empty'));

// precomputed results
const pre = require('../public/model/cashout.json');
assert.ok(pre.aggregate.seeds === 20 && pre.seed2029.rings.length === 8);
assert.ok(C.toHTML(pre.seed2029).includes('cashout-kpi'));

console.log(`seed 2029 @12h: median ${t.medianHoursToFirst}h to first alert, ₹${t.holdable.toLocaleString('en-IN')} holdable, ${(t.savedPct * 100).toFixed(1)}% not yet cashed out, ${t.falseAlerts} false alerts (legacy ${res.baseline.totals.falseAlerts})`);
console.log('cash-out tests passed');
