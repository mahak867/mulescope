/*
 * MuleScope cash-out timing: "money stopped before cash-out".
 * Replays the 30-day transaction timeline in fixed steps of simulated time, re-runs the
 * engine's own scoring (unchanged) on the transactions seen so far, and measures for every
 * planted ring when it is first flagged, when most of it is flagged, and how much of the
 * laundered value had already left the ring (ATM, wallet off-ramp, other exits) by then.
 * Reads data and engine output only; it never changes generation, scores, rules or the model.
 * Runs in the browser (window.MuleCashout) and in Node (require).
 * All data is synthetic.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.MuleCashout = factory(root);
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  // inflows that are a mule's everyday cover (rented accounts), not laundered value
  const COVER_IN = new Set(['salary', 'p2p']);
  // outflows that are a mule's everyday cover spending, not an exit of laundered value
  const COVER_OUT = new Set(['purchase']);
  const TYPOLOGY = {
    collector: 'Collector fan-out', layering: 'Cross-bank layering', cycle: 'Round-tripping loop',
    smurf: 'Structuring / smurfing',
  };

  function engineRef(e) {
    if (e) return e;
    if (root && root.MuleEngine) return root.MuleEngine;
    if (typeof require === 'function') { try { return require('./engine.js'); } catch (err) { /* browser */ } }
    throw new Error('MuleCashout: engine not available');
  }

  const median = (arr) => {
    if (!arr.length) return null;
    const s = arr.slice().sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);

  // dataset view with only transactions at or before time T (generation untouched, order kept)
  function truncate(data, T) {
    return {
      seed: data.seed, accounts: data.accounts, rings: data.rings,
      txns: data.txns.filter((x) => x.t <= T),
      byId: data.byId, banks: data.banks, hours: data.hours,
    };
  }

  // money movements of each ring: laundered value in, laundered value out (cash-out / exits)
  function ringFlows(data) {
    const ringOf = new Map();
    for (const r of data.rings) for (const m of r.members) ringOf.set(m, r.id);
    const flows = new Map(data.rings.map((r) => [r.id, { start: Infinity, lastExit: -Infinity, inflow: [], exits: [], channels: {} }]));
    for (const x of data.txns) {
      const rs = ringOf.get(x.src), rd = ringOf.get(x.dst);
      if (rd && rs === rd) { const f = flows.get(rd); f.start = Math.min(f.start, x.t); continue; } // internal hop
      if (rd && !COVER_IN.has(x.note)) {
        const f = flows.get(rd);
        f.start = Math.min(f.start, x.t);
        f.inflow.push({ t: x.t, amt: x.amt });
      }
      if (rs && !COVER_OUT.has(x.note)) {
        const f = flows.get(rs);
        const d = data.byId.get(x.dst);
        const ch = d && d.kind === 'atm' ? 'ATM' : x.dst === 'EXT-OFFRAMP' ? 'Off-ramp' : 'Transfer out';
        f.exits.push({ t: x.t, amt: x.amt, from: x.src, ch });
        f.channels[ch] = (f.channels[ch] || 0) + x.amt;
        f.lastExit = Math.max(f.lastExit, x.t);
      }
    }
    return flows;
  }

  // first simulated time at which each account is flagged (alerts stay open once raised)
  function replay(E, data, opts) {
    const step = opts.step || 6;
    const th = opts.threshold ?? 50;
    const scope = opts.scope || 'consortium';
    const runOpts = opts.gnn ? { gnn: opts.gnn } : {};
    const hours = data.hours || E.HOURS || 720;
    const watch = new Set();
    for (const r of data.rings) for (const m of r.members) watch.add(m);
    const first = new Map(), firstBase = new Map();
    const falseAlerts = new Set(), falseBase = new Set();
    const innocent = (id) => { const a = data.byId.get(id); return a && !a.label && !a.system; };
    const t0 = Math.min(...data.txns.map((x) => x.t));
    let steps = 0;
    for (let T = Math.max(step, Math.ceil(t0 / step) * step); ; T += step) {
      const tt = Math.min(T, hours);
      const d = truncate(data, tt);
      const res = E.run(d, th, scope, runOpts);
      steps++;
      for (const id of res.flagged) {
        if (watch.has(id)) { if (!first.has(id)) first.set(id, tt); } else if (innocent(id)) falseAlerts.add(id);
      }
      if (opts.baseline !== false) {
        for (const id of E.baseline(d, res.scores)) {
          if (watch.has(id)) { if (!firstBase.has(id)) firstBase.set(id, tt); } else if (innocent(id)) falseBase.add(id);
        }
      }
      if (tt >= hours) break;
    }
    return { first, firstBase, falseAlerts: falseAlerts.size, falseBase: falseBase.size, steps, step, threshold: th, scope };
  }

  function ringRow(r, f, flagAt) {
    const n = r.members.length;
    const need = Math.floor(n / 2) + 1;
    const times = r.members.map((m) => flagAt.get(m)).filter((t) => t != null).sort((a, b) => a - b);
    const T1 = times.length ? times[0] : null;
    const Tm = times.length >= need ? times[need - 1] : null;
    const entered = f.inflow.reduce((s, x) => s + x.amt, 0);
    const exited = f.exits.reduce((s, x) => s + x.amt, 0);
    const enteredBy = (T) => f.inflow.reduce((s, x) => s + (x.t <= T ? x.amt : 0), 0);
    const exitedBy = (T) => f.exits.reduce((s, x) => s + (x.t <= T ? x.amt : 0), 0);
    const exitedBefore = T1 == null ? exited : exitedBy(T1);
    const holdable = T1 == null ? 0 : Math.max(0, enteredBy(T1) - exitedBy(T1));
    const exitedBeforeMajority = Tm == null ? exited : exitedBy(Tm);
    // conservative: only cash-out leaving an account after that account itself was flagged is stopped
    let stopped = 0;
    for (const x of f.exits) { const t = flagAt.get(x.from); if (t != null && x.t > t) stopped += x.amt; }
    const start = Number.isFinite(f.start) ? f.start : null;
    return {
      id: r.id, type: r.type, typology: TYPOLOGY[r.type] || r.type, members: n,
      start: r1(start),
      firstFlag: T1, majorityFlag: Tm,
      hoursToFirst: T1 == null || start == null ? null : r1(Math.max(0, T1 - start)),
      hoursToMajority: Tm == null || start == null ? null : r1(Math.max(0, Tm - start)),
      flaggedMembers: times.length,
      entered: Math.round(entered), exited: Math.round(exited),
      exitedBeforeFlag: Math.round(exitedBefore), holdable: Math.round(holdable),
      exitedBeforeMajority: Math.round(exitedBeforeMajority),
      stopped: Math.round(stopped),
      // ring-wide hold at the first alert: share of laundered inflow that had not yet left
      savedPct: entered > 0 ? Math.max(0, Math.min(1, (entered - exitedBefore) / entered)) : 0,
      savedAtMajorityPct: entered > 0 ? Math.max(0, Math.min(1, (entered - exitedBeforeMajority) / entered)) : 0,
      // account-level freeze: share of the ring's cash-out stopped
      stoppedPct: exited > 0 ? stopped / exited : 0,
      channels: Object.fromEntries(Object.entries(f.channels).map(([k, v]) => [k, Math.round(v)])),
    };
  }

  function totals(rows) {
    const sum = (k) => rows.reduce((s, x) => s + (x[k] || 0), 0);
    const entered = sum('entered'), exited = sum('exited'), exitedBefore = sum('exitedBeforeFlag');
    const caught = rows.filter((x) => x.firstFlag != null);
    return {
      rings: rows.length, ringsFlagged: caught.length,
      ringsMajority: rows.filter((x) => x.majorityFlag != null).length,
      medianHoursToFirst: median(caught.map((x) => x.hoursToFirst)),
      medianHoursToMajority: median(rows.filter((x) => x.hoursToMajority != null).map((x) => x.hoursToMajority)),
      entered, exited, exitedBeforeFlag: exitedBefore, exitedBeforeMajority: sum('exitedBeforeMajority'),
      holdable: sum('holdable'), stopped: sum('stopped'),
      savedPct: entered > 0 ? (entered - exitedBefore) / entered : 0,
      savedAtMajorityPct: entered > 0 ? (entered - sum('exitedBeforeMajority')) / entered : 0,
      stoppedPct: exited > 0 ? sum('stopped') / exited : 0,
    };
  }

  /**
   * analyze(engine, data, opts) -> { rings, totals, baseline, step, threshold, scope, model }
   * opts: { threshold = 50, scope = 'consortium', gnn = model JSON or null, step = 6 (hours; 12 halves the cost),
 *         (leave gnn null for streaming: the GraphSAGE model was trained on full 30-day graphs and
 *          over-alerts on partial windows, e.g. accounts with little or no history yet),
   *         baseline = true (also replay the legacy volume rule) }
   */
  function analyze(engine, data, opts = {}) {
    const E = engineRef(engine);
    const flows = ringFlows(data);
    const rp = replay(E, data, opts);
    const rows = data.rings.map((r) => ringRow(r, flows.get(r.id), rp.first));
    const out = { seed: data.seed, step: rp.step, threshold: rp.threshold, scope: rp.scope, model: opts.gnn ? 'rules + GraphSAGE' : 'rules', steps: rp.steps, rings: rows, totals: totals(rows) };
    out.totals.falseAlerts = rp.falseAlerts; // innocent accounts alerted at any step of the replay
    if (opts.baseline !== false) {
      const brows = data.rings.map((r) => ringRow(r, flows.get(r.id), rp.firstBase));
      out.baseline = { rings: brows.map((x) => ({ id: x.id, firstFlag: x.firstFlag, hoursToFirst: x.hoursToFirst, hoursToMajority: x.hoursToMajority, exitedBeforeFlag: x.exitedBeforeFlag, holdable: x.holdable, stopped: x.stopped })), totals: totals(brows) };
      out.baseline.totals.falseAlerts = rp.falseBase;
      out.compare = compare(out.rings, out.baseline.rings, out.totals, out.baseline.totals, rp.step);
    }
    return out;
  }

  // MuleScope vs legacy rule, on the rings both of them flag (rings the legacy rule never flags are counted apart)
  function compare(rows, brows, t, bt, step) {
    const lead = [];
    rows.forEach((x, i) => { const b = brows[i].firstFlag; if (x.firstFlag != null && b != null) lead.push(b - x.firstFlag); });
    return {
      medianHoursEarlier: median(lead), ringsCompared: lead.length,
      ringsLegacyMissed: brows.filter((b) => b.firstFlag == null).length,
      ringsMissed: rows.filter((x) => x.firstFlag == null).length,
      extraProtected: bt.exitedBeforeFlag - t.exitedBeforeFlag, // cash-out the legacy rule lets leave before its first alert, that MuleScope does not
      extraStopped: t.stopped - bt.stopped,
      extraHoldable: t.holdable - bt.holdable,
      note: `Legacy rule = engine baseline (>=25 counterparties or >=Rs 5,00,000 volume), replayed on the same ${step}h steps.`,
    };
  }

  // ---------- HTML ----------
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const inr = (x) => '₹' + Math.round(x || 0).toLocaleString('en-IN');
  const lakh = (x) => (Math.abs(x) >= 1e5 ? '₹' + (x / 1e5).toFixed(x >= 1e7 ? 0 : 1) + ' L' : inr(x));
  const pct = (x) => Math.round((x || 0) * 100) + '%';
  const hrs = (x) => (x == null ? '—' : x < 1 ? '<1h' : Math.round(x) + 'h');

  /** toHTML(result) -> HTML string: 3 headline numbers, a per-ring table and a legacy comparison line. */
  function toHTML(res) {
    if (!res || !res.rings) return '<div class="cashout cashout-empty">No cash-out analysis.</div>';
    const t = res.totals;
    const head = [
      ['cashout-k-time', hrs(t.medianHoursToFirst), 'median time from ring start to first alert'],
      ['cashout-k-hold', lakh(t.holdable), 'still inside the rings at the first alert'],
      ['cashout-k-stop', pct(t.savedPct), 'of laundered value not yet cashed out at the first alert'],
    ];
    const rows = res.rings.map((x) => `<tr class="${x.firstFlag == null ? 'cashout-miss' : ''}">
      <td><b>${esc(x.id)}</b> <span class="cashout-typ">${esc(x.typology)}</span></td>
      <td>${hrs(x.hoursToFirst)}</td><td>${hrs(x.hoursToMajority)}</td>
      <td>${inr(x.entered)}</td><td>${inr(x.exitedBeforeFlag)}</td><td>${inr(x.holdable)}</td>
      <td>${pct(x.savedPct)}</td><td>${pct(x.stoppedPct)}</td></tr>`).join('');
    let cmp = '';
    if (res.compare && res.baseline) {
      const c = res.compare, b = res.baseline.totals;
      cmp = `<p class="cashout-compare">Legacy volume rule: first alert on ${b.ringsFlagged}/${b.rings} rings, ${b.falseAlerts} innocent accounts alerted (MuleScope: ${t.falseAlerts}), ${lakh(b.exitedBeforeFlag)} cashed out before its first alert. MuleScope alerts a median <b>${hrs(c.medianHoursEarlier)}</b> earlier on the ${c.ringsCompared} rings both flag, and <b>${lakh(c.extraProtected)}</b> less leaves before the first alert.</p>`;
    }
    return `<div class="cashout">
  <div class="cashout-kpis">${head.map(([c, v, l]) => `<div class="cashout-kpi ${c}"><b>${v}</b><span>${l}</span></div>`).join('')}</div>
  <table class="cashout-table"><thead><tr><th>Ring</th><th>To 1st alert</th><th>To majority</th><th>Laundered in</th><th>Left before alert</th><th>Holdable at alert</th><th>Saved (ring hold)</th><th>Stopped (acct freeze)</th></tr></thead><tbody>${rows}</tbody></table>
  ${cmp}
  <p class="cashout-note">Replayed every ${res.step}h of simulated time with ${esc(res.model)} at threshold ${res.threshold}. Holdable = laundered value that had entered the ring but not yet left (ATM, off-ramp or transfer out) at the first alert. Saved (ring hold) = laundered value not yet cashed out at the first alert, if the ring is held then. Stopped (acct freeze) = lower bound: only cash-out leaving an account after that account itself was flagged. ${t.ringsMajority}/${t.rings} rings mostly flagged; ${pct(t.savedAtMajorityPct)} still in reach at that point. ${t.falseAlerts} innocent accounts alerted during the replay.</p>
</div>`;
  }

  return { analyze, toHTML, ringFlows, truncate, replay: (engine, data, opts = {}) => replay(engineRef(engine), data, opts) };
});
