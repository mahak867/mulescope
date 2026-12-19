/* Tests for proportionate freeze / lien recommendations. Run: node scripts/test_freeze.js */
'use strict';
const assert = require('assert');
const path = require('path');
const { execFileSync } = require('child_process');

const pub = (f) => path.join(__dirname, '..', 'public', f);
execFileSync(process.execPath, ['--check', pub('freeze.js')]);
const E = require(pub('engine.js'));
const FZ = require(pub('freeze.js'));
let gnn = null;
try { gnn = require(pub('model/gnn.json')); } catch (e) { gnn = null; }

const inr = (v) => '₹' + Math.round(v).toLocaleString('en-IN');

function check(label, data, res, opts) {
  const out = FZ.analyze(E, data, res, opts);
  const c = out.conservation;
  // value conserved: everything that entered is held, cashed out, or booked to a named bucket
  assert.ok(c.sourced > 0, label + ': no tainted value traced');
  assert.ok(c.error < 1e-6, `${label}: value not conserved (error ${c.error})`);
  for (const k of ['held', 'cashOut', 'offRamp', 'external', 'beyondHorizon', 'dust']) assert.ok(c[k] >= -1e-6, `${label}: negative bucket ${k}`);
  let heldSum = 0;
  for (const e of out.accounts.values()) {
    for (const k of ['held', 'received', 'forwarded', 'balance', 'lien', 'frozen', 'usable']) assert.ok(e[k] >= -1e-6, `${label}: ${e.id} negative ${k} = ${e[k]}`);
    assert.ok(e.held <= e.balance + 1, `${label}: ${e.id} holds more taint (${e.held}) than its balance (${e.balance})`);
    assert.ok(e.lien <= e.balance + 1, `${label}: ${e.id} lien above balance`);
    assert.ok(Math.abs(e.frozen + e.usable - e.balance) < 1 || e.frozen > e.balance, `${label}: ${e.id} frozen + usable != balance`);
    heldSum += e.held;
  }
  // every account holding traced money is either listed or below the touch floor
  assert.ok(heldSum <= c.held + 1, label + ': listed held exceeds traced held');
  // no flagged ring-core member gets No action
  for (const cl of res.clusters) if (cl.size >= 2) for (const m of cl.members) {
    const e = out.accounts.get(m);
    assert.ok(e, `${label}: ring core ${m} missing`);
    assert.notStrictEqual(e.action, 'NONE', `${label}: ring core ${m} got No action`);
    if (!e.hubKind) assert.strictEqual(e.action, 'FULL', `${label}: ring core ${m} not fully frozen`);
  }
  // merchants / payroll / billers / businesses: lien or monitor, never full freeze
  for (const e of out.accounts.values()) {
    if (FZ.HUB_KINDS.has(e.kind)) {
      assert.ok(e.action === 'LIEN' || e.action === 'MONITOR', `${label}: hub ${e.id} (${e.kind}) got ${e.action}`);
      assert.notStrictEqual(e.action, 'FULL');
    }
    if (e.action === 'LIEN') assert.ok(e.lien >= out.opts.minLien && Math.abs(e.lien - Math.round(e.held)) <= 1, `${label}: ${e.id} lien != traced held`);
  }
  const h = out.headline;
  assert.ok(h.fullFreeze <= h.naiveFrozen, label + ': more full freezes than naive');
  assert.ok(h.frozenBalance <= h.naiveFrozenBalance + 1, label + ': froze more value than naive');
  // appeal pack + html
  const inn = [...out.accounts.values()].find((e) => e.cls === 'innocent' && e.action === 'LIEN') || [...out.accounts.values()].find((e) => e.cls === 'innocent');
  if (inn) {
    const txt = FZ.appealPack(out, inn.id);
    assert.ok(txt.includes(inn.id) && txt.includes('Documents') && txt.includes('How much is held'), label + ': appeal pack incomplete');
    assert.ok(FZ.inspectorHTML(out, inn.id).includes('freeze-card'));
  }
  assert.ok(FZ.summaryHTML(out, { limit: 20 }).includes('freeze-table'));
  assert.ok(FZ.inspectorHTML(out, 'NOPE-0000').includes('freeze-empty'));
  return out;
}

const data = E.generate({ seed: 2029 });
const res = E.run(data, 50, 'consortium', gnn ? { gnn } : {});
assert.strictEqual(data.accounts.filter((a) => !a.system).length, 612);
assert.strictEqual(res.metrics.flagged, 64);

const main = check('seed 2029 prorata', data, res, {});
check('seed 2029 taint-first', data, res, { rule: 'taint-first' });
check('seed 2029 short horizon', data, res, { maxHops: 2, horizonHours: 168 });
check('seed 2029 entry sources', data, res, { sources: 'entry' });
check('seed 2029 bank scope', data, E.run(data, 50, 'bank', {}), {});
for (const seed of [7, 42, 99]) { const d = E.generate({ seed }); check('seed ' + seed, d, E.run(d, 50, 'consortium', gnn ? { gnn } : {}), {}); }
// injected ring still handled
const d2 = E.generate({ seed: 2029 });
E.injectRing(d2, 'collector', 123);
check('seed 2029 + injected ring', d2, E.run(d2, 50, 'consortium', gnn ? { gnn } : {}), {});

const h = main.headline, c = main.conservation, o = main.opts;
console.log(`Proportionate freeze, seed 2029, threshold 50 (${res.model}, rule ${o.rule}, ${o.maxHops} hops outside ring, ${o.horizonHours}h, touch >= ${inr(o.minTouch)}, lien floor ${inr(o.minLien)})`);
console.log(`  traced ${inr(c.sourced)} from ${main.trace.sources.length} entry credits: held ${inr(c.held)}, ATM ${inr(c.cashOut)}, off-ramp ${inr(c.offRamp)}, beyond horizon ${inr(c.beyondHorizon)}, conservation error ${c.error.toExponential(1)}`);
console.log(`  naive freeze-everything: ${h.naiveFrozen} accounts, ${inr(h.naiveFrozenBalance)} locked`);
console.log(`  proportionate: ${h.fullFreeze} full freezes, ${h.lien} liens (${inr(h.lienTotal)}), ${h.monitor} monitor, ${h.none} no action; ${inr(h.frozenBalance)} restricted`);
console.log(`  innocent receivers: ${h.innocentTouched} (all ${h.innocentNaiveFrozen} frozen under naive); ${inr(h.innocentUsable)} of their balances stay usable; ${h.victims} victims get no action`);
console.log(`  classes: ${JSON.stringify(h.byClass)}`);
console.log('test_freeze: all checks passed');
