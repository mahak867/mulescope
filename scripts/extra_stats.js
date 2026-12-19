// Three extra measurements, read-only on the engine, generator and models (nothing is retrained or re-tuned):
//  1. time to detect: replay each 30-day timeline every 6h (rules, as in the cash-out replay) and record, per planted
//     mule, the hours from its first laundered transfer to its first alert, plus the share of mules flagged within 6h, 24h, 3 days,
//     7 days and 30 days of that transfer
//  2. false alarms by group: rules + GNN at threshold 50 on seeds 101-120, innocent accounts only, split by bank,
//     account age and account type
//  3. average precision (area under the precision-recall curve, rank-based, ties broken against us) for rules + GNN on seeds 101-220
// Writes public/model/extra.json. Usage: node scripts/extra_stats.js
const fs = require('fs');
const path = require('path');
const E = require('../public/engine.js');
const C = require('../public/cashout.js');
const GNN = require('../public/model/gnn.json');
const TH = 50;
const range = (a, n) => Array.from({ length: n }, (_, i) => a + i);
const T975 = { 19: 2.093, 119: 1.98 };
const stat = (xs) => {
  const n = xs.length, m = xs.reduce((s, x) => s + x, 0) / n;
  const sd = n > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (n - 1)) : 0;
  const h = n > 1 ? ((T975[n - 1] || 1.98) * sd) / Math.sqrt(n) : 0;
  const r = (v) => +v.toFixed(4);
  return { mean: r(m), sd: r(sd), ci95: [r(Math.max(0, m - h)), r(Math.min(1, m + h))], n };
};
const median = (a) => { const s = a.slice().sort((x, y) => x - y); if (!s.length) return null; const k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
const quant = (a, q) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : null; };
const COVER = new Set(['salary', 'p2p', 'purchase']);
const t0 = Date.now();

// ---- 1. time to detect per mule ----
const CHECK = [6, 24, 72, 168, 720]; // hours since the mule's first laundered transfer
const TEST = range(101, 20);
const hours = [], hoursLegacy = [];
const byHour = CHECK.map(() => ({ ours: 0, legacy: 0 }));
let mules = 0;
for (const seed of TEST) {
  const d = E.generate({ seed });
  const rp = C.replay(E, d, { threshold: TH, step: 6 });
  const start = new Map();
  for (const x of d.txns) {
    if (COVER.has(x.note)) continue;
    for (const id of [x.src, x.dst]) { const a = d.byId.get(id); if (a && a.label && !start.has(id)) start.set(id, x.t); }
  }
  for (const r of d.rings) for (const m of r.members) {
    mules++;
    const s = start.has(m) ? start.get(m) : 0;
    const f = rp.first.get(m), b = rp.firstBase.get(m);
    if (f != null) hours.push(Math.max(0, f - s));
    if (b != null) hoursLegacy.push(Math.max(0, b - s));
    CHECK.forEach((h, i) => { if (f != null && f - s <= h) byHour[i].ours++; if (b != null && b - s <= h) byHour[i].legacy++; });
  }
  console.log(`timing seed ${seed}: ${rp.first.size}/${[...d.rings].reduce((s, r) => s + r.members.length, 0)} mules flagged`);
}
const timing = {
  seeds: '101-120', step: 6, model: 'rules (streaming)', mules,
  flagged: hours.length, medianHours: median(hours), p90Hours: quant(hours, 0.9),
  within24h: hours.filter((h) => h <= 24).length / mules, within72h: hours.filter((h) => h <= 72).length / mules,
  legacy: { flagged: hoursLegacy.length, medianHours: median(hoursLegacy), within24h: hoursLegacy.filter((h) => h <= 24).length / mules, within72h: hoursLegacy.filter((h) => h <= 72).length / mules },
  checkpoints: CHECK.map((h, i) => ({ hours: h, recall: +(byHour[i].ours / mules).toFixed(4), legacy: +(byHour[i].legacy / mules).toFixed(4) })),
};

// ---- 2. false alarms by group, 3. average precision ----
function ageBand(a) { return a.age < 180 ? 'Under 6 months' : a.age < 730 ? '6 months to 2 years' : 'Over 2 years'; }
const KIND = { customer: 'Personal', business: 'Business', merchant: 'Merchant', payroll: 'Payroll', biller: 'Biller' };
const groups = { bank: {}, age: {}, kind: {} };
const add = (g, k, fp) => { const o = g[k] || (g[k] = { n: 0, fp: 0 }); o.n++; if (fp) o.fp++; };
function averagePrecision(d, scores) {
  const rows = [...scores.values()].filter((s) => { const a = d.byId.get(s.id); return a && !a.system; })
    .map((s) => ({ y: d.byId.get(s.id).label ? 1 : 0, s: s.score }))
    .sort((a, b) => b.s - a.s || a.y - b.y); // ties broken against us: innocent accounts ranked first
  const P = rows.reduce((s, r) => s + r.y, 0);
  let tp = 0, ap = 0;
  rows.forEach((r, i) => { if (r.y) { tp++; ap += tp / (i + 1); } });
  return P ? ap / P : 0;
}
const apTest = [], apExt = [];
for (const seed of range(101, 120)) {
  const d = E.generate({ seed });
  const res = E.run(d, TH, 'consortium', { gnn: GNN });
  (seed <= 120 ? apTest : apExt).push(averagePrecision(d, res.scores));
  if (seed <= 120) {
    for (const a of d.accounts) {
      if (a.system || a.label || !KIND[a.kind]) continue;
      const fp = res.flagged.has(a.id);
      add(groups.bank, a.bank, fp); add(groups.age, ageBand(a), fp); add(groups.kind, KIND[a.kind], fp);
    }
  }
}
const fmt = (g) => Object.entries(g).map(([k, o]) => ({ group: k, accounts: o.n, falseAlarms: o.fp, rate: +(o.fp / o.n).toFixed(5) })).sort((a, b) => b.accounts - a.accounts);
const all = Object.values(groups.kind).reduce((s, o) => ({ n: s.n + o.n, fp: s.fp + o.fp }), { n: 0, fp: 0 });
const fairness = { seeds: '101-120', model: 'rules + GraphSAGE', threshold: TH, innocent: all.n, falseAlarms: all.fp, rate: +(all.fp / all.n).toFixed(5),
  bank: fmt(groups.bank), age: fmt(groups.age), kind: fmt(groups.kind) };
const ap = { model: 'rules + GraphSAGE', test: { seeds: '101-120', ...stat(apTest) }, extended: { seeds: '121-220', ...stat(apExt) }, all: { seeds: '101-220', ...stat(apTest.concat(apExt)) } };

const out = { description: 'Time to detect per mule, false alarms by group and average precision. Read-only on engine, generator and models.', timing, fairness, averagePrecision: ap, generatedMs: Date.now() - t0 };
fs.writeFileSync(path.join(__dirname, '../public/model/extra.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ timing: { ...timing }, fairnessRate: fairness.rate, kind: fairness.kind, age: fairness.age, ap }, null, 1));
