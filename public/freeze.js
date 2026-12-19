/*
 * MuleScope proportionate freeze: traces tainted money forward from where it entered a flagged
 * cluster and recommends the lightest action that still secures it, instead of freezing every
 * account the money touched.
 *
 *   Full freeze      flagged mule-ring core (debit freeze on the whole account)
 *   Lien on ₹X only  traced tainted amount still held; rest of the balance stays usable
 *   Monitor          touched, nothing left to secure, or an unclear profile
 *   No action        victims / origin of the reported money
 *
 * Tracing rule (documented, deterministic): proportional haircut by balance share
 * ("pro-rata" / rising-tide). Every debit carries the same tainted share as the sender's
 * balance at that moment:   moved = amount × tainted / balance.
 * Opening balances are the smallest value that keeps each account's running balance >= 0
 * over the window (we never see pre-window history). Taint stops being followed after
 * `maxHops` hops or `horizonHours` after it entered; what leaves the horizon, reaches an ATM /
 * off-ramp, or decays below 1 paisa is booked to a named bucket, so value is conserved.
 * An alternative rule, 'taint-first' (any debit is assumed to spend tainted money first),
 * is available as opts.rule for comparison; it is the harshest reading for receivers.
 *
 * Reads data and scoring results only; never changes scores, rules or model output.
 * Runs in the browser (window.MuleFreeze) and in Node (require).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MuleFreeze = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // credits a victim would report (complaint-driven freezes start from these)
  const COMPLAINT_NOTES = new Set(['victim payment', 'fake invoice']);
  // account types a bank knows from KYC / onboarding (not from labels)
  const HUB_KINDS = new Set(['merchant', 'biller', 'payroll', 'business']);
  // maxHops: hops outside the ring (moves inside one flagged cluster are free); horizonHours: 720 = the whole
  // 30-day window; minTouch: traced money below ₹100 is rounding residue of the pro-rata spread, not a trail
  const DEFAULTS = { rule: 'prorata', maxHops: 3, horizonHours: 720, minTouch: 100, minLien: 500, sources: 'auto' };
  const EPS = 0.01; // 1 paisa

  const ACTIONS = {
    FULL: { code: 'FULL', label: 'Full freeze', rank: 3 },
    LIEN: { code: 'LIEN', label: 'Lien on traced amount', rank: 2 },
    MONITOR: { code: 'MONITOR', label: 'Monitor', rank: 1 },
    NONE: { code: 'NONE', label: 'No action', rank: 0 },
  };
  const CLASSES = {
    mule: 'Mule (ring core)',
    complicit: 'Likely complicit',
    innocent: 'Innocent receiver',
    unclear: 'Unclear',
    victim: 'Victim / origin',
  };

  const inr = (v) => '₹' + Math.round(v || 0).toLocaleString('en-IN');
  const pct = (v) => Math.round((v || 0) * 100) + '%';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtH = (h) => { const d = Math.floor(h / 24); return `day ${d + 1}, ${String(Math.floor(h % 24)).padStart(2, '0')}:${String(Math.round((h % 1) * 60) % 60).padStart(2, '0')}`; };

  // what a bank sees as the account type (the generator's internal 'mule' kind is a label, never shown)
  const accountType = (kind) => (kind === 'mule' || kind === 'customer' ? 'individual savings' : kind);
  function byIdOf(data) { return data.byId || new Map(data.accounts.map((a) => [a.id, a])); }
  function sortedTxns(data) { return data.txns.slice().sort((a, b) => a.t - b.t || a.id - b.id); }

  // ---------- 1. sources: where tainted money enters each flagged cluster ----------
  function findSources(data, res, opts) {
    const byId = byIdOf(data);
    const flagged = res.flagged;
    const clusterOf = new Map();
    for (const c of res.clusters || []) for (const m of c.members) clusterOf.set(m, c);
    const mode = opts.sources || 'auto';
    const out = new Map(); // txn id -> cluster name
    if (Array.isArray(mode)) { // explicit complaint list (txn ids)
      const want = new Set(mode);
      for (const x of data.txns) if (want.has(x.id)) out.set(x.id, (clusterOf.get(x.dst) || {}).name || 'reported');
      return { sources: out, mode: 'list' };
    }
    const viaComplaint = new Set();
    if (mode === 'auto' || mode === 'complaints') {
      for (const x of data.txns) {
        if (!COMPLAINT_NOTES.has(x.note) || !flagged.has(x.dst)) continue;
        const c = clusterOf.get(x.dst);
        out.set(x.id, c ? c.name : x.dst);
        if (c) viaComplaint.add(c.name);
      }
    }
    if (mode === 'auto' || mode === 'entry') {
      // rings with no reported credit: every credit that enters the ring from outside it,
      // except income from KYC payroll / business accounts (salary, wages, invoices)
      for (const x of data.txns) {
        const c = clusterOf.get(x.dst);
        if (!c || c.size < 2 || out.has(x.id)) continue;
        if (mode === 'auto' && viaComplaint.has(c.name)) continue;
        if (flagged.has(x.src)) continue;
        const s = byId.get(x.src);
        if (s && HUB_KINDS.has(s.kind)) continue;
        out.set(x.id, c.name);
      }
    }
    return { sources: out, mode };
  }

  // ---------- 2. trace ----------
  function traceFunds(engine, data, res, opts) {
    opts = Object.assign({}, DEFAULTS, opts || {});
    const byId = byIdOf(data);
    const txns = sortedTxns(data);
    const { sources, mode } = findSources(data, res, opts);
    // a ring is one unit: transfers between members of the same flagged cluster do not use up hops
    const clusterOf = new Map();
    for (const c of res.clusters || []) if (c.size >= 2) for (const m of c.members) clusterOf.set(m, c.name);

    // opening balances: smallest value keeping every running balance >= 0
    const run = new Map(), low = new Map();
    for (const x of txns) {
      const s = byId.get(x.src), d = byId.get(x.dst);
      if (s && !s.system) { const v = (run.get(x.src) || 0) - x.amt; run.set(x.src, v); if (v < (low.get(x.src) || 0)) low.set(x.src, v); }
      if (d && !d.system) run.set(x.dst, (run.get(x.dst) || 0) + x.amt);
    }
    const bal = new Map();
    const opening = new Map();
    for (const a of data.accounts) if (!a.system) { const o = -(low.get(a.id) || 0); bal.set(a.id, o); opening.set(a.id, o); }

    const st = new Map(); // id -> trace state
    const S = (id) => {
      let v = st.get(id);
      if (!v) { v = { id, pools: new Map(), recv: 0, fwd: 0, fwdFast: 0, cashed: 0, firstT: null, lastT: null, inTx: 0, outTx: 0, from: new Map(), to: new Map(), minHop: Infinity, sourceRecv: 0, victimSent: 0, clusters: new Set() }; st.set(id, v); }
      return v;
    };
    const buckets = { cashOut: 0, offRamp: 0, external: 0, beyondHorizon: 0, dust: 0 };
    let totalIn = 0;
    const sourceList = [];

    for (const x of txns) {
      const s = byId.get(x.src), d = byId.get(x.dst);
      const sSys = !s || s.system, dSys = !d || d.system;
      // debit side: carry the sender's tainted share
      if (!sSys) {
        const ss = st.get(x.src);
        const b = bal.get(x.src);
        if (ss && ss.pools.size && b > 0) {
          let taintNow = 0; for (const p of ss.pools.values()) taintNow += p.amt;
          const frac = opts.rule === 'taint-first' ? Math.min(1, x.amt / Math.max(taintNow, EPS)) : Math.min(1, x.amt / b);
          let movedTotal = 0;
          for (const [key, p] of ss.pools) {
            const m = opts.rule === 'taint-first' ? Math.min(p.amt, p.amt * frac) : p.amt * frac;
            if (m <= 0) continue;
            p.amt -= m; movedTotal += m;
            const inRing = clusterOf.has(x.dst) && clusterOf.get(x.dst) === clusterOf.get(x.src);
            const hop = inRing ? p.hop : p.hop + 1;
            if (dSys) {
              if (d && d.kind === 'atm') buckets.cashOut += m;
              else if (d && d.id === 'EXT-OFFRAMP') buckets.offRamp += m;
              else buckets.external += m;
              ss.cashed += m;
            } else if (hop > opts.maxHops || x.t - p.t0 > opts.horizonHours) {
              buckets.beyondHorizon += m;
            } else if (m < EPS) {
              buckets.dust += m;
            } else {
              const ds = S(x.dst);
              const q = ds.pools.get(key);
              if (q) { q.amt += m; q.hop = Math.min(q.hop, hop); q.t0 = Math.min(q.t0, p.t0); }
              else ds.pools.set(key, { amt: m, hop, t0: p.t0 });
              ds.recv += m; ds.inTx++; ds.minHop = Math.min(ds.minHop, hop); ds.clusters.add(key);
              if (ds.firstT == null) ds.firstT = x.t;
              ds.lastT = x.t;
              ds.from.set(x.src, (ds.from.get(x.src) || 0) + m);
            }
            if (!dSys) ss.to.set(x.dst, (ss.to.get(x.dst) || 0) + m);
            if (p.amt < EPS) { buckets.dust += p.amt; ss.pools.delete(key); }
          }
          if (movedTotal > 0) {
            ss.fwd += movedTotal; ss.outTx++;
            if (ss.firstT != null && x.t - ss.firstT <= 24) ss.fwdFast += movedTotal;
          }
        }
        bal.set(x.src, b - x.amt);
      }
      // credit side
      if (!dSys) bal.set(x.dst, bal.get(x.dst) + x.amt);
      const key = sources.get(x.id);
      if (key !== undefined && !dSys) {
        const ds = S(x.dst);
        const q = ds.pools.get(key);
        if (q) { q.amt += x.amt; q.hop = 0; q.t0 = Math.min(q.t0, x.t); } else ds.pools.set(key, { amt: x.amt, hop: 0, t0: x.t });
        ds.recv += x.amt; ds.sourceRecv += x.amt; ds.inTx++; ds.minHop = 0; ds.clusters.add(key);
        if (ds.firstT == null) ds.firstT = x.t;
        ds.lastT = x.t;
        totalIn += x.amt;
        if (!sSys) { const vs = S(x.src); vs.victimSent += x.amt; }
        sourceList.push({ txn: x.id, from: x.src, to: x.dst, amt: x.amt, t: x.t, cluster: key, note: x.note });
      }
    }

    const accounts = new Map();
    let held = 0;
    for (const v of st.values()) {
      let h = 0; for (const p of v.pools.values()) h += p.amt;
      held += h;
      accounts.set(v.id, {
        id: v.id, held: h, received: v.recv, forwarded: v.fwd, forwardedFast: v.fwdFast, cashedOut: v.cashed,
        sourceReceived: v.sourceRecv, victimSent: v.victimSent, firstT: v.firstT, lastT: v.lastT,
        hop: v.minHop === Infinity ? null : v.minHop, inTx: v.inTx, outTx: v.outTx,
        balance: Math.max(0, bal.get(v.id) || 0), opening: opening.get(v.id) || 0,
        clusters: [...v.clusters], topFrom: top(v.from), topTo: top(v.to),
      });
    }
    const conservation = { sourced: totalIn, held, ...buckets };
    conservation.accounted = held + buckets.cashOut + buckets.offRamp + buckets.external + buckets.beyondHorizon + buckets.dust;
    conservation.error = totalIn ? Math.abs(conservation.accounted - totalIn) / totalIn : 0;
    return { opts, mode, sources: sourceList, accounts, balances: bal, conservation };
  }
  function top(m, n = 3) { return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([id, amt]) => ({ id, amt })); }

  // ---------- 3. classify + 4. recommend ----------
  function classify(trace, data, res) {
    const byId = byIdOf(data);
    const opts = trace.opts;
    const clusterOf = new Map();
    for (const c of res.clusters || []) for (const m of c.members) clusterOf.set(m, c);
    const ids = new Set();
    for (const [id, a] of trace.accounts) if (a.received >= opts.minTouch || a.victimSent > 0) ids.add(id);
    for (const f of res.flagged || []) if (trace.accounts.has(f)) ids.add(f);
    for (const c of res.clusters || []) if (c.size >= 2) for (const m of c.members) ids.add(m);
    const out = new Map();
    for (const id of ids) {
      const acc = byId.get(id);
      if (!acc || acc.system) continue;
      const tr = trace.accounts.get(id) || { id, held: 0, received: 0, forwarded: 0, forwardedFast: 0, cashedOut: 0, sourceReceived: 0, victimSent: 0, hop: null, balance: Math.max(0, trace.balances.get(id) || 0), clusters: [], topFrom: [], topTo: [], inTx: 0, outTx: 0 };
      const sc = res.scores.get(id);
      const f = sc ? sc.f : {};
      const c = clusterOf.get(id);
      const flagged = res.flagged.has(id);
      const ringCore = flagged && c && c.size >= 2;
      const hubKind = HUB_KINDS.has(acc.kind);
      const hubProfile = hubKind || !!f.hub;
      const passOn = tr.received > 0 ? Math.min(1, (tr.forwarded + 0) / tr.received) : 0;
      const fastShare = tr.received > 0 ? Math.min(1, tr.forwardedFast / tr.received) : 0;
      const cashShare = tr.received > 0 ? Math.min(1, tr.cashedOut / tr.received) : 0;
      const e = { id, kind: acc.kind, accountType: accountType(acc.kind), bank: acc.bank, age: acc.age, score: sc ? sc.score : 0, flagged, cluster: c ? c.name : null, clusterSize: c ? c.size : 0, ringCore: !!ringCore, hubKind, hubProfile, passOn, fastShare, cashShare, ...tr, reasons: [] };
      const R = (s) => e.reasons.push(s);

      if (ringCore && !hubKind) {
        e.cls = 'mule';
        R(`Flagged (score ${e.score}) and part of ${c.name}, a ${c.size}-account ${c.typology ? c.typology.toLowerCase() : 'mule cluster'}`);
        if (tr.received > 0) R(`${inr(tr.received)} of traced money passed through it; ${pct(passOn)} moved on${fastShare > 0 ? `, ${pct(fastShare)} within 24h` : ''}`);
      } else if (tr.victimSent > 0 && !flagged && tr.received < Math.max(opts.minTouch, tr.victimSent * 0.5)) {
        e.cls = 'victim';
        R(`Sent ${inr(tr.victimSent)} that was reported or traced as entering a mule cluster`);
      } else if (hubProfile) {
        e.cls = 'innocent';
        R(hubKind ? `KYC account type is ${acc.kind}: ${acc.kind === 'payroll' ? 'pays salaries to many staff' : acc.kind === 'business' ? 'trades with many suppliers and customers' : 'receives payments from many customers'} as normal business` : `Merchant / payroll-like profile: ${f.uniqIn || 0} payers, ${f.uniqOut || 0} payees, ${acc.age}-day history`);
        if (flagged) R(`It is flagged (score ${e.score}), but a business account is never fully frozen here: secure only the traced amount and review`);
        R(`Received ${inr(tr.received)} of traced money as ${tr.inTx > 1 ? tr.inTx + ' payments' : 'a payment'}`);
      } else if (flagged) {
        e.cls = 'complicit';
        R(`Flagged on its own (score ${e.score}) but not linked to a ring`);
      } else if (tr.received >= opts.minTouch && ((passOn >= 0.6 && fastShare >= 0.5) || cashShare >= 0.6) && (e.score >= 25 || acc.age < 180)) {
        e.cls = 'complicit';
        R(`Moved ${pct(passOn)} of the traced money on${fastShare ? ` (${pct(fastShare)} within 24h)` : ''}${cashShare >= 0.6 ? `, ${pct(cashShare)} to cash / off-ramp` : ''}`);
        R(e.score >= 25 ? `Risk score ${e.score} is elevated though below the alert line` : `Young account (${acc.age} days)`);
      } else if (passOn < 0.5 && acc.age >= 90) {
        e.cls = 'innocent';
        R(`Normal history (${acc.age}-day account, risk score ${e.score})`);
        R(`Received ${inr(tr.received)} of traced money and kept ${pct(1 - passOn)} of it: looks like a payment for goods, services or a personal transfer, not a pass-through`);
      } else {
        e.cls = 'unclear';
        R(`Received ${inr(tr.received)} of traced money; moved ${pct(passOn)} on; risk score ${e.score}`);
      }
      recommendAction(e, opts);
      out.set(id, e);
    }
    return out;
  }

  function recommendAction(e, opts) {
    opts = Object.assign({}, DEFAULTS, opts || {});
    const lienAmt = Math.round(e.held);
    const set = (a, amount, why) => { e.action = a.code; e.actionLabel = a.code === 'LIEN' ? `Lien on ${inr(amount)} only` : a.label; e.lien = a.code === 'LIEN' ? amount : 0; e.frozen = a.code === 'FULL' ? e.balance : e.lien; e.usable = Math.max(0, e.balance - e.frozen); e.why = why; };
    if (e.cls === 'mule') set(ACTIONS.FULL, 0, 'Core of a flagged mule ring: debit-freeze the whole account and escalate (STR / FIU-IND, cyber-crime portal).');
    else if (e.cls === 'victim') set(ACTIONS.NONE, 0, `Origin of the money. No restriction; ${inr(e.victimSent)} is the amount to restore if recovered.`);
    else if (e.cls === 'complicit') {
      if (lienAmt >= opts.minLien) set(ACTIONS.LIEN, lienAmt, `Mark a lien on the ${inr(lienAmt)} still traced here and put the account under enhanced monitoring; the rest stays usable pending review.`);
      else set(ACTIONS.MONITOR, 0, 'Traced money has already left; enhanced monitoring and a call-back review, no freeze.');
    } else if (e.cls === 'innocent') {
      if (lienAmt >= opts.minLien) set(ACTIONS.LIEN, lienAmt, `Hold only the ${inr(lienAmt)} traced here. Everything else (${inr(Math.max(0, e.balance - lienAmt))}) stays usable: freezing the whole account would punish a receiver who looks innocent.`);
      else if (e.hubProfile || e.received >= opts.minLien) set(ACTIONS.MONITOR, 0, `Only ${inr(e.held)} of traced money remains: below the ${inr(opts.minLien)} lien floor. Note it, monitor, no freeze.`);
      else set(ACTIONS.NONE, 0, `Received only ${inr(e.received)} of traced money. Not worth restricting an innocent receiver.`);
    } else {
      if (lienAmt >= opts.minLien) set(ACTIONS.LIEN, lienAmt, `Lien on the ${inr(lienAmt)} traced here while the profile is reviewed; the rest stays usable.`);
      else set(ACTIONS.MONITOR, 0, 'Too little traced money left to hold; monitor.');
    }
    legalBasis(e, opts);
    return e;
  }

  // ---------- legal basis (Rajasthan High Court, 20 Aug 2026) ----------
  // The order: where the disputed amount is known, keep the account operational with a lien on that amount only;
  // a full freeze only for listed cases, with reasons recorded; periodic review; release without avoidable delay.
  // It sets no fixed review interval, so the 30-day cycle below is MuleScope's default, not the court's.
  const COURT = {
    cite: 'Rajasthan High Court, SB Civil Writ Petition 2679/2026, order of 20 Aug 2026',
    source: 'https://www.moneylife.in/article/no-blanket-freezing-of-bank-accounts-in-cybercrime-cases-rajasthan-hc-sets-rules/81455.html',
    sop: 'MHA SOP of 2 Jan 2026, clause 10 (grievances)',
    reviewDays: 30,
    grounds: {
      mule: 'Deliberate mule account',
      repeat: 'Repeated suspicious credits followed by onward transfers',
      mixed: 'Linked transactions cannot be segregated',
      lien: 'Disputed amount identified: lien on that amount only, account stays operational',
    },
  };
  function legalBasis(e, opts) {
    const grounds = [];
    if (e.action === 'FULL') {
      if (e.cls === 'mule' || e.ringCore) grounds.push(COURT.grounds.mule);
      if ((e.inTx || 0) >= 3 && (e.passOn || 0) >= 0.7) grounds.push(COURT.grounds.repeat);
      if (!grounds.length) grounds.push(COURT.grounds.mixed);
    } else if (e.action === 'LIEN') grounds.push(COURT.grounds.lien);
    e.grounds = grounds;
    e.restraint = e.action === 'FULL' ? 'Debit freeze (reasons recorded)' : e.action === 'LIEN' ? 'Lien on disputed amount' : 'No restraint';
    const end = Math.max(e.lastT || 0, e.firstT || 0, 0) / 24;
    e.reviewDay = e.action === 'FULL' || e.action === 'LIEN' ? Math.min(30, Math.floor(end)) + 1 + COURT.reviewDays : null;
    return e;
  }

  // ---------- one call: trace + classify + headline ----------
  function analyze(engine, data, res, opts) {
    const trace = traceFunds(engine, data, res, opts);
    const accounts = classify(trace, data, res);
    const h = { naiveFrozen: 0, naiveFrozenBalance: 0, fullFreeze: 0, lien: 0, monitor: 0, none: 0, frozenBalance: 0, lienTotal: 0, innocentTouched: 0, innocentNaiveFrozen: 0, innocentUsable: 0, usableSaved: 0, victims: 0, byClass: {} };
    for (const e of accounts.values()) {
      h.byClass[e.cls] = (h.byClass[e.cls] || 0) + 1;
      if (e.cls === 'victim') { h.victims++; continue; }
      const touched = e.received >= trace.opts.minTouch || e.ringCore;
      if (touched) { h.naiveFrozen++; h.naiveFrozenBalance += e.balance; }
      if (e.action === 'FULL') h.fullFreeze++; else if (e.action === 'LIEN') h.lien++; else if (e.action === 'MONITOR') h.monitor++; else h.none++;
      h.frozenBalance += e.frozen; h.lienTotal += e.lien;
      if (e.cls === 'innocent') { h.innocentTouched++; if (touched) h.innocentNaiveFrozen++; h.innocentUsable += e.usable; }
      if (touched) h.usableSaved += e.usable;
    }
    h.proportionateRestricted = h.fullFreeze + h.lien;
    h.avoidedFreezes = h.naiveFrozen - h.fullFreeze;
    return { trace, accounts, headline: h, conservation: trace.conservation, opts: trace.opts };
  }

  // ---------- appeal pack (plain text) ----------
  function appealPack(result, accountId) {
    const e = result.accounts.get(accountId);
    if (!e) return `No traced money reached ${accountId} in this analysis. No restriction is recommended.`;
    const o = result.opts;
    const L = [];
    L.push(`ACCOUNT RELEASE / PROPORTIONATE-ACTION NOTE`);
    L.push(`Account: ${e.id}   Bank: ${e.bank}   Account type: ${e.accountType}   Account age: ${e.age} days`);
    L.push(`Assessment: ${CLASSES[e.cls]}   Recommended action: ${e.actionLabel}`);
    L.push('');
    L.push('1. What was traced');
    if (e.cls === 'victim') L.push(`- This account sent ${inr(e.victimSent)} that entered a flagged mule cluster. It is the origin of the money, not a receiver.`);
    else {
      L.push(`- Traced money received: ${inr(e.received)} across ${e.inTx} credit${e.inTx === 1 ? '' : 's'}${e.hop === 0 ? ', credited directly by the reported / entry payment(s)' : e.hop != null ? `, ${e.hop} hop${e.hop === 1 ? '' : 's'} beyond the mule cluster` : ''}${e.firstT != null ? `, first on ${fmtH(e.firstT)}` : ''}.`);
      if (e.topFrom.length) L.push(`- Came from: ${e.topFrom.map((x) => `${x.id} (${inr(x.amt)})`).join(', ')}.`);
      L.push(`- Moved on afterwards: ${inr(e.forwarded)} (${pct(e.passOn)})${e.cashedOut > 0 ? `, of which ${inr(e.cashedOut)} to ATM / off-ramp` : ''}.`);
    }
    L.push(`- Method: proportional tracing by balance share${o.rule === 'taint-first' ? ' (taint-first variant)' : ''}, up to ${o.maxHops} hops and ${o.horizonHours} hours after the money entered.`);
    L.push('');
    L.push('2. How much is held');
    L.push(`- Current balance: ${inr(e.balance)}. Traced amount still in the account: ${inr(e.held)}.`);
    if (e.action === 'FULL') L.push(`- Recommended: debit freeze on the full balance (${inr(e.balance)}).`);
    else if (e.action === 'LIEN') L.push(`- Recommended: lien on ${inr(e.lien)} only. ${inr(e.usable)} should remain available to the account holder.`);
    else L.push(`- Recommended: no amount held. ${inr(e.balance)} should remain available.`);
    L.push('');
    L.push('3. Why this account looks ' + (e.cls === 'innocent' ? 'like an innocent receiver' : e.cls === 'mule' ? 'like part of the mule ring' : e.cls === 'victim' ? 'like a victim' : 'as assessed'));
    for (const r of e.reasons) L.push(`- ${r}.`);
    L.push(`- ${e.why}`);
    L.push('');
    L.push('4. Documents that would support release');
    const docs = [];
    if (e.kind === 'merchant' || e.kind === 'biller' || (!e.hubKind && e.hubProfile)) docs.push('Invoice, bill or POS / UPI QR settlement record for the credited payment(s)', 'GST registration or Udyam / shop-and-establishment certificate', 'Proof that goods or services were delivered (delivery note, order record)');
    else if (e.kind === 'payroll' || e.kind === 'business') docs.push('Payroll register or vendor ledger entry matching the credit', 'Board / proprietor letter confirming the business relationship with the payer');
    else docs.push('Explanation of the credit (sale of goods, service, rent, loan repayment, gift) with supporting chat / invoice / agreement', 'Six months of bank statements showing normal income and spending pattern', 'KYC re-verification (officially valid ID and address proof) at the home branch');
    if (e.cls === 'victim') docs.splice(0, docs.length, 'Cyber-crime complaint acknowledgement (1930 / cybercrime.gov.in) and FIR, if filed', 'Transaction reference numbers for the reported payments');
    docs.forEach((d, i) => L.push(`  ${i + 1}. ${d}`));
    L.push('');
    if (e.action === 'FULL' || e.action === 'LIEN') {
      L.push('5. Legal basis and the account holder\'s rights');
      L.push(`- Restraint: ${e.restraint}${e.action === 'LIEN' ? ` of ${inr(e.lien)}; ${inr(e.usable)} stays available and the account stays operational` : ''}.`);
      L.push(`- Recorded ground: ${e.grounds.join('; ')} (${COURT.cite}).`);
      L.push(`- Review: by day ${e.reviewDay} (${COURT.reviewDays}-day MuleScope cycle; the order requires periodic review and release without avoidable delay once the money is no longer needed).`);
      L.push(`- Grievance: under ${COURT.sop}, verification by electronic means or video call where practicable, so the holder should not need to travel to another state to be heard.`);
      L.push('');
    }
    L.push('Note: decision support only. Generated from synthetic data by MuleScope; any freeze, lien or release is decided by the bank and the investigating agency under applicable law.');
    return L.join('\n');
  }

  // ---------- HTML helpers (class names prefixed freeze-) ----------
  const tone = (a) => ({ FULL: 'full', LIEN: 'lien', MONITOR: 'monitor', NONE: 'none' }[a] || 'none');
  function inspectorHTML(result, accountId) {
    const e = result.accounts.get(accountId);
    if (!e) return `<div class="freeze-card freeze-empty"><div class="freeze-head">Proportionate action</div><p class="freeze-note">No traced money reached this account. No action.</p></div>`;
    return `<div class="freeze-card freeze-${tone(e.action)}">
  <div class="freeze-head"><span class="freeze-badge freeze-badge-${tone(e.action)}">${esc(e.actionLabel)}</span> <span class="freeze-class">${esc(CLASSES[e.cls])}</span></div>
  <div class="freeze-grid">
    <div class="freeze-kv"><span>Balance</span><b>${inr(e.balance)}</b></div>
    <div class="freeze-kv"><span>Traced held</span><b>${inr(e.held)}</b></div>
    <div class="freeze-kv"><span>Traced received</span><b>${inr(e.received)}</b></div>
    <div class="freeze-kv"><span>Stays usable</span><b>${inr(e.usable)}</b></div>
  </div>
  <ul class="freeze-reasons">${e.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
  <p class="freeze-why">${esc(e.why)}</p>
  ${e.grounds && e.grounds.length ? `<p class="freeze-legal"><b>Ground:</b> ${esc(e.grounds.join('; '))}. <b>Review by day ${e.reviewDay}.</b> <a href="${COURT.source}" target="_blank" rel="noopener">Rajasthan HC, 20 Aug 2026</a></p>` : ''}
</div>`;
  }
  function headlineHTML(result) {
    const h = result.headline;
    return `<div class="freeze-headline">
  <div class="freeze-stat"><b>${h.naiveFrozen}</b><span>accounts a freeze-everything policy locks</span></div>
  <div class="freeze-stat"><b>${h.fullFreeze}</b><span>full freezes (mule ring core)</span></div>
  <div class="freeze-stat"><b>${h.lien}</b><span>liens on the traced amount only</span></div>
  <div class="freeze-stat"><b>${inr(h.innocentUsable)}</b><span>innocent balances kept usable</span></div>
</div>`;
  }
  function summaryHTML(result, opts) {
    opts = opts || {};
    const order = { FULL: 0, LIEN: 1, MONITOR: 2, NONE: 3 };
    let rows = [...result.accounts.values()].filter((e) => e.cls !== 'victim' || opts.victims);
    rows.sort((a, b) => order[a.action] - order[b.action] || b.held - a.held || b.received - a.received);
    const total = rows.length;
    if (opts.limit) rows = rows.slice(0, opts.limit);
    const c = result.conservation;
    return `<div class="freeze-summary">
${headlineHTML(result)}
<table class="freeze-table"><thead><tr><th>Account</th><th>Assessment</th><th>Action</th><th>Traced in</th><th>Held</th><th>Balance</th><th>Usable</th></tr></thead><tbody>
${rows.map((e) => `<tr class="freeze-row freeze-row-${tone(e.action)}" data-id="${esc(e.id)}"><td>${esc(e.id)}</td><td>${esc(CLASSES[e.cls])}</td><td><span class="freeze-badge freeze-badge-${tone(e.action)}">${esc(e.actionLabel)}</span></td><td>${inr(e.received)}</td><td>${inr(e.held)}</td><td>${inr(e.balance)}</td><td>${inr(e.usable)}</td></tr>`).join('\n')}
</tbody></table>
${opts.limit && total > opts.limit ? `<p class="freeze-note">Showing ${opts.limit} of ${total} accounts.</p>` : ''}
<p class="freeze-note freeze-legal">Follows the <a href="${COURT.source}" target="_blank" rel="noopener">Rajasthan High Court order of 20 Aug 2026</a>: a lien on the disputed amount wherever it is known, a full freeze only with a recorded ground (deliberate mule, repeated credits passed on, or money that cannot be separated), and a review date on every restraint. ${result.headline.avoidedFreezes} accounts a freeze-everything policy would lock stay operational.</p>
<p class="freeze-note">Traced ${inr(c.sourced)} from ${result.trace.sources.length} entry credits: ${inr(c.held)} still held, ${inr(c.cashOut + c.offRamp)} cashed out / off-ramped, ${inr(c.beyondHorizon)} beyond the ${result.opts.maxHops}-hop / ${result.opts.horizonHours}h horizon.</p>
</div>`;
  }

  return { DEFAULTS, ACTIONS, CLASSES, HUB_KINDS, findSources, traceFunds, classify, recommendAction, legalBasis, COURT, analyze, appealPack, inspectorHTML, summaryHTML, headlineHTML, toHTML: summaryHTML };
});
