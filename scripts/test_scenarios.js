// Scenario presets: injected mules are caught, the legitimate payroll hub is not, and the base data stays deterministic.
const assert = require('assert');
const E = require('../public/engine.js');
const S = require('../public/scenarios.js');
const GNN = require('../public/model/gnn.json');

const SEEDS = [2029, 7, 42];
const TH = 50;
const clone = (d) => {
  const c = {
    seed: d.seed,
    accounts: d.accounts.map((a) => ({ ...a })),
    txns: d.txns.map((x) => ({ ...x })),
    rings: d.rings.map((r) => ({ ...r, members: r.members.slice() })),
    banks: d.banks, hours: d.hours,
  };
  c.byId = new Map(c.accounts.map((a) => [a.id, a]));
  return c;
};
const metricKeys = ['tp', 'fp', 'fn', 'tn', 'precision', 'recall', 'f1', 'ringsHit', 'rings'];
const pick = (m) => Object.fromEntries(metricKeys.map((k) => [k, m[k]]));

assert.ok(Array.isArray(S.LIST) && S.LIST.length === 3, 'three presets listed');
const rows = [];
const reasonTally = {};
let ok = true;

for (const seed of SEEDS) {
  // determinism: same seed -> identical base data, and injecting into a copy leaves the original untouched
  const base = E.generate({ seed });
  const again = E.generate({ seed });
  assert.deepStrictEqual(again.accounts, base.accounts, `seed ${seed}: accounts must be deterministic`);
  assert.deepStrictEqual(again.txns, base.txns, `seed ${seed}: txns must be deterministic`);
  const baseRun = { rules: E.run(base, TH, 'consortium'), gnn: E.run(base, TH, 'consortium', { gnn: GNN }) };
  const baseMetrics = { rules: pick(baseRun.rules.metrics), gnn: pick(baseRun.gnn.metrics) };

  for (const { key } of S.LIST) {
    const d = clone(base);
    const ringsBefore = d.rings.length;
    const inj = S.inject(d, key, seed * 13 + 1);
    // same seed -> same injection
    const d2 = clone(base);
    const inj2 = S.inject(d2, key, seed * 13 + 1);
    assert.deepStrictEqual(inj2.newIds, inj.newIds, `${key}: injection must be seeded`);
    assert.deepStrictEqual(d2.txns, d.txns, `${key}: injected txns must be seeded`);
    // shape checks
    for (const id of inj.newIds) assert.ok(/^[A-Z]{3}-\d{4}$/.test(id) && d.byId.get(id), `${key}: bad id ${id}`);
    assert.strictEqual(new Set(d.accounts.map((a) => a.id)).size, d.accounts.length, `${key}: ids unique`);
    d.txns.forEach((x, i) => assert.strictEqual(x.id, i, `${key}: txn ids sequential`));
    for (const tid of inj.newTxnIds) {
      const x = d.txns[tid];
      assert.ok(x.t >= 0 && x.t <= E.HOURS && Number.isInteger(x.amt), `${key}: txn ${tid} out of range`);
      assert.strictEqual(x.ch, x.amt >= 200000 ? 'NEFT' : x.amt >= 100000 ? 'IMPS' : 'UPI', `${key}: channel rule`);
    }
    const mules = inj.newIds.filter((id) => d.byId.get(id).label === 1);
    if (inj.expectFlag) {
      assert.strictEqual(d.rings.length, ringsBefore + 1, `${key}: ring registered`);
      const ring = d.rings[d.rings.length - 1];
      assert.deepStrictEqual(ring.members.slice().sort(), mules.slice().sort(), `${key}: ring members = new mules`);
    } else assert.strictEqual(d.rings.length, ringsBefore, `${key}: legit hub registers no ring`);

    for (const model of ['rules', 'gnn']) {
      const t0 = process.hrtime.bigint();
      const r = E.run(d, TH, 'consortium', model === 'gnn' ? { gnn: GNN } : {});
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      const caught = mules.filter((id) => r.flagged.has(id)).length;
      const focusFlagged = r.flagged.has(inj.focusId);
      const naive = E.baseline(d, r.scores).has(inj.focusId);
      if (!inj.expectFlag) assert.ok(naive, `${key}: the hub should trip the naive volume rule`);
      // flags that changed on accounts that existed before the injection
      let newFP = 0;
      for (const a of base.accounts) if (!a.system && !a.label && r.flagged.has(a.id) && !baseRun[model].flagged.has(a.id)) newFP++;
      const top = {};
      for (const id of inj.expectFlag ? mules : [inj.focusId]) for (const x of r.scores.get(id).reasons) if (x.pts > 0) top[x.code] = (top[x.code] || 0) + 1;
      const tk = key + '|' + model;
      reasonTally[tk] = reasonTally[tk] || {};
      for (const [k, v] of Object.entries(top)) reasonTally[tk][k] = (reasonTally[tk][k] || 0) + v;
      const recall = mules.length ? caught / mules.length : null;
      let pass = true;
      if (model === 'gnn') pass = inj.expectFlag ? recall >= 0.9 : !focusFlagged;
      if (model === 'rules' && !inj.expectFlag) pass = !focusFlagged;
      if (!pass) ok = false;
      rows.push({ seed, key, model, newIds: inj.newIds.length, mules: mules.length, caught, recall, hubFlagged: inj.expectFlag ? '-' : focusFlagged ? 'YES' : 'no', focusScore: r.scores.get(inj.focusId).score, naive: naive ? 'yes' : 'no', newFP, ms, pass });
    }
  }
  // base metrics untouched by injecting into copies
  assert.deepStrictEqual(pick(E.run(base, TH, 'consortium').metrics), baseMetrics.rules, `seed ${seed}: base rules metrics changed`);
  assert.deepStrictEqual(pick(E.run(base, TH, 'consortium', { gnn: GNN }).metrics), baseMetrics.gnn, `seed ${seed}: base GNN metrics changed`);
  console.log(`seed ${seed}: base rules P ${baseMetrics.rules.precision.toFixed(3)} R ${baseMetrics.rules.recall.toFixed(3)} | +GNN P ${baseMetrics.gnn.precision.toFixed(3)} R ${baseMetrics.gnn.recall.toFixed(3)} (deterministic, unchanged)`);
}

const pad = (s, n) => String(s).padEnd(n);
console.log('\n' + ['seed', 'preset', 'model', 'new', 'mules', 'caught', 'recall', 'hub flagged', 'naive', 'focus', 'newFP', 'ms', 'ok'].map((h, i) => pad(h, [6, 16, 7, 5, 6, 7, 7, 12, 6, 6, 6, 7, 3][i])).join(''));
for (const r of rows) {
  console.log([r.seed, r.key, r.model, r.newIds, r.mules, r.caught, r.recall == null ? '-' : (r.recall * 100).toFixed(0) + '%', r.hubFlagged, r.naive, r.focusScore, r.newFP, r.ms.toFixed(0), r.pass ? 'ok' : 'FAIL']
    .map((v, i) => pad(v, [6, 16, 7, 5, 6, 7, 7, 12, 6, 6, 6, 7, 3][i])).join(''));
}
console.log('\ntop reason codes (count over all seeds):');
for (const [k, t] of Object.entries(reasonTally)) console.log(`  ${pad(k, 22)} ${Object.entries(t).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([c, n]) => `${c}:${n}`).join(' ')}`);
assert.ok(ok, 'scenario targets not met (see FAIL rows)');
console.log('\nscenario tests passed');
