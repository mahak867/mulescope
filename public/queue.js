// Investigator queue view: how good is the top of the alert list, and what would precision be at a real-world mule rate?
// Follows how the RBIH NFPC study reports detectors (precision and recall in the top k alerts), arXiv 2610.21314.
// Pure arithmetic on scores the engine already returned. It does not change scoring.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MuleQueue = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const REAL_RATE = 0.026; // 2,488 mules among 94,063 labelled accounts in the RBIH NFPC release (arXiv 2610.21314)
  const KS = [25, 50, 100];
  // order every scorable account by score (ties broken by id so the list is stable)
  function ranked(data, scores) {
    return data.accounts.filter((a) => !a.system && scores.has(a.id)).map((a) => ({ id: a.id, s: scores.get(a.id).score, y: a.label ? 1 : 0 }))
      .sort((x, y) => y.s - x.s || (x.id < y.id ? -1 : 1));
  }
  // precision at a target prevalence: reweight negatives by the odds ratio between the target rate and this dataset's rate
  function atRate(tp, fp, pos, neg, rate) {
    if (!pos || !neg || tp + fp === 0) return null;
    const w = (pos / neg) * ((1 - rate) / rate);
    return tp / (tp + fp * w);
  }
  function compute(data, scores, threshold, rate = REAL_RATE) {
    const r = ranked(data, scores);
    const pos = r.reduce((n, x) => n + x.y, 0), neg = r.length - pos;
    const top = KS.filter((k) => k <= r.length).map((k) => { const tp = r.slice(0, k).reduce((n, x) => n + x.y, 0); return { k, tp, precision: tp / k, recall: pos ? tp / pos : 0, ceiling: Math.min(1, pos / k) }; });
    const fl = r.filter((x) => x.s >= threshold); const tp = fl.reduce((n, x) => n + x.y, 0), fp = fl.length - tp;
    return { n: r.length, pos, neg, prevalence: r.length ? pos / r.length : 0, rate, top, alerts: fl.length, tp, fp, precision: fl.length ? tp / fl.length : 0, precisionAtRate: atRate(tp, fp, pos, neg, rate) };
  }
  return { compute, atRate, ranked, REAL_RATE, KS };
});
