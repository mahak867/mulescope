// Hardened mode: default numbers stay put, model choice per mode/scope is right, and on the strongest
// red-team level the hardened GraphSAGE keeps catching mules the default model misses.
const assert = require('assert');
const E = require('../public/engine.js');
const R = require('../public/redteam.js');
const HZ = require('../public/hardened.js');
const models = {
  consortium: require('../public/model/gnn.json'),
  bank: require('../public/model/gnn-bank.json'),
  hardened: require('../public/model/gnn_hardened.json'),
};

// model choice
assert.strictEqual(HZ.pickModel(models, 'rules', 'consortium').model, null);
assert.strictEqual(HZ.pickModel(models, 'gnn', 'consortium').model, models.consortium);
assert.strictEqual(HZ.pickModel(models, 'gnn', 'bank').model, models.bank);
assert.strictEqual(HZ.pickModel(models, 'hardened', 'consortium').model, models.hardened);
const fb = HZ.pickModel(models, 'hardened', 'bank');
assert.ok(fb.model === models.bank && fb.fallback, 'single bank falls back to the single-bank model');
assert.strictEqual(HZ.pickModel(null, 'gnn', 'consortium').model, null);

// seed 2029 untouched: default view (Rules + GNN, consortium, threshold 50) unchanged
const base = E.generate({ seed: 2029 });
const snap = JSON.stringify(base.txns);
const cmp0 = HZ.compare(E, base, models, 50);
const g0 = cmp0.by.gnn, h0 = cmp0.by.hardened, r0 = cmp0.by.rules;
assert.strictEqual(base.accounts.filter((a) => !a.system).length, 612);
assert.strictEqual(base.txns.length, 13345);
assert.strictEqual(g0.flagged, 64);
assert.strictEqual(g0.precision.toFixed(3), '0.953');
assert.strictEqual(g0.recall, 1);
assert.strictEqual(g0.fp, 3);
assert.strictEqual(`${g0.ringsHit}/${g0.rings}`, '8/8');
// hardened costs nothing on normal data
assert.ok(h0.recall >= g0.recall && h0.fp <= g0.fp, 'hardened is no worse on unaltered data');
// reused runs give identical numbers to fresh ones
const known = { gnn: E.run(base, 50, 'consortium', { gnn: models.consortium }), rules: E.run(base, 50, 'consortium', {}) };
assert.deepStrictEqual(HZ.compare(E, base, models, 50, known).rows, cmp0.rows);
console.log('seed 2029 L0  rules   P', (r0.precision * 100).toFixed(1), 'R', (r0.recall * 100).toFixed(1), 'caught', `${r0.caught}/${r0.mules}`, 'FP', r0.fp, 'rings', `${r0.ringsHit}/${r0.rings}`);
console.log('seed 2029 L0  default P', (g0.precision * 100).toFixed(1), 'R', (g0.recall * 100).toFixed(1), 'caught', `${g0.caught}/${g0.mules}`, 'FP', g0.fp, 'rings', `${g0.ringsHit}/${g0.rings}`);
console.log('seed 2029 L0  hardened P', (h0.precision * 100).toFixed(1), 'R', (h0.recall * 100).toFixed(1), 'caught', `${h0.caught}/${h0.mules}`, 'FP', h0.fp, 'rings', `${h0.ringsHit}/${h0.rings}`);

// strongest evasion level on the same data
const top = R.LEVELS[R.LEVELS.length - 1].level;
const ev = HZ.redteam(R, E, base, top, 2029);
assert.strictEqual(JSON.stringify(base.txns), snap, 'red team must not mutate the original');
assert.strictEqual(ev.redteam.level, top);
assert.strictEqual(JSON.stringify(HZ.redteam(R, E, base, top, 2029).txns), JSON.stringify(ev.txns), 'fixed seed: deterministic');
const cmp4 = HZ.compare(E, ev, models, 50);
const g4 = cmp4.by.gnn, h4 = cmp4.by.hardened, r4 = cmp4.by.rules;
console.log(`seed 2029 L${top}  rules   P`, (r4.precision * 100).toFixed(1), 'R', (r4.recall * 100).toFixed(1), 'caught', `${r4.caught}/${r4.mules}`, 'FP', r4.fp, 'rings', `${r4.ringsHit}/${r4.rings}`);
console.log(`seed 2029 L${top}  default P`, (g4.precision * 100).toFixed(1), 'R', (g4.recall * 100).toFixed(1), 'caught', `${g4.caught}/${g4.mules}`, 'FP', g4.fp, 'rings', `${g4.ringsHit}/${g4.rings}`);
console.log(`seed 2029 L${top}  hardened P`, (h4.precision * 100).toFixed(1), 'R', (h4.recall * 100).toFixed(1), 'caught', `${h4.caught}/${h4.mules}`, 'FP', h4.fp, 'rings', `${h4.ringsHit}/${h4.rings}`);
assert.ok(h4.recall > g4.recall + 0.5, 'hardened recall far above rules + GNN at the strongest level');
assert.ok(h4.recall >= 0.9 && h4.precision >= 0.85, 'hardened stays accurate under full evasion');

// rendering
const html0 = HZ.toHTML(cmp0, { current: 'gnn' });
assert.ok(html0.includes('hz-table') && html0.includes('costs nothing') && html0.includes('Mules caught') && html0.includes('Rings hit'));
const html4 = HZ.toHTML(cmp4, { redteam: ev.redteam, current: 'hardened' });
assert.ok(html4.includes('Red team active') && html4.includes(`L${top}`));
assert.ok(HZ.toHTML(null).includes('empty'));
assert.strictEqual(HZ.compare(E, { ...base, unlabeled: true }, models, 50), null);
console.log('hardened tests passed');
