/* Queue metrics on the 20 unseen datasets (seeds 101-120), rules + GNN, threshold 50. Writes public/model/queue.json.
   Run: node scripts/queue_stats.js */
const fs = require('fs'), path = require('path');
const E = require('../public/engine.js'), Q = require('../public/queue.js');
const gnn = require('../public/model/gnn.json');
const seeds = Array.from({ length: 20 }, (_, i) => 101 + i);
const acc = { top: {}, precision: [], atRate: [], prevalence: [], fp: [] };
for (const k of Q.KS) acc.top[k] = { precision: [], recall: [] };
for (const seed of seeds) {
  const d = E.generate({ seed }); const r = E.run(d, 50, 'consortium', { gnn });
  const q = Q.compute(d, r.scores, 50);
  for (const t of q.top) { acc.top[t.k].precision.push(t.precision); acc.top[t.k].recall.push(t.recall); }
  acc.precision.push(q.precision); acc.atRate.push(q.precisionAtRate); acc.prevalence.push(q.prevalence); acc.fp.push(q.fp);
}
const ms = (a) => { const m = a.reduce((s, x) => s + x, 0) / a.length; const sd = Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); return [+m.toFixed(4), +sd.toFixed(4)]; };
const out = { seeds: '101-120', nSeeds: seeds.length, model: 'rules+gnn', threshold: 50, rate: Q.REAL_RATE, source: 'https://arxiv.org/abs/2610.21314',
  prevalence: ms(acc.prevalence), precision: ms(acc.precision), precisionAtRate: ms(acc.atRate), fp: ms(acc.fp),
  top: Q.KS.map((k) => ({ k, precision: ms(acc.top[k].precision), recall: ms(acc.top[k].recall) })) };
fs.writeFileSync(path.join(__dirname, '../public/model/queue.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out));
