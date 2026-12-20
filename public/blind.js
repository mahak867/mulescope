/*
 * MuleScope label-blind check: score a copy of the dataset with every ground-truth field wiped
 * (label, ring, role, account kind, names, planted-ring list) and confirm every score and reason is unchanged.
 * Proves the detector never reads the hidden answers; only evaluate() does. Read-only on the data.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MuleBlind = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  function blind(d) {
    const accounts = d.accounts.map((a) => (a.system ? { ...a } : { ...a, kind: 'account', label: 0, ring: null, role: null, name: null }));
    return { ...d, accounts, byId: new Map(accounts.map((a) => [a.id, a])), rings: [] };
  }
  // runs the same detector twice (with and without labels); returns how many accounts differ
  function check(engine, data, threshold, scope, opts) {
    const t0 = Date.now();
    const a = engine.run(data, threshold, scope, opts || {}).scores;
    const b = engine.run(blind(data), threshold, scope, opts || {}).scores;
    let changed = 0, first = null;
    for (const [id, s] of a) {
      const t = b.get(id);
      const same = t && t.score === s.score && t.reasons.length === s.reasons.length && t.reasons.every((r, i) => r.code === s.reasons[i].code);
      if (!same) { changed++; if (!first) first = id; }
    }
    return { accounts: a.size, changed, first, ms: Date.now() - t0 };
  }
  return { blind, check };
});
