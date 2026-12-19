/*
 * MuleScope impact estimator and Indian regulatory mapping.
 * estimate(inputs, measured) turns a few bank-level assumptions plus MuleScope's own measured ratios
 * (false alerts vs the legacy volume rule, money still in the ring at first alert, single bank vs consortium recall)
 * into rupees protected per year, analyst hours saved, a pricing sketch and payback.
 * Every output is an estimate. Nothing here reads or changes risk scores.
 *
 * Runs in the browser (window.MuleROI) and in Node (require).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MuleROI = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const LAKH = 1e5, CRORE = 1e7;

  // Measured on synthetic data by this app (see README). Overridden by live values where the page has them.
  const MEASURED = {
    fpOurs: 3, fpLegacy: 143, fpLabel: 'seed 2029',               // Metrics tab: false positives vs volume rule
    msRingShare: 1, msSavedPct: 0.967,                            // cash-out replay, 20 unseen datasets: rings flagged, money not yet cashed out at first alert
    legacyRingShare: 113 / 160, legacySavedPct: 0.709,            // same replay, legacy volume rule
    medianHoursOurs: 32, medianHoursLegacy: 223,
    recallBank: 0.537, recallConsortium: 0.856,                   // rules only, 20 unseen datasets: one bank alone vs consortium
  };

  const DEFAULTS = {
    accounts: 50 * LAKH,               // accounts at the bank
    fraudExposure: 50 * CRORE,         // mule-routed fraud money passing through the bank's accounts per year (Rs)
    recoveryRate: 0.30,                // share of money still in the ring at first alert that is actually held and returned
    realism: 0.50,                     // share of the measured synthetic gain assumed to carry over to production
    legacyFalseAlertsPerLakhMonth: 40, // false alerts per lakh accounts per month from the bank's current rule
    hoursPerFalseAlert: 0.5,           // analyst hours spent closing one false alert
    analystCostPerHour: 800,           // loaded analyst cost (Rs/hour)
    scope: 'consortium',               // 'consortium' or 'bank'
  };

  // Pricing sketch: per-account annual licence in marginal tiers, plus a consortium network fee and one-time onboarding.
  const PRICING = {
    tiers: [
      { upTo: 10 * LAKH, perAccountYear: 4 },
      { upTo: 100 * LAKH, perAccountYear: 2 },
      { upTo: Infinity, perAccountYear: 1 },
    ],
    consortiumFeeYear: 25 * LAKH,
    onboarding: 50 * LAKH,
  };

  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);

  function licence(accounts, pricing) {
    const p = pricing || PRICING;
    let left = Math.max(0, accounts), prev = 0, total = 0;
    const lines = [];
    for (const t of p.tiers) {
      const n = Math.min(left, t.upTo - prev);
      if (n <= 0) break;
      total += n * t.perAccountYear;
      lines.push({ accounts: n, perAccountYear: t.perAccountYear, amount: n * t.perAccountYear });
      left -= n; prev = t.upTo;
    }
    return { total, lines };
  }

  // measured ratios from whatever the page has (falls back to MEASURED)
  function measuredFrom(src) {
    const m = Object.assign({}, MEASURED);
    if (!src) return m;
    if (src.cashout && src.cashout.aggregate) {
      const a = src.cashout.aggregate;
      if (a.rings) {
        m.msRingShare = a.ringsFlagged / a.rings;
        if (a.legacy) m.legacyRingShare = a.legacy.ringsFlagged / a.rings;
      }
      m.msSavedPct = num(a.savedPct, m.msSavedPct);
      if (a.legacy) {
        m.legacySavedPct = num(a.legacy.savedPct, m.legacySavedPct);
        m.medianHoursLegacy = num(a.legacy.medianHoursToFirst, m.medianHoursLegacy);
      }
      m.medianHoursOurs = num(a.medianHoursToFirst, m.medianHoursOurs);
    }
    if (typeof src.fpOurs === 'number' && typeof src.fpLegacy === 'number' && src.fpLegacy > 0) {
      m.fpOurs = src.fpOurs; m.fpLegacy = src.fpLegacy;
      if (src.fpLabel) m.fpLabel = src.fpLabel;
    }
    return m;
  }

  function estimate(inputs, measured, pricing) {
    const i = Object.assign({}, DEFAULTS, inputs || {});
    const m = Object.assign({}, MEASURED, measured || {});
    const p = pricing || PRICING;
    const accounts = Math.max(0, num(i.accounts, DEFAULTS.accounts));
    const exposure = Math.max(0, num(i.fraudExposure, DEFAULTS.fraudExposure));
    const recovery = clamp(num(i.recoveryRate, DEFAULTS.recoveryRate), 0, 1);
    const realism = clamp(num(i.realism, DEFAULTS.realism), 0, 1);
    const consortium = i.scope !== 'bank';

    // 1) money still holdable when the first alert fires (share of laundered inflow), MuleScope vs legacy rule
    const scopeFactor = consortium ? 1 : m.recallBank / m.recallConsortium;
    const holdOurs = m.msRingShare * m.msSavedPct * scopeFactor;
    const holdLegacy = m.legacyRingShare * m.legacySavedPct;
    const earlierShare = Math.max(0, holdOurs - holdLegacy);       // extra share of exposure still in the ring at alert time
    const protectedYear = exposure * earlierShare * realism * recovery;

    // 2) analyst time on false alerts
    const fpReduction = m.fpLegacy > 0 ? clamp(1 - m.fpOurs / m.fpLegacy, 0, 1) : 0;
    const legacyFalseYear = (accounts / LAKH) * Math.max(0, num(i.legacyFalseAlertsPerLakhMonth, DEFAULTS.legacyFalseAlertsPerLakhMonth)) * 12;
    const falseAvoidedYear = legacyFalseYear * fpReduction * realism;
    const hoursSavedYear = falseAvoidedYear * Math.max(0, num(i.hoursPerFalseAlert, DEFAULTS.hoursPerFalseAlert));
    const analystSavedYear = hoursSavedYear * Math.max(0, num(i.analystCostPerHour, DEFAULTS.analystCostPerHour));

    // 3) pricing sketch and payback
    const lic = licence(accounts, p);
    const consortiumFee = consortium ? p.consortiumFeeYear : 0;
    const costYear = lic.total + consortiumFee;
    const benefitYear = protectedYear + analystSavedYear;
    const netYear = benefitYear - costYear;
    const paybackMonths = netYear > 0 ? (p.onboarding / (netYear / 12)) : Infinity;
    const roiMultiple = costYear > 0 ? benefitYear / costYear : 0;

    const assumptions = [
      `${fmtCount(accounts)} accounts; ${inrShort(exposure)} of mule-routed fraud passes through them per year`,
      `Money still in the ring at first alert: MuleScope ${pctS(holdOurs)} vs legacy rule ${pctS(holdLegacy)} (cash-out replay, 20 synthetic datasets${consortium ? '' : `; scaled by single-bank recall ${pctS(m.recallBank)} / consortium ${pctS(m.recallConsortium)}`})`,
      `${pctS(realism)} of the measured synthetic gain carries over to production`,
      `${pctS(recovery)} of money still in the ring at alert is actually held and returned`,
      `Legacy rule: ${fmtNum(num(i.legacyFalseAlertsPerLakhMonth, 0))} false alerts per lakh accounts per month; MuleScope cuts false positives by ${pctS(fpReduction)} (${m.fpOurs} vs ${m.fpLegacy}, ${m.fpLabel})`,
      `${fmtNum(num(i.hoursPerFalseAlert, 0))} analyst hours per false alert at ₹${fmtNum(num(i.analystCostPerHour, 0))}/hour`,
      `Licence ₹${p.tiers.map((t) => t.perAccountYear).join(' / ')} per account per year in tiers (first 10 L, next 90 L, beyond 1 Cr)${consortium ? `, consortium fee ${inrShort(p.consortiumFeeYear)}/yr` : ''}, onboarding ${inrShort(p.onboarding)} one-time`,
    ];

    return {
      inputs: i, measured: m, scope: consortium ? 'consortium' : 'bank',
      holdOurs, holdLegacy, earlierShare, protectedYear,
      fpReduction, legacyFalseYear, falseAvoidedYear, hoursSavedYear, analystSavedYear,
      licence: lic, consortiumFee, costYear, onboarding: p.onboarding, benefitYear, netYear, roiMultiple, paybackMonths,
      assumptions,
    };
  }

  // ---------- formatting ----------
  function fmtNum(x) { return Number(x).toLocaleString('en-IN', { maximumFractionDigits: 2 }); }
  function fmtCount(x) { return x >= CRORE ? +(x / CRORE).toFixed(2) + ' Cr' : x >= LAKH ? +(x / LAKH).toFixed(1) + ' L' : fmtNum(Math.round(x)); }
  function inrShort(x) {
    const s = x < 0 ? '−' : '', a = Math.abs(x);
    return s + (a >= CRORE ? '₹' + (a / CRORE).toFixed(2) + ' Cr' : a >= LAKH ? '₹' + (a / LAKH).toFixed(1) + ' L' : '₹' + Math.round(a).toLocaleString('en-IN'));
  }
  function pctS(x) { return (x * 100).toFixed(1).replace(/\.0$/, '') + '%'; }
  function esc(t) { return String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

  // ---------- sources and compliance mapping (facts as stated by the source; see README) ----------
  const SOURCES = [
    { id: 1, label: 'RBI, Statement on Developmental and Regulatory Policies, 6 Dec 2024 (para 10)', url: 'https://www.rbi.org.in/scripts/BS_PressReleaseDisplay.aspx?prid=59245' },
    { id: 2, label: 'RBI, Report on Trend and Progress of Banking in India 2024-25 (para I.44)', url: 'https://rbidocs.rbi.org.in/rdocs/Publications/PDFs/0RTP291220258C89B9E5F3F240AEB82AC25A1707A8C6.PDF' },
    { id: 3, label: 'FIU-IND, brochure on reporting obligations', url: 'https://fiuindia.gov.in/pdfs/downloads/Brochures%20on%20FIU.pdf' },
    { id: 4, label: 'FIU-IND, FINnet 2.0 / FINGate 2.0 resources', url: 'https://fiuindia.gov.in/files/misc/finnet2.html' },
    { id: 5, label: 'Digital Personal Data Protection Act, 2023 (MeitY)', url: 'https://www.meity.gov.in/static/uploads/2024/02/Digital-Personal-Data-Protection-Act-2023.pdf' },
    { id: 6, label: 'Digital Personal Data Protection Rules, 2025, Gazette notification (MeitY)', url: 'https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf' },
    { id: 7, label: 'PIB (MHA), Cybercrime reporting and investigation, 11 Feb 2026', url: 'https://www.pib.gov.in/PressReleasePage.aspx?PRID=2226441' },
    { id: 8, label: 'PIB (MHA), Cybercrime proceeds linked to money laundering networks, 24 Mar 2026', url: 'https://www.pib.gov.in/PressReleasePage.aspx?PRID=2244499' },
  ];

  const COMPLIANCE = [
    { area: 'RBI · mule accounts', need: 'RBI backs AI/ML mule detection: RBIH’s MuleHunter.AI was piloted with two large public sector banks and implemented in 23 banks as of 17 Dec 2025.', how: 'Account-level mule scores with plain reason codes, and a shared graph across banks on pseudonymous tokens. Built to sit alongside a bank’s existing monitoring, not to replace it.', src: [1, 2] },
    { area: 'FIU-IND · STR', need: 'Suspicious transaction reports are due within seven working days of being satisfied a transaction is suspicious; cash transactions above ₹10 lakh are reported monthly by the 15th. Filing runs through FINnet 2.0 / FINGate 2.0.', how: 'One-click STR-style draft per account or cluster (narrative, reason codes, transactions) for a compliance officer to review, edit and file. Not a FINGate submission.', src: [3, 4] },
    { area: 'DPDP Act 2023 · Rules 2025', need: 'Data fiduciaries must take reasonable security safeguards (s.8(5)); the Rules list encryption, obfuscation, masking or virtual tokens (r.6(1)(a)) and breach intimation to the Board within 72 hours (r.7(2)(b)). Most Rules apply 18 months after notification on 14 Nov 2025.', how: 'Designed to support this: banks join the graph on salted SHA-256 tokens, so raw account numbers and names never cross banks. Tokens are pseudonymous, not anonymous, and should be treated as personal data.', src: [5, 6] },
    { area: 'I4C · NCRP / CFCFRMS', need: 'Financial cyber fraud reported on NCRP/CFCFRMS: ₹22,848 Cr in 2024 and ₹22,495 Cr in 2025. CFCFRMS saved over ₹8,690 Cr across 24.65 lakh complaints, and 27.37 lakh layer-1 mule accounts were shared via the Suspect Registry (both as of 31 Jan 2026).', how: 'Ring maps show victim entry, layer-1 mules, onward hops and cash-out points, which is the trail a bank needs when acting on a complaint or a registry match. No live NCRP or registry integration.', src: [7, 8] },
    { area: 'Proportionate freeze', need: 'Freezing every account that touched fraud money hits innocent receivers such as shops and payroll accounts.', how: 'Traces money hop by hop and recommends a full freeze only for the ring core and a lien on the traced amount for everyone else, with a release-request pack.', src: [] },
    { area: 'Human in the loop', need: 'Freeze, lien and filing decisions stay with accountable bank officers.', how: 'Every alert carries reason codes; the graph model can raise a score but never remove a reason; drafts are marked for compliance review before filing.', src: [] },
  ];

  function sup(ids) {
    return ids.map((id) => { const s = SOURCES.find((x) => x.id === id); return s ? `<sup><a href="${s.url}" target="_blank" rel="noopener noreferrer" title="${esc(s.label)}">${id}</a></sup>` : ''; }).join('');
  }

  // ---------- HTML ----------
  const ACCOUNT_OPTS = [10 * LAKH, 25 * LAKH, 50 * LAKH, 1 * CRORE, 5 * CRORE, 20 * CRORE];

  function resultHTML(r) {
    const pb = isFinite(r.paybackMonths) ? (r.paybackMonths < 1 ? 'under 1 month' : r.paybackMonths.toFixed(1) + ' months') : 'not reached';
    return `<div class="roi-kpis">
        <div><span>Money protected / yr</span><b>${inrShort(r.protectedYear)}</b><small>Estimate</small></div>
        <div><span>Analyst hours saved / yr</span><b>${fmtNum(Math.round(r.hoursSavedYear))}</b><small>Estimate · ${inrShort(r.analystSavedYear)}</small></div>
        <div><span>Licence + fees / yr</span><b>${inrShort(r.costYear)}</b><small>Estimate · pricing sketch</small></div>
        <div><span>Payback on onboarding</span><b>${pb}</b><small>Estimate · ${r.roiMultiple.toFixed(1)}× benefit / cost</small></div>
      </div>
      <ul class="roi-assume">${r.assumptions.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>`;
  }

  function controlsHTML(i) {
    const opt = ACCOUNT_OPTS.map((v) => `<option value="${v}"${v === i.accounts ? ' selected' : ''}>${fmtCount(v)}</option>`).join('');
    const rng = (key, label, min, max, step, val, fmt) => `<label><span>${label} <b data-roi-val="${key}">${fmt(val)}</b></span><input type="range" data-roi="${key}" min="${min}" max="${max}" step="${step}" value="${val}"></label>`;
    return `<div class="roi-ctl">
        <label><span>Accounts at the bank</span><select data-roi="accounts">${opt}</select></label>
        ${rng('fraudExposure', 'Mule-routed fraud / yr', 5 * CRORE, 500 * CRORE, 5 * CRORE, i.fraudExposure, inrShort)}
        ${rng('recoveryRate', 'Held and returned once alerted', 0.05, 0.8, 0.05, i.recoveryRate, pctS)}
        ${rng('realism', 'Synthetic gain that carries over', 0.1, 1, 0.05, i.realism, pctS)}
      </div>`;
  }

  function complianceHTML() {
    return `<table class="compare roi-comp">
        <tr><th>Need</th><th>How MuleScope supports it</th></tr>
        ${COMPLIANCE.map((c) => `<tr><td><b>${esc(c.area)}</b><br>${esc(c.need)}${sup(c.src)}</td><td>${esc(c.how)}</td></tr>`).join('')}
      </table>
      <ol class="roi-src">${SOURCES.map((s) => `<li><a href="${s.url}" target="_blank" rel="noopener noreferrer">${esc(s.label)}</a></li>`).join('')}</ol>
      <p class="roi-disc">Not legal advice. Regulatory facts are as stated by the linked sources; MuleScope is designed to support these processes, not to certify compliance.</p>`;
  }

  // state: { inputs } object kept by the caller so slider values survive re-renders
  function panelHTML(state, measured, scope) {
    const st = state || {};
    st.inputs = Object.assign({}, DEFAULTS, st.inputs || {}, { scope: scope || (st.inputs && st.inputs.scope) || 'consortium' });
    const r = estimate(st.inputs, measured);
    return `<div class="roi" data-roi-root>
        <div class="roi-head">ROI estimator <em>${r.scope === 'consortium' ? 'consortium' : 'one bank alone'} · switch scope in the header to compare</em></div>
        ${controlsHTML(st.inputs)}
        <div data-roi-out>${resultHTML(r)}</div>
        <div class="roi-head">Compliance mapping</div>
        ${complianceHTML()}
      </div>`;
  }

  // browser only: live updates without re-rendering the whole tab
  function wire(rootEl, state, measured) {
    if (!rootEl || !state || !state.inputs) return;
    const root = rootEl.querySelector ? rootEl.querySelector('[data-roi-root]') : null;
    if (!root) return;
    const out = root.querySelector('[data-roi-out]');
    const fmts = { fraudExposure: inrShort, recoveryRate: pctS, realism: pctS };
    root.querySelectorAll('[data-roi]').forEach((el) => {
      el.addEventListener('input', () => {
        const k = el.dataset.roi, v = parseFloat(el.value);
        if (!isFinite(v)) return;
        state.inputs[k] = v;
        const lab = root.querySelector(`[data-roi-val="${k}"]`);
        if (lab && fmts[k]) lab.textContent = fmts[k](v);
        if (out) out.innerHTML = resultHTML(estimate(state.inputs, measured));
      });
    });
  }

  return { DEFAULTS, MEASURED, PRICING, SOURCES, COMPLIANCE, estimate, licence, measuredFrom, panelHTML, resultHTML, wire, inrShort };
});
