// Label-blind gate: the detector (rules + GraphSAGE, consortium and single-bank) must give identical
// scores when every ground-truth field is wiped. Only evaluate() may read the hidden labels.
const assert = require('assert');
const E = require('../public/engine.js');
const models = {
  consortium: require('../public/model/gnn.json'),
  bank: require('../public/model/gnn-bank.json'),
  hardened: require('../public/model/gnn_hardened.json'),
};

const { blind, check } = require('../public/blind.js');

function same(a, b, tag) {
  assert.strictEqual(a.size, b.size, `${tag}: account count differs`);
  for (const [id, s] of a) {
    const t = b.get(id);
    assert.ok(t, `${tag}: ${id} missing in blind run`);
    assert.strictEqual(t.score, s.score, `${tag}: ${id} score changed when labels were hidden`);
    assert.deepStrictEqual(t.reasons.map((r) => r.code), s.reasons.map((r) => r.code), `${tag}: ${id} reasons changed`);
  }
}

let checked = 0;
for (const seed of [2029, 501, 777, 9001]) {
  const d = E.generate({ seed });
  const db = blind(d);
  assert.ok(db.accounts.every((a) => a.system || (a.label === 0 && a.ring === null && a.kind === 'account')), 'blind copy still holds truth');
  for (const scope of ['consortium', 'bank']) {
    same(E.score(d, scope), E.score(db, scope), `seed ${seed} rules ${scope}`);
    const gnn = scope === 'bank' ? models.bank : models.consortium;
    same(E.run(d, 50, scope, { gnn }).scores, E.run(db, 50, scope, { gnn }).scores, `seed ${seed} gnn ${scope}`);
    checked += d.accounts.length;
  }
  same(E.run(d, 50, 'consortium', { gnn: models.hardened }).scores, E.run(db, 50, 'consortium', { gnn: models.hardened }).scores, `seed ${seed} hardened`);
}
// and the evaluator really does depend on the labels (so the test above is meaningful)
const d = E.generate({ seed: 2029 });
const r = E.run(d, 50);
assert.ok(E.evaluate(blind(d), r.flagged).tp === 0 && r.metrics.tp > 0, 'evaluate() should be the only reader of labels');
const c = check(E, d, 50, 'consortium', { gnn: models.consortium });
assert.strictEqual(c.changed, 0, 'browser check must agree');
console.log(`label-blind: scores and reasons identical with all labels wiped (4 seeds, rules + GraphSAGE + hardened, ${checked} account scorings)`);
// published large-scale + ROC-AUC numbers stay consistent
const sc = require('../public/model/scale.json');
assert.ok(sc.big.accounts >= 50000 && sc.big.ringsHit === sc.big.rings && sc.big.hubFP === 0, 'scale.json big run');
assert.ok(sc.rocAuc.all.n === 120 && sc.rocAuc.all.mean >= 0.99, 'scale.json ROC-AUC');
