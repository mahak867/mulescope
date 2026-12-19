// What-if per account: which signals, if absent, would bring a score under the alert threshold.
// Pure arithmetic on the reason codes the engine already returned. It does not re-run the model.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MuleWhatIf = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const clamp = (v) => Math.max(0, Math.min(100, Math.round(v)));
  function compute(reasons, score, th) {
    const raw = reasons.reduce((s, r) => s + r.pts, 0);
    const pos = reasons.filter((r) => r.pts > 0).slice().sort((a, b) => b.pts - a.pts);
    const flagged = score >= th;
    const rows = pos.map((r) => { const without = clamp(raw - r.pts); return { code: r.code, pts: r.pts, without, clears: flagged && without < th }; });
    const minSet = [];
    let left = raw;
    if (flagged) for (const r of pos) { if (clamp(left) < th) break; left -= r.pts; minSet.push(r.code); }
    return { raw, score, th, flagged, rows, minSet, after: clamp(left), single: rows.filter((r) => r.clears).map((r) => r.code), gap: flagged ? 0 : th - score };
  }
  return { compute };
});
