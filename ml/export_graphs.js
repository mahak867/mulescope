// Export synthetic graphs (features, money-flow edges, labels, rule scores) for GNN training.
// Usage: node ml/export_graphs.js <from> <to> <out.json> [consortium|bank]
const fs = require('fs');
const E = require('../public/engine.js');
const [from, to, out] = [Number(process.argv[2] || 1), Number(process.argv[3] || 40), process.argv[4] || 'ml/data/graphs.json'];
const scope = process.argv[5] || 'consortium';
const graphs = [];
for (let seed = from; seed <= to; seed++) {
  const data = E.generate({ seed });
  const scores = E.score(data, scope);
  graphs.push({ seed, ...E.graphTensors(data, scores, scope === 'bank') });
}
fs.mkdirSync(require('path').dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ features: E.FEATURES, graphs }));
console.log(`wrote ${graphs.length} graphs to ${out}`);
