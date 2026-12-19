/*
 * MuleScope hardened mode — the standard detector side by side with a GraphSAGE trained on evasive mules.
 *
 *   pickModel(models, mode, scope)        which GNN weights a scoring mode uses ({model, fallback})
 *   redteam(R, engine, data, level, seed) rewrite a dataset with the red-team tactics of one level
 *   compare(engine, data, models, th, known)
 *                                         Rules, Rules + GNN and Hardened scored on the SAME data,
 *                                         consortium view, at threshold th
 *   toHTML(cmp, opts)                     the side-by-side table for the Metrics tab
 *
 * models is { consortium, bank, hardened } (the JSON weights in public/model/).
 * Nothing here changes scoring rules, the GNN or the data generator: it only chooses which
 * weights to hand to engine.run and reads the metrics it returns.
 * Runs in the browser (window.MuleHardened) and in Node (require).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MuleHardened = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MODES = [
    { key: 'rules', label: 'Rules' },
    { key: 'gnn', label: 'Rules + GNN' },
    { key: 'hardened', label: 'Hardened' },
  ];
  const LABEL = Object.fromEntries(MODES.map((m) => [m.key, m.label]));

  // Hardened weights exist for the consortium graph only; a single bank keeps its own model.
  function pickModel(models, mode, scope) {
    if (!models || mode === 'rules') return { model: null, fallback: false };
    if (mode === 'hardened') {
      if (scope !== 'bank' && models.hardened) return { model: models.hardened, fallback: false };
      return { model: models[scope] || null, fallback: true };
    }
    return { model: models[scope] || null, fallback: false };
  }

  function redteam(R, engine, data, level, seed) {
    if (!R || typeof R.evade !== 'function') throw new Error('red-team module not available');
    const L = Math.max(0, Math.min(4, Math.round(Number(level) || 0)));
    const d = R.evade(engine, data, L, seed ?? data.seed ?? 2029);
    const info = (R.LEVELS || [])[L] || { label: 'Level ' + L, short: '' };
    d.redteam = Object.assign({}, d.redteam, { level: L, label: info.label, short: info.short, seed: seed ?? data.seed ?? 2029 });
    return d;
  }

  function row(key, metrics) {
    const m = metrics;
    return {
      key, label: LABEL[key], precision: m.precision, recall: m.recall, f1: m.f1,
      caught: m.tp, mules: m.tp + m.fn, fp: m.fp, flagged: m.flagged, ringsHit: m.ringsHit, rings: m.rings,
    };
  }

  // known: optional { rules, gnn, hardened } engine results already computed at consortium scope and threshold th
  function compare(engine, data, models, th = 50, known = {}) {
    if (!engine || !data || data.unlabeled || !models || !models.consortium) return null;
    const out = { scope: 'consortium', threshold: th, rows: [] };
    for (const { key } of MODES) {
      let res = known && known[key];
      if (!res) {
        const pick = pickModel(models, key, 'consortium');
        if (key !== 'rules' && !pick.model) continue;
        res = engine.run(data, th, 'consortium', pick.model ? { gnn: pick.model } : {});
      }
      out.rows.push(row(key, res.metrics));
    }
    out.by = Object.fromEntries(out.rows.map((r) => [r.key, r]));
    const g = out.by.gnn, h = out.by.hardened;
    out.recallGap = g && h ? h.recall - g.recall : 0;
    out.fpDelta = g && h ? h.fp - g.fp : 0;
    return out;
  }

  // one short line for a box header
  function headline(cmp) {
    if (!cmp || !cmp.by.gnn || !cmp.by.hardened) return '';
    const pc = (x) => (x * 100).toFixed(1) + '%';
    return `recall ${pc(cmp.by.gnn.recall)} default · ${pc(cmp.by.hardened.recall)} hardened`;
  }

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const pc = (x) => (x * 100).toFixed(1) + '%';

  // opts.redteam: data.redteam of the current dataset (or null); opts.current: active scoring mode key
  function toHTML(cmp, opts = {}) {
    if (!cmp) return '<p class="empty">Needs labelled data and the GNN models.</p>';
    const rt = opts.redteam && opts.redteam.level > 0 ? opts.redteam : null;
    const cols = cmp.rows;
    const best = (f, hi) => { const v = cols.map(f); return hi ? Math.max(...v) : Math.min(...v); };
    const cell = (r, f, fmt, hi) => {
      const v = f(r), top = v === best(f, hi) && cols.some((o) => f(o) !== v);
      return `<td class="${top ? 'us' : ''}${r.key === opts.current ? ' hz-cur' : ''}">${fmt(v, r)}</td>`;
    };
    const lines = [
      ['Precision', (r) => r.precision, (v) => pc(v), true],
      ['Recall', (r) => r.recall, (v) => pc(v), true],
      ['Mules caught', (r) => r.caught, (v, r) => `${v}/${r.mules}`, true],
      ['False positives', (r) => r.fp, (v) => String(v), false],
      ['Rings hit', (r) => r.ringsHit, (v, r) => `${v}/${r.rings}`, true],
    ];
    const head = cols.map((r) => `<th class="${r.key === opts.current ? 'hz-cur' : ''}">${esc(r.label)}</th>`).join('');
    const body = lines.map(([k, f, fmt, hi]) => `<tr><td>${k}</td>${cols.map((r) => cell(r, f, fmt, hi)).join('')}</tr>`).join('');
    const g = cmp.by.gnn, h = cmp.by.hardened;
    let note = '';
    if (g && h) {
      if (rt) {
        note = `<div class="callout hz-alert">Red team active: <b>L${rt.level} ${esc(rt.label || '')}</b>. The default model catches <b>${g.caught} of ${g.mules}</b> mules (recall ${pc(g.recall)}); the hardened model catches <b>${h.caught} of ${h.mules}</b> (recall ${pc(h.recall)}) with ${h.fp} false positive${h.fp === 1 ? '' : 's'}. Same data, same rules, same threshold; only the GraphSAGE weights differ.</div>`;
      } else {
        const cost = h.fp - g.fp, lost = g.caught - h.caught;
        const free = cost <= 0 && lost <= 0;
        note = `<div class="callout">On this unaltered data the hardened model ${free ? '<b>costs nothing</b>' : 'costs little'}: ${h.caught}/${h.mules} mules caught vs ${g.caught}/${g.mules}, ${h.fp} false positive${h.fp === 1 ? '' : 's'} vs ${g.fp}. Its value shows when mules adapt; use <b>Red team</b> under Dataset to rewrite this data with evasion tactics.</div>`;
      }
    }
    return `<div class="hz"><table class="compare hz-table"><tr><th></th>${head}</tr>${body}</table>${note}`
      + `<div class="hz-note">Live, consortium view, threshold ${cmp.threshold}. Hardened: GraphSAGE trained on evasive mules from separate datasets.</div></div>`;
  }

  return { MODES, pickModel, redteam, compare, headline, toHTML };
});
