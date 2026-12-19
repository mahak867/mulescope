// External validation: score IBM AMLSim sample graphs (not used to build MuleScope) with the unchanged engine.
// Usage: scripts/fetch_amlsim.sh && node scripts/external_eval.js [dataDir]
// Writes public/model/external.json. Account-level metrics only (the AMLSim samples label accounts, not transfers).
const fs = require('fs');
const path = require('path');
const E = require('../public/engine.js');
const X = require('../public/external.js');

const ROOT = path.join(__dirname, '..');
const DIR = process.argv[2] || path.join(ROOT, 'ml', 'data', 'amlsim');
const OUT = path.join(ROOT, 'public', 'model', 'external.json');
const DATASETS = [
  { dir: '20K_cycle200', name: 'AMLSim 20K · 200 cycles', role: 'calibration' },
  { dir: '20K_fanin200', name: 'AMLSim 20K · 200 fan-in', role: 'test' },
  { dir: '20K_fanin200cycle200', name: 'AMLSim 20K · 200 fan-in + 200 cycles', role: 'test' },
];
const HOURS_PER_STEP = 24; // AMLSim simulation step = 1 day
const TH = 50;             // engine default, untouched
const GRID = Array.from({ length: 19 }, (_, i) => 5 + 5 * i);

function readCSV(file) {
  const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
  const head = lines[0].split(',');
  return lines.slice(1).map((l) => { const v = l.split(','); const o = {}; head.forEach((h, i) => (o[h] = v[i])); return o; });
}
function load(dir) {
  const p = path.join(DIR, dir);
  if (!fs.existsSync(path.join(p, 'nodes.csv'))) { console.error(`missing ${p}; run scripts/fetch_amlsim.sh first`); process.exit(1); }
  const nodes = readCSV(path.join(p, 'nodes.csv')).map((r) => ({ id: r.nodeid, label: r.isFraud === '1' }));
  const txns = readCSV(path.join(p, 'transactions.csv')).map((r) => ({ src: r.sourceNodeId, dst: r.targetNodeId, amount: +r.value, step: +r.time }));
  return { nodes, txns };
}

const t0 = Date.now();
const ref = E.generate({ seed: 2029 });
const engineAmounts = ref.txns.map((x) => x.amt);
const raw = DATASETS.map((d) => ({ ...d, ...load(d.dir) }));
// amount scale fitted label-free on the calibration graph only, then frozen for every graph
const calib = raw.find((d) => d.role === 'calibration');
const amountScale = X.fitAmountScale(calib.txns.map((x) => x.amount), engineAmounts);
const gnn = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'model', 'gnn.json'), 'utf8'));
const adaptOpts = { amountScale, hoursPerStep: HOURS_PER_STEP, bank: 'AST', age: 1000, banks: E.BANKS };

// threshold calibration on the calibration graph only
const calibData = X.adapt(calib.nodes, calib.txns, adaptOpts);
const calibRes = X.evaluateDataset(E, calibData, { threshold: TH });
const best = X.bestThreshold(calibRes._pairs, GRID);
// sensitivity (calibration graph only, NOT applied to test graphs): best achievable F1 per amount scale
const sensitivity = [1, amountScale, 20, 100, 200, 1000, 3000].map((sc) => {
  const d = X.adapt(calib.nodes, calib.txns, { ...adaptOpts, amountScale: sc });
  const r = X.evaluateDataset(E, d, { threshold: TH });
  const b = X.bestThreshold(r._pairs, GRID);
  return { amountScale: +sc.toFixed(2), averagePrecision: r.rules.averagePrecision, bestThreshold: b.threshold, bestF1: b.f1, precision: b.precision, recall: b.recall,
    firing: r.rules.reasonRates.map((x) => `${x.code} ${(100 * x.laundering).toFixed(1)}%/${(100 * x.normal).toFixed(1)}%`).join(', ') };
});
for (const s of sensitivity) console.log(`  sensitivity scale ${s.amountScale}: AP ${s.averagePrecision.toFixed(4)} best F1 ${s.bestF1.toFixed(4)} @${s.bestThreshold} | ${s.firing}`);

const datasets = [];
let driftExt = null;
for (const d of raw) {
  const data = d === calib ? calibData : X.adapt(d.nodes, d.txns, adaptOpts);
  const res = X.evaluateDataset(E, data, { threshold: TH, calibratedThreshold: best.threshold, gnn });
  delete res._pairs; delete res._gnnPairs;
  datasets.push({ name: d.name, dir: d.dir, role: d.role, ...res });
  if (d.dir === '20K_fanin200cycle200') driftExt = [...E.score(data, 'consortium').values()].map((s) => E.featureVector(s.f));
  console.log(`${d.name} [${d.role}]: accounts ${res.accounts}, laundering ${res.laundering}, txns ${res.transactions}`);
  const r = res.rules.at50, c = res.rules.atCalibrated, g = res.gnnBlend.at50;
  console.log(`  rules@${TH}: P ${r.precision.toFixed(4)} R ${r.recall.toFixed(4)} F1 ${r.f1.toFixed(4)} (flagged ${r.flagged})  AP ${res.rules.averagePrecision.toFixed(4)} base rate ${res.baseRate.toFixed(4)}`);
  console.log(`  rules@${c.threshold} (calibrated): P ${c.precision.toFixed(4)} R ${c.recall.toFixed(4)} F1 ${c.f1.toFixed(4)} (flagged ${c.flagged})`);
  console.log(`  gnn blend@${TH}: P ${g.precision.toFixed(4)} R ${g.recall.toFixed(4)} F1 ${g.f1.toFixed(4)} (flagged ${g.flagged})  AP ${res.gnnBlend.averagePrecision.toFixed(4)}  GNN-only AP ${res.gnnBlend.gnnOnlyAveragePrecision.toFixed(4)}`);
  console.log(`  legacy baseline: P ${res.rules.legacyBaseline.precision.toFixed(4)} R ${res.rules.legacyBaseline.recall.toFixed(4)} | groups hit ${res.rules.groupsHit}/${res.groups}`);
}
const driftRef = [...E.score(ref, 'consortium').values()].map((s) => E.featureVector(s.f));
const drift = X.featureDrift(E.FEATURES, driftRef, driftExt).slice(0, 8);

const tests = datasets.filter((d) => d.role === 'test');
const mean = (f) => tests.reduce((s, d) => s + f(d), 0) / tests.length;
const results = {
  generated: new Date().toISOString().slice(0, 10),
  source: {
    name: 'IBM AMLSim sample outputs',
    repo: 'github.com/IBM/AMLSim',
    commit: '7338a4bcb1af9bcfea2201ad7daccfe2a4d569ca',
    files: DATASETS.map((d) => `sample/${d.dir}.tgz`),
    license: 'Apache-2.0',
    why: 'IBM AMLworld HI-Small/LI-Small files could not be downloaded from this environment, and AMLSim needs a MASON jar that is not on GitHub to simulate new data, so the pre-generated samples IBM ships in the AMLSim repo are used.',
  },
  level: 'account',
  method: {
    adapter: 'nodes.csv (nodeid, isFraud) and transactions.csv (sourceNodeId, targetNodeId, value, time) mapped to MuleScope accounts and transfers; laundering label = isFraud.',
    amountScale: +amountScale.toFixed(4),
    amountScaleFit: 'Label-free: median transfer of the calibration graph matched to the median transfer of the engine reference data (seed 2029). Frozen for all graphs.',
    hoursPerStep: HOURS_PER_STEP,
    missingFields: 'No bank, account age, cash channel or merchant type in the source: one bank for all accounts (cross-bank rule R3 cannot fire), age fixed at 1000 days (new-account rule R5 cannot fire), no ATM/off-ramp (R7 cannot fire).',
    groups: 'Approximate typology groups = connected components of laundering accounts over laundering-to-laundering transfers (size >= 2).',
    engine: 'Unchanged rules and unchanged GraphSAGE weights (trained only on MuleScope synthetic graphs); no retraining, no rule edits.',
  },
  calibration: { dataset: calib.name, threshold: best.threshold, f1OnCalibration: best.f1, grid: '5..95 step 5', note: 'Threshold picked by best F1 on the calibration graph only, then applied unchanged to the test graphs.' },
  sensitivity: { dataset: calib.name, note: 'Calibration graph only; not used for the test numbers. Firing = share of laundering / normal accounts where a reason code fires. Any F1 gain at very large scales comes from tiny AMLSim amounts landing in the structuring band (R4) by coincidence, not from a real typology match.', rows: sensitivity },
  datasets,
  summary: {
    testMeanF1At50: mean((d) => d.rules.at50.f1),
    testMeanF1Calibrated: mean((d) => d.rules.atCalibrated.f1),
    testMeanAveragePrecision: mean((d) => d.rules.averagePrecision),
    testMeanBaseRate: mean((d) => d.baseRate),
    testMeanGnnBlendF1: mean((d) => d.gnnBlend.at50.f1),
  },
  featureDrift: { reference: 'MuleScope synthetic seed 2029', external: 'AMLSim 20K fan-in + cycles', top: drift.map((x) => ({ feature: x.feature, reference: +x.reference.toFixed(4), external: +x.external.toFixed(4), smd: +x.smd.toFixed(3) })) },
  published: [
    { model: 'Multi-GIN+EU', dataset: 'AMLworld HI-Small', f1: 64.79, level: 'transaction', source: 'Egressy et al., AAAI 2024 (arXiv 2306.11586)', verified: false },
    { model: 'Multi-PNA+EU', dataset: 'AMLworld HI-Small', f1: 68.16, level: 'transaction', source: 'Egressy et al., AAAI 2024 (arXiv 2306.11586)', verified: false },
  ],
  publishedNote: 'Reference figures from the cited paper, entered from the publication; arxiv.org was not reachable from the build environment, so re-check them against the paper table before quoting. They are supervised models trained on AMLworld and scored per transaction; MuleScope here is untrained on AMLSim and scored per account on a different simulator. Not a like-for-like comparison.',
  note: 'Account-level metrics on IBM AMLSim samples with unchanged rules and GNN. Threshold calibrated on the cycles graph only. Published Multi-GNN figures use different data (AMLworld), transaction-level labels and supervised training, so they are context, not a head-to-head.',
  runtimeSeconds: +((Date.now() - t0) / 1000).toFixed(1),
};
fs.writeFileSync(OUT, JSON.stringify(results, (k, v) => (typeof v === 'number' && !Number.isInteger(v) ? +v.toFixed(4) : v), 2) + '\n');
console.log(`calibrated threshold ${best.threshold} (F1 ${best.f1.toFixed(4)} on calibration); amount scale ${amountScale.toFixed(2)}`);
console.log('top feature drift:', drift.slice(0, 5).map((x) => `${x.feature} ${x.smd.toFixed(2)}`).join(', '));
console.log(`wrote ${path.relative(ROOT, OUT)} in ${results.runtimeSeconds}s`);
