// Evaluate MuleScope across many synthetic seeds (rules were tuned on seed 2029 only).
const E = require('../public/engine.js');
const th = Number(process.env.TH || 50);
const seeds = process.argv[2] ? process.argv[2].split(',').map(Number) : Array.from({ length: 20 }, (_, i) => 101 + i);
const rows = [];
for (const seed of seeds) {
  const d = E.generate({ seed });
  const r = E.run(d, th);
  rows.push({ seed, accts: d.accounts.filter(a => !a.system).length, txns: d.txns.length, mules: d.accounts.filter(a => a.label).length, ...r.metrics, base: r.baseline });
}
const mean = (k, f = (x) => x[k]) => rows.reduce((s, x) => s + f(x), 0) / rows.length;
const sd = (k, f = (x) => x[k]) => { const m = mean(k, f); return Math.sqrt(rows.reduce((s, x) => s + (f(x) - m) ** 2, 0) / rows.length); };
for (const x of rows) console.log(`seed ${x.seed}: P=${x.precision.toFixed(3)} R=${x.recall.toFixed(3)} F1=${x.f1.toFixed(3)} FP=${x.fp} hubFP=${x.hubFP} rings=${x.ringsHit}/${x.rings} | baseline P=${x.base.precision.toFixed(3)} R=${x.base.recall.toFixed(3)} FP=${x.base.fp} hubFP=${x.base.hubFP}`);
const summary = {
  seeds: rows.length, threshold: th,
  precision: [mean('precision'), sd('precision')], recall: [mean('recall'), sd('recall')], f1: [mean('f1'), sd('f1')],
  fp: mean('fp'), hubFP: mean('hubFP'), fpr: mean('fpr'), ringsHit: mean('ringsHit') / mean('rings'),
  baseline: { precision: mean('x', x => x.base.precision), recall: mean('x', x => x.base.recall), fp: mean('x', x => x.base.fp), hubFP: mean('x', x => x.base.hubFP) },
  accounts: mean('accts'), txns: mean('txns'), mules: mean('mules'),
};
console.log(JSON.stringify(summary, null, 2));
if (process.env.CI && (summary.precision[0] < 0.8 || summary.recall[0] < 0.8)) { console.error('Quality gate failed'); process.exit(1); }
// single-bank vs consortium comparison
let b = { p: 0, r: 0, m: 0, c: 0, rm: 0, cm: 0 };
for (const seed of seeds) {
  const d = E.generate({ seed });
  const rb = E.run(d, th, 'bank'), rc = E.run(d, th, 'consortium');
  b.p += rb.metrics.precision; b.r += rb.metrics.recall; b.m += rb.metrics.ringMapping;
  b.c += rc.metrics.recall; b.cm += rc.metrics.ringMapping;
}
const n = seeds.length;
console.log(JSON.stringify({ singleBank: { precision: b.p / n, recall: b.r / n, ringMapping: b.m / n }, consortium: { recall: b.c / n, ringMapping: b.cm / n } }, null, 2));
