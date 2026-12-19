// Tests for the six upgrades: what-if arithmetic, extra.json shape, cashout replay export.
const assert = require('assert');
const W = require('../public/whatif.js');
const E = require('../public/engine.js');
const C = require('../public/cashout.js');
const X = require('../public/model/extra.json');

// what-if: single signal that clears
let w = W.compute([{ code: 'R1', pts: 30 }, { code: 'R3', pts: 25 }], 55, 50);
assert.deepStrictEqual(w.single, ['R1', 'R3']);
assert.deepStrictEqual(w.minSet, ['R1']);
// what-if: needs two removed
w = W.compute([{ code: 'R1', pts: 40 }, { code: 'R2', pts: 35 }, { code: 'R3', pts: 30 }], 100, 50);
assert.deepStrictEqual(w.single, []);
assert.deepStrictEqual(w.minSet, ['R1', 'R2']);
assert.strictEqual(w.after, 30);
// what-if: not flagged
w = W.compute([{ code: 'R1', pts: 30 }, { code: 'H1', pts: -10 }], 20, 50);
assert.strictEqual(w.flagged, false); assert.strictEqual(w.gap, 30); assert.deepStrictEqual(w.minSet, []);

// what-if on a real flagged mule never reports a cleared score at or above threshold
const d = E.generate({ seed: 2029 });
const r = E.run(d, 50, 'consortium', {});
let checked = 0;
for (const id of r.flagged) { const s = r.scores.get(id); const x = W.compute(s.reasons, s.score, 50); assert.ok(x.after < 50 || x.minSet.length === x.rows.length); x.rows.forEach((row) => { if (row.clears) assert.ok(row.without < 50); }); checked++; }
assert.ok(checked > 0);

// extra.json shape
assert.ok(X.timing.mules > 1000 && X.timing.flagged <= X.timing.mules);
assert.ok(X.timing.checkpoints.length === 5 && X.timing.checkpoints.every((c, i, a) => c.recall >= c.legacy && (i === 0 || c.recall >= a[i - 1].recall)));
['bank', 'age', 'kind'].forEach((k) => { const sum = X.fairness[k].reduce((s, g) => s + g.falseAlarms, 0); assert.strictEqual(sum, X.fairness.falseAlarms, k); });
['test', 'extended', 'all'].forEach((k) => { const a = X.averagePrecision[k]; assert.ok(a.mean > 0.9 && a.mean <= 1 && a.ci95[0] <= a.mean); });
assert.strictEqual(X.averagePrecision.all.n, 120);

// cashout replay is exported and returns first-flag times
assert.strictEqual(typeof C.replay, 'function');
const rp = C.replay(E, d, { threshold: 50, step: 24 });
assert.ok(rp.first instanceof Map && rp.first.size > 0);

// base numbers unchanged
assert.strictEqual(d.accounts.filter((a) => !a.system).length, 612);
console.log('test_extra: ok (' + checked + ' flagged accounts checked)');
