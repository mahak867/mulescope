// rigor.json has the fields the Metrics box reads, and the ablation switch leaves default scoring untouched
const assert = require('assert');
const E = require('../public/engine.js');
const G = require('../public/model/rigor.json');
for (const k of ['test', 'extended', 'ablation', 'scale']) assert.ok(G[k], k);
for (const s of [G.test.gnnL0.f1, G.extended.gnnL0.f1, G.scale.f1]) assert.ok(s.ci95[0] <= s.mean && s.mean <= s.ci95[1] && s.ci95[1] <= 1);
assert.strictEqual(G.extended.gnnL0.f1.n, 100);
assert.ok(G.scale.accounts > 4666);
const d = E.generate({ seed: 2029 });
const a = E.run(d, 50, 'consortium'), b = E.run(d, 50, 'consortium', { drop: new Set() });
for (const [id, s] of a.scores) assert.strictEqual(s.score, b.scores.get(id).score, id);
const r1 = E.run(d, 50, 'consortium', { drop: new Set(['R1']) });
assert.ok([...r1.scores.values()].every((s) => !s.reasons.some((x) => x.code === 'R1')));
console.log('rigor ok');
