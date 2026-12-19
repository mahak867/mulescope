// Investigator copilot: answers are grounded in the graph, traces respect time, render() escapes HTML.
const assert = require('assert');
const { execFileSync } = require('child_process');
const path = require('path');
const E = require('../public/engine.js');
const P = require('../public/pilotAgents.js');

execFileSync(process.execPath, ['--check', path.join(__dirname, '../public/pilotAgents.js')]);

const gnn = require('../public/model/gnn.json');
const data = E.generate({ seed: 2029 });
const result = E.run(data, 50, 'consortium', { gnn });
const largest = result.clusters[0];
assert.ok(largest && largest.size > 1, 'expected a multi-account cluster');
const flaggedId = largest.members[0];
const merchant = data.accounts.find((a) => a.kind === 'merchant' && !result.flagged.has(a.id));

const mk = (selectedId) => P.context({ data, result, engine: E, selectedId, scope: 'consortium', threshold: 50, gnnModel: gnn });
const ctxA = mk(flaggedId);
const ctxB = mk(merchant.id);
assert.ok(Object.isFrozen(ctxA), 'context must be immutable');

// router
assert.strictEqual(P.route(P.CHIPS[0]).intent, 'whyNotFlagged');
assert.strictEqual(P.route(P.CHIPS[1]).intent, 'tracePathToExit');
assert.strictEqual(P.route(P.CHIPS[2]).intent, 'summarizeRing');
assert.strictEqual(P.route('why is this scored so high').intent, 'explainScore');
assert.strictEqual(P.route('hello').intent, 'help');

// trace tool: time-ordered and ends at an exit
const isExit = (ctx, origin, end) => ctx.isCashExit(end) || (!ctx.isSystem(end) && ctx.account(end).bank !== ctx.account(origin).bank);
function checkTrace(ctx, id, target) {
  const t = P.tools.tracePathToExit(ctx, id, { target });
  if (!t.data) return null;
  const hops = t.data.hops;
  assert.strictEqual(hops[0].from, id, 'trace starts at origin');
  for (let i = 1; i < hops.length; i++) {
    assert.strictEqual(hops[i].from, hops[i - 1].to, 'hops chain');
    assert.ok(hops[i].t > hops[i - 1].t, 'each hop leaves after the previous one arrived');
  }
  const end = hops[hops.length - 1].to;
  assert.ok(target === 'cash' ? ctx.isCashExit(end) : isExit(ctx, id, end), 'trace ends at an exit');
  return t;
}
assert.ok(checkTrace(ctxA, flaggedId, 'any'), 'flagged account should reach an exit');
checkTrace(ctxA, flaggedId, 'cash');
let traced = 0;
for (const id of result.flagged) if (checkTrace(ctxA, id, 'any')) traced++;
assert.ok(traced / result.flagged.size > 0.9, 'most flagged accounts have a traceable exit');

const freeId = largest.members[1];
const cases = [
  ['A', ctxA, P.CHIPS[0]], ['A', ctxA, P.CHIPS[1]], ['A', ctxA, P.CHIPS[2]],
  ['B', ctxB, P.CHIPS[0]], ['B', ctxB, P.CHIPS[1]], ['B', ctxB, P.CHIPS[2]],
  ['A', ctxA, `Why is ${freeId} scored like this?`],
];

(async () => {
  for (const [label, ctx, q] of cases) {
    const a = await P.ask(q, ctx);
    assert.ok(a.text && a.text.trim(), `non-empty text for "${q}"`);
    assert.ok(a.refs.length >= 1 && a.refs.every((id) => data.byId.has(id)), `refs exist for "${q}"`);
    assert.ok(a.steps.length >= 1 && a.evidence.length >= 1, 'steps and evidence present');
    for (const m of a.text.match(/\[\[([^\]]+)\]\]/g) || []) assert.ok(a.refs.includes(m.slice(2, -2)), 'text cites only returned refs');
    if (a.intent === 'whyNotFlagged') assert.ok(/H1|Unmet rules/.test(a.text), 'why-not answer names H1 or unmet rules');
    if (a.intent === 'tracePathToExit') assert.ok(/hop/.test(a.text), 'trace answer reports hops');
    if (q === P.CHIPS[0] && label === 'A') assert.ok(/picked/.test(a.text), 'merchant chip says which account it picked');
    if (q.includes(freeId)) { assert.strictEqual(a.intent, 'explainScore'); assert.ok(a.refs.includes(freeId), 'free text resolves the named id'); }
    console.log(`\n[${label}] Q: ${q}\n  intent=${a.intent} agent=${a.agent} steps=${a.steps.join(',')}\n` + a.text.split('\n').map((l) => '  ' + l).join('\n'));
  }

  // adapter fallback: a throwing adapter and an ungrounded one both fall back to the deterministic text
  const det = await P.ask(P.CHIPS[2], ctxA);
  const thrown = await P.ask(P.CHIPS[2], ctxA, { adapter: { name: 'bad', complete: async () => { throw new Error('down'); } } });
  const invented = await P.ask(P.CHIPS[2], ctxA, { adapter: { name: 'liar', complete: async () => 'Freeze [[ZZZ-0000]] now.' } });
  assert.strictEqual(thrown.text, det.text); assert.strictEqual(invented.text, det.text);
  assert.ok(thrown.steps.includes('fallback:deterministic'));

  // render escapes HTML and links references
  const html = P.render({ intent: 'x', agent: '<Agent>', text: '**[[' + flaggedId + ']]** <img src=x onerror=alert(1)> & "q"\n- [[<script>]] item', refs: [flaggedId], steps: ['explainScore'], evidence: ['<b>raw</b>'] });
  assert.ok(!/<img|<script|<b>raw/.test(html), 'render must escape HTML');
  assert.ok(html.includes(`<a href="#" class="pa-ref" data-go="${flaggedId}">${flaggedId}</a>`), 'render links [[ID]]');
  assert.ok(html.includes('&lt;img') && html.includes('&amp;') && html.includes('&lt;Agent&gt;'));
  console.log('\npilot tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
