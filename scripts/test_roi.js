// Impact estimator: arithmetic matches its stated assumptions, outputs move the right way when inputs change,
// live ratios from the app are used, every source is a primary https link, and the base numbers are untouched.
const assert = require('assert');
const E = require('../public/engine.js');
const R = require('../public/roi.js');
const GNN = require('../public/model/gnn.json');
const CASHOUT = require('../public/model/cashout.json');

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);

// base numbers unchanged (seed 2029, threshold 50, consortium, rules + GNN)
const data = E.generate({ seed: 2029 });
const res = E.run(data, 50, 'consortium', { gnn: GNN });
assert.strictEqual(res.metrics.flagged, 64);
assert.strictEqual(res.metrics.fp, 3);
assert.strictEqual(res.baseline.fp, 143);

// measured ratios: live values and the cash-out replay file
const m = R.measuredFrom({ cashout: CASHOUT, fpOurs: res.metrics.fp, fpLegacy: res.baseline.fp, fpLabel: 'seed 2029' });
assert.strictEqual(m.fpOurs, 3);
assert.strictEqual(m.fpLegacy, 143);
near(m.msSavedPct, 0.967, 0.001, 'saved at first alert');
near(m.legacyRingShare, 113 / 160, 1e-9, 'legacy ring share');
assert.deepStrictEqual(R.measuredFrom(null), R.MEASURED);

// defaults: hand-computed
const r = R.estimate({}, m);
const hold = 1 * CASHOUT.aggregate.savedPct - (113 / 160) * CASHOUT.aggregate.legacy.savedPct;
near(r.earlierShare, hold, 1e-9, 'earlier share');
near(r.protectedYear, 50e7 * hold * 0.5 * 0.3, 1, 'protected');
near(r.fpReduction, 1 - 3 / 143, 1e-9, 'fp reduction');
near(r.falseAvoidedYear, 50 * 40 * 12 * (1 - 3 / 143) * 0.5, 1e-6, 'false alerts avoided');
near(r.hoursSavedYear, r.falseAvoidedYear * 0.5, 1e-6, 'hours');
near(r.analystSavedYear, r.hoursSavedYear * 800, 1e-3, 'analyst cost');
assert.strictEqual(r.licence.total, 10e5 * 4 + 40e5 * 2);
assert.strictEqual(r.costYear, r.licence.total + 25e5);
near(r.paybackMonths, 50e5 / ((r.benefitYear - r.costYear) / 12), 1e-9, 'payback');
assert.ok(r.protectedYear > 3e7 && r.protectedYear < 4e7, 'default protected ~₹3.5 Cr');
assert.ok(r.assumptions.length >= 6 && r.assumptions.every((a) => typeof a === 'string' && a.length > 10));

// licence tiers are marginal
assert.strictEqual(R.licence(5e5).total, 5e5 * 4);
assert.strictEqual(R.licence(2e7).total, 10e5 * 4 + 90e5 * 2 + 1e7 * 1);
assert.strictEqual(R.licence(0).total, 0);

// monotonic in the right direction
const up = (k, v) => R.estimate({ [k]: v }, m);
assert.ok(up('fraudExposure', 100e7).protectedYear > r.protectedYear);
assert.ok(up('recoveryRate', 0.6).protectedYear > r.protectedYear);
assert.ok(up('realism', 1).protectedYear > r.protectedYear && up('realism', 1).hoursSavedYear > r.hoursSavedYear);
assert.ok(up('accounts', 1e7).hoursSavedYear > r.hoursSavedYear);
assert.ok(up('analystCostPerHour', 1600).analystSavedYear > r.analystSavedYear);

// one bank alone protects less and pays no consortium fee
const b = R.estimate({ scope: 'bank' }, m);
assert.ok(b.protectedYear < r.protectedYear);
assert.strictEqual(b.consortiumFee, 0);
near(b.holdOurs, CASHOUT.aggregate.savedPct * 0.537 / 0.856, 1e-9, 'single-bank hold');

// robust to bad input
const z = R.estimate({ fraudExposure: -5, recoveryRate: 7, realism: NaN, accounts: 0 }, m);
assert.strictEqual(z.protectedYear, 0);
assert.ok(isFinite(z.costYear) && z.paybackMonths === Infinity);

// sources: primary https links only, every compliance row's source exists
const PRIMARY = /^https:\/\/(www\.)?(rbi\.org\.in|rbidocs\.rbi\.org\.in|fiuindia\.gov\.in|meity\.gov\.in|pib\.gov\.in)\//;
R.SOURCES.forEach((s) => assert.ok(PRIMARY.test(s.url), s.url));
R.COMPLIANCE.forEach((c) => c.src.forEach((id) => assert.ok(R.SOURCES.find((s) => s.id === id), `source ${id}`)));
assert.ok(R.COMPLIANCE.length >= 6);

// HTML renders, labels estimates, carries the disclaimer, no script
const html = R.panelHTML({}, m, 'consortium');
assert.ok(/Estimate/.test(html) && /Not legal advice/.test(html) && /data-roi-out/.test(html));
assert.ok(!/<script/i.test(html));
assert.strictEqual((html.match(/<sup>/g) || []).length, R.COMPLIANCE.reduce((t, c) => t + c.src.length, 0));
const st = { inputs: { recoveryRate: 0.5 } };
R.panelHTML(st, m, 'bank');
assert.strictEqual(st.inputs.recoveryRate, 0.5);
assert.strictEqual(st.inputs.scope, 'bank');
R.wire(null, st, m); // no DOM: no throw

console.log(`roi ok · default ${R.inrShort(r.protectedYear)} protected/yr, ${Math.round(r.hoursSavedYear)} analyst h/yr, cost ${R.inrShort(r.costYear)}/yr, payback ${r.paybackMonths.toFixed(1)} mo`);
