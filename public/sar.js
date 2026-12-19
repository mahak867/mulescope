/*
 * MuleScope SAR drafting: turns a flagged account or cluster into an FIU / SAR draft
 * (STR-style narrative for analyst review). Reads data and scoring results only;
 * it never changes scores, rules or model output.
 * Runs in the browser (window.MuleSAR) and in Node (require).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.MuleSAR = factory(root);
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  // ---------- helpers ----------
  function privacy() {
    if (root && root.MulePrivacy) return root.MulePrivacy;
    if (typeof require === 'function') { try { return require('./privacy.js'); } catch (e) { /* optional */ } }
    return null;
  }
  function engineRef(e) {
    if (e) return e;
    if (root && root.MuleEngine) return root.MuleEngine;
    if (typeof require === 'function') { try { return require('./engine.js'); } catch (e2) { /* optional */ } }
    return null;
  }
  // fallback id hash when privacy.js is not loaded (FNV-1a, 32-bit, hex)
  function fnv(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(16).padStart(8, '0');
  }
  function groupDigits(n) {
    const s = String(Math.round(Math.abs(n)));
    if (s.length <= 3) return s;
    const last3 = s.slice(-3);
    const rest = s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    return rest + ',' + last3;
  }
  function inr(x) {
    const v = Math.abs(x || 0), sign = x < 0 ? '-' : '';
    if (v >= 1e7) return sign + '₹' + (v / 1e7).toFixed(2) + ' Cr';
    if (v >= 1e5) return sign + '₹' + (v / 1e5).toFixed(1) + ' L';
    return sign + '₹' + groupDigits(v);
  }
  const pct = (x) => (isFinite(x) ? (x * 100).toFixed(1) : '0.0') + '%';
  function when(t) {
    const d = Math.floor(t / 24) + 1, h = Math.floor(t % 24), m = Math.floor((t % 1) * 60 + 1e-6);
    return `Day ${d} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }
  function hrs(h) {
    if (h == null || !isFinite(h)) return 'n/a';
    if (h < 1) return Math.round(h * 60) + ' min';
    if (h < 48) return h.toFixed(1) + ' h';
    return (h / 24).toFixed(1) + ' days';
  }
  function median(arr) {
    if (!arr.length) return null;
    const s = arr.slice().sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  const pad = (s, n) => { s = String(s); return s.length >= n ? s : s + ' '.repeat(n - s.length); };
  function table(headers, rows) {
    const w = headers.map((h, i) => Math.max(String(h).length, ...rows.map((r) => String(r[i]).length)));
    const line = (cells) => '| ' + cells.map((c, i) => pad(c, w[i])).join(' | ') + ' |';
    return [line(headers), '| ' + w.map((n) => '-'.repeat(n)).join(' | ') + ' |', ...rows.map(line)].join('\n');
  }
  const isCashOut = (a) => !!a && a.system && (a.kind === 'atm' || a.id === 'EXT-OFFRAMP');

  // ---------- policy ----------
  const POLICY = [
    { action: 'Freeze and escalate to FIU-IND within 7 days', rule: 'max score ≥ 85, or cash-out signal (R7) present on any subject' },
    { action: 'Enhanced due diligence + hold outbound transfers', rule: 'max score 60–84 with no cash-out signal' },
    { action: 'Monitor (re-score on new activity)', rule: 'max score below 60 with no cash-out signal' },
  ];
  function decide(maxScore, cashSignal) {
    if (maxScore >= 85 || cashSignal) return POLICY[0];
    if (maxScore >= 60) return POLICY[1];
    return POLICY[2];
  }

  // ---------- facts ----------
  function analyse(data, result, E, ids) {
    const group = new Set(ids);
    const byId = data.byId || new Map(data.accounts.map((a) => [a.id, a]));
    const scores = result.scores;
    const acc = new Map(ids.map((id) => [id, { id, extIn: 0, intIn: 0, intOut: 0, extOut: 0, cashOut: 0, firstOut: Infinity, firstIn: Infinity, ins: [], outs: [] }]));
    let extIn = 0, internal = 0, cashOut = 0, outside = 0, crossHops = 0, internalCnt = 0, first = Infinity, last = -Infinity, txCount = 0;
    const senders = new Set(), receivers = new Set(), channels = {};
    const internalEdges = [];
    for (const x of data.txns) {
      const s = group.has(x.src), d = group.has(x.dst);
      if (!s && !d) continue;
      txCount++;
      first = Math.min(first, x.t); last = Math.max(last, x.t);
      channels[x.ch] = (channels[x.ch] || 0) + 1;
      if (d) { const a = acc.get(x.dst); a.ins.push(x); a.firstIn = Math.min(a.firstIn, x.t); }
      if (s) { const a = acc.get(x.src); a.outs.push(x); a.firstOut = Math.min(a.firstOut, x.t); }
      if (s && d) {
        internal += x.amt; internalCnt++;
        acc.get(x.src).intOut += x.amt; acc.get(x.dst).intIn += x.amt;
        internalEdges.push(x);
        if (byId.get(x.src).bank !== byId.get(x.dst).bank) crossHops++;
      } else if (d) {
        extIn += x.amt; acc.get(x.dst).extIn += x.amt; senders.add(x.src);
      } else {
        const dst = byId.get(x.dst);
        if (isCashOut(dst)) { cashOut += x.amt; acc.get(x.src).cashOut += x.amt; }
        else { outside += x.amt; receivers.add(x.dst); }
        acc.get(x.src).extOut += x.amt;
      }
    }

    // dwell: time from the latest credit to each onward debit; forwarded-24h: debits covered by credits
    // received in the 24 h before them (same definitions as the engine's per-account features)
    const delays = [];
    let inflowAll = 0, fwd24 = 0;
    for (const a of acc.values()) {
      const ev = a.ins.map((x) => ({ t: x.t, amt: x.amt, dir: 1 })).concat(a.outs.map((x) => ({ t: x.t, amt: x.amt, dir: -1 })))
        .sort((p, q) => p.t - q.t || q.dir - p.dir);
      inflowAll += a.ins.reduce((s, x) => s + x.amt, 0);
      let lastIn = null;
      const win = [];
      for (const e of ev) {
        if (e.dir === 1) { lastIn = e.t; win.push({ t: e.t, left: e.amt }); continue; }
        if (lastIn !== null) delays.push(e.t - lastIn);
        while (win.length && e.t - win[0].t > 24) win.shift();
        let need = e.amt;
        for (const w of win) { if (need <= 0) break; const take = Math.min(w.left, need); w.left -= take; need -= take; fwd24 += take; }
      }
    }

    // money-flow order: topological over internal transfers, earliest sender first; loops broken by first inflow
    const indeg = new Map(ids.map((id) => [id, 0])), outN = new Map(ids.map((id) => [id, new Set()]));
    for (const x of internalEdges) {
      if (x.src === x.dst || outN.get(x.src).has(x.dst)) continue;
      outN.get(x.src).add(x.dst); indeg.set(x.dst, indeg.get(x.dst) + 1);
    }
    const key = (id) => { const a = acc.get(id); return [a.firstOut, a.firstIn, id]; };
    const cmp = (p, q) => { const a = key(p), b = key(q); return a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0); };
    const order = [], done = new Set();
    while (order.length < ids.length) {
      let ready = ids.filter((id) => !done.has(id) && indeg.get(id) === 0);
      if (!ready.length) {
        ready = ids.filter((id) => !done.has(id)).sort((p, q) => acc.get(p).firstIn - acc.get(q).firstIn || cmp(p, q)).slice(0, 1);
      }
      ready.sort(cmp);
      const id = ready[0];
      done.add(id); order.push(id);
      for (const n of outN.get(id)) if (!done.has(n)) indeg.set(n, indeg.get(n) - 1);
    }

    const role = (id) => {
      const a = acc.get(id), s = scores.get(id);
      const outAll = a.intOut + a.extOut;
      const codes = new Set((s ? s.reasons : []).filter((r) => r.pts > 0).map((r) => r.code));
      if (outAll > 0 && a.cashOut / outAll >= 0.5) return 'Cash-out point';
      if (ids.length > 1) {
        if (a.intIn === 0 && a.intOut > 0) return 'Collector / entry';
        if (a.intIn > 0 && a.intOut > 0) return codes.has('R6') ? 'Loop hop' : 'Layering hop';
        if (a.intIn > 0 && a.extOut > 0) return 'Exit / off-ramp feeder';
        if (a.intIn > 0) return 'Sink';
      }
      if (codes.has('R6')) return 'Loop hop';
      if (codes.has('R4')) return 'Structuring smurf';
      if (codes.has('R2')) return 'Collector / entry';
      if (codes.has('R1')) return 'Pass-through';
      return 'Suspected mule';
    };

    // reason codes across the group
    const reasons = new Map();
    let maxScore = 0;
    for (const id of ids) {
      const s = scores.get(id);
      if (!s) continue;
      maxScore = Math.max(maxScore, s.score);
      for (const r of s.reasons) {
        if (!reasons.has(r.code)) reasons.set(r.code, { code: r.code, accounts: 0, pts: 0 });
        const e = reasons.get(r.code); e.accounts++; e.pts += r.pts;
      }
    }
    const banks = {};
    for (const id of ids) { const b = byId.get(id).bank; banks[b] = (banks[b] || 0) + 1; }

    return {
      acc, order, role, reasons, maxScore, banks, crossHops, internalCnt, txCount, channels,
      extIn, internal, cashOut, outside, senders: senders.size, receivers: receivers.size,
      first, last, dwell: median(delays), fwd24Share: inflowAll ? fwd24 / inflowAll : 0, inflowAll,
      cashSignal: reasons.has('R7') && reasons.get('R7').pts > 0,
      E,
    };
  }

  // ---------- build ----------
  function build(opts) {
    const { data, result } = opts;
    const ids = [...new Set(opts.ids || [])].filter((id) => result.scores.has(id));
    if (!ids.length) throw new Error('MuleSAR.build: no scored account ids given');
    const E = engineRef(opts.engine);
    const P = privacy();
    const tok = (id) => (P ? P.token(id) : id);
    const bankName = (code) => (E && E.BANK_BY_CODE && E.BANK_BY_CODE[code] ? E.BANK_BY_CODE[code].name : (data.banks || []).find((b) => b.code === code)?.name || code);
    const label = (code) => (E && E.REASONS && E.REASONS[code] ? E.REASONS[code].label : code);
    const scope = opts.scope || result.scope || 'consortium';
    const modelKey = opts.model || result.model || 'rules';
    const modelText = /gnn|graphsage/i.test(modelKey) ? 'rules + GraphSAGE' : 'rules';
    const sorted = ids.slice().sort();
    const digest = P ? P.sha256Hex(sorted.join('|')) : fnv(sorted.join('|')) + fnv(sorted.reverse().join('|'));
    const reportId = 'SAR-' + digest.slice(0, 10).toUpperCase();
    const now = opts.now instanceof Date ? opts.now : new Date();
    const single = ids.length === 1;
    const F = analyse(data, result, E, ids);
    const decision = decide(F.maxScore, F.cashSignal);
    const scores = result.scores;
    const byId = data.byId || new Map(data.accounts.map((a) => [a.id, a]));
    const subjectName = single ? `account ${tok(ids[0])}` : `cluster ${opts.clusterName || ''}`.trim();
    const title = `FIU / SAR draft ${reportId} - ${single ? 'single account' : (opts.clusterName ? 'cluster ' + opts.clusterName : 'account group')}`;
    const L = [];

    // 1. header
    L.push(`# FIU / SAR draft (STR) - ${reportId}`, '');
    L.push(table(['Field', 'Value'], [
      ['Report id', reportId],
      ['Generated', now.toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC')],
      ['Subject', single ? `Single account (${tok(ids[0])})` : `${opts.clusterName ? 'Cluster ' + opts.clusterName : 'Account group'}, ${ids.length} accounts`],
      ['Detection scope', scope === 'bank' ? 'Single bank (own book only)' : 'Consortium (cross-bank, pseudonymous tokens)'],
      ['Model', modelText],
      ['Dataset', data.seed != null ? `Synthetic, seed ${data.seed}` : 'Synthetic'],
      ['Status', 'DRAFT - for analyst review, not filed'],
    ]), '');

    // 2. subjects
    L.push('## 1. Subjects (pseudonymous token chain, ordered along the money flow)', '');
    L.push('Chain: ' + F.order.map((id) => `${tok(id)} (${byId.get(id).bank})`).join(' → '), '');
    L.push(table(['#', 'Token', 'Bank', 'Role (inferred from flows)', 'Score', 'Top signals'], F.order.map((id, i) => {
      const s = scores.get(id);
      const top = s.reasons.filter((r) => r.pts > 0).slice(0, 3).map((r) => r.code).join(', ') || '-';
      return [i + 1, tok(id), bankName(byId.get(id).bank), F.role(id), s.score, top];
    })), '');
    L.push('Account numbers and customer records stay with the holding bank; each token resolves only there.', '');

    // 3. banks
    const bankRows = Object.entries(F.banks).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    L.push('## 2. Banks involved', '');
    L.push(table(['Bank', 'Code', 'Accounts'], bankRows.map(([c, n]) => [bankName(c), c, n])), '');
    L.push(`- ${bankRows.length} bank${bankRows.length > 1 ? 's' : ''}; ${F.crossHops} of ${F.internalCnt} transfer${F.internalCnt === 1 ? '' : 's'} inside the group cross a bank boundary.`, '');

    // 4. value at risk
    L.push('## 3. Value at risk', '');
    L.push(table(['Flow', 'Amount (INR)'], [
      [`Into the group from outside (${F.senders} sender${F.senders === 1 ? '' : 's'})`, inr(F.extIn)],
      ['Moved within the group', inr(F.internal)],
      ['Withdrawn via ATM / off-ramp (cash-out)', inr(F.cashOut)],
      [`Sent to other accounts outside the group (${F.receivers})`, inr(F.outside)],
    ]), '');
    L.push(`- Retained in the group at window end: ${inr(Math.max(0, F.extIn - F.cashOut - F.outside))} (inflow minus outflow, floored at zero).`, '');

    // 5. velocity
    L.push('## 4. Velocity', '');
    const chMix = Object.entries(F.channels).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} ${n}`).join(', ');
    L.push(`- Activity window: ${when(F.first)} to ${when(F.last)} (${hrs(F.last - F.first)}), ${F.txCount} transactions (${chMix}).`);
    L.push(`- Median dwell from latest credit to onward debit: ${hrs(F.dwell)}.`);
    L.push(`- Share of inflow forwarded within 24 h: ${pct(F.fwd24Share)} of ${inr(F.inflowAll)} credited to the subjects.`, '');

    // 6. reason codes
    L.push('## 5. Reason codes', '');
    const g1 = F.reasons.get('G1');
    L.push('### Model signal (G1 GraphSAGE)', '');
    if (g1) L.push(table(['Code', 'Signal', 'Accounts', 'Total pts'], [['G1', label('G1'), g1.accounts, '+' + g1.pts]]), '');
    else L.push(modelText === 'rules' ? '- Not run (rules-only scoring).' : '- No uplift: the network did not raise any subject above its rule score.', '');
    L.push('### Deterministic rules (R1-R8)', '');
    const rules = ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8'].filter((c) => F.reasons.has(c)).map((c) => F.reasons.get(c));
    if (rules.length) L.push(table(['Code', 'Rule', 'Accounts', 'Total pts'], rules.map((r) => [r.code, label(r.code), r.accounts, '+' + r.pts])), '');
    else L.push('- No deterministic rule fired.', '');
    const h1 = F.reasons.get('H1');
    L.push(h1 ? `- H1 legitimate-hub cut applied to ${h1.accounts} account${h1.accounts > 1 ? 's' : ''} (${h1.pts} pts).` : '- No H1 legitimate-hub cuts.', '');

    // 7. action
    L.push('## 6. Recommended action', '');
    L.push(`**${decision.action}**`, '');
    L.push(`- Triggered by: ${decision.rule} (max score ${F.maxScore}${F.cashSignal ? ', R7 present' : ''}).`);
    L.push('- Policy: max score ≥ 85 or R7 cash-out → freeze and escalate within 7 days; 60–84 → enhanced due diligence and hold outbound; below 60 → monitor.', '');

    // 8. narrative
    const topRules = rules.slice().sort((a, b) => b.pts - a.pts).slice(0, 3).map((r) => `${label(r.code).toLowerCase()} (${r.code})`);
    const n = [];
    if (single) {
      n.push(`Account ${tok(ids[0])} at ${bankName(byId.get(ids[0]).bank)} scored ${F.maxScore}/100 and is assessed as ${F.role(ids[0]).toLowerCase()}.`);
      n.push(`Between ${when(F.first)} and ${when(F.last)} it received ${inr(F.extIn)} from ${F.senders} counterpart${F.senders === 1 ? 'y' : 'ies'}, sent ${inr(F.outside)} to ${F.receivers} other account${F.receivers === 1 ? '' : 's'} and withdrew ${inr(F.cashOut)} via ATM or off-ramp.`);
    } else {
      n.push(`${subjectName.charAt(0).toUpperCase() + subjectName.slice(1)} links ${ids.length} accounts across ${bankRows.length} bank${bankRows.length > 1 ? 's' : ''} (max score ${F.maxScore}/100).`);
      n.push(`Between ${when(F.first)} and ${when(F.last)} the group took in ${inr(F.extIn)} from ${F.senders} outside sender${F.senders === 1 ? '' : 's'}, moved ${inr(F.internal)} internally over ${F.internalCnt} transfers (${F.crossHops} cross-bank), withdrew ${inr(F.cashOut)} as cash or off-ramp and sent ${inr(F.outside)} to ${F.receivers} outside account${F.receivers === 1 ? '' : 's'}.`);
    }
    n.push(`${pct(F.fwd24Share)} of credited funds moved on within 24 hours${F.dwell != null ? `, with a median dwell of ${hrs(F.dwell)}` : ''}.`);
    if (topRules.length) n.push(`The strongest deterministic signals were ${topRules.join(', ')}.`);
    if (g1) n.push(`The GraphSAGE model raised ${g1.accounts} subject${g1.accounts > 1 ? 's' : ''} by ${g1.pts} points in total based on the surrounding money-flow pattern.`);
    n.push(`Recommended: ${decision.action.charAt(0).toLowerCase() + decision.action.slice(1)}.`);
    L.push('## 7. Analyst narrative', '');
    L.push(n.join(' '), '');
    L.push('> This draft is generated from transaction data and model outputs only. It must be reviewed, edited and approved by a compliance officer before filing with FIU-IND. All data in this environment is synthetic.', '');

    return {
      title, markdown: L.join('\n'), reportId, action: decision.action, policyRule: decision.rule,
      facts: { maxScore: F.maxScore, banks: F.banks, crossHops: F.crossHops, extIn: F.extIn, internal: F.internal, cashOut: F.cashOut, outside: F.outside, first: F.first, last: F.last, dwell: F.dwell, fwd24Share: F.fwd24Share, order: F.order.map(tok) },
    };
  }

  // ---------- modal ----------
  const CSS = `
.sar-overlay{position:fixed;inset:0;z-index:9999;background:rgba(3,5,8,.72);display:flex;align-items:center;justify-content:center;padding:24px}
.sar-panel{width:min(920px,100%);max-height:calc(100vh - 48px);display:flex;flex-direction:column;background:#06080c;border:1px solid #1a202c;border-radius:10px;box-shadow:0 20px 60px rgba(0,0,0,.6);color:#d7dde8;font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.sar-head{display:flex;align-items:center;gap:12px;padding:14px 18px;border-bottom:1px solid #1a202c}
.sar-head h2{flex:1;margin:0;font-size:14px;font-weight:600;color:#e8edf5;letter-spacing:.02em}
.sar-badge{font-size:10px;letter-spacing:.08em;text-transform:uppercase;color:#ffb020;border:1px solid rgba(255,176,32,.4);border-radius:4px;padding:2px 6px}
.sar-x{background:none;border:1px solid #1a202c;color:#9aa4b5;border-radius:6px;width:30px;height:30px;cursor:pointer;font:inherit;font-size:16px;line-height:1}
.sar-x:hover,.sar-x:focus-visible{color:#e8edf5;border-color:#4cc2e6;outline:none}
.sar-body{flex:1;overflow:auto;padding:16px 18px}
.sar-pre{margin:0;white-space:pre-wrap;word-break:break-word;font:12px/1.55 'IBM Plex Mono',ui-monospace,monospace;color:#cfd6e2}
.sar-foot{display:flex;align-items:center;gap:8px;padding:12px 18px;border-top:1px solid #1a202c;flex-wrap:wrap}
.sar-status{flex:1;font-size:11px;color:#7f8a9c;min-width:120px}
.sar-btn{font:inherit;font-size:12px;padding:7px 12px;border-radius:6px;border:1px solid #1a202c;background:#0c1118;color:#d7dde8;cursor:pointer}
.sar-btn:hover,.sar-btn:focus-visible{border-color:#4cc2e6;color:#fff;outline:none}
.sar-btn.sar-primary{background:#4cc2e6;border-color:#4cc2e6;color:#06080c;font-weight:600}
@media (prefers-reduced-motion:no-preference){.sar-overlay{animation:sar-fade .16s ease-out}.sar-panel{animation:sar-rise .18s ease-out}}
@keyframes sar-fade{from{opacity:0}to{opacity:1}}
@keyframes sar-rise{from{transform:translateY(8px);opacity:0}to{transform:none;opacity:1}}
`;
  function injectCss(doc) {
    if (doc.getElementById('sar-style')) return;
    const st = doc.createElement('style');
    st.id = 'sar-style'; st.textContent = CSS;
    doc.head.appendChild(st);
  }
  function fileBase(report) {
    if (report.reportId) return report.reportId;
    const m = /(SAR-[0-9A-F]{6,})/.exec((report.title || '') + ' ' + (report.markdown || ''));
    return m ? m[1] : 'sar-draft';
  }
  let current = null;
  function close() { if (current) current(); }

  function open(report) {
    if (typeof document === 'undefined') throw new Error('MuleSAR.open needs a browser document');
    close();
    const doc = document;
    injectCss(doc);
    const prevFocus = doc.activeElement;
    const el = (tag, cls, text) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

    const overlay = el('div', 'sar-overlay');
    const panel = el('div', 'sar-panel');
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true');
    const head = el('div', 'sar-head');
    const h = el('h2', null, report.title || 'FIU / SAR draft');
    h.id = 'sar-title-' + Date.now().toString(36);
    panel.setAttribute('aria-labelledby', h.id);
    const badge = el('span', 'sar-badge', 'Draft');
    const x = el('button', 'sar-x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Close report');
    head.append(h, badge, x);
    const body = el('div', 'sar-body'); body.tabIndex = 0;
    const pre = el('pre', 'sar-pre', report.markdown || '');
    body.appendChild(pre);
    const foot = el('div', 'sar-foot');
    const status = el('span', 'sar-status', 'Review before filing.'); status.setAttribute('aria-live', 'polite');
    const bCopy = el('button', 'sar-btn sar-primary', 'Copy'); bCopy.type = 'button';
    const bMd = el('button', 'sar-btn', 'Download .md'); bMd.type = 'button';
    const bTxt = el('button', 'sar-btn', 'Download .txt'); bTxt.type = 'button';
    foot.append(status, bCopy, bMd, bTxt);
    panel.append(head, body, foot);
    overlay.appendChild(panel);
    doc.body.appendChild(overlay);

    const text = report.markdown || '';
    const fallbackCopy = () => {
      const ta = el('textarea'); ta.value = text; ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      doc.body.appendChild(ta); ta.select();
      let ok = false; try { ok = doc.execCommand('copy'); } catch (e) { ok = false; }
      ta.remove();
      return ok;
    };
    bCopy.addEventListener('click', () => {
      const done = (ok) => { status.textContent = ok ? 'Copied to clipboard.' : 'Copy failed: select the text and copy manually.'; };
      if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext !== false) {
        navigator.clipboard.writeText(text).then(() => done(true), () => done(fallbackCopy()));
      } else done(fallbackCopy());
    });
    const download = (ext, mime) => {
      const blob = new Blob([text], { type: mime + ';charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = el('a'); a.href = url; a.download = fileBase(report) + ext;
      doc.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status.textContent = 'Saved ' + a.download;
    };
    bMd.addEventListener('click', () => download('.md', 'text/markdown'));
    bTxt.addEventListener('click', () => download('.txt', 'text/plain'));

    const focusables = () => [...panel.querySelectorAll('button, [href], [tabindex]:not([tabindex="-1"])')].filter((n) => !n.disabled);
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); teardown(); return; }
      if (e.key === 'Tab') {
        const f = focusables(); if (!f.length) return;
        const firstEl = f[0], lastEl = f[f.length - 1];
        if (e.shiftKey && (doc.activeElement === firstEl || !panel.contains(doc.activeElement))) { e.preventDefault(); lastEl.focus(); }
        else if (!e.shiftKey && (doc.activeElement === lastEl || !panel.contains(doc.activeElement))) { e.preventDefault(); firstEl.focus(); }
      }
    };
    const onOverlay = (e) => { if (e.target === overlay) teardown(); };
    function teardown() {
      doc.removeEventListener('keydown', onKey, true);
      overlay.removeEventListener('mousedown', onOverlay);
      overlay.remove();
      current = null;
      if (prevFocus && typeof prevFocus.focus === 'function') { try { prevFocus.focus(); } catch (e) { /* element gone */ } }
    }
    doc.addEventListener('keydown', onKey, true);
    overlay.addEventListener('mousedown', onOverlay);
    x.addEventListener('click', teardown);
    current = teardown;
    bCopy.focus();
    return { close: teardown };
  }

  return { build, open, close, formatINR: inr, formatTime: when, POLICY };
});
