// Per-seed spread on the 20 held-out datasets (seeds 101-120, threshold 50, consortium scope).
// For Rules, Rules + GNN and Hardened, at red-team levels L0-L4: mean and standard deviation of
// precision, recall and F1 across seeds, plus single-bank vs consortium ring mapping.
// Writes public/model/heldout.json. Usage: node scripts/heldout_stats.js
const fs = require('fs');
const path = require('path');
const E = require('../public/engine.js');
const R = require('../public/redteam.js');
const root = path.join(__dirname, '..');
const GNN = require('../public/model/gnn.json');
const HARD = require('../public/model/gnn_hardened.json');
const SEEDS = Array.from({ length: 20 }, (_, i) => 101 + i);
const TH = 50;
const models = { rules: null, 'rules+gnn': GNN, hardened: HARD };

const ms = (xs) => {
  const m = xs.reduce((s, x) => s + x, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
  return [+m.toFixed(4), +sd.toFixed(4)];
};
const acc = {};
const ring = { bank: [], consortium: [] };
for (const seed of SEEDS) {
  const base = E.generate({ seed });
  ring.bank.push(E.run(base, TH, 'bank').metrics.ringMapping);
  ring.consortium.push(E.run(base, TH, 'consortium').metrics.ringMapping);
  for (const L of [0, 1, 2, 3, 4]) {
    const d = R.evade(E, base, L, seed);
    for (const [n, m] of Object.entries(models)) {
      const r = E.run(d, TH, 'consortium', m ? { gnn: m } : {}).metrics;
      ((acc[L] ||= {})[n] ||= []).push(r);
    }
  }
}
const levels = [0, 1, 2, 3, 4].map((L) => {
  const out = { level: L, label: R.LEVELS[L].label };
  for (const n of Object.keys(models)) {
    const xs = acc[L][n];
    out[n] = { precision: ms(xs.map((x) => x.precision)), recall: ms(xs.map((x) => x.recall)), f1: ms(xs.map((x) => x.f1)) };
  }
  return out;
});
const res = { seeds: '101-120', nSeeds: SEEDS.length, threshold: TH, stat: 'mean and sample standard deviation across seeds', levels, ringMapping: { bank: ms(ring.bank), consortium: ms(ring.consortium) }, generated: 'node scripts/heldout_stats.js' };
fs.writeFileSync(path.join(root, 'public/model/heldout.json'), JSON.stringify(res, null, 2) + '\n');
const f = ([m, s]) => `${(m * 100).toFixed(1)}±${(s * 100).toFixed(1)}`;
for (const r of levels) console.log(`L${r.level} ` + Object.keys(models).map((n) => `${n} P ${f(r[n].precision)} R ${f(r[n].recall)} F1 ${f(r[n].f1)}`).join(' | '));
console.log('ring mapping bank', f(res.ringMapping.bank), 'consortium', f(res.ringMapping.consortium));
