/*
 * MuleScope decision audit log: an append-only, hash-chained record of what the analyst and the
 * detector decided in this session (flags, liens, full freezes, releases, SAR drafts, injected rings).
 * Each record's hash is SHA-256 over its canonical JSON plus the previous record's hash, so editing or
 * deleting any record breaks verification from that point on. Verification runs in the browser with
 * the Web Crypto API (crypto.subtle); nothing leaves the browser. Accounts appear only as tokens.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./privacy.js'));
  else root.MuleAudit = factory(root.MulePrivacy);
})(typeof self !== 'undefined' ? self : this, function (P) {
  'use strict';

  const ACTIONS = ['Flagged', 'Lien', 'Full freeze', 'Released', 'SAR drafted', 'Release request', 'Ring injected', 'Scenario run', 'Red team', 'Freeze update'];
  const FIELDS = ['index', 'timestamp', 'accountToken', 'action', 'score', 'threshold', 'reasonCodes', 'modelMode', 'detail', 'prevHash', 'hash'];
  const GENESIS = '0'.repeat(64);

  // canonical JSON: keys sorted, hash and prevHash excluded (prevHash is appended to the hashed text)
  function canonical(e) {
    const o = {};
    Object.keys(e).filter((k) => k !== 'hash' && k !== 'prevHash').sort().forEach((k) => { o[k] = e[k]; });
    return JSON.stringify(o);
  }
  const material = (e) => canonical(e) + e.prevHash;
  const digest = (e) => P.sha256Hex(material(e));

  const subtle = () => (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.subtle) || null;
  async function digestAsync(e) {
    const s = subtle();
    if (!s) return digest(e);
    const buf = await s.digest('SHA-256', new TextEncoder().encode(material(e)));
    return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  function create(opts = {}) {
    const now = opts.now || (() => new Date().toISOString());
    const entries = [];
    function add(x) {
      const prevHash = entries.length ? entries[entries.length - 1].hash : GENESIS;
      const score = Number.isFinite(x.score) ? Math.round(x.score * 10) / 10 : null;
      const threshold = Number.isFinite(x.threshold) ? x.threshold : null;
      const e = {
        index: entries.length + 1,
        timestamp: x.timestamp || now(),
        accountToken: String(x.accountToken || ''),
        action: String(x.action || ''),
        score,
        threshold,
        reasonCodes: Array.isArray(x.reasonCodes) ? x.reasonCodes.map(String) : (x.reasonCodes ? String(x.reasonCodes).split(/\s+/) : []),
        modelMode: String(x.modelMode || ''),
        detail: String(x.detail || ''),
        prevHash,
      };
      e.hash = digest(e);
      Object.freeze(e.reasonCodes);
      entries.push(Object.freeze(e));
      return e;
    }
    return { add, entries: () => entries.slice(), size: () => entries.length };
  }

  // returns { ok, at } where at is the first broken index (or null)
  function verify(list) {
    let prev = GENESIS;
    for (const e of list) {
      if (e.prevHash !== prev || digest(e) !== e.hash) return { ok: false, at: e.index };
      prev = e.hash;
    }
    return { ok: true, at: null };
  }
  // same walk, genesis to head, with Web Crypto SHA-256; zero network calls
  async function verifyAsync(list) {
    const t0 = Date.now();
    let prev = GENESIS;
    for (const e of list) {
      if (e.prevHash !== prev || (await digestAsync(e)) !== e.hash) return { ok: false, at: e.index, n: list.length, ms: Date.now() - t0, engine: subtle() ? 'Web Crypto' : 'JS' };
      prev = e.hash;
    }
    return { ok: true, at: null, n: list.length, ms: Date.now() - t0, engine: subtle() ? 'Web Crypto' : 'JS' };
  }

  // tamper test: copy the chain, edit one middle record (score, else action), keep its stored hash
  function tamper(list) {
    if (!list.length) return null;
    const k = Math.floor((list.length - 1) / 2);
    const copy = list.map((e) => ({ ...e }));
    const r = copy[k];
    let field, from, to;
    if (Number.isFinite(r.score)) { field = 'score'; from = r.score; to = Math.max(0, Math.round((r.score - 40) * 10) / 10); if (to === from) to = from + 1; }
    else { field = 'action'; from = r.action; to = r.action === 'Released' ? 'Flagged' : 'Released'; }
    r[field] = to;
    return { list: copy, at: r.index, field, from, to };
  }

  const csvCell = (v) => { const s = String(v == null ? '' : Array.isArray(v) ? v.join(' ') : v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  function toCSV(list) {
    return [FIELDS.join(',')].concat(list.map((e) => FIELDS.map((f) => csvCell(e[f])).join(','))).join('\n') + '\n';
  }
  function toJSON(list) {
    return JSON.stringify({ generator: 'MuleScope decision audit log', chain: 'sha256(canonicalJSON(record) + prevHash)', verified: verify(list).ok, entries: list }, null, 2);
  }

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const short = (h) => `sha256:${h.slice(0, 4)}…${h.slice(-4)}`;
  // view: { badge: verifyAsync result | null, tampered: tamper() result | null }
  function toHTML(list, limit = 14, view = {}) {
    if (!list.length) return '<p class="empty">No decisions yet. Inject a mule ring, run a scenario, draft a SAR or open a release request, and each step is recorded here.</p>';
    const t = view.tampered, b = view.badge;
    const shown = list.slice(-limit).reverse();
    if (t && !shown.some((e) => e.index === t.at)) shown.push(list.find((e) => e.index === t.at));
    const row = (e) => {
      const hit = t && e.index === t.at;
      const sc = Number.isFinite(e.score) ? `<small class="h">score ${e.score}${Number.isFinite(e.threshold) ? ` / ${e.threshold}` : ''}</small>` : '';
      return `<tr data-index="${e.index}"${hit ? ' class="tampered"' : ''}><td class="num">${esc(e.timestamp.slice(11, 19))}<small class="h" title="${esc(e.hash)}">${esc(short(e.hash))}</small></td><td class="num">${esc(e.accountToken)}</td><td><span class="act act-${esc(e.action.toLowerCase().replace(/[^a-z]+/g, '-'))}"${e.detail ? ` title="${esc(e.detail)}"` : ''}>${esc(e.action)}</span>${hit ? `<small class="h">#${e.index} ${esc(t.field)} ${esc(t.from)} → ${esc(t.to)}</small>` : ''}</td><td class="num">${esc(e.reasonCodes.join(' ') || '–')}${sc}</td><td>${esc(e.modelMode)}</td></tr>`;
    };
    let status;
    if (b) status = b.ok ? `<span class="audit-badge ok">✓ Chain intact · ${b.n} records verified</span><span class="sub">${esc(b.engine)} SHA-256 · ${b.ms} ms · 0 server calls</span>` : `<span class="audit-badge bad">✕ Broken at record #${b.at}</span><span class="sub">stored hash no longer matches the record</span>`;
    else { const v = verify(list); status = `<span class="${v.ok ? 'ok' : 'bad'}">${v.ok ? `Chain intact · ${list.length} records` : `Chain broken at record ${v.at}`}</span>`; }
    return `<table class="audit"><thead><tr><th>Time · hash</th><th>Token</th><th>Action</th><th>Reasons</th><th>Model</th></tr></thead><tbody>${shown.map(row).join('')}</tbody></table>`
      + `<div class="audit-foot"><span class="audit-live" aria-live="polite">${status}</span>${list.length > limit ? `<span>showing latest ${limit}</span>` : ''}`
      + `<span class="audit-x"><button class="tag" data-audit="verify">Verify chain</button>${t ? '<button class="tag" data-audit="restore">Restore</button>' : '<button class="tag" data-audit="tamper">Tamper test</button>'}<button class="tag" data-audit="csv">Export CSV</button><button class="tag" data-audit="json">Export JSON</button></span></div>`;
  }

  return { ACTIONS, FIELDS, GENESIS, canonical, create, verify, verifyAsync, tamper, toCSV, toJSON, toHTML };
});
