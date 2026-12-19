// External-validation module: adapter, metrics and rendering on a tiny hand-made graph (no downloaded data needed).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const E = require('../public/engine.js');
const X = require('../public/external.js');

// adapter keeps every node, maps labels, orders transfers inside a step and groups labelled accounts
const nodes = [{ id: '1', label: true }, { id: '2', label: true }, { id: '3', label: false }, { id: '4', label: false }];
const txns = [
  { src: '1', dst: '2', amount: 100, step: 1 }, { src: '2', dst: '3', amount: 90, step: 1 },
  { src: '3', dst: '4', amount: 50, step: 2 }, { src: '4', dst: '9', amount: 10, step: 2 }, // unknown node dropped
];
const d = X.adapt(nodes, txns, { amountScale: 10, hoursPerStep: 24 });
assert.strictEqual(d.accounts.length, 4);
assert.strictEqual(d.txns.length, 3, 'transfers to unknown accounts are dropped');
assert.deepStrictEqual(d.txns.map((x) => x.amt), [1000, 900, 500]);
assert.ok(d.txns[0].t < d.txns[1].t && d.txns[1].t < 24 && d.txns[2].t >= 24, 'step order and in-step order preserved');
assert.strictEqual(d.rings.length, 1); assert.deepStrictEqual(d.rings[0].members.sort(), ['X-1', 'X-2']);
assert.strictEqual(d.byId.get('X-1').ring, d.rings[0].id);
const r = E.run(d, 50); // engine runs unchanged on adapted data
assert.strictEqual(r.scores.size, 4);

// metrics
assert.strictEqual(X.averagePrecision([{ score: 3, label: 1 }, { score: 2, label: 1 }, { score: 1, label: 0 }]), 1);
assert.ok(Math.abs(X.averagePrecision([{ score: 3, label: 0 }, { score: 2, label: 1 }]) - 0.5) < 1e-12);
const m = X.atThreshold([{ score: 60, label: 1 }, { score: 55, label: 0 }, { score: 10, label: 1 }], 50);
assert.deepStrictEqual([m.tp, m.fp, m.fn], [1, 1, 1]); assert.ok(Math.abs(m.f1 - 0.5) < 1e-12);
assert.strictEqual(X.fitAmountScale([1, 2, 3], [10, 20, 30]), 10);

// rendering
assert.ok(X.toHTML(null).includes('external-empty'));
const file = path.join(__dirname, '..', 'public', 'model', 'external.json');
const res = JSON.parse(fs.readFileSync(file, 'utf8'));
const html = X.toHTML(res);
assert.ok(html.includes('external-table') && html.includes('AMLSim'), 'table renders');
assert.ok(res.level === 'account' && res.datasets.length === 3 && res.calibration.dataset.includes('cycles'));
assert.ok(!/<script/i.test(X.toHTML({ ...res, note: '<script>x</script>' })), 'escapes text');
const tr = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'public', 'model', 'external_trained.json'), 'utf8'));
const th = X.trainedHTML(tr, res);
assert.ok(th.includes('Legacy volume rule') && th.includes('cross-validation'), 'trained benchmark renders');
assert.ok(tr.tests.crossValidation.rows.length === 4 && tr.tests.unseenTypology.rows.length === 2);
assert.ok(X.trainedHTML(null).includes('external-empty'));
console.log('external validation module: ok');
