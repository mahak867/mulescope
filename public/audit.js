/*
 * MuleScope decision audit log: an append-only, hash-chained record of what the analyst and the
 * detector decided in this session (flags, liens, full freezes, releases, SAR drafts, injected rings).
 * Each entry stores the SHA-256 of the previous entry, so editing or deleting any record breaks
 * verify() from that point on. Accounts appear only as pseudonymous tokens. Nothing leaves the browser.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./privacy.js'));
  else root.MuleAudit = factory(root.MulePrivacy);
})(typeof self !== 'undefined' ? self : this, function (P) {
  'use strict';

  const ACTIONS = ['Flagged', 'Lien', 'Full freeze', 'Released', 'SAR drafted', 'Release request', 'Ring injected', 'Scenario run', 'Red team'];
  const FIELDS = ['seq', 'time', 'token', 'action', 'reasons', 'model', 'detail', 'prev', 'hash'];
  const GENESIS = '0'.repeat(64);

  function digest(e) {
    return P.sha256Hex([e.seq, e.time, e.token, e.action, e.reasons, e.model, e.detail, e.prev].join('|'));
  }

  function create(opts = {}) {
    const now = opts.now || (() => new Date().toISOString());
    const entries = [];
    function add(x) {
      const prev = entries.length ? entries[entries.length - 1].hash : GENESIS;
      const e = {
        seq: entries.length + 1,
        time: x.time || now(),
        token: String(x.token || ''),
        action: String(x.action || ''),
        reasons: Array.isArray(x.reasons) ? x.reasons.join(' ') : String(x.reasons || ''),
        model: String(x.model || ''),
        detail: String(x.detail || ''),
        prev,
      };
      e.hash = digest(e);
      entries.push(Object.freeze(e));
      return e;
    }
    return { add, entries: () => entries.slice(), size: () => entries.length };
  }

  // returns { ok, at } where at is the first broken seq (or null)
  function verify(list) {
    let prev = GENESIS;
    for (const e of list) {
      if (e.prev !== prev || digest(e) !== e.hash) return { ok: false, at: e.seq };
      prev = e.hash;
    }
    return { ok: true, at: null };
  }

  const csvCell = (v) => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  function toCSV(list) {
    return [FIELDS.join(',')].concat(list.map((e) => FIELDS.map((f) => csvCell(e[f])).join(','))).join('\n') + '\n';
  }
  function toJSON(list) {
    return JSON.stringify({ generator: 'MuleScope decision audit log', chain: 'sha256(prev hash | fields)', verified: verify(list).ok, entries: list }, null, 2);
  }

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function toHTML(list, limit = 14) {
    if (!list.length) return '<p class="empty">No decisions yet. Inject a mule ring, run a scenario, draft a SAR or open a release request, and each step is recorded here.</p>';
    const v = verify(list);
    const rows = list.slice(-limit).reverse().map((e) => `<tr><td class="num">${esc(e.time.slice(11, 19))}</td><td class="num">${esc(e.token)}</td><td><span class="act act-${esc(e.action.toLowerCase().replace(/[^a-z]+/g, '-'))}">${esc(e.action)}</span></td><td class="num">${esc(e.reasons || '–')}</td><td>${esc(e.model)}</td></tr>`).join('');
    return `<table class="audit"><thead><tr><th>Time</th><th>Token</th><th>Action</th><th>Reasons</th><th>Model</th></tr></thead><tbody>${rows}</tbody></table>`
      + `<div class="audit-foot"><span class="${v.ok ? 'ok' : 'bad'}">${v.ok ? `Chain intact · ${list.length} records` : `Chain broken at record ${v.at}`}</span>${list.length > limit ? `<span>showing latest ${limit}</span>` : ''}<span class="audit-x"><button class="tag" data-audit="csv">Export CSV</button><button class="tag" data-audit="json">Export JSON</button></span></div>`;
  }

  return { ACTIONS, FIELDS, GENESIS, create, verify, toCSV, toJSON, toHTML };
});
