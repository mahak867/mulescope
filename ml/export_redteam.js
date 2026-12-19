// Export red-team (evaded) graphs for adversarial training of the hardened GNN.
// Every seed in <from>..<to> is exported at each evasion level 0..4 (public/redteam.js),
// so the model sees naive and adaptive rings side by side. Held-out seeds 101-120 are never exported here.
// Usage: node ml/export_redteam.js <from> <to> <out.json>
const fs = require('fs');
const path = require('path');
const E = require('../public/engine.js');
const R = require('../public/redteam.js');
const [from, to, out] = [Number(process.argv[2] || 1), Number(process.argv[3] || 40), process.argv[4] || 'ml/data/redteam-train.json'];
if (to >= 101 && from <= 120) throw new Error('seeds 101-120 are the held-out test set');
const graphs = [];
for (let seed = from; seed <= to; seed++) {
  const base = E.generate({ seed });
  for (let level = 0; level <= 4; level++) {
    const data = R.evade(E, base, level, seed);
    const scores = E.score(data, 'consortium');
    graphs.push({ seed, level, ...E.graphTensors(data, scores, false) });
  }
}
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ features: E.FEATURES, graphs }));
console.log(`wrote ${graphs.length} graphs to ${out}`);
