// "Money stopped before cash-out": replay each dataset's 30-day timeline in fixed steps, re-run the
// engine (unchanged) on the transactions seen so far, and measure how early each planted ring is
// flagged and how much laundered value is still inside it. Writes public/model/cashout.json.
// Usage: node scripts/eval_cashout.js [seeds e.g. 101,102] (default: held-out seeds 101-120, plus 2029 in detail)
const fs = require('fs');
const path = require('path');
const E = require('../public/engine.js');
const C = require('../public/cashout.js');
const th = Number(process.env.TH || 50);
const step = Number(process.env.STEP || 6);
const seeds = process.argv[2] ? process.argv[2].split(',').map(Number) : Array.from({ length: 20 }, (_, i) => 101 + i);
const median = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
const t0 = Date.now();

const perSeed = [];
const allRings = [], allBase = [];
for (const seed of seeds) {
  const ts = Date.now();
  const res = C.analyze(E, E.generate({ seed }), { threshold: th, step });
  const t = res.totals, b = res.baseline.totals, c = res.compare;
  res.rings.forEach((x, i) => { allRings.push({ seed, ...x }); allBase.push({ seed, ...res.baseline.rings[i] }); });
  perSeed.push({ seed, ms: Date.now() - ts, rings: t.rings, ringsFlagged: t.ringsFlagged, ringsMajority: t.ringsMajority,
    medianHoursToFirst: t.medianHoursToFirst, medianHoursToMajority: t.medianHoursToMajority,
    entered: t.entered, exited: t.exited, exitedBeforeFlag: t.exitedBeforeFlag, holdable: t.holdable,
    savedPct: t.savedPct, savedAtMajorityPct: t.savedAtMajorityPct, stoppedPct: t.stoppedPct, falseAlerts: t.falseAlerts,
    legacy: { ringsFlagged: b.ringsFlagged, medianHoursToFirst: b.medianHoursToFirst, exitedBeforeFlag: b.exitedBeforeFlag, savedPct: b.savedPct, falseAlerts: b.falseAlerts },
    medianHoursEarlier: c.medianHoursEarlier, extraProtected: c.extraProtected });
  const p = perSeed[perSeed.length - 1];
  console.log(`seed ${seed}: rings ${t.ringsFlagged}/${t.rings} (majority ${t.ringsMajority}) | median to 1st alert ${r1(t.medianHoursToFirst)}h | holdable ₹${t.holdable.toLocaleString('en-IN')} | saved ${(t.savedPct * 100).toFixed(1)}% (at majority ${(t.savedAtMajorityPct * 100).toFixed(1)}%, acct freeze ${(t.stoppedPct * 100).toFixed(1)}%) | false alerts ${t.falseAlerts} | legacy ${b.ringsFlagged}/${b.rings}, ${r1(b.medianHoursToFirst)}h, saved ${(b.savedPct * 100).toFixed(1)}%, false ${b.falseAlerts} | ${p.ms}ms`);
}

const sum = (rows, k) => rows.reduce((s, x) => s + (x[k] || 0), 0);
const entered = sum(allRings, 'entered'), exited = sum(allRings, 'exited');
const caught = allRings.filter((x) => x.firstFlag != null);
const lead = [];
allRings.forEach((x, i) => { const b = allBase[i].firstFlag; if (x.firstFlag != null && b != null) lead.push(b - x.firstFlag); });
const byType = {};
for (const x of allRings) {
  const g = byType[x.type] || (byType[x.type] = { rings: 0, flagged: 0, h: [], entered: 0, exitedBeforeFlag: 0 });
  g.rings++; if (x.firstFlag != null) { g.flagged++; g.h.push(x.hoursToFirst); }
  g.entered += x.entered; g.exitedBeforeFlag += x.exitedBeforeFlag;
}
const aggregate = {
  seeds: seeds.length, threshold: th, stepHours: step, model: 'rules',
  rings: allRings.length, ringsFlagged: caught.length, ringsMajority: allRings.filter((x) => x.majorityFlag != null).length,
  medianHoursToFirst: median(caught.map((x) => x.hoursToFirst)),
  medianHoursToMajority: median(allRings.map((x) => x.hoursToMajority)),
  entered, exited, exitedBeforeFlag: sum(allRings, 'exitedBeforeFlag'), holdable: sum(allRings, 'holdable'),
  holdablePerSeed: sum(allRings, 'holdable') / seeds.length,
  savedPct: (entered - sum(allRings, 'exitedBeforeFlag')) / entered,
  savedAtMajorityPct: (entered - sum(allRings, 'exitedBeforeMajority')) / entered,
  stoppedPct: sum(allRings, 'stopped') / exited,
  falseAlertsPerSeed: sum(perSeed, 'falseAlerts') / seeds.length,
  legacy: {
    ringsFlagged: allBase.filter((x) => x.firstFlag != null).length,
    medianHoursToFirst: median(allBase.filter((x) => x.firstFlag != null).map((x) => x.hoursToFirst)),
    exitedBeforeFlag: sum(allBase, 'exitedBeforeFlag'),
    savedPct: (entered - sum(allBase, 'exitedBeforeFlag')) / entered,
    stoppedPct: sum(allBase, 'stopped') / exited,
    falseAlertsPerSeed: perSeed.reduce((s, x) => s + x.legacy.falseAlerts, 0) / seeds.length,
  },
  medianHoursEarlier: median(lead), ringsCompared: lead.length,
  extraProtected: sum(allBase, 'exitedBeforeFlag') - sum(allRings, 'exitedBeforeFlag'),
  byType: Object.fromEntries(Object.entries(byType).map(([k, g]) => [k, { rings: g.rings, flagged: g.flagged, medianHoursToFirst: median(g.h), savedPct: g.entered ? (g.entered - g.exitedBeforeFlag) / g.entered : 0 }])),
};
aggregate.extraProtectedPerSeed = aggregate.extraProtected / seeds.length;

// default demo dataset in full detail (the UI can render this without replaying in the browser)
const demo = C.analyze(E, E.generate({ seed: 2029 }), { threshold: th, step });
// diagnostic: the GraphSAGE blend is trained on full 30-day graphs; on partial windows it over-alerts
const gnnDemo = C.analyze(E, E.generate({ seed: 2029 }), { threshold: th, step, baseline: false, gnn: require('../public/model/gnn.json') });

const out = {
  description: 'Money stopped before cash-out: streaming replay of the engine on each 30-day synthetic timeline.',
  definitions: {
    start: 'first laundered transfer into or among the ring (cover salary / P2P / purchases of rented accounts excluded)',
    firstFlag: `first ${step}h replay step at which any ring member scores >= ${th}`,
    majorityFlag: 'first step at which more than half of the ring members have been flagged (alerts stay open)',
    holdable: 'laundered value that entered the ring minus value that left it (ATM, wallet off-ramp, transfers out) by the first alert',
    savedPct: 'share of laundered inflow not yet cashed out at the first alert (ring-wide hold from then on)',
    savedAtMajorityPct: 'same, at the time most of the ring is flagged',
    stoppedPct: 'lower bound: share of cash-out leaving an account after that account itself was flagged',
    falseAlerts: 'non-mule accounts alerted at any step of the replay',
    legacy: 'engine baseline rule (>=25 counterparties or >=Rs 5,00,000 volume) replayed on the same steps',
  },
  aggregate, perSeed, seed2029: demo,
  gnnStreamingCheck: { seed: 2029, falseAlerts: gnnDemo.totals.falseAlerts, rulesFalseAlerts: demo.totals.falseAlerts, medianHoursToFirst: gnnDemo.totals.medianHoursToFirst, note: 'Not used for the headline: the GraphSAGE blend is trained on complete 30-day graphs and alerts on accounts with little history in early windows.' },
  generatedMs: Date.now() - t0,
};
fs.writeFileSync(path.join(__dirname, '..', 'public', 'model', 'cashout.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ seed2029: { ...demo.totals, compare: demo.compare, legacy: demo.baseline.totals }, aggregate, gnnStreamingCheck: out.gnnStreamingCheck }, null, 2));
console.log(`wrote public/model/cashout.json in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
