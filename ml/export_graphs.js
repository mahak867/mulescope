// Export synthetic graphs (features, money-flow edges, labels, rule scores) for GNN training.
// Usage: node ml/export_graphs.js <from> <to> <out.json> [consortium|bank] [evasion 0-3 | mix]
// 'mix' cycles red-team levels 0..3 across seeds (adversarial training data).
const fs = require('fs');
const E = require('../public/engine.js');
const [from, to, out] = [Number(process.argv[2] || 1), Number(process.argv[3] || 40), process.argv[4] || 'ml/data/graphs.json'];
const scope = process.argv[5] || 'consortium';
const evArg = process.argv[6] || '0';
const evOf = (seed) => (evArg === 'mix' ? seed % 4 : Number(evArg));
const graphs = [];
for (let seed = from; seed <= to; seed++) {
  const data = E.generate({ seed, evasion: evOf(seed) });
  const scores = E.score(data, scope);
  graphs.push({ seed, evasion: evOf(seed), ...E.graphTensors(data, scores, scope === 'bank') });
}
fs.mkdirSync(require('path').dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ features: E.FEATURES, graphs }));
console.log(`wrote ${graphs.length} graphs to ${out}`);
