/*
 * MuleScope external validation: scores a transaction graph that MuleScope was NOT built from
 * (IBM AMLSim sample outputs) and reports honest account-level metrics.
 * Pure helpers only: it adapts external rows into the engine's data model and reads engine output;
 * it never changes scoring rules, the GNN or the engine's own synthetic data.
 * Runs in the browser (window.MuleExternal) and in Node (require).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MuleExternal = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const median = (arr) => {
    if (!arr.length) return 0;
    const s = arr.slice().sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };

  // ---------- adapter: external rows -> MuleScope data model ----------
  // nodes: [{ id, label }]   txns: [{ src, dst, amount, step }]
  // opts.amountScale: multiply external amounts (fit label-free, see fitAmountScale)
  // opts.hoursPerStep: simulator step length in hours (AMLSim: 1 step = 1 day)
  // opts.bank: single bank code (the source has no bank field, so no cross-bank signal)
  // opts.age: account age in days (the source has no age field; a neutral mature value)
  function adapt(nodes, txns, opts = {}) {
    const scale = opts.amountScale ?? 1;
    const hps = opts.hoursPerStep ?? 24;
    const bank = opts.bank || 'AST';
    const age = opts.age ?? 1000;
    const prefix = opts.prefix || 'X';
    const key = (id) => `${prefix}-${id}`;
    const accounts = nodes.map((n) => ({ id: key(n.id), bank, kind: 'customer', age, label: n.label ? 1 : 0, ring: null, role: null, system: false, name: null }));
    const byId = new Map(accounts.map((a) => [a.id, a]));
    // keep simulator order inside a step: small increasing offset, never crossing into the next step
    const perStep = new Map();
    for (const x of txns) perStep.set(x.step, (perStep.get(x.step) || 0) + 1);
    const seenInStep = new Map();
    const out = [];
    for (const x of txns) {
      const s = key(x.src), d = key(x.dst);
      if (!byId.has(s) || !byId.has(d)) continue;
      const k = seenInStep.get(x.step) || 0; seenInStep.set(x.step, k + 1);
      const t = (x.step - 1) * hps + (hps * 0.5 * k) / perStep.get(x.step);
      const amt = Math.max(1, Math.round(x.amount * scale));
      out.push({ id: out.length, src: s, dst: d, amt, t: +t.toFixed(3), ch: 'EXT', note: null });
    }
    // approximate typology groups: connected components of labelled accounts over labelled-to-labelled transfers
    const parent = new Map();
    const find = (a) => { while (parent.get(a) !== a) { parent.set(a, parent.get(parent.get(a))); a = parent.get(a); } return a; };
    for (const a of accounts) if (a.label) parent.set(a.id, a.id);
    for (const x of out) if (parent.has(x.src) && parent.has(x.dst)) { const p = find(x.src), q = find(x.dst); if (p !== q) parent.set(p, q); }
    const groups = new Map();
    for (const id of parent.keys()) { const r = find(id); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(id); }
    const rings = [];
    for (const members of groups.values()) {
      if (members.length < 2) continue;
      const rid = `G${rings.length + 1}`;
      for (const m of members) byId.get(m).ring = rid;
      rings.push({ id: rid, type: 'external', members });
    }
    return { seed: null, external: true, accounts, txns: out, rings, byId, banks: opts.banks || [{ code: bank, name: bank }], hours: Math.max(1, ...out.map((x) => x.t)) };
  }

  // label-free amount calibration: match the external median transfer to the engine's own median transfer
  function fitAmountScale(externalAmounts, engineAmounts) {
    const me = median(externalAmounts), mi = median(engineAmounts);
    return me > 0 ? mi / me : 1;
  }

  // ---------- metrics ----------
  function prf(tp, fp, fn) {
    const precision = tp + fp ? tp / (tp + fp) : 0;
    const recall = tp + fn ? tp / (tp + fn) : 0;
    const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
    return { precision, recall, f1 };
  }
  // average precision (area under the precision-recall curve, step-wise) for account scores
  function averagePrecision(pairs) {
    const s = pairs.slice().sort((a, b) => b.score - a.score);
    const pos = s.reduce((n, p) => n + (p.label ? 1 : 0), 0);
    if (!pos) return 0;
    let tp = 0, fp = 0, ap = 0, i = 0;
    while (i < s.length) {
      let j = i, dtp = 0;
      while (j < s.length && s[j].score === s[i].score) { if (s[j].label) dtp++; else fp++; j++; }
      tp += dtp;
      if (dtp) ap += (dtp / pos) * (tp / (tp + fp));
      i = j;
    }
    return ap;
  }
  function atThreshold(pairs, th) {
    let tp = 0, fp = 0, fn = 0;
    for (const p of pairs) { const f = p.score >= th; if (p.label && f) tp++; else if (p.label) fn++; else if (f) fp++; }
    return { threshold: th, tp, fp, fn, flagged: tp + fp, ...prf(tp, fp, fn) };
  }
  function bestThreshold(pairs, grid) {
    let best = null;
    for (const th of grid) { const m = atThreshold(pairs, th); if (!best || m.f1 > best.f1) best = m; }
    return best;
  }

  // which reason codes fire, among labelled vs unlabelled accounts
  function reasonRates(data, scores) {
    const rate = { pos: {}, neg: {} };
    let np = 0, nn = 0;
    for (const s of scores.values()) {
      const lab = data.byId.get(s.id).label;
      if (lab) np++; else nn++;
      const bucket = lab ? rate.pos : rate.neg;
      for (const r of s.reasons) if (r.pts > 0) bucket[r.code] = (bucket[r.code] || 0) + 1;
    }
    const codes = [...new Set([...Object.keys(rate.pos), ...Object.keys(rate.neg)])].sort();
    return codes.map((c) => ({ code: c, laundering: np ? (rate.pos[c] || 0) / np : 0, normal: nn ? (rate.neg[c] || 0) / nn : 0 }));
  }

  // behaviour profile: mean engine features for laundering vs normal accounts (explains what the rules can see)
  function profile(data, scores, keys) {
    keys = keys || ['inCnt', 'outCnt', 'uniqIn', 'uniqOut', 'passRatio', 'fast24', 'medianIn', 'medianOut', 'inCycle'];
    const acc = { 1: [], 0: [] };
    for (const s of scores.values()) acc[data.byId.get(s.id).label ? 1 : 0].push(s.f);
    const m = (arr, k) => (arr.length ? arr.reduce((t, f) => t + (+f[k] || 0), 0) / arr.length : 0);
    return keys.map((k) => ({ feature: k, laundering: m(acc[1], k), normal: m(acc[0], k) }));
  }

  // feature drift: per-feature standardized mean difference between two sets of engine feature vectors
  function featureDrift(names, refVectors, extVectors) {
    const stats = (V, c) => { const n = V.length; const m = V.reduce((s, v) => s + v[c], 0) / n; const sd = Math.sqrt(V.reduce((s, v) => s + (v[c] - m) ** 2, 0) / n); return { m, sd }; };
    return names.map((name, c) => {
      const a = stats(refVectors, c), b = stats(extVectors, c);
      const pooled = Math.sqrt((a.sd ** 2 + b.sd ** 2) / 2) || 1e-9;
      return { feature: name, reference: a.m, external: b.m, smd: (b.m - a.m) / pooled };
    }).sort((x, y) => Math.abs(y.smd) - Math.abs(x.smd));
  }

  // score one adapted dataset with the engine (rules, and optionally the GNN blend) and summarise
  function evaluateDataset(E, data, opts = {}) {
    const th = opts.threshold ?? 50;
    const rules = E.run(data, th, 'consortium');
    const pairs = [...rules.scores.values()].map((s) => ({ score: s.score, label: data.byId.get(s.id).label }));
    const res = {
      accounts: pairs.length, transactions: data.txns.length,
      laundering: pairs.filter((p) => p.label).length,
      groups: data.rings.length,
      rules: {
        at50: atThreshold(pairs, th),
        groupsHit: rules.metrics.ringsHit,
        averagePrecision: averagePrecision(pairs),
        legacyBaseline: { precision: rules.baseline.precision, recall: rules.baseline.recall, f1: rules.baseline.f1, flagged: rules.baseline.flagged },
        reasonRates: reasonRates(data, rules.scores),
      },
      profile: profile(data, rules.scores),
    };
    res.baseRate = res.laundering / res.accounts;
    if (opts.calibratedThreshold != null) res.rules.atCalibrated = atThreshold(pairs, opts.calibratedThreshold);
    res._pairs = pairs; // internal, stripped before writing
    if (opts.gnn) {
      const g = E.run(data, th, 'consortium', { gnn: opts.gnn });
      const gp = [...g.scores.values()].map((s) => ({ score: s.score, prob: s.gnn, label: data.byId.get(s.id).label }));
      res.gnnBlend = {
        at50: atThreshold(gp, th),
        averagePrecision: averagePrecision(gp),
        gnnOnlyAveragePrecision: averagePrecision(gp.map((p) => ({ score: p.prob, label: p.label }))),
      };
      res._gnnPairs = gp;
    }
    return res;
  }

  // ---------- rendering ----------
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pc = (x) => (x == null ? '–' : (100 * x).toFixed(1) + '%');

  // results: the object written to public/model/external.json
  function toHTML(results) {
    if (!results || !results.datasets) return '<div class="external external-empty">No external validation results loaded.</div>';
    const rows = results.datasets.map((d) => {
      const r = d.rules.at50, c = d.rules.atCalibrated, g = d.gnnBlend ? d.gnnBlend.at50 : null;
      return `<tr class="external-row${d.role === 'calibration' ? ' external-calib' : ''}">` +
        `<td>${esc(d.name)}${d.role === 'calibration' ? ' <span class="external-tag">calibration</span>' : ''}</td>` +
        `<td>${d.accounts.toLocaleString('en-US')} / ${d.laundering.toLocaleString('en-US')}</td>` +
        `<td>${pc(r.precision)} / ${pc(r.recall)} / <b>${pc(r.f1)}</b></td>` +
        `<td>${c ? `${pc(c.precision)} / ${pc(c.recall)} / <b>${pc(c.f1)}</b>` : '–'}</td>` +
        `<td>${pc(d.rules.averagePrecision)} <span class="external-dim">(chance ${pc(d.baseRate)})</span></td>` +
        `<td>${g ? `${pc(g.f1)} · AP ${pc(d.gnnBlend.averagePrecision)}` : '–'}</td>` +
        `<td>${pc(d.rules.legacyBaseline.precision)} / ${pc(d.rules.legacyBaseline.recall)}</td></tr>`;
    }).join('');
    const pub = (results.published || []).map((p) =>
      `<tr class="external-pub"><td>${esc(p.model)}</td><td>${esc(p.dataset)}</td><td>${p.f1.toFixed(2)}%</td><td>${esc(p.level)}</td></tr>`).join('');
    return `<div class="external">` +
      `<div class="external-head">External validation · ${esc(results.source.name)}</div>` +
      `<table class="external-table"><thead><tr><th>Dataset</th><th>Accounts / laundering</th><th>Rules @50 P / R / F1</th><th>Rules @${results.calibration ? results.calibration.threshold : '–'} (calibrated) P / R / F1</th><th>Avg precision</th><th>GNN blend F1</th><th>Legacy volume rule P / R</th></tr></thead><tbody>${rows}</tbody></table>` +
      (pub ? `<div class="external-sub">Published reference (different data, task and training; not directly comparable)</div>` +
        `<table class="external-table external-published"><thead><tr><th>Model</th><th>Dataset</th><th>Minority-class F1</th><th>Level</th></tr></thead><tbody>${pub}</tbody></table>` : '') +
      `<div class="external-note">${esc(results.note || '')}</div></div>`;
  }

  // trained: public/model/external_trained.json (ml/train_external.py); base: public/model/external.json (untrained run)
  function trainedHTML(trained, base) {
    if (!trained || !trained.tests) return '<div class="external external-empty">No external benchmark loaded.</div>';
    const cv = trained.tests.crossValidation, ut = trained.tests.unseenTypology;
    const sd = (r, k) => (r[k + 'Std'] != null ? ` <span class="external-dim">±${(100 * r[k + 'Std']).toFixed(1)}</span>` : '');
    const row = (r, cls) => `<tr class="${cls || ''}"><td>${esc(r.model)}</td><td>${pc(r.precision)}</td><td>${pc(r.recall)}</td><td><b>${pc(r.f1)}</b>${sd(r, 'f1')}</td><td>${r.averagePrecision == null ? '–' : pc(r.averagePrecision)}</td></tr>`;
    const head = '<thead><tr><th>Model</th><th>Precision</th><th>Recall</th><th>F1</th><th>Avg precision</th></tr></thead>';
    const outOfBox = base && base.summary ? `<tr class="external-calib"><td>MuleScope rules, untrained on IBM data</td><td colspan="2">–</td><td><b>${pc(base.summary.testMeanF1At50)}</b></td><td>${pc(base.summary.testMeanAveragePrecision)}</td></tr>` : '';
    const pub = (trained.published && trained.published.rows || []).map((p) => `<tr class="external-pub"><td>${esc(p.model)}</td><td>${esc(p.dataset)}</td><td>${pc(p.f1)}</td></tr>`).join('');
    return `<div class="external">` +
      `<div class="external-sub">5-fold cross-validation · ${esc(cv.dataset)} · ${cv.accounts.toLocaleString('en-US')} accounts, ${cv.laundering.toLocaleString('en-US')} laundering</div>` +
      `<table class="external-table">${head}<tbody>${cv.rows.map((r) => row(r, /Legacy/.test(r.model) ? 'external-pub' : '')).join('')}${outOfBox}</tbody></table>` +
      `<div class="external-sub">Unseen pattern · trained on ${esc(ut.train)}, tested on ${esc(ut.test)}</div>` +
      `<table class="external-table">${head}<tbody>${ut.rows.map((r) => row(r, /Legacy/.test(r.model) ? 'external-pub' : '')).join('')}</tbody></table>` +
      (pub ? `<div class="external-sub">Published context (different IBM dataset, transaction level; not head-to-head)</div><table class="external-table external-published"><thead><tr><th>Model</th><th>Dataset</th><th>F1</th></tr></thead><tbody>${pub}</tbody></table>` : '') +
      `<div class="external-note">${esc(ut.note)} ${esc(trained.published ? trained.published.note : '')} Raw IBM data is not shipped with this app; only results are.</div></div>`;
  }

  return { adapt, fitAmountScale, averagePrecision, atThreshold, bestThreshold, reasonRates, profile, featureDrift, evaluateDataset, toHTML, trainedHTML, median };
});
