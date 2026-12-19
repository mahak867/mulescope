/*
 * MuleScope live stream: the 30-day ledger replayed as if it were arriving in production.
 *
 *   create(E, data, opts)  a stream over the dataset. Every `step` simulated hours it re-runs the
 *                          engine's own scoring (unchanged) on the transactions seen so far, caches
 *                          the result and emits time-stamped events: an alert when an account first
 *                          crosses the threshold, a cluster when a new multi-account network appears.
 *                          Warm-up hold: the graph model was trained on full 30-day histories, so on a
 *                          thin history it is over-eager. An alert carried only by the model (reason
 *                          codes alone below the threshold) is held, not raised, until the account has
 *                          `holdTxns` transfers in view. The end-of-window run releases every hold, so
 *                          the final state is exactly the normal full-data result.
 *   feedback / retune      investigator labels (confirmed mule / false alarm) and a transparent,
 *                          bounded threshold suggestion computed from the labelled scores. The
 *                          suggestion is advice only; nothing here changes a threshold by itself.
 *
 * Reads data and engine output only; it never changes generation, scores, rules or the model.
 * Runs in the browser (window.MuleStream) and in Node (require). All data is synthetic.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MuleStream = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SHORT = { G1: 'GNN', R1: 'Pass-through', R2: 'Fan-in/out', R3: 'Cross-bank', R4: 'Structuring', R5: 'New + velocity', R6: 'Circular', R7: 'Cash-out', R8: 'Risky links', H1: 'Legit hub' };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const when = (t) => { const d = Math.floor(t / 24) + 1, h = Math.floor(t % 24), m = Math.floor((t % 1) * 60); return `D${d} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`; };
  const inrShort = (x) => (x >= 1e7 ? '₹' + (x / 1e7).toFixed(2) + ' Cr' : x >= 1e5 ? '₹' + (x / 1e5).toFixed(1) + ' L' : '₹' + Math.round(x).toLocaleString('en-IN'));

  // dataset view with only the transactions at or before T, original order kept (so the final step
  // feeds the engine exactly the same input as a normal full run)
  function prefix(data, T, full) {
    return {
      seed: data.seed, accounts: data.accounts, rings: data.rings, unlabeled: data.unlabeled,
      txns: full ? data.txns : data.txns.filter((x) => x.t <= T),
      byId: data.byId, banks: data.banks, hours: data.hours,
    };
  }

  function create(E, data, opts = {}) {
    if (!E || !data) throw new Error('MuleStream: engine and data required');
    const hours = opts.hours || data.hours || E.HOURS || 720;
    const step = Math.max(1, opts.step || 6);
    const scope = opts.scope || 'consortium';
    const runOpts = opts.gnn ? { gnn: opts.gnn } : {};
    let th = opts.threshold ?? 50;
    const holdTxns = opts.holdTxns ?? 15;

    // step boundaries; the last one always includes every transaction
    const maxT = data.txns.reduce((m, x) => Math.max(m, x.t), 0);
    const end = Math.max(hours, maxT);
    const times = [];
    for (let T = step; T < end; T += step) times.push(T);
    times.push(end);

    // sorted transaction times (counters) and each account's first appearance (graph reveal)
    const sortedT = Float64Array.from(data.txns.map((x) => x.t)).sort();
    const firstSeen = new Map(), timesOf = new Map();
    for (const x of data.txns) {
      for (const id of [x.src, x.dst]) {
        const p = firstSeen.get(id); if (p === undefined || x.t < p) firstSeen.set(id, x.t);
        let a = timesOf.get(id); if (!a) timesOf.set(id, (a = [])); a.push(x.t);
      }
    }
    for (const a of timesOf.values()) a.sort((p, q) => p - q);
    const countUpTo = (arr, t) => { if (!arr) return 0; let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] <= t) lo = m + 1; else hi = m; } return lo; };

    const results = []; // results[i] = { T, res, view } for times[i]
    const events = [];
    const everFlagged = new Set();
    const clustered = new Set();

    // res: the engine's own result on the prefix; view: the same with warm-up holds applied
    function runAt(i) {
      const T = times[i], last = i === times.length - 1;
      const pd = prefix(data, T, last);
      const res = E.run(pd, th, scope, runOpts);
      if (last) return { T, res, view: Object.assign({}, res, { held: [] }) };
      const flagged = new Set(), held = [];
      for (const id of res.flagged) {
        const s = res.scores.get(id);
        const rule = s.ruleScore ?? s.score;
        if (!(firstSeen.get(id) <= T)) continue; // no transfer in view yet: nothing to alert on
        if (rule >= th || countUpTo(timesOf.get(id), T) >= holdTxns) flagged.add(id); else held.push(id);
      }
      const metrics = E.evaluate(pd, flagged);
      metrics.ringMapping = res.metrics.ringMapping;
      const view = Object.assign({}, res, { flagged, held, metrics, clusters: E.clusters(pd, res.scores, flagged, scope) });
      return { T, res, view };
    }
    function emit(T, res) {
      const fresh = [];
      const newly = [...res.flagged].filter((id) => !everFlagged.has(id))
        .map((id) => res.scores.get(id)).sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
      for (const s of newly) {
        everFlagged.add(s.id);
        const pos = s.reasons.filter((r) => r.pts > 0);
        fresh.push({ type: 'alert', t: T, id: s.id, score: s.score, codes: pos.slice(0, 3).map((r) => r.code), inAmt: s.f.inAmt });
      }
      for (const c of res.clusters) {
        if (c.size < 2 || c.members.some((m) => clustered.has(m))) continue;
        fresh.push({ type: 'cluster', t: T, name: c.name, size: c.size, typology: c.typology, members: c.members.slice(), banks: c.banks.length, value: c.value });
      }
      for (const c of res.clusters) if (c.size >= 2) for (const m of c.members) clustered.add(m);
      for (const ev of fresh) { ev.seq = events.length; events.push(ev); }
      return fresh;
    }

    const api = {
      hours: end, step, times, scope,
      get threshold() { return th; },
      get computed() { return results.length; },
      get done() { return results.length >= times.length; },
      get lastT() { return results.length ? results[results.length - 1].T : 0; },
      events,
      // score the next step; returns { T, res, events } or null when the stream has ended
      next() {
        const i = results.length;
        if (i >= times.length) return null;
        const r = runAt(i);
        results.push(r);
        return { T: r.T, res: r.res, view: r.view, events: emit(r.T, r.view) };
      },
      // score every step up to simulated time t (at most maxSteps of them); returns steps run
      runUntil(t, maxSteps = Infinity) {
        let n = 0;
        while (results.length < times.length && times[results.length] <= t + 1e-9 && n < maxSteps) { api.next(); n++; }
        return n;
      },
      // latest scored result at or before t (null before the first step)
      resultAt(t) {
        let lo = 0, hi = results.length - 1, best = null;
        while (lo <= hi) { const m = (lo + hi) >> 1; if (results[m].T <= t + 1e-9) { best = results[m]; lo = m + 1; } else hi = m - 1; }
        return best;
      },
      txnsSeen(t) { let lo = 0, hi = sortedT.length; while (lo < hi) { const m = (lo + hi) >> 1; if (sortedT[m] <= t) lo = m + 1; else hi = m; } return lo; },
      seen(id, t) { const f = firstSeen.get(id); return f !== undefined && f <= t; },
      txnsOf(id, t) { return countUpTo(timesOf.get(id), t); },
      holdTxns,
      firstSeen,
      // counters shown while streaming
      stats(t) {
        const r = api.resultAt(t);
        let alerts = 0, clusters = 0;
        for (const ev of events) { if (ev.t > t) break; if (ev.type === 'alert') alerts++; else clusters++; }
        let money = 0;
        if (r) for (const id of r.view.flagged) money += r.view.scores.get(id).f.inAmt;
        return { t, T: r ? r.T : 0, txns: api.txnsSeen(t), alerts, clusters, active: r ? r.view.flagged.size : 0, held: r ? r.view.held.length : 0, money };
      },
      eventsUntil(t) { return events.filter((ev) => ev.t <= t); },
      // a new threshold applies from the current step on (the current step is re-scored); past events stay
      setThreshold(v) {
        if (v === th) return null;
        th = v;
        if (!results.length) return null;
        const i = results.length - 1;
        const r = runAt(i);
        results[i] = r;
        return { T: r.T, res: r.res, view: r.view, events: emit(r.T, r.view) };
      },
    };
    return api;
  }

  // ---------- investigator feedback ----------
  // store: Map id -> { label: 'mule' | 'false', t, score }. Setting the same label again clears it.
  function feedback(store, id, label, meta = {}) {
    if (label !== 'mule' && label !== 'false') throw new Error('MuleStream.feedback: label must be "mule" or "false"');
    const cur = store.get(id);
    if (cur && cur.label === label) { store.delete(id); return null; }
    const row = { label, t: meta.t ?? null, score: meta.score ?? null };
    store.set(id, row);
    return row;
  }

  const scoreOf = (scores, id) => { const s = scores.get ? scores.get(id) : scores[id]; return s == null ? null : typeof s === 'number' ? s : s.score; };
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;

  // Suggest a threshold from labelled scores, never applied automatically.
  //   - keeps every confirmed mule flagged (suggested threshold <= lowest confirmed score)
  //   - removes as many dismissed alerts as possible (a score s is removed when s < threshold)
  //   - bounded to [min, max] and at most maxStep away from the current threshold
  // If a confirmed mule sits below the current threshold, it suggests lowering to restore it.
  function retune({ labels, scores, th, min = 10, max = 90, maxStep = 25 }) {
    const conf = [], dis = [];
    for (const [id, row] of labels) {
      const sc = scoreOf(scores, id);
      if (sc == null) continue;
      (row.label === 'mule' ? conf : dis).push({ id, score: sc });
    }
    const nC = conf.length, nF = dis.length;
    const minC = nC ? Math.min(...conf.map((x) => x.score)) : null;
    const flaggedNow = (sc) => sc >= th;
    const unreviewed = [];
    if (scores && typeof scores.forEach === 'function') scores.forEach((s, id) => { if (!labels.has(id)) { const sc = scoreOf(scores, id); if (sc != null) unreviewed.push(sc); } });
    const out = { ok: false, from: th, to: th, confirmed: nC, dismissed: nF, removes: 0, restores: 0, reraises: 0, unreviewedDropped: 0, unreviewedAdded: 0, text: '' };
    if (!nC && !nF) { out.text = 'Label alerts as confirmed mule or false alarm to get a threshold suggestion.'; return out; }

    // a confirmed mule is no longer flagged: lowering wins (never lose a confirmed mule)
    if (nC && minC < th) {
      const to = Math.max(min, minC, th - maxStep);
      if (to < th) {
        out.ok = true; out.to = to;
        out.restores = conf.filter((x) => x.score < th && x.score >= to).length;
        out.reraises = dis.filter((x) => x.score < th && x.score >= to).length;
        out.unreviewedAdded = unreviewed.filter((sc) => sc < th && sc >= to).length;
        out.text = `${plural(out.restores, 'confirmed mule')} below the threshold: threshold ${th} → ${to} would flag ${out.restores === 1 ? 'it' : 'them'} again` +
          (out.reraises ? `, re-raises ${plural(out.reraises, 'dismissed alert')}` : '') +
          (out.unreviewedAdded ? ` (adds ${plural(out.unreviewedAdded, 'unreviewed alert')})` : '');
        return out;
      }
    }

    const active = dis.filter((x) => flaggedNow(x.score));
    if (!nF) { out.text = `${plural(nC, 'confirmed mule')}, no false alarms dismissed yet: threshold ${th} stays.`; return out; }
    if (!active.length) { out.text = `${plural(nF, 'false alarm')} dismissed, all already below threshold ${th}.`; return out; }
    const cap = Math.min(max, th + maxStep, nC ? minC : Infinity);
    const cands = active.map((x) => x.score + 1).filter((v) => v > th && v <= cap);
    if (!cands.length) {
      const nA = active.length, one = nA === 1;
      const head = nA === nF ? `${plural(nF, 'false alarm')} dismissed` : `${plural(nF, 'false alarm')} dismissed, ${nA} still flagged`;
      out.text = nC && Math.min(...active.map((x) => x.score)) >= minC
        ? `${head}: ${one ? 'it scores' : 'they score'} at or above the lowest confirmed mule (${minC}), so no threshold removes ${one ? 'it' : 'them'} without losing a confirmed mule.`
        : `${head}: removing ${one ? 'it' : 'them'} needs more than +${maxStep} or a threshold above ${max}; review more alerts.`;
      return out;
    }
    const to = Math.max(...cands);
    out.ok = true; out.to = to;
    out.removes = active.filter((x) => x.score < to).length;
    out.unreviewedDropped = unreviewed.filter((sc) => sc >= th && sc < to).length;
    out.text = `${plural(nF, 'false alarm')} dismissed: threshold ${th} → ${to} would remove ${out.removes} of them, ` +
      (nC ? `keeps all ${nC} confirmed` : 'no mule confirmed yet') +
      (out.unreviewedDropped ? ` (also clears ${plural(out.unreviewedDropped, 'unreviewed alert')})` : '');
    return out;
  }

  // ---------- HTML helpers (dark institutional panel markup; app.js wires the buttons) ----------
  function fbButtons(id, fb) {
    const l = fb && fb.label;
    return `<span class="fb"><button class="fbbtn${l === 'mule' ? ' on mule' : ''}" data-fb="mule" data-id="${esc(id)}" aria-pressed="${l === 'mule'}">Confirm mule</button><button class="fbbtn${l === 'false' ? ' on false' : ''}" data-fb="false" data-id="${esc(id)}" aria-pressed="${l === 'false'}">False alarm</button></span>`;
  }
  function eventHTML(ev, store, fresh) {
    if (ev.type === 'cluster') {
      return `<div class="lv-ev lv-cl${fresh ? ' new' : ''}"><span class="lv-t">${when(ev.t)}</span><b>New network ${esc(ev.name)}</b><small>${esc(ev.typology)} · ${ev.size} accounts · ${ev.banks} bank${ev.banks === 1 ? '' : 's'}</small></div>`;
    }
    return `<div class="lv-ev${fresh ? ' new' : ''}" data-id="${esc(ev.id)}"><span class="lv-t">${when(ev.t)}</span><span class="lv-who"><a class="lv-id" data-go="${esc(ev.id)}" title="Inspect ${esc(ev.id)}">${esc(ev.id)}</a> ` +
      `<small>${ev.codes.map((c) => `<code title="${esc(SHORT[c] || c)}">${c}</code>`).join(' ')}</small></span><span class="lv-sc">${ev.score}</span>${fbButtons(ev.id, store && store.get(ev.id))}</div>`;
  }
  function retuneHTML(r, undo) {
    if (!r) return '';
    const btn = r.ok ? `<button class="fbbtn apply" data-retune="apply">Apply ${r.to}</button>` : '';
    const u = undo != null ? `<button class="fbbtn" data-retune="undo">Undo (${undo})</button>` : '';
    return `<div class="retune${r.ok ? ' ok' : ''}"><span class="rt-h">Threshold suggestion</span><p>${esc(r.text)}</p>${btn || u ? `<div class="rt-a">${btn}${u}</div>` : ''}</div>`;
  }

  return { create, prefix, feedback, retune, eventHTML, fbButtons, retuneHTML, when, inrShort, SHORT };
});
