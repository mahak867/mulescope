/*
 * MuleScope red team — how well does detection hold up when the mules adapt?
 * evade(engine, data, level, seed) returns a NEW dataset in which only the planted
 * rings change their behaviour. Normal accounts keep every transaction they had
 * with each other, and no account's label or ring membership is altered.
 *
 *   level 0  unchanged copy
 *   level 1  split: ring payments broken into pieces under ₹10,000
 *   level 2  slow: every mule waits 26–50 h before forwarding (dwell adds up along the chain)
 *   level 3  blend: mules get a normal life (salary, shopping, bills, P2P) and keep a 10–25% cut
 *   level 4  all of the above, plus fewer hops on layering chains and same-bank re-homing
 *
 * Runs in the browser (window.MuleRedteam) and in Node (require).
 * All data is synthetic. No real accounts, banks or people.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MuleRedteam = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const LEVELS = [
    { level: 0, key: 'none', label: 'No evasion', short: 'Rings behave as generated' },
    { level: 1, key: 'split', label: 'Split payments', short: 'Pieces under ₹10,000, minutes apart' },
    { level: 2, key: 'slow', label: 'Slow hops', short: '26–50 h dwell at every mule' },
    { level: 3, key: 'blend', label: 'Blend in', short: 'Salary, shopping, bills, P2P; keep a cut' },
    { level: 4, key: 'all', label: 'All combined', short: 'Plus fewer hops and same-bank re-homing' },
  ];
  // transactions that carry ring money (as opposed to the cover activity some rented mules already have)
  const RING_NOTES = new Set(['victim payment', 'transfer', 'atm', 'wallet top-up', 'cash deposit', 'fake invoice']);
  const PIECE_CAP = 9500;

  // ---------- seeded randomness (same mulberry32 approach as the engine) ----------
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function makeRng(seed) {
    const r = mulberry32(seed >>> 0);
    return {
      next: r,
      uni: (a, b) => a + (b - a) * r(),
      int: (a, b) => Math.floor(a + (b - a + 1) * r()),
      pick: (arr) => arr[Math.floor(r() * arr.length)],
      chance: (p) => r() < p,
      logn: (median, sigma) => {
        const u = Math.max(1e-9, r()), v = r();
        return median * Math.exp(sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v));
      },
    };
  }
  const channel = (amt) => (amt >= 200000 ? 'NEFT' : amt >= 100000 ? 'IMPS' : 'UPI');

  function clone(data) {
    const c = {
      seed: data.seed,
      accounts: data.accounts.map((a) => ({ ...a })),
      txns: data.txns.map((x) => ({ ...x })),
      rings: data.rings.map((r) => ({ ...r, members: r.members.slice() })),
      banks: data.banks, hours: data.hours,
    };
    c.byId = new Map(c.accounts.map((a) => [a.id, a]));
    return c;
  }

  // ---------- tactics (each mutates the working copy `d`) ----------

  // level 4a: layering chains skip about half of their hops per burst; every hop is still used at least once
  function fewerHops(d, rng, isRing) {
    for (const ring of d.rings) {
      if (ring.type !== 'layering' || ring.members.length < 4) continue;
      const chain = ring.members; // source, hop1 .. hopK in order
      const edgeTx = [];
      for (let i = 0; i + 1 < chain.length; i++) {
        edgeTx.push(d.txns.filter((x) => x.src === chain[i] && x.dst === chain[i + 1] && isRing(x)).sort((a, b) => a.t - b.t));
      }
      const bursts = Math.min(...edgeTx.map((e) => e.length));
      if (bursts < 2) continue;
      const K = chain.length - 1; // intermediate + last hops are chain[1..K]
      const skip = Array.from({ length: bursts }, () => chain.map((_, i) => i > 0 && i < K && rng.chance(0.5)));
      for (let i = 1; i < K; i++) if (skip.every((s) => s[i])) skip[rng.int(0, bursts - 1)][i] = false;
      const drop = new Set();
      const add = [];
      for (let b = 0; b < bursts; b++) {
        let prev = 0;
        for (let i = 1; i <= K; i++) {
          if (skip[b][i]) continue;
          const into = edgeTx[i - 1][b]; // original transfer into chain[i]
          if (prev !== i - 1) {
            for (let j = prev; j < i; j++) drop.add(edgeTx[j][b]);
            add.push({ ...into, src: chain[prev] });
          }
          prev = i;
        }
      }
      d.txns = d.txns.filter((x) => !drop.has(x)).concat(add);
    }
  }

  // level 4b: re-home mules at the bank of the mule they pay most, so ring transfers stay inside one bank
  function sameBank(d, rng, mules, isRing) {
    const used = new Set(d.accounts.map((a) => a.id));
    const rename = new Map();
    for (const ring of d.rings) {
      for (const id of ring.members) {
        if (!rng.chance(0.6)) continue;
        const cur = rename.get(id) || id;
        const a = d.byId.get(cur);
        const paid = new Map();
        for (const x of d.txns) if (x.src === cur && mules.has(x.dst) && isRing(x)) paid.set(x.dst, (paid.get(x.dst) || 0) + x.amt);
        if (!paid.size) continue;
        const top = [...paid.entries()].sort((p, q) => q[1] - p[1])[0][0];
        const bank = d.byId.get(top).bank;
        if (bank === a.bank) continue;
        let nid; do { nid = `${bank}-${rng.int(1000, 9999)}`; } while (used.has(nid));
        used.add(nid);
        const oldBank = a.bank;
        d.byId.delete(cur); a.id = nid; a.bank = bank; d.byId.set(nid, a);
        rename.set(id, nid);
        mules.delete(cur); mules.add(nid);
        for (const x of d.txns) {
          if (x.src === cur) { x.src = nid; if (x.dst === `ATM-${oldBank}`) x.dst = `ATM-${bank}`; }
          if (x.dst === cur) { x.dst = nid; if (x.src === `CASH-${oldBank}`) x.src = `CASH-${bank}`; }
        }
      }
    }
    for (const ring of d.rings) ring.members = ring.members.map((m) => rename.get(m) || m);
  }

  // level 3: keep a cut at every mule (propagated downstream) and add a normal-looking life
  function blend(d, rng, mules, isRing) {
    const cut = new Map([...mules].map((id) => [id, rng.uni(0.1, 0.25)]));
    const facIn = new Map();
    const order = d.txns.filter(isRing).sort((a, b) => a.t - b.t);
    for (const x of order) {
      if (!mules.has(x.src)) continue;
      const fac = (facIn.get(x.src) ?? 1) * (1 - cut.get(x.src));
      x.amt = Math.max(1, Math.round(x.amt * fac));
      if (mules.has(x.dst)) facIn.set(x.dst, Math.max(facIn.get(x.dst) ?? 0, fac));
    }
    const normal = d.accounts.filter((a) => !a.system && !a.label);
    const of = (kind) => d.accounts.filter((a) => a.kind === kind);
    const merchants = of('merchant'), billers = of('biller'), payrolls = of('payroll'), businesses = of('business');
    const customers = normal.filter((a) => a.kind === 'customer');
    const H = d.hours;
    const tx = (src, dst, amt, t, note) => { if (src && dst && amt >= 1) d.txns.push({ src, dst, amt: Math.round(amt), t: +t.toFixed(2), note }); };
    for (const id of mules) {
      if (payrolls.length && rng.chance(0.75)) tx(rng.pick(payrolls).id, id, rng.logn(38000, 0.45), rng.uni(24, 34), 'salary');
      else for (let k = 0; k < rng.int(1, 2); k++) tx(rng.pick(businesses).id, id, rng.logn(18000, 0.6), rng.uni(10, H - 10), 'invoice');
      for (let k = 0; k < rng.int(12, 30); k++) tx(id, rng.pick(merchants).id, Math.min(20000, Math.max(20, rng.logn(800, 0.95))), rng.uni(30, H), 'purchase');
      for (let k = 0; k < rng.int(2, 4); k++) tx(id, rng.pick(billers).id, rng.logn(1500, 0.5), rng.uni(30, H), 'bill');
      for (let k = 0; k < rng.int(1, 4); k++) tx(id, rng.pick(customers).id, Math.max(100, rng.logn(2500, 1.0)), rng.uni(30, H), 'p2p');
      for (let k = 0; k < rng.int(1, 3); k++) tx(rng.pick(customers).id, id, Math.max(100, rng.logn(2500, 1.0)), rng.uni(30, H), 'p2p');
    }
  }

  // level 2: each mule holds funds 26–50 h before forwarding; delays accumulate along the flow
  function slow(d, rng, mules, isRing) {
    const dwell = new Map([...mules].map((id) => [id, rng.uni(26, 50)]));
    const shiftIn = new Map();
    const order = d.txns.filter(isRing).sort((a, b) => a.t - b.t);
    for (const x of order) {
      if (!mules.has(x.src)) continue;
      const sh = (shiftIn.get(x.src) || 0) + dwell.get(x.src);
      x.t = +(x.t + sh).toFixed(2);
      if (mules.has(x.dst)) shiftIn.set(x.dst, Math.max(shiftIn.get(x.dst) || 0, sh));
    }
  }

  // level 1: ring payments of ₹10,000 or more become pieces under ₹10,000, sent minutes apart
  function split(d, rng, isRing) {
    const out = [];
    for (const x of d.txns) {
      if (!isRing(x) || x.amt < 10000) { out.push(x); continue; }
      const n = Math.min(60, Math.ceil(x.amt / rng.uni(4000, 7500)));
      // very large payments (over 60 pieces' worth) use bigger pieces rather than hundreds of transfers
      const cap = Math.max(PIECE_CAP, Math.ceil((x.amt / 60) * 1.15));
      let left = x.amt, t = x.t, i = 0;
      while (left > 0) {
        const rem = Math.max(1, n - i);
        const a = left <= cap ? left : Math.min(cap, Math.round((left / rem) * rng.uni(0.85, 1.15)));
        out.push({ ...x, amt: a, t: +t.toFixed(2) });
        left -= a; i++;
        t += rng.uni(0.01, 0.08);
      }
    }
    d.txns = out;
  }

  // tactics used at each level; opts.only (e.g. ['hops']) runs just the named ones, in the same order
  const TACTICS = ['hops', 'bank', 'slow', 'blend', 'split'];
  const BY_LEVEL = { 1: ['split'], 2: ['slow'], 3: ['blend'], 4: TACTICS };

  function evade(engine, data, level, seed, opts = {}) {
    const L = Math.max(0, Math.min(4, Math.round(Number(level) || 0)));
    const d = clone(data);
    const use = new Set(opts.only ? opts.only.filter((k) => TACTICS.includes(k)) : BY_LEVEL[L] || []);
    d.redteam = { level: L, tactic: LEVELS[L].key, tactics: TACTICS.filter((k) => use.has(k)) };
    if (!use.size) return d;
    const rng = makeRng(((seed ?? data.seed ?? 1) * 7919 + L * 104729) >>> 0);
    const mules = new Set();
    for (const r of d.rings) for (const m of r.members) mules.add(m);
    const isRing = (x) => RING_NOTES.has(x.note) && (mules.has(x.src) || mules.has(x.dst));
    if (use.has('hops')) fewerHops(d, rng, isRing);
    if (use.has('bank')) sameBank(d, rng, mules, isRing);
    if (use.has('slow')) slow(d, rng, mules, isRing);
    if (use.has('blend')) blend(d, rng, mules, isRing);
    if (use.has('split')) split(d, rng, isRing);
    // keep the window wide enough for delayed flows, then tidy ids and channels
    let maxT = 0;
    for (const x of d.txns) maxT = Math.max(maxT, x.t);
    d.hours = Math.max(data.hours || 0, Math.ceil(maxT));
    d.txns.sort((a, b) => a.t - b.t);
    d.txns.forEach((x, i) => { x.id = i; x.ch = channel(x.amt); if (!('note' in x)) x.note = null; });
    if (engine && engine.BANKS) d.banks = engine.BANKS;
    return d;
  }

  // ---------- evaluation helpers ----------
  // pooled (micro) precision / recall / F1 over a list of {tp, fp, fn}
  function pool(list) {
    let tp = 0, fp = 0, fn = 0;
    for (const m of list) { tp += m.tp; fp += m.fp; fn += m.fn; }
    const precision = tp + fp ? tp / (tp + fp) : 0, recall = tp + fn ? tp / (tp + fn) : 0;
    return { tp, fp, fn, precision, recall, f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0 };
  }

  // measure(engine, {rules: null, 'rules+gnn': model, ...}, seeds, threshold) -> results object (same shape as public/model/redteam.json)
  function measure(engine, models, seeds, threshold = 50, levels = [0, 1, 2, 3, 4]) {
    const names = Object.keys(models);
    const acc = {};
    for (const L of levels) acc[L] = Object.fromEntries(names.map((n) => [n, []]));
    for (const seed of seeds) {
      const base = engine.generate({ seed });
      for (const L of levels) {
        const d = evade(engine, base, L, seed);
        for (const n of names) {
          const r = engine.run(d, threshold, 'consortium', models[n] ? { gnn: models[n] } : {});
          acc[L][n].push({ ...r.metrics, ringsHit: r.metrics.ringsHit, rings: r.metrics.rings });
        }
      }
    }
    const rows = levels.map((L) => {
      const out = { level: L, tactic: LEVELS[L].key, label: LEVELS[L].label };
      for (const n of names) {
        const p = pool(acc[L][n]);
        const rh = acc[L][n].reduce((s, m) => s + m.ringsHit, 0), rt = acc[L][n].reduce((s, m) => s + m.rings, 0);
        out[n] = { precision: +p.precision.toFixed(4), recall: +p.recall.toFixed(4), f1: +p.f1.toFixed(4), tp: p.tp, fp: p.fp, fn: p.fn, ringsHit: +(rh / rt).toFixed(4) };
      }
      return out;
    });
    return { seeds: `${seeds[0]}-${seeds[seeds.length - 1]}`, nSeeds: seeds.length, threshold, scope: 'consortium', models: names, levels: rows };
  }

  // ---------- rendering ----------
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const pc = (x) => (x * 100).toFixed(1) + '%';
  const MODEL_LABEL = { rules: 'Rules', 'rules+gnn': 'Rules + GNN', hardened: 'Rules + hardened GNN' };
  const MODEL_COLOR = ['#8a8f98', '#5350d1', '#1fa37a', '#d98a1c'];

  function chartSVG(res) {
    const W = 320, H = 150, pl = 34, pr = 10, pt = 10, pb = 28;
    const lv = res.levels;
    const x = (i) => pl + (i * (W - pl - pr)) / Math.max(1, lv.length - 1);
    const lo = Math.max(0, Math.floor(Math.min(...lv.flatMap((r) => res.models.map((m) => r[m].recall))) * 10) / 10 - 0.1);
    const y = (v) => pt + ((1 - (v - lo) / (1 - lo)) * (H - pt - pb));
    let g = '';
    for (const v of [lo, (lo + 1) / 2, 1]) g += `<line class="redteam-grid" x1="${pl}" x2="${W - pr}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="currentColor" stroke-opacity="0.15"/><text class="redteam-axis" x="${pl - 4}" y="${(y(v) + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="currentColor">${Math.round(v * 100)}%</text>`;
    lv.forEach((r, i) => { g += `<text class="redteam-axis" x="${x(i).toFixed(1)}" y="${H - pb + 12}" text-anchor="middle" font-size="9" fill="currentColor">L${r.level}</text>`; });
    g += `<text class="redteam-axis" x="${(pl + W - pr) / 2}" y="${H - 3}" text-anchor="middle" font-size="9" fill="currentColor">evasion level (recall)</text>`;
    res.models.forEach((m, k) => {
      const col = MODEL_COLOR[k % MODEL_COLOR.length];
      const pts = lv.map((r, i) => `${x(i).toFixed(1)},${y(r[m].recall).toFixed(1)}`).join(' ');
      g += `<polyline class="redteam-line redteam-line-${k}" points="${pts}" fill="none" stroke="${col}" stroke-width="2"/>`;
      lv.forEach((r, i) => { g += `<circle class="redteam-dot" cx="${x(i).toFixed(1)}" cy="${y(r[m].recall).toFixed(1)}" r="2.5" fill="${col}"><title>${esc(MODEL_LABEL[m] || m)} L${r.level}: recall ${pc(r[m].recall)}</title></circle>`; });
    });
    return `<svg class="redteam-chart" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Recall by evasion level per model">${g}</svg>`;
  }

  function toHTML(res, spread) {
    if (!res || !res.levels) return '<div class="redteam redteam-empty">No red-team results</div>';
    const sd = (L, m, k) => { const r = spread && spread.levels && spread.levels.find((x) => x.level === L); const v = r && r[m] && r[m][k]; return v ? `<em class="pm">±${(v[1] * 100).toFixed(1)}</em>` : ''; };
    const head = res.models.map((m) => `<th class="redteam-model" colspan="3">${esc(MODEL_LABEL[m] || m)}</th>`).join('');
    const sub = res.models.map(() => '<th>P</th><th>R</th><th>F1</th>').join('');
    const body = res.levels.map((r) => {
      const cells = res.models.map((m) => `<td>${pc(r[m].precision)}${sd(r.level, m, 'precision')}</td><td class="redteam-recall">${pc(r[m].recall)}${sd(r.level, m, 'recall')}</td><td>${pc(r[m].f1)}${sd(r.level, m, 'f1')}</td>`).join('');
      return `<tr><th class="redteam-level" title="${esc((LEVELS[r.level] || {}).short || '')}">L${r.level} ${esc(r.label)}</th>${cells}</tr>`;
    }).join('');
    const legend = res.models.map((m, k) => `<span class="redteam-key"><i style="background:${MODEL_COLOR[k % MODEL_COLOR.length]}"></i>${esc(MODEL_LABEL[m] || m)}</span>`).join(' ');
    return `<div class="redteam"><table class="redteam-table"><thead><tr><th></th>${head}</tr><tr><th>Level</th>${sub}</tr></thead><tbody>${body}</tbody></table>`
      + `<div class="redteam-legend">${legend}</div>${chartSVG(res)}`
      + `<div class="redteam-note">${res.nSeeds} held-out datasets (seeds ${esc(res.seeds)}), threshold ${res.threshold}; evasion is applied to planted rings only.${spread ? ' ± is the standard deviation across those datasets.' : ''}</div></div>`;
  }

  return { evade, measure, pool, toHTML, chartSVG, LEVELS, TACTICS };
});
