/* MuleScope investigator copilot: deterministic, in-browser, grounded in the current graph state.
 *
 *   context()  -> immutable case context (adjacency, score lookups, cluster membership)
 *   tools      -> pure functions over the context, each returning { facts, refs, data }
 *   agents     -> Explainer, Tracer, Summarizer: pick and compose tools for an intent
 *   route()    -> keyword router from free text to an intent
 *   adapters   -> turn facts into text (deterministic templates by default; an LLM can be plugged in)
 *   ask()      -> question in, { intent, agent, text, refs, steps, evidence } out
 *   render()   -> answer to escaped HTML; [[ACCOUNT_ID]] becomes a clickable reference
 *
 * The module only reads the data and results it is given. It never changes scores and makes no network calls.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.PilotAgents = factory(root);
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';
  const G = typeof globalThis !== 'undefined' ? globalThis : root; // window in the browser, global in Node

  // ---------- formatting helpers ----------
  const group = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  function inr(x) {
    const v = Math.round(x || 0);
    if (v >= 1e7) return '₹' + (v / 1e7).toFixed(2) + ' Cr';
    if (v >= 1e5) return '₹' + (v / 1e5).toFixed(2) + ' L';
    return '₹' + group(v);
  }
  const pct = (x) => Math.round((x || 0) * 100) + '%';
  const hrs = (h) => (h <= 0 ? '0 min' : h < 1 ? Math.max(1, Math.round(h * 60)) + ' min' : h.toFixed(1) + 'h');
  const ref = (id) => '[[' + id + ']]';
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const clamp01 = (x) => Math.max(0, Math.min(1, x));
  const freezeAll = (arr) => Object.freeze(arr.map((o) => Object.freeze(o)));

  const ACCOUNT_RE = /\b[A-Z]{3}-\d{4}\b/g;
  const TOKEN_RE = /\bTKN-[A-Za-z0-9]+\b/gi;
  const CLUSTER_RE = /\b[CS]\d{1,3}\b/g;
  const HUB_KINDS = new Set(['merchant', 'payroll']);

  function resolveEngine(engine) {
    if (engine) return engine;
    if (G && G.MuleEngine) return G.MuleEngine;
    if (typeof require === 'function') { try { return require('./engine.js'); } catch (e) { /* not in Node */ } }
    throw new Error('PilotAgents: MuleEngine not found; pass { engine }');
  }
  function privacyLabel(id) {
    const P = G && G.MulePrivacy;
    if (P && typeof P.token === 'function') { try { const t = P.token(id); if (t) return String(t); } catch (e) { /* fall back */ } }
    return id;
  }

  // ---------- case context ----------
  // Built once per question batch. Everything exposed is frozen; lookups go through accessor functions.
  function context(opts) {
    const o = opts || {};
    const data = o.data, result = o.result;
    if (!data || !result) throw new Error('PilotAgents.context needs { data, result }');
    const engine = resolveEngine(o.engine);
    const scope = o.scope || result.scope || 'consortium';
    const threshold = o.threshold != null ? o.threshold : 50;
    const byId = data.byId || new Map(data.accounts.map((a) => [a.id, a]));

    const outAdj = new Map(), inAdj = new Map();
    for (const x of data.txns) {
      const e = { tx: x.id, from: x.src, to: x.dst, amt: x.amt, t: x.t, ch: x.ch };
      if (!outAdj.has(x.src)) outAdj.set(x.src, []);
      if (!inAdj.has(x.dst)) inAdj.set(x.dst, []);
      outAdj.get(x.src).push(e); inAdj.get(x.dst).push(e);
    }
    for (const m of [outAdj, inAdj]) for (const [k, l] of m) m.set(k, freezeAll(l.sort((a, b) => a.t - b.t || a.tx - b.tx)));

    const clusters = Object.freeze((result.clusters || []).slice());
    const clusterOf = new Map();
    for (const c of clusters) for (const m of c.members) clusterOf.set(m, c);

    const isCashExit = (id) => { const a = byId.get(id); return !!a && a.system && (a.kind === 'atm' || a.id === 'EXT-OFFRAMP'); };
    const EMPTY = Object.freeze([]);
    const gnnModel = o.gnnModel || null;

    return Object.freeze({
      data, result, engine, scope, threshold,
      selectedId: o.selectedId || null,
      clusterId: o.clusterId || null,
      gnnThreshold: gnnModel && gnnModel.threshold != null ? gnnModel.threshold : null,
      clusters,
      account: (id) => byId.get(id) || null,
      exists: (id) => byId.has(id),
      isSystem: (id) => { const a = byId.get(id); return !a || !!a.system; },
      isCashExit,
      out: (id) => outAdj.get(id) || EMPTY,
      in: (id) => inAdj.get(id) || EMPTY,
      score: (id) => result.scores.get(id) || null,
      flagged: (id) => result.flagged.has(id),
      clusterOf: (id) => clusterOf.get(id) || null,
      clusterByRef: (r) => clusters.find((c) => c.id === r || c.name === r) || null,
      bankName: (code) => (engine.BANK_BY_CODE[code] ? engine.BANK_BY_CODE[code].name : code),
      reason: (code) => engine.REASONS[code] || { label: code, desc: '' },
      label: privacyLabel,
      accountName: (id) => { const a = byId.get(id); return a && a.system ? (a.name || a.id) : id; },
    });
  }

  // ---------- rule conditions (mirror the thresholds in engine.js score()) ----------
  // Whether a rule fired is always read from the reasons on the score; these only explain a miss.
  const C = (name, get, ok, need, fmt) => ({ name, get, ok, need, fmt });
  const num = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(2));
  const RULES = {
    R1: [C('inflow', (f) => f.inAmt, (v) => v > 0, '> ₹0', inr), C('outflow', (f) => f.outAmt, (v) => v > 0, '> ₹0', inr),
      C('pass-through ratio', (f) => f.passRatio, (v) => v > 0.7, '> 70%', pct),
      C('fast forwarding (6h / 24h)', (f) => [f.fastShare, f.fast24], (v) => v[0] > 0.3 || v[1] > 0.4, '> 30% within 6h or > 40% within 24h', (v) => pct(v[0]) + ' / ' + pct(v[1]))],
    R2: [C('senders paying ≥ ₹5,000', (f) => f.largeIn, (v) => v >= 3, '≥ 3', num), C('distinct receivers', (f) => f.uniqOut, (v) => v >= 2, '≥ 2', num),
      C('pass-through ratio', (f) => f.passRatio, (v) => v >= 0.7, '≥ 70%', pct), C('forwarded within 24h', (f) => f.fast24, (v) => v >= 0.5, '≥ 50%', pct)],
    R3: [C('cross-bank share of outflow', (f) => f.crossShare, (v) => v >= 0.6, '≥ 60%', pct), C('account-to-account outflow', (f) => f.acctOut, (v) => v > 20000, '> ₹20,000', inr)],
    R4: [C('transfers in ₹45k–50k band', (f) => f.structCount, (v) => v >= 3, '≥ 3', num)],
    R5: [C('account age (days)', (f) => f.age, (v) => v < 180, '< 180', num), C('velocity (in + out)', (f) => f.velocity, (v) => v > 60000, '> ₹60,000', inr)],
    R6: [C('time-ordered loop', (f) => !!f.inCycle, (v) => v, 'part of a 3–5 hop loop', (v) => (v ? 'yes' : 'no'))],
    R7: [C('cash-out share of inflow', (f) => f.cashShare, (v) => v >= 0.6, '≥ 60%', pct), C('inflow', (f) => f.inAmt, (v) => v > 30000, '> ₹30,000', inr)],
  };

  function subjectFact(ctx, id) {
    const a = ctx.account(id);
    return { type: 'subject', id, kind: a.kind, bank: a.bank, age: a.age, text: `${ref(id)}: ${a.kind}, ${ctx.bankName(a.bank)}, ${a.age}-day-old account` };
  }
  function scoreFact(ctx, id) {
    const s = ctx.score(id);
    const flagged = ctx.flagged(id);
    return { type: 'score', id, score: s.score, threshold: ctx.threshold, flagged, ruleScore: s.ruleScore != null ? s.ruleScore : null, gnn: s.gnn != null ? s.gnn : null,
      text: `${ref(id)} score ${s.score}/100 vs threshold ${ctx.threshold}: ${flagged ? 'flagged' : 'not flagged'}` };
  }
  const notScored = (ctx, id) => ({ facts: [{ type: 'missing', id, text: ctx.exists(id) ? `${ctx.accountName(id)} is a system endpoint and is not scored` : `${id} is not in this dataset` }], refs: [], data: null });

  // ---------- tools: pure functions (ctx, ...) -> { facts, refs, data } ----------
  const tools = {
    explainScore(ctx, id) {
      const s = ctx.score(id);
      if (!s) return notScored(ctx, id);
      const facts = [subjectFact(ctx, id), scoreFact(ctx, id)];
      for (const r of s.reasons) {
        const R = ctx.reason(r.code);
        facts.push({ type: 'reason', id, code: r.code, pts: r.pts, label: R.label, detail: r.detail, text: `${r.code} ${R.label} ${r.pts > 0 ? '+' : ''}${r.pts}: ${r.detail}` });
      }
      if (!s.reasons.length) facts.push({ type: 'noSignals', id, text: 'No reason code fired for this account' });
      const c = ctx.clusterOf(id);
      if (c) facts.push({ type: 'cluster', id, cluster: c.name, clusterId: c.id, size: c.size, typology: c.typology, text: `Member of cluster ${c.name} (${c.size} accounts, ${c.typology})` });
      return { facts, refs: [id], data: { score: s.score } };
    },

    whyNotFlagged(ctx, id) {
      const s = ctx.score(id);
      if (!s) return notScored(ctx, id);
      const f = s.f;
      const facts = [subjectFact(ctx, id), scoreFact(ctx, id)];
      const fired = new Map(s.reasons.map((r) => [r.code, r]));
      const h1 = fired.get('H1');
      if (h1) {
        facts.push({ type: 'hubCut', id, cut: -h1.pts, profile: f.collectionHub ? 'collection' : 'disbursement', detail: h1.detail,
          text: `H1 legitimate-hub cut ${h1.pts} pts (${f.collectionHub ? 'collection' : 'disbursement'} hub: ${h1.detail})` });
      }
      const met = s.reasons.filter((r) => r.pts > 0);
      if (met.length) facts.push({ type: 'rulesMet', id, list: met.map((r) => ({ code: r.code, pts: r.pts })), text: 'Fired: ' + met.map((r) => `${r.code} +${r.pts}`).join(', ') });
      const unmet = [];
      for (const code of Object.keys(RULES)) {
        if (fired.has(code)) continue;
        const conds = RULES[code].map((c) => { const v = c.get(f); return { name: c.name, value: c.fmt(v), need: c.need, ok: !!c.ok(v) }; });
        const failed = conds.filter((c) => !c.ok);
        const share = (conds.length - failed.length) / conds.length;
        const gaps = failed.length ? failed.map((c) => `${c.name}: ${c.value}, needs ${c.need}`) : ['conditions met but contribution rounds below 1 pt'];
        unmet.push({ code, label: ctx.reason(code).label, share, gaps });
      }
      unmet.sort((a, b) => b.share - a.share || a.code.localeCompare(b.code));
      for (const u of unmet) facts.push({ type: 'ruleUnmet', id, code: u.code, label: u.label, share: u.share, gaps: u.gaps, text: `${u.code} ${u.label} not met: ${u.gaps.join('; ')}` });
      if (!fired.has('R8')) facts.push({ type: 'ruleUnmet', id, code: 'R8', label: ctx.reason('R8').label, share: 0, gaps: [`no material flow with high-risk accounts (network lift ${num(s.linked || 0)} pts)`], text: `R8 not met: network lift ${num(s.linked || 0)} pts from ${s.riskyNeighbours || 0} high-risk counterparties` });
      if (s.gnn != null) {
        const needed = ctx.gnnThreshold != null ? clamp01((ctx.threshold * ctx.gnnThreshold) / 50) : null;
        const g1 = fired.get('G1');
        facts.push({ type: 'gnn', id, prob: s.gnn, needed, lifted: !!g1,
          text: `G1 graph neural network: ${pct(s.gnn)} mule-like` + (g1 ? `, lifted score by ${g1.pts}` : needed != null ? ` (needs ≥ ${pct(needed)} to reach ${ctx.threshold})` : ', no lift') });
      }
      return { facts, refs: [id], data: { flagged: ctx.flagged(id), hubCut: !!h1, unmet: unmet.map((u) => u.code) } };
    },

    // Fastest time-respecting route out of the origin: each hop must leave strictly after the funds arrived.
    // Dijkstra on earliest arrival, run once per departing transfer; the route with the shortest elapsed time wins.
    tracePathToExit(ctx, id, opt) {
      if (!ctx.score(id)) return notScored(ctx, id);
      const target = (opt && opt.target) || 'any';
      const origin = ctx.account(id);
      const local = ctx.scope === 'bank';
      const isBankExit = (n) => !ctx.isSystem(n) && ctx.account(n).bank !== origin.bank;
      const isExit = (n) => ctx.isCashExit(n) || (target === 'any' && isBankExit(n));
      const canEnter = (n) => n !== id && !ctx.isSystem(n) && (!local || ctx.account(n).bank === origin.bank) && (target === 'cash' || !isBankExit(n));
      const best = fastestRoute(ctx, id, isExit, canEnter);
      if (!best) {
        return { facts: [subjectFact(ctx, id), { type: 'noPath', id, target, text: `No time-ordered route from ${ref(id)} reaches ${target === 'cash' ? 'a cash-out or off-ramp' : 'another bank or a cash-out'}${local ? ' inside this bank\'s view' : ''}` }], refs: [id], data: null };
      }
      const nodes = [id].concat(best.hops.map((h) => h.to));
      const banks = [];
      for (const n of nodes) { const b = ctx.account(n).bank; if (banks[banks.length - 1] !== b) banks.push(b); }
      const end = nodes[nodes.length - 1];
      const exitKind = ctx.isCashExit(end) ? 'cash' : 'bank';
      const hours = best.hops[best.hops.length - 1].t - best.hops[0].t;
      const bottleneck = Math.min.apply(null, best.hops.map((h) => h.amt));
      let lastCredit = null; // latest credit into the origin before the route starts
      for (const e of ctx.in(id)) { if (e.t < best.hops[0].t) lastCredit = e; else break; }
      const sinceCredit = lastCredit ? best.hops[0].t - lastCredit.t : null;
      const facts = [{ type: 'path', id, target, exitKind, end, endName: ctx.accountName(end), endBank: ctx.account(end).bank, hops: best.hops.length, banks, hours, start: best.hops[0].t,
        firstAmt: best.hops[0].amt, bottleneck, sinceCredit,
        route: nodes.map((n) => (ctx.isSystem(n) ? ctx.accountName(n) : ref(n))).join(' → '),
        text: `${target === 'cash' ? 'Cash-out' : 'Exit'} route ${plural(best.hops.length, 'hop')}, ${hrs(hours)} end to end${sinceCredit != null ? `, started ${hrs(sinceCredit)} after the last credit` : ''}, banks ${banks.join(' → ')}, ends at ${ctx.isSystem(end) ? ctx.accountName(end) : ref(end)}` }];
      best.hops.forEach((h, i) => facts.push({ type: 'hop', i: i + 1, from: h.from, to: h.to, amt: h.amt, t: h.t, ch: h.ch,
        text: `Hop ${i + 1}: ${ref(h.from)} → ${ctx.isSystem(h.to) ? ctx.accountName(h.to) : ref(h.to)} ${inr(h.amt)} via ${h.ch} at t=${h.t.toFixed(1)}h` }));
      const refs = nodes.filter((n) => !ctx.isSystem(n));
      return { facts, refs, data: { hops: best.hops, nodes, exitKind, hours } };
    },

    summarizeRing(ctx, clusterRef) {
      const c = ctx.clusterByRef(clusterRef) || ctx.clusterOf(clusterRef);
      if (!c) return { facts: [{ type: 'missing', id: clusterRef, text: `No flagged cluster matches ${clusterRef}` }], refs: [], data: null };
      const codes = {};
      let total = 0, g1 = 0, g1Only = 0, cash = 0;
      const cashers = new Set();
      for (const m of c.members) {
        const s = ctx.score(m);
        for (const r of s.reasons) {
          if (r.pts <= 0) continue;
          total += r.pts;
          if (r.code === 'G1') g1 += r.pts;
          const k = codes[r.code] || (codes[r.code] = { code: r.code, count: 0, pts: 0 });
          k.count++; k.pts += r.pts;
        }
        if (s.ruleScore != null && s.ruleScore < ctx.threshold && s.score >= ctx.threshold) g1Only++;
        for (const e of ctx.out(m)) if (ctx.isCashExit(e.to)) { cash += e.amt; cashers.add(m); }
      }
      const top = Object.values(codes).sort((a, b) => b.count - a.count || b.pts - a.pts || a.code.localeCompare(b.code)).slice(0, 3)
        .map((k) => Object.assign({ label: ctx.reason(k.code).label }, k));
      const key = c.members.slice(0, 3);
      const severity = c.maxScore >= 85 || (c.size >= 6 && c.banks.length >= 3) ? 'High' : c.maxScore >= 65 ? 'Medium' : 'Low';
      const steps = [`hold outbound debits on ${key.slice(0, 2).map(ref).join(', ')} pending analyst review`];
      const byType = {
        'Collector fan-out': 'trace upstream senders: the many inbound credits may be victim payments',
        'Structuring / smurfing': 'pull every ₹45k–50k transfer for the report annex',
        'Round-tripping loop': 'map the loop and confirm the value returns to its origin',
        'Cross-bank layering': 'request onward-hop records from the partner banks',
      };
      steps.push(byType[c.typology] || 'review counterparties of the key accounts');
      if (c.banks.length > 1) steps.push(`share a consortium alert with ${c.banks.join(', ')}`);
      steps.push(severity === 'High' ? 'prepare a suspicious transaction report (STR)' : 'queue for analyst review');
      const facts = [
        { type: 'ring', cluster: c.name, clusterId: c.id, size: c.size, banks: c.banks.slice(), value: c.value, typology: c.typology, maxScore: c.maxScore,
          text: `Cluster ${c.name}: ${c.size} accounts, ${c.banks.length} bank(s) (${c.banks.join(', ')}), ${inr(c.value)} moved between members, typology ${c.typology}, max score ${c.maxScore}` },
        { type: 'topReasons', list: top, text: 'Top signals: ' + top.map((k) => `${k.code} ${k.label} (${k.count} accounts, ${k.pts} pts)`).join('; ') },
        { type: 'modelShare', g1Share: total ? g1 / total : 0, g1Only, gnnRun: c.members.some((m) => ctx.score(m).gnn != null), text: `G1 share of risk points ${pct(total ? g1 / total : 0)} (rules ${pct(total ? 1 - g1 / total : 0)}); ${g1Only} member(s) flagged only because of G1` },
        { type: 'cashOut', amt: cash, members: cashers.size, text: `${inr(cash)} withdrawn via ATM / off-ramp by ${cashers.size} member(s)` },
        { type: 'keyMembers', ids: key, text: 'Highest scores: ' + key.map((m) => `${ref(m)} ${ctx.score(m).score}`).join(', ') },
        { type: 'action', severity, steps, text: `Recommended (${severity}): ${steps.join('; ')}` },
      ];
      return { facts, refs: c.members.slice(), data: { cluster: c.name, severity } };
    },

    neighbours(ctx, id, opt) {
      if (!ctx.score(id)) return notScored(ctx, id);
      const limit = (opt && opt.limit) || 3;
      const agg = (edges, dir) => {
        const m = new Map();
        for (const e of edges) {
          const other = dir === 'in' ? e.from : e.to;
          if (ctx.isSystem(other)) continue;
          const k = m.get(other) || { id: other, amt: 0, n: 0 };
          k.amt += e.amt; k.n++; m.set(other, k);
        }
        return [...m.values()].sort((a, b) => b.amt - a.amt || a.id.localeCompare(b.id)).slice(0, limit);
      };
      const facts = [];
      const refs = [];
      for (const dir of ['in', 'out']) {
        for (const k of agg(dir === 'in' ? ctx.in(id) : ctx.out(id), dir)) {
          const s = ctx.score(k.id);
          const flagged = ctx.flagged(k.id);
          refs.push(k.id);
          facts.push({ type: 'counterparty', of: id, dir, id: k.id, amt: k.amt, n: k.n, score: s ? s.score : null, flagged, bank: ctx.account(k.id).bank,
            text: `${dir === 'in' ? 'From' : 'To'} ${ref(k.id)} (${ctx.account(k.id).bank}): ${inr(k.amt)} in ${plural(k.n, 'transfer')}, score ${s ? s.score : 'n/a'}${flagged ? ', flagged' : ''}` });
        }
      }
      if (!facts.length) facts.push({ type: 'noCounterparties', id, text: `${ref(id)} has no account-to-account counterparties` });
      return { facts, refs: [id].concat(refs), data: null };
    },
  };

  function fastestRoute(ctx, origin, isExit, canEnter) {
    let best = null;
    const better = (cand) => !best || cand.dur < best.dur - 1e-9 || (Math.abs(cand.dur - best.dur) < 1e-9 && (cand.hops.length < best.hops.length || (cand.hops.length === best.hops.length && cand.min > best.min)));
    for (const first of ctx.out(origin)) {
      if (!isExit(first.to) && !canEnter(first.to)) continue;
      const t0 = first.t;
      const arr = new Map([[first.to, { t: t0, prev: first }]]);
      const done = new Set();
      const heap = new MinHeap();
      heap.push(t0, first.to);
      let found = null;
      while (heap.size()) {
        const [t, node] = heap.pop();
        if (done.has(node)) continue;
        done.add(node);
        if (best && t - t0 > best.dur) break;
        if (isExit(node)) { found = node; break; }
        for (const e of ctx.out(node)) {
          if (e.t <= t) continue; // next hop must leave after the funds arrived
          if (best && e.t - t0 > best.dur) break; // edges are time-sorted
          if (done.has(e.to) || !(isExit(e.to) || canEnter(e.to))) continue;
          const cur = arr.get(e.to);
          if (!cur || e.t < cur.t) { arr.set(e.to, { t: e.t, prev: e }); heap.push(e.t, e.to); }
        }
      }
      if (!found) continue;
      const hops = [];
      for (let n = found; ; ) { const p = arr.get(n).prev; hops.unshift(p); if (p.from === origin) break; n = p.from; }
      const cand = { hops, dur: hops[hops.length - 1].t - t0, min: Math.min.apply(null, hops.map((h) => h.amt)) };
      if (better(cand)) best = cand;
    }
    return best;
  }

  function MinHeap() {
    const a = [];
    const up = (i) => { while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } };
    const down = (i) => {
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) return;
        [a[m], a[i]] = [a[i], a[m]]; i = m;
      }
    };
    this.size = () => a.length;
    this.push = (k, v) => { a.push([k, v]); up(a.length - 1); };
    this.pop = () => { const top = a[0]; const last = a.pop(); if (a.length) { a[0] = last; down(0); } return top; };
  }

  // ---------- router ----------
  const INTENTS = [
    { intent: 'whyNotFlagged', re: /\bwhy\s+(?:was|is|did|does)?\s*(?:n['’]?t|not)\b|\b(?:wasn|isn|didn|doesn)['’]?t\b|\bnot\s+flagged\b|\bmerchant|\bpayroll\b|\bfalse\s+negative|\bmissed\b/i },
    { intent: 'tracePathToExit', re: /\b(?:path|paths|trace|exit|route|cash|cash-?out|atm|off-?ramp|follow|where\s+did)\b/i },
    { intent: 'summarizeRing', re: /\b(?:summar\w*|ring|rings|risk|cluster|network|typology)\b/i },
    { intent: 'neighbours', re: /\b(?:neighbou?rs?|counterpart\w*|connected|who\s+(?:sent|paid|received))\b/i },
    { intent: 'explainScore', re: /\b(?:why|score|scored|scores|reason|reasons|explain|flagged|signals?)\b/i },
  ];
  const AGENT_FOR = { whyNotFlagged: 'Explainer', explainScore: 'Explainer', neighbours: 'Explainer', tracePathToExit: 'Tracer', summarizeRing: 'Summarizer', help: 'Explainer' };

  function route(question) {
    const q = String(question || '');
    const hit = INTENTS.find((x) => x.re.test(q));
    const intent = hit ? hit.intent : 'help';
    return { intent, agent: AGENT_FOR[intent] };
  }

  // account ids, privacy tokens and cluster names mentioned in the question
  function resolve(question, ctx) {
    const q = String(question || '');
    const accounts = [];
    const unknown = [];
    for (const m of q.match(ACCOUNT_RE) || []) {
      if (ctx.exists(m) && !ctx.isSystem(m)) { if (!accounts.includes(m)) accounts.push(m); } else if (!unknown.includes(m)) unknown.push(m);
    }
    const toks = q.match(TOKEN_RE) || [];
    if (toks.length) {
      const want = new Set(toks.map((t) => t.toUpperCase()));
      const found = new Set();
      for (const a of ctx.data.accounts) {
        const t = String(ctx.label(a.id)).toUpperCase();
        if (!a.system && want.has(t)) { found.add(t); if (!accounts.includes(a.id)) accounts.push(a.id); }
      }
      for (const t of want) if (!found.has(t)) unknown.push(t);
    }
    const clusters = [];
    for (const m of q.match(CLUSTER_RE) || []) { const c = ctx.clusterByRef(m); if (c && !clusters.includes(c.id)) clusters.push(c.id); }
    return { accounts, clusters, unknown };
  }

  // ---------- agents ----------
  // An agent gets (intent, question, ctx, mentions), chooses tools, and returns { facts, refs, steps }.
  function runTools(ctx, plan) {
    const out = { facts: [], refs: [], steps: [] };
    for (const [name, ...args] of plan) {
      const r = tools[name](ctx, ...args);
      out.steps.push(name);
      out.facts.push(...r.facts);
      for (const x of r.refs) if (!out.refs.includes(x)) out.refs.push(x);
    }
    return out;
  }
  const pickFact = (text, id) => ({ type: 'pick', id: id || null, text });
  function largestCluster(ctx) { return ctx.clusters.find((c) => c.size > 1) || ctx.clusters[0] || null; }
  function defaultAccount(ctx) {
    if (ctx.selectedId && ctx.score(ctx.selectedId)) return { id: ctx.selectedId };
    const c = (ctx.clusterId && ctx.clusterByRef(ctx.clusterId)) || largestCluster(ctx);
    if (c) return { id: c.members[0], picked: `No account selected; using the top-scored account ${ref(c.members[0])} of cluster ${c.name}.` };
    return { id: null };
  }
  function busiestUnflaggedHub(ctx) {
    let best = null;
    for (const a of ctx.data.accounts) {
      if (a.system || !HUB_KINDS.has(a.kind) || ctx.flagged(a.id)) continue;
      const s = ctx.score(a.id);
      if (!s) continue;
      const v = s.f.inAmt + s.f.outAmt;
      if (!best || v > best.v || (v === best.v && a.id < best.id)) best = { id: a.id, v };
    }
    return best;
  }

  const agents = {
    Explainer: {
      name: 'Explainer',
      handles: ['explainScore', 'whyNotFlagged', 'neighbours', 'help'],
      run(intent, question, ctx, mentions) {
        if (intent === 'help') return { facts: helpFacts(ctx), refs: [], steps: ['help'] };
        let target = mentions.accounts[0] ? { id: mentions.accounts[0] } : defaultAccount(ctx);
        const pre = [];
        if (intent === 'whyNotFlagged' && !mentions.accounts[0] && /merchant|payroll/i.test(question)) {
          const a = target.id && ctx.account(target.id);
          if (!a || !HUB_KINDS.has(a.kind)) {
            const hub = busiestUnflaggedHub(ctx);
            if (hub) {
              target = { id: hub.id };
              pre.push(pickFact(`${a ? `${ref(a.id)} is not a merchant or payroll hub, so I` : 'I'} picked the highest-volume unflagged merchant/payroll account, ${ref(hub.id)} (${inr(hub.v)} in + out).`, hub.id));
            }
          }
        } else if (target.picked) pre.push(pickFact(target.picked, target.id));
        if (!target.id) return { facts: [pickFact('No account is selected and there are no flagged clusters to start from.')], refs: [], steps: [] };
        const plan = intent === 'whyNotFlagged' ? [['whyNotFlagged', target.id]]
          : intent === 'neighbours' ? [['neighbours', target.id, { limit: 3 }]]
          : [['explainScore', target.id], ['neighbours', target.id, { limit: 2 }]];
        const r = runTools(ctx, plan);
        r.facts = pre.concat(r.facts);
        if (pre[0] && pre[0].id && !r.refs.includes(pre[0].id)) r.refs.unshift(pre[0].id);
        return r;
      },
    },
    Tracer: {
      name: 'Tracer',
      handles: ['tracePathToExit'],
      run(intent, question, ctx, mentions) {
        const target = mentions.accounts[0] ? { id: mentions.accounts[0] } : defaultAccount(ctx);
        if (!target.id) return { facts: [pickFact('No account is selected to trace from.')], refs: [], steps: [] };
        const cashOnly = /\b(?:cash|atm|off-?ramp|withdraw\w*)\b/i.test(question) && !/\bbank\b/i.test(question);
        const plan = cashOnly ? [['tracePathToExit', target.id, { target: 'cash' }]]
          : [['tracePathToExit', target.id, { target: 'any' }], ['tracePathToExit', target.id, { target: 'cash' }]];
        const r = runTools(ctx, plan);
        // drop the cash-out route when it is the same route as the fastest exit
        const paths = r.facts.filter((f) => f.type === 'path');
        if (paths.length === 2 && paths[0].route === paths[1].route) r.facts = r.facts.filter((f) => f !== paths[1]);
        if (target.picked) r.facts.unshift(pickFact(target.picked, target.id));
        return r;
      },
    },
    Summarizer: {
      name: 'Summarizer',
      handles: ['summarizeRing'],
      run(intent, question, ctx, mentions) {
        let c = mentions.clusters[0] ? ctx.clusterByRef(mentions.clusters[0])
          : mentions.accounts[0] ? ctx.clusterOf(mentions.accounts[0])
            : (ctx.clusterId && ctx.clusterByRef(ctx.clusterId)) || (ctx.selectedId && ctx.clusterOf(ctx.selectedId));
        const pre = [];
        if (!c) {
          c = largestCluster(ctx);
          const who = mentions.accounts[0] || ctx.selectedId;
          if (c) pre.push(pickFact(`${who ? `${ref(who)} is not in a flagged cluster, so I` : 'No cluster selected, so I'} summarised the largest cluster, ${c.name}.`, who || null));
        }
        if (!c) return { facts: [pickFact('There are no flagged clusters at this threshold.')], refs: [], steps: [] };
        const r = runTools(ctx, [['summarizeRing', c.id]]);
        r.facts = pre.concat(r.facts);
        if (pre[0] && pre[0].id && !r.refs.includes(pre[0].id)) r.refs.push(pre[0].id);
        return r;
      },
    },
  };

  function helpFacts(ctx) {
    return [
      { type: 'help', text: 'Why is an account scored this way? (name an id such as FRN-1234, or select one)' },
      { type: 'help', text: 'Why was a merchant or payroll account not flagged?' },
      { type: 'help', text: 'Trace the fastest time-ordered path to another bank or a cash-out' },
      { type: 'help', text: 'Summarise a ring (for example C1): banks, value, typology, signals, action' },
      { type: 'help', text: 'Who are an account\'s biggest counterparties?' },
    ].concat(ctx.clusters.length ? [] : [{ type: 'help', text: `No clusters are flagged at threshold ${ctx.threshold}` }]);
  }

  // ---------- adapters ----------
  // Adapter shape: { name: string, async complete({ question, intent, facts, refs }) -> string }
  // The text may reference accounts only as [[ACCOUNT_ID]] and only ids listed in refs; anything else is rejected
  // and the deterministic adapter answers instead.
  const lines = {
    pick: (f) => f.text,
    subject: () => null,
    noCounterparties: (f) => f.text + '.',
    score: (f, intent) => {
      if (intent === 'whyNotFlagged') {
        return f.flagged ? `**${ref(f.id)}** is flagged: score **${f.score}/100** (threshold ${f.threshold}).`
          : `**${ref(f.id)}** scores **${f.score}/100**, below the ${f.threshold} threshold.`;
      }
      return `**${ref(f.id)}** scores **${f.score}/100** (threshold ${f.threshold}): ${f.flagged ? 'flagged' : 'not flagged'}.`;
    },
    reason: (f) => `${f.pts > 0 ? '+' : ''}${f.pts} ${f.code} ${f.detail.startsWith(f.label) ? '' : f.label + ': '}${f.detail}`,
    noSignals: () => 'No reason code fired.',
    cluster: (f) => `Part of cluster ${f.cluster} (${f.size} accounts, ${f.typology}).`,
    hubCut: (f) => `**H1 legitimate-hub cut −${f.cut} pts**: ${f.profile} hub profile (${f.detail}).`,
    rulesMet: (f) => `Raw signals +${f.list.reduce((t, r) => t + r.pts, 0)} (${f.list.map((r) => `${r.code} +${r.pts}`).join(', ')}).`,
    gnn: (f) => `G1 graph neural network: ${pct(f.prob)} mule-like${f.lifted ? ' (lifted the score)' : f.needed != null ? `, below the ${pct(f.needed)} needed to lift it to the threshold` : ', no lift'}.`,
    path: (f) => f.target === 'cash'
      ? `Cash-out: ${plural(f.hops, 'hop')} in ${hrs(f.hours)}, ending at ${f.endName} (${inr(f.bottleneck)} carried end to end).`
      : `**Fastest exit** from ${f.route.split(' → ')[0]}: ${f.hops === 1 ? 'a direct transfer' : `**${plural(f.hops, 'hop')} in ${hrs(f.hours)}**`}, ${f.exitKind === 'cash' ? `cashed out at ${f.endName}` : `leaves ${f.banks[0]} for ${f.endBank}`} (${inr(f.firstAmt)} first hop${f.sinceCredit != null ? `, sent ${hrs(f.sinceCredit)} after its last credit` : ''}).`,
    noPath: (f) => f.text + '.',
    ring: (f) => `**${f.cluster}** · ${f.typology} · ${f.size} accounts across ${plural(f.banks.length, 'bank')} · ${inr(f.value)} moved inside the ring (max score ${f.maxScore}).`,
    topReasons: (f) => `Top signals: ${f.list.map((k) => `${k.code} ${k.label} (${k.count})`).join(', ')}.`,
    modelShare: (f) => (!f.gnnRun ? 'Scored by the reason-code rules only (no graph neural network in this run).' : `Rules carry ${pct(1 - f.g1Share)} of the risk points, the graph neural network (G1) ${pct(f.g1Share)}${f.g1Only ? `; ${plural(f.g1Only, 'member')} flagged only because of G1` : ''}.`),
    cashOut: (f) => (f.amt > 0 ? `${inr(f.amt)} already withdrawn via ATM / off-ramp by ${plural(f.members, 'member')}.` : null),
    keyMembers: (f) => `Key accounts: ${f.ids.map(ref).join(', ')}.`,
    action: (f) => `**Recommended (${f.severity})**: ${f.steps.join('; ')}.`,
    help: (f) => '- ' + f.text,
    missing: (f) => f.text + '.',
  };
  const PLANS = {
    // which facts make the short answer, in order, with per-type caps
    explainScore: { order: ['pick', 'score', 'reason', 'cluster', 'counterparty', 'noSignals', 'missing'], caps: { reason: 3 }, max: 6 },
    whyNotFlagged: { order: ['pick', 'score', 'rulesMet', 'hubCut', 'ruleUnmet', 'gnn', 'missing'], caps: { ruleUnmet: 1 }, max: 6 },
    neighbours: { order: ['pick', 'subjectLine', 'counterparty', 'noCounterparties', 'missing'], caps: {}, max: 5 },
    tracePathToExit: { order: ['pick', 'path', 'hopRoute', 'noPath', 'missing'], caps: { path: 2 }, max: 5 },
    summarizeRing: { order: ['pick', 'ring', 'topReasons', 'modelShare', 'cashOut', 'action', 'missing'], caps: {}, max: 6 },
    help: { order: ['help'], caps: {}, max: 7 },
  };

  function deterministicText({ intent, facts }) {
    const plan = PLANS[intent] || PLANS.help;
    const out = [];
    const used = {};
    for (const type of plan.order) {
      if ((type === 'ruleUnmet' || type === 'gnn') && intent === 'whyNotFlagged' && facts.some((f) => f.type === 'score' && f.flagged)) {
        if (type === 'ruleUnmet') out.push('It is above the threshold, so nothing was missed; ask "why" for the full breakdown.');
        continue;
      }
      if (type === 'ruleUnmet') {
        const unmet = facts.filter((f) => f.type === 'ruleUnmet' && f.code !== 'R8').slice(0, 3);
        if (unmet.length) out.push('Unmet rules: ' + unmet.map((u) => `${u.code} (${u.gaps[0]})`).join('; ') + '.');
        continue;
      }
      if (type === 'subjectLine') {
        const cp = facts.find((f) => f.type === 'counterparty');
        if (cp) out.push(`Largest counterparties of **${ref(cp.of)}** by value:`);
        continue;
      }
      if (type === 'counterparty') {
        const cps = facts.filter((f) => f.type === 'counterparty');
        const item = (f) => `${ref(f.id)} ${inr(f.amt)}${f.flagged ? ` (flagged, ${f.score})` : ''}`;
        if (intent === 'neighbours') {
          for (const dir of ['in', 'out']) {
            const l = cps.filter((f) => f.dir === dir);
            if (l.length) out.push(`${dir === 'in' ? 'Top senders' : 'Top receivers'}: ${l.map(item).join(', ')}.`);
          }
        } else if (cps.length) {
          const risky = cps.filter((f) => f.flagged);
          const l = (risky.length ? risky : cps).slice(0, 3);
          out.push(`${risky.length ? 'Flagged counterparties' : 'Main counterparties'}: ${l.map((f) => (f.dir === 'in' ? 'from ' : 'to ') + item(f)).join(', ')}.`);
        }
        continue;
      }
      if (type === 'hopRoute') {
        const p = facts.find((f) => f.type === 'path' && f.target === 'any') || facts.find((f) => f.type === 'path');
        if (p) out.splice(out.indexOf(lines.path(p, intent)) + 1, 0, `Route: ${p.route} · banks ${p.banks.join(' → ')}.`);
        continue;
      }
      for (const f of facts) {
        if (f.type !== type) continue;
        if (plan.caps[type] != null && (used[type] || 0) >= plan.caps[type]) break;
        const fn = lines[type];
        const line = fn ? fn(f, intent) : null;
        if (line) { out.push(line); used[type] = (used[type] || 0) + 1; }
      }
    }
    if (intent === 'help') out.unshift('I can answer, from the current graph:');
    return out.slice(0, plan.max + (intent === 'help' ? 1 : 0)).join('\n');
  }

  const adapters = {
    deterministic: { name: 'deterministic', complete: async (input) => deterministicText(input) },
    /* Example LLM adapter (not used, needs no key here). An endpoint you control would receive only the
       grounded facts and must answer with [[ACCOUNT_ID]] references drawn from refs:
    llm: {
      name: 'llm-endpoint',
      async complete({ question, intent, facts, refs }) {
        const res = await fetch('/api/copilot', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ question, intent, refs, facts: facts.map((f) => f.text),
            instructions: 'Answer in 2-6 short lines using only these facts. Cite accounts as [[ID]].' }),
        });
        if (!res.ok) throw new Error('copilot endpoint ' + res.status);
        return (await res.json()).text;
      },
    },
    */
  };

  // reject adapter output that is empty or cites accounts the tools did not return
  function grounded(text, refs) {
    if (typeof text !== 'string' || !text.trim()) return false;
    const allowed = new Set(refs);
    const cited = text.match(/\[\[([^\]]+)\]\]/g) || [];
    return cited.every((m) => allowed.has(m.slice(2, -2)));
  }

  // Grounding report: every reason code and account the answer cites must come from the tool facts.
  // Follows the citation constraint in arXiv 2607.17586 (AML alert narratives grounded in model evidence).
  function grounding(text, facts, refs) {
    const factText = (facts || []).map((f) => String(f.text)).join('\n');
    const uniq = (a) => [...new Set(a)];
    const codes = uniq(String(text || '').match(/\b(R\d{1,2}|G1)\b/g) || []);
    const accounts = uniq((String(text || '').match(/\[\[([^\]]+)\]\]/g) || []).map((m) => m.slice(2, -2)));
    const allowed = new Set(refs || []);
    const badCodes = codes.filter((c) => !new RegExp('\\b' + c + '\\b').test(factText));
    const badAccounts = accounts.filter((a) => !allowed.has(a));
    return { codes, accounts, facts: (facts || []).length, badCodes, badAccounts, ok: !badCodes.length && !badAccounts.length };
  }

  // ---------- ask ----------
  async function ask(question, ctx, options) {
    const adapter = (options && options.adapter) || adapters.deterministic;
    const { intent, agent } = route(question);
    const mentions = resolve(question, ctx);
    const r = agents[agent].run(intent, String(question || ''), ctx, mentions);
    if (mentions.unknown.length && intent !== 'help') r.facts.unshift(pickFact(`I could not find ${mentions.unknown.join(', ')} among the scored accounts, so this answer uses the current selection.`));
    // refs: what the tools returned plus any account an agent's own note cites
    const cited = [];
    for (const f of r.facts) for (const m of String(f.text).match(/\[\[([^\]]+)\]\]/g) || []) cited.push(m.slice(2, -2));
    const refs = [...new Set(r.refs.concat(cited))].filter((id) => ctx.exists(id) && !ctx.isSystem(id));
    const input = { question: String(question || ''), intent, facts: r.facts, refs };
    const steps = r.steps.slice();
    let text = null;
    if (adapter !== adapters.deterministic) {
      try { text = await adapter.complete(input); } catch (e) { text = null; }
      if (!grounded(text, refs)) { text = null; steps.push('fallback:deterministic'); }
    }
    if (text == null) text = deterministicText(input);
    const evidence = r.facts.filter((f) => f.type !== 'pick' && f.type !== 'help' && f.type !== 'subject').map((f) => f.text).slice(0, 12);
    return { intent, agent, text, refs, steps, evidence, grounding: grounding(text, r.facts, refs) };
  }

  // ---------- render ----------
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const SAFE_ID = /^[A-Za-z0-9_-]{1,40}$/;
  function inline(raw, labelOf) {
    const ids = [];
    const s = String(raw).replace(/[\u0001\u0002]/g, '').replace(/\[\[([^\]]{1,60})\]\]/g, (m, id) => {
      if (!SAFE_ID.test(id)) return m;
      ids.push(id);
      return '\u0001' + (ids.length - 1) + '\u0002';
    });
    return esc(s)
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\u0001(\d+)\u0002/g, (m, i) => { const id = ids[+i]; return `<a href="#" class="pa-ref" data-go="${esc(id)}">${esc(labelOf(id))}</a>`; });
  }
  function render(answer, opts) {
    const labelOf = (opts && opts.label) || privacyLabel;
    const a = answer || {};
    const rows = String(a.text || '').split('\n').filter((l) => l.trim());
    let body = '', inList = false;
    for (const l of rows) {
      const bullet = /^\s*-\s+/.test(l);
      if (bullet && !inList) { body += '<ul class="pa-list">'; inList = true; }
      if (!bullet && inList) { body += '</ul>'; inList = false; }
      body += bullet ? `<li>${inline(l.replace(/^\s*-\s+/, ''), labelOf)}</li>` : `<p class="pa-line">${inline(l, labelOf)}</p>`;
    }
    if (inList) body += '</ul>';
    const ev = (a.evidence || []).slice(0, 8);
    const steps = (a.steps || []).map(esc).join(' → ');
    return `<div class="pa-answer" data-intent="${esc(a.intent || '')}">`
      + `<div class="pa-head"><span class="pa-agent">${esc(a.agent || '')}</span>${steps ? `<span class="pa-steps">${steps}</span>` : ''}</div>`
      + `<div class="pa-text">${body}</div>`
      + (ev.length ? `<div class="pa-evidence"><div class="pa-evidence-title">Evidence</div><ul class="pa-evidence-list">${ev.map((e) => `<li class="pa-fact">${inline(e, labelOf)}</li>`).join('')}</ul></div>` : '')
      + groundHTML(a.grounding)
      + '</div>';
  }

  function groundHTML(g) {
    if (!g) return '';
    const what = [g.codes.length ? `codes ${g.codes.map(esc).join(', ')}` : '', g.accounts.length ? `${g.accounts.length} account${g.accounts.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
    const line = g.ok
      ? `<span class="pa-ok">✓ Grounded</span> ${what ? `${what} cited, all found in` : 'built only from'} ${g.facts} graph facts`
      : `<span class="pa-bad">✕ Not grounded</span> ${esc(g.badCodes.concat(g.badAccounts).join(', '))} not in the graph facts`;
    return `<div class="pa-ground" title="Checked in the browser: reason codes and accounts in the answer must appear in the tool facts (citation constraint, arXiv 2607.17586)">${line}`
      + `<span class="pa-rate"><button type="button" class="pa-vote" data-vote="up" aria-label="Helpful">👍</button><button type="button" class="pa-vote" data-vote="down" aria-label="Not helpful">👎</button><em class="pa-rated"></em></span></div>`;
  }

  const CHIPS = Object.freeze(["Why wasn't this merchant flagged?", 'Trace fastest path to exit bank', "Summarize this ring's risk"]);

  return Object.freeze({
    version: '1.1.0', CHIPS, context, tools, agents, route, resolve, ask, render, adapters, grounding,
    format: Object.freeze({ inr, pct, hrs }),
  });
});
