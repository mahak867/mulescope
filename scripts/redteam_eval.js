// Red-team benchmark: precision / recall / F1 per evasion level for Rules, Rules+GNN (live) and
// Rules + hardened GNN, on held-out seeds 101-120. Writes public/model/redteam.json.
// Also sweeps the alert threshold on validation seeds 41-50 (level 0) and reports the held-out effect.
// Usage: node scripts/redteam_eval.js
const fs = require('fs');
const path = require('path');
const E = require('../public/engine.js');
const R = require('../public/redteam.js');
const root = path.join(__dirname, '..');
const GNN = require('../public/model/gnn.json');
const hardPath = path.join(root, 'public/model/gnn_hardened.json');
const HARD = fs.existsSync(hardPath) ? JSON.parse(fs.readFileSync(hardPath, 'utf8')) : null;
const TEST = Array.from({ length: 20 }, (_, i) => 101 + i);
const VAL = Array.from({ length: 10 }, (_, i) => 41 + i);

const models = { rules: null, 'rules+gnn': GNN };
if (HARD) models.hardened = HARD;
const t0 = Date.now();
const res = R.measure(E, models, TEST, 50);
const pc = (x) => (x * 100).toFixed(1).padStart(5);
console.log(`held-out seeds ${res.seeds}, threshold 50 (P / R / F1, pooled)`);
for (const r of res.levels) console.log(`L${r.level} ${r.label.padEnd(15)} ` + res.models.map((m) => `${m}: ${pc(r[m].precision)} ${pc(r[m].recall)} ${pc(r[m].f1)}`).join(' | '));

// threshold proposal: pick the F1-best threshold on validation seeds, report it on the held-out seeds
function sweep(model, seeds, level) {
  const runs = seeds.map((s) => { const d = R.evade(E, E.generate({ seed: s }), level, s); return { d, r: E.run(d, 50, 'consortium', model ? { gnn: model } : {}) }; });
  const out = [];
  for (let th = 30; th <= 80; th += 5) out.push({ th, ...R.pool(runs.map(({ d, r }) => E.evaluate(d, E.flaggedAt(r.scores, th)))) });
  return out;
}
const proposals = {};
for (const [name, model] of Object.entries(models)) {
  const v = sweep(model, VAL, 0);
  const best = v.reduce((a, b) => (b.f1 > a.f1 ? b : a));
  const t = sweep(model, TEST, 0);
  const at = (th) => t.find((x) => x.th === th);
  proposals[name] = { valBestThreshold: best.th, test_th50: { precision: +at(50).precision.toFixed(4), recall: +at(50).recall.toFixed(4), f1: +at(50).f1.toFixed(4) }, test_thBest: { precision: +at(best.th).precision.toFixed(4), recall: +at(best.th).recall.toFixed(4), f1: +at(best.th).f1.toFixed(4) } };
  // robustness of the same model at its proposed threshold, across all evasion levels
  proposals[name].levels_thBest = R.measure(E, { [name]: model }, TEST, best.th).levels.map((r) => ({ level: r.level, ...r[name] }));
  console.log(`threshold ${name}: val-best ${best.th}; held-out F1 ${pc(at(50).f1)} @50 -> ${pc(at(best.th).f1)} @${best.th}; by level @${best.th}: ` + proposals[name].levels_thBest.map((r) => `L${r.level} ${pc(r.precision)}/${pc(r.recall)}`).join(' '));
}
res.thresholdProposal = proposals;
res.recommendHardened = !!HARD && res.levels[0].hardened.precision >= res.levels[0]['rules+gnn'].precision && res.levels[0].hardened.recall >= res.levels[0]['rules+gnn'].recall;
res.generated = 'node scripts/redteam_eval.js';
fs.writeFileSync(path.join(root, 'public/model/redteam.json'), JSON.stringify(res, null, 2) + '\n');
console.log(`recommend hardened: ${res.recommendHardened} (${((Date.now() - t0) / 1000).toFixed(1)}s) -> public/model/redteam.json`);
