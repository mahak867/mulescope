// Extra rigour on top of the 20-seed test set (seeds 101-120):
//  1. extended held-out check on 100 further seeds (121-220) never used for training, tuning or the threshold,
//     with mean, sample SD and 95% t-interval
//  2. 95% t-intervals for the 20-seed test set
//  3. money-weighted recall: share of rupees flowing into mule accounts that land on a flagged account
//  4. ablation: switch off one reason code at a time (seeds 101-120, rules + GNN, threshold 50)
//  5. scale run: 3 large synthetic graphs (about 11,000 accounts, 160 rings each)
// The threshold is fixed at 50 before any test seed is scored; GNN weights come from seeds 1-40,
// their internal cut-off from seeds 41-50. Writes public/model/rigor.json. Usage: node scripts/rigor_stats.js
const fs = require('fs');
const path = require('path');
const E = require('../public/engine.js');
const R = require('../public/redteam.js');
const GNN = require('../public/model/gnn.json');
const HARD = require('../public/model/gnn_hardened.json');
const TH = 50;
const range = (a, n) => Array.from({ length: n }, (_, i) => a + i);
const T975 = { 2: 4.303, 19: 2.093, 99: 1.984 };
const tcrit = (df) => T975[df] || 1.96 + 2.4 / df;
const stat = (xs) => {
  const n = xs.length;
  const m = xs.reduce((s, x) => s + x, 0) / n;
  const sd = n > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (n - 1)) : 0;
  const h = n > 1 ? (tcrit(n - 1) * sd) / Math.sqrt(n) : 0;
  const r = (v) => +v.toFixed(4);
  return { mean: r(m), sd: r(sd), ci95: [r(Math.max(0, m - h)), r(Math.min(1, m + h))], n };
};
const prf = (ms) => ({ precision: stat(ms.map((x) => x.precision)), recall: stat(ms.map((x) => x.recall)), f1: stat(ms.map((x) => x.f1)) });
// rupees credited to planted mule accounts, and how much of it reached a flagged account
function moneyRecall(d, flagged) {
  const mule = new Set(d.accounts.filter((a) => a.label).map((a) => a.id));
  let tot = 0, hit = 0;
  for (const t of d.txns) if (mule.has(t.dst)) { tot += t.amt; if (flagged.has(t.dst)) hit += t.amt; }
  return tot ? hit / tot : 0;
}

// 1 + 3: extended seeds
const EXT = range(121, 100);
const ext = { gnnL0: [], hardL4: [], rulesL4: [], money: [], moneyVolume: [] };
for (const seed of EXT) {
  const d = E.generate({ seed });
  const a = E.run(d, TH, 'consortium', { gnn: GNN });
  ext.gnnL0.push(a.metrics);
  ext.money.push(moneyRecall(d, a.flagged));
  ext.moneyVolume.push(moneyRecall(d, E.baseline(d, a.scores)));
  const d4 = R.evade(E, d, 4, seed);
  ext.hardL4.push(E.run(d4, TH, 'consortium', { gnn: HARD }).metrics);
  ext.rulesL4.push(E.run(d4, TH, 'consortium').metrics);
}

// 2 + 4: test seeds 101-120
const TEST = range(101, 20);
const CODES = ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'H1'];
const abl = { full: [], noGnn: [] }, ablR = {};
for (const c of CODES) { abl[c] = []; ablR[c] = []; }
const test = { gnnL0: [], hardL4: [] };
for (const seed of TEST) {
  const d = E.generate({ seed });
  const full = E.run(d, TH, 'consortium', { gnn: GNN }).metrics;
  abl.full.push(full); test.gnnL0.push(full);
  abl.noGnn.push(E.run(d, TH, 'consortium').metrics);
  for (const c of CODES) {
    abl[c].push(E.run(d, TH, 'consortium', { gnn: GNN, drop: new Set([c]) }).metrics);
    ablR[c].push(E.run(d, TH, 'consortium', { drop: new Set([c]) }).metrics);
  }
  test.hardL4.push(E.run(R.evade(E, d, 4, seed), TH, 'consortium', { gnn: HARD }).metrics);
}
const mean = (xs, k) => xs.reduce((s, x) => s + x[k], 0) / xs.length;
const sum = (xs) => ({ f1: +mean(xs, 'f1').toFixed(4), precision: +mean(xs, 'precision').toFixed(4), recall: +mean(xs, 'recall').toFixed(4), fp: +mean(xs, 'fp').toFixed(2), hubFP: +mean(xs, 'hubFP').toFixed(2) });
// each row: the model with that one signal switched off, rules only and rules + GNN
const ablation = [{ code: 'none', label: 'Nothing removed', rules: sum(abl.noGnn), gnn: sum(abl.full) }, { code: 'G1', label: 'Graph neural network', rules: null, gnn: sum(abl.noGnn) }, ...CODES.map((c) => ({ code: c, label: E.REASONS[c].label, rules: sum(ablR[c]), gnn: sum(abl[c]) }))];

// 5: scale
const scale = [];
for (const seed of [9001, 9002, 9003]) {
  const d = E.generate({ seed, customers: 9000, merchants: 540, rings: 160 });
  const t0 = Date.now();
  const a = E.run(d, TH, 'consortium', { gnn: GNN });
  const ms = Date.now() - t0;
  scale.push({ seed, accounts: d.accounts.filter((x) => !x.system).length, rings: d.rings.length, txns: d.txns.length, ms, precision: a.metrics.precision, recall: a.metrics.recall, f1: a.metrics.f1, ringsHit: a.metrics.ringsHit });
}
const sAvg = (k) => Math.round(scale.reduce((s, x) => s + x[k], 0) / scale.length);

const res = {
  protocol: 'threshold fixed at 50 before testing; GNN trained on seeds 1-40, cut-off on 41-50; test seeds never used for training or tuning',
  test: { seeds: '101-120', gnnL0: prf(test.gnnL0), hardenedL4: { recall: stat(test.hardL4.map((x) => x.recall)) } },
  extended: { seeds: '121-220', gnnL0: prf(ext.gnnL0), hardenedL4: { recall: stat(ext.hardL4.map((x) => x.recall)) }, rulesL4: { recall: stat(ext.rulesL4.map((x) => x.recall)) }, moneyRecall: stat(ext.money), moneyRecallVolume: stat(ext.moneyVolume) },
  ablation,
  scale: { runs: scale, accounts: sAvg('accounts'), rings: sAvg('rings'), txns: sAvg('txns'), ms: sAvg('ms'), precision: stat(scale.map((x) => x.precision)), recall: stat(scale.map((x) => x.recall)), f1: stat(scale.map((x) => x.f1)) },
  generated: 'node scripts/rigor_stats.js',
};
fs.writeFileSync(path.join(__dirname, '..', 'public/model/rigor.json'), JSON.stringify(res, null, 2) + '\n');
const p = (s) => `${(s.mean * 100).toFixed(1)} [${(s.ci95[0] * 100).toFixed(1)}, ${(s.ci95[1] * 100).toFixed(1)}]`;
console.log('test 20  P', p(res.test.gnnL0.precision), 'R', p(res.test.gnnL0.recall), 'F1', p(res.test.gnnL0.f1));
console.log('ext 100  P', p(res.extended.gnnL0.precision), 'R', p(res.extended.gnnL0.recall), 'F1', p(res.extended.gnnL0.f1));
console.log('ext L4 hardened R', p(res.extended.hardenedL4.recall), 'rules R', p(res.extended.rulesL4.recall));
console.log('money recall', p(res.extended.moneyRecall), 'volume rule', p(res.extended.moneyRecallVolume));
const q = (x) => (x ? `F1 ${(x.f1 * 100).toFixed(1)} P ${(x.precision * 100).toFixed(1)} R ${(x.recall * 100).toFixed(1)} hubFP ${x.hubFP}` : '-');
for (const a of ablation) console.log('ablate', a.code.padEnd(4), 'rules', q(a.rules), '| +gnn', q(a.gnn));
console.log('scale', res.scale.accounts, 'acc', res.scale.rings, 'rings', res.scale.txns, 'tx', res.scale.ms, 'ms', 'P', p(res.scale.precision), 'R', p(res.scale.recall));
