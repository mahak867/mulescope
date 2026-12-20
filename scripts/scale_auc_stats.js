// Read-only on engine, generator and models. Writes public/model/scale.json:
//  1. a 50,000-account scale run (rules + GraphSAGE, one consortium graph, threshold 50)
//  2. ROC-AUC (rank-based, ties count half) for rules + GNN on the same 120 unseen seeds as average precision (101-220)
// Usage: node --max-old-space-size=6000 scripts/scale_auc_stats.js
const fs = require('fs');
const path = require('path');
const E = require('../public/engine.js');
const GNN = require('../public/model/gnn.json');
const TH = 50;
const T975 = { 19: 2.093, 99: 1.984, 119: 1.98 };
const stat = (xs, seeds) => {
  const n = xs.length, m = xs.reduce((s, x) => s + x, 0) / n;
  const sd = Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (n - 1));
  const h = ((T975[n - 1] || 1.98) * sd) / Math.sqrt(n);
  const r = (v) => +v.toFixed(4);
  return { seeds, mean: r(m), sd: r(sd), ci95: [r(Math.max(0, m - h)), r(Math.min(1, m + h))], n };
};
function rocAuc(d, scores) {
  const rows = [...scores.values()].map((s) => ({ y: d.byId.get(s.id).label ? 1 : 0, s: s.score })).sort((a, b) => a.s - b.s);
  let rank = 0, sumPos = 0, P = 0, i = 0;
  while (i < rows.length) {
    let j = i; while (j < rows.length && rows[j].s === rows[i].s) j++;
    const avg = (i + 1 + j) / 2; // average rank for ties
    for (let k = i; k < j; k++) if (rows[k].y) { sumPos += avg; P++; }
    i = j;
  }
  const N = rows.length - P;
  return P && N ? (sumPos - (P * (P + 1)) / 2) / (P * N) : 0;
}
const t0 = Date.now();
const big = (() => {
  const seed = 9101;
  const d = E.generate({ seed, customers: 40000, merchants: 2400, rings: 714 });
  const t = Date.now();
  const r = E.run(d, TH, 'consortium', { gnn: GNN });
  const ms = Date.now() - t;
  const m = r.metrics;
  return { seed, accounts: d.accounts.filter((x) => !x.system).length, rings: d.rings.length, ringsHit: m.ringsHit, txns: d.txns.length, ms, precision: +m.precision.toFixed(4), recall: +m.recall.toFixed(4), f1: +m.f1.toFixed(4), fp: m.fp, hubFP: m.hubFP };
})();
console.log('big', big);
const aucT = [], aucX = [];
for (let seed = 101; seed <= 220; seed++) {
  const d = E.generate({ seed });
  (seed <= 120 ? aucT : aucX).push(rocAuc(d, E.run(d, TH, 'consortium', { gnn: GNN }).scores));
}
const out = {
  description: 'Large-scale run and ROC-AUC. Read-only on engine, generator and models.',
  big,
  rocAuc: { model: 'rules + GraphSAGE', test: stat(aucT, '101-120'), extended: stat(aucX, '121-220'), all: stat(aucT.concat(aucX), '101-220') },
  generatedMs: Date.now() - t0,
};
fs.writeFileSync(path.join(__dirname, '../public/model/scale.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out.rocAuc));
