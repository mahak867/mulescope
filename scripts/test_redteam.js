// Red-team module: evasion touches planted rings only, is deterministic and pure, each tactic does what it says,
// the base numbers stay put, and the saved benchmark / HTML render are well formed.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const E = require('../public/engine.js');
const R = require('../public/redteam.js');
const GNN = require('../public/model/gnn.json');

const RING_NOTES = new Set(['victim payment', 'transfer', 'atm', 'wallet top-up', 'cash deposit', 'fake invoice']);
const key = (x) => `${x.src}>${x.dst}|${x.amt}|${x.t}|${x.note}`;

// base numbers unchanged (seed 2029, threshold 50, live GNN)
const base = E.generate({ seed: 2029 });
const r0 = E.run(base, 50, 'consortium', { gnn: GNN });
assert.strictEqual(base.accounts.filter((a) => !a.system).length, 612);
assert.strictEqual(r0.metrics.flagged, 64);
assert.strictEqual(r0.metrics.ringsHit, 8);
assert.strictEqual(r0.metrics.precision.toFixed(3), '0.953');
assert.strictEqual(r0.metrics.recall, 1);

for (const seed of [2029, 7, 104]) {
  const d = E.generate({ seed });
  const snap = d.txns.map(key).join('\n');
  const mules = new Set(d.rings.flatMap((r) => r.members));
  const normal = d.accounts.filter((a) => !mules.has(a.id));
  const normalTx = d.txns.filter((x) => !mules.has(x.src) && !mules.has(x.dst)).map(key).sort().join('\n');
  for (let L = 0; L <= 4; L++) {
    const e = R.evade(E, d, L, seed);
    assert.strictEqual(d.txns.map(key).join('\n'), snap, `L${L}: input must not be mutated`);
    assert.strictEqual(R.evade(E, d, L, seed).txns.map(key).join('\n'), e.txns.map(key).join('\n'), `L${L}: deterministic`);
    // normal accounts and their mutual transactions untouched; labels and ring sizes preserved
    for (const a of normal) { const b = e.byId.get(a.id); assert.ok(b && b.label === a.label && b.bank === a.bank && b.age === a.age && b.kind === a.kind, `L${L}: normal ${a.id} unchanged`); }
    const emules = new Set(e.rings.flatMap((r) => r.members));
    assert.strictEqual(e.txns.filter((x) => !emules.has(x.src) && !emules.has(x.dst)).map(key).sort().join('\n'), normalTx, `L${L}: normal-to-normal txns unchanged`);
    assert.strictEqual(e.accounts.filter((a) => a.label).length, d.accounts.filter((a) => a.label).length, `L${L}: label count`);
    assert.deepStrictEqual(e.rings.map((r) => r.members.length), d.rings.map((r) => r.members.length), `L${L}: ring sizes`);
    for (const m of emules) assert.ok(e.byId.get(m).label === 1, `L${L}: ring member ${m} still labelled`);
    e.txns.forEach((x, i) => { assert.strictEqual(x.id, i); assert.ok(e.byId.get(x.src) && e.byId.get(x.dst), `L${L}: txn endpoints exist`); });
    const ringTx = e.txns.filter((x) => RING_NOTES.has(x.note) && (emules.has(x.src) || emules.has(x.dst)));
    const active = (dd, m) => dd.txns.some((x) => RING_NOTES.has(x.note) && (x.src === m || x.dst === m));
    d.rings.forEach((r, i) => r.members.forEach((m, j) => { if (active(d, m)) assert.ok(active(e, e.rings[i].members[j]), `L${L}: ${m} still moves ring money`); }));
    if (L === 0) assert.strictEqual(e.txns.map(key).join('\n'), snap, 'L0 is an exact copy');
    if (L === 1) {
      const big = Math.max(...d.txns.filter((x) => RING_NOTES.has(x.note)).map((x) => x.amt));
      const over = ringTx.filter((x) => x.amt >= 10000);
      assert.ok(over.every((x) => x.amt <= Math.ceil((big / 60) * 1.15)), 'L1: only payments too big for 60 pieces keep pieces of 10,000+');
      assert.ok(over.length / ringTx.length < 0.05, 'L1: ring pieces under 10,000');
    }
    if (L === 2) {
      const group = (list) => { const g = new Map(); for (const x of list) { const k = `${x.src}>${x.dst}|${x.amt}|${x.note}`; if (!g.has(k)) g.set(k, []); g.get(k).push(x.t); } for (const v of g.values()) v.sort((p, q) => p - q); return g; };
      const before = group(d.txns.filter((x) => RING_NOTES.has(x.note) && mules.has(x.src)));
      const after = group(ringTx.filter((x) => emules.has(x.src)));
      let moved = 0;
      for (const [k, ts] of before) { const ns = after.get(k); assert.ok(ns && ns.length === ts.length, 'L2: same transfers'); ts.forEach((t, i) => { assert.ok(ns[i] - t >= 26 - 0.02, 'L2: delayed by at least 26h'); moved++; }); }
      assert.ok(moved > 50, 'L2: mule outflows were delayed');
    }
    if (L === 3) for (const m of emules) assert.ok(e.txns.filter((x) => x.src === m && x.note === 'purchase').length >= 12, 'L3: everyday spending');
    if (L === 4) {
      const lay = (dd) => dd.rings.filter((r) => r.type === 'layering').reduce((s, r) => s + dd.txns.filter((x) => x.note === 'transfer' && r.members.includes(x.src) && r.members.includes(x.dst)).length, 0);
      const h = R.evade(E, d, 4, seed, { only: ['hops'] });
      assert.ok(lay(h) < lay(d), 'hops tactic: fewer layering transfers');
      const b = R.evade(E, d, 4, seed, { only: ['bank'] });
      const cross = (dd) => { const ms = new Set(dd.rings.flatMap((r) => r.members)); const t = dd.txns.filter((x) => x.note === 'transfer' && ms.has(x.src) && ms.has(x.dst)); return t.filter((x) => dd.byId.get(x.src).bank !== dd.byId.get(x.dst).bank).length / t.length; };
      assert.ok(cross(b) < cross(d), 'bank tactic: fewer cross-bank ring transfers');
    }
  }
}

// a quick held-out check: the hardened model recovers what evasion hides from the live blend
const hardPath = path.join(__dirname, '../public/model/gnn_hardened.json');
if (fs.existsSync(hardPath)) {
  const HARD = JSON.parse(fs.readFileSync(hardPath, 'utf8'));
  const q = R.measure(E, { 'rules+gnn': GNN, hardened: HARD }, [101, 102], 50, [0, 4]);
  console.log('seeds 101-102 recall L0/L4: live', q.levels.map((r) => r['rules+gnn'].recall), 'hardened', q.levels.map((r) => r.hardened.recall));
  assert.ok(q.levels[1].hardened.recall > q.levels[1]['rules+gnn'].recall + 0.5, 'hardened GNN should withstand level 4');
}

// saved benchmark and render
const res = JSON.parse(fs.readFileSync(path.join(__dirname, '../public/model/redteam.json'), 'utf8'));
assert.deepStrictEqual(res.levels.map((r) => r.level), [0, 1, 2, 3, 4]);
for (const r of res.levels) for (const m of res.models) for (const k of ['precision', 'recall', 'f1']) assert.ok(r[m][k] >= 0 && r[m][k] <= 1, `${m} ${k}`);
const html = R.toHTML(res);
assert.ok(html.includes('<table class="redteam-table"') && html.includes('<svg class="redteam-chart"') && html.includes('L4 All combined'));
assert.ok(R.toHTML(null).includes('redteam-empty'));
console.log('red-team tests passed');
