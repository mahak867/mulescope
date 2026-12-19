/*
 * MuleScope CSV import: load your own transaction file in the browser.
 * parse(text) -> parsed table with detected columns
 * validate(parsed, opts) -> { ok, errors, warnings, stats }
 * toDataset(parsed, engine, opts) -> dataset in the exact shape engine.run() expects
 * toCSV(data) -> CSV text in MuleScope's native column layout (round-trips through parse/toDataset)
 * toHTML(validation) -> small import summary (HTML string, classes prefixed csvimport-)
 * Runs in the browser (window.MuleCSV) and in Node (require). Nothing leaves the device.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MuleCSV = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_TXNS = 50000;
  const HOURS_DEFAULT = 24 * 30;
  const BANKS_DEFAULT = [
    { code: 'AST', name: 'Aster Bank' }, { code: 'BAN', name: 'Banyan Bank' }, { code: 'COR', name: 'Coral Co-op Bank' },
    { code: 'DEC', name: 'Deccan Trust Bank' }, { code: 'EVR', name: 'Everest Small Finance' }, { code: 'FRN', name: 'Fern Payments Bank' },
  ];
  const KINDS = new Set(['customer', 'merchant', 'business', 'biller', 'payroll', 'mule', 'atm', 'cashdep', 'external']);
  const SYSTEM_KINDS = new Set(['atm', 'cashdep', 'external']);
  const DEFAULT_AGE = 365; // days, used when the file has no account age (keeps the new-account rule quiet)

  // approximate fixed conversion to INR, only used when a currency column is present
  const TO_INR = {
    inr: 1, rupee: 1, usd: 88, usdollar: 88, dollar: 88, eur: 95, euro: 95, gbp: 112, ukpound: 112, pound: 112,
    jpy: 0.6, yen: 0.6, cny: 12.2, yuan: 12.2, chf: 100, swissfranc: 100, aud: 57, australiandollar: 57,
    cad: 63, canadiandollar: 63, mxn: 4.6, mexicanpeso: 4.6, brl: 16, brazilreal: 16, rub: 1.0, ruble: 1.0,
    ils: 24, shekel: 24, sar: 23.5, saudiriyal: 23.5, aed: 24, btc: 7500000, bitcoin: 7500000,
  };

  // ---------- CSV tokenizer: quotes, "" escapes, commas/newlines inside quotes, CRLF, BOM ----------
  function detectDelimiter(text) {
    const first = text.slice(0, 4000).split(/\r?\n/)[0] || '';
    let best = ',', bestN = -1;
    for (const d of [',', ';', '\t', '|']) {
      let n = 0, q = false;
      for (const ch of first) { if (ch === '"') q = !q; else if (!q && ch === d) n++; }
      if (n > bestN) { best = d; bestN = n; }
    }
    return best;
  }
  function tokenize(text, delim) {
    const rows = [];
    let row = [], field = '', q = false, line = 1, rowLine = 1, i = 0;
    const n = text.length;
    const endField = () => { row.push(field); field = ''; };
    const endRow = () => { endField(); rows.push({ cells: row, line: rowLine }); row = []; };
    while (i < n) {
      const ch = text[i];
      if (q) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          q = false; i++; continue;
        }
        if (ch === '\n') line++;
        field += ch; i++; continue;
      }
      if (ch === '"' && field.trim() === '') { field = ''; q = true; i++; continue; }
      if (ch === delim) { endField(); i++; continue; }
      if (ch === '\r') { i++; continue; }
      if (ch === '\n') { endRow(); line++; rowLine = line; i++; continue; }
      field += ch; i++;
    }
    if (field !== '' || row.length) endRow();
    return rows.filter((r) => !(r.cells.length === 1 && r.cells[0].trim() === ''));
  }

  // ---------- column detection ----------
  const norm = (h) => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const ROLES = {
    from: ['from', 'fromaccount', 'fromacct', 'fromid', 'source', 'sourceaccount', 'src', 'sender', 'senderaccount', 'senderid', 'origin', 'nameorig', 'payer', 'debitaccount', 'originator', 'fromaccountid'],
    to: ['to', 'toaccount', 'toacct', 'toid', 'target', 'targetaccount', 'dst', 'dest', 'destination', 'receiver', 'receiveraccount', 'receiverid', 'namedest', 'payee', 'beneficiary', 'creditaccount', 'toaccountid'],
    amount: ['amount', 'amt', 'value', 'amountpaid', 'amountinr', 'transactionamount', 'txnamount', 'amountreceived'],
    time: ['timestamp', 't', 'time', 'date', 'datetime', 'step', 'hour', 'hours', 'txntime', 'transactiontime', 'transactiondate', 'createdat'],
    fromBank: ['frombank', 'sourcebank', 'senderbank', 'bankorig', 'originbank', 'payerbank', 'frombankcode'],
    toBank: ['tobank', 'targetbank', 'receiverbank', 'bankdest', 'destbank', 'beneficiarybank', 'payeebank', 'tobankcode'],
    label: ['islaundering', 'laundering', 'ismule', 'mule', 'isfraud', 'fraud', 'label', 'suspicious', 'issuspicious', 'sar'],
    fromLabel: ['fromlabel', 'fromismule', 'sourcelabel', 'senderlabel', 'fromfraud'],
    toLabel: ['tolabel', 'toismule', 'targetlabel', 'receiverlabel', 'tofraud'],
    fromKind: ['fromkind', 'fromtype', 'sourcekind', 'senderkind'],
    toKind: ['tokind', 'totype', 'targetkind', 'receiverkind'],
    fromAge: ['fromage', 'fromagedays', 'sourceage', 'senderage', 'fromaccountage'],
    toAge: ['toage', 'toagedays', 'targetage', 'receiverage', 'toaccountage'],
    fromRing: ['fromring', 'sourcering', 'senderring'],
    toRing: ['toring', 'targetring', 'receiverring'],
    channel: ['channel', 'ch', 'paymentformat', 'mode', 'paymentmode'],
    currency: ['currency', 'paymentcurrency', 'ccy'],
  };
  const FUZZY = {
    from: { any: ['from', 'source', 'sender', 'orig', 'payer', 'debit'], not: ['bank', 'label', 'kind', 'type', 'age', 'ring', 'fraud', 'mule', 'balance'] },
    to: { any: ['to', 'target', 'receiver', 'dest', 'payee', 'beneficiary', 'credit'], not: ['bank', 'label', 'kind', 'type', 'age', 'ring', 'fraud', 'mule', 'balance', 'total', 'stop'] },
    amount: { any: ['amount', 'amt', 'value'], not: ['currency', 'balance'] },
    time: { any: ['timestamp', 'time', 'date'], not: [] },
    fromBank: { any: ['frombank', 'sourcebank', 'senderbank'], not: [] },
    toBank: { any: ['tobank', 'targetbank', 'receiverbank', 'destbank'], not: [] },
    label: { any: ['launder', 'fraud', 'mule', 'label', 'suspicious'], not: ['from', 'to', 'flagged'] },
  };
  const IBM = ['timestamp', 'frombank', 'account', 'tobank', 'account', 'amountreceived', 'receivingcurrency', 'amountpaid', 'paymentcurrency', 'paymentformat', 'islaundering'];

  function detectColumns(header) {
    const h = header.map(norm);
    const isIbm = IBM.every((x, i) => h[i] === x || (i === 4 && h[i] === 'account1'));
    if (isIbm) {
      return { format: 'ibm-aml', cols: { time: 0, fromBank: 1, from: 2, toBank: 3, to: 4, amount: 7, currency: 8, channel: 9, label: 10 } };
    }
    const cols = {}, used = new Set();
    for (const role of Object.keys(ROLES)) {
      const idx = h.findIndex((x, i) => !used.has(i) && ROLES[role].includes(x));
      if (idx >= 0) { cols[role] = idx; used.add(idx); }
    }
    // a bare duplicated "account" header (e.g. other bank exports): first is sender, second receiver
    const acc = h.map((x, i) => (/^account\d?$/.test(x) && !used.has(i) ? i : -1)).filter((i) => i >= 0);
    if (cols.from == null && acc.length >= 2) { cols.from = acc[0]; used.add(acc[0]); if (cols.to == null) { cols.to = acc[1]; used.add(acc[1]); } }
    for (const role of Object.keys(FUZZY)) {
      if (cols[role] != null) continue;
      const { any, not } = FUZZY[role];
      const idx = h.findIndex((x, i) => !used.has(i) && any.some((a) => (a.length <= 2 ? x.startsWith(a) : x.includes(a))) && !not.some((b) => x.includes(b)));
      if (idx >= 0) { cols[role] = idx; used.add(idx); }
    }
    const native = ['fromLabel', 'fromKind', 'fromAge'].every((r) => cols[r] != null);
    const paysim = h.includes('nameorig') && h.includes('namedest');
    return { format: native ? 'mulescope' : paysim ? 'paysim' : 'generic', cols };
  }

  function parse(text, opts = {}) {
    text = String(text || '');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const delim = opts.delimiter || detectDelimiter(text);
    const all = tokenize(text, delim);
    if (!all.length) return { header: [], rows: [], cols: {}, format: 'empty', delimiter: delim };
    const header = all[0].cells.map((c) => c.trim());
    const det = detectColumns(header);
    return { header, rows: all.slice(1), cols: det.cols, format: det.format, delimiter: delim, name: opts.name || null };
  }

  // ---------- value parsing ----------
  function parseAmount(s) {
    if (s == null) return NaN;
    let v = String(s).trim().replace(/[₹$€£¥\s]/g, '').replace(/^(inr|rs\.?|usd)/i, '').replace(/(inr|usd)$/i, '');
    if (/^-?[\d,]*\.?\d+$/.test(v)) v = v.replace(/,/g, '');
    if (!/^-?\d*\.?\d+(e[+-]?\d+)?$/i.test(v)) return NaN;
    return parseFloat(v);
  }
  // returns { v: number, kind: 'num' | 'date' } or null; dates are UTC milliseconds (no local-time drift)
  function parseTime(s) {
    if (s == null) return null;
    const v = String(s).trim();
    if (!v) return null;
    if (/^-?\d+(\.\d+)?$/.test(v)) return { v: parseFloat(v), kind: 'num' };
    let m = v.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i);
    if (m) {
      let ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
      if (m[7] && m[7].toUpperCase() !== 'Z') { const sg = m[7][0] === '-' ? -1 : 1; const z = m[7].slice(1).replace(':', ''); ms -= sg * (+z.slice(0, 2) * 60 + +z.slice(2)) * 60000; }
      return { v: ms, kind: 'date' };
    }
    m = v.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/); // DD/MM/YYYY (Indian format)
    if (m) return { v: Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)), kind: 'date' };
    const p = Date.parse(v);
    return isNaN(p) ? null : { v: p, kind: 'date' };
  }
  function parseLabel(s) {
    const v = String(s == null ? '' : s).trim().toLowerCase();
    if (v === '') return null;
    if (['1', 'true', 'yes', 'y', 'mule', 'fraud', 'laundering', 'suspicious', 't'].includes(v)) return 1;
    if (['0', 'false', 'no', 'n', 'legit', 'normal', 'clean', 'f'].includes(v)) return 0;
    const n = parseFloat(v);
    return isNaN(n) ? null : n > 0 ? 1 : 0;
  }
  function fnv1a(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return h >>> 0;
  }
  const cell = (r, i) => (i == null ? '' : (r.cells[i] == null ? '' : String(r.cells[i]).trim()));

  // ---------- row checks shared by validate() and toDataset() ----------
  function scanRows(parsed, opts = {}) {
    const c = parsed.cols || {};
    const errors = [], warnings = [], bad = [];
    const required = [['from', 'sender / from account'], ['to', 'receiver / to account'], ['amount', 'amount']];
    for (const [role, what] of required) if (c[role] == null) errors.push(`Missing column: ${what}. Columns found: ${parsed.header.join(', ') || '(none)'}`);
    if (c.time == null) warnings.push('No timestamp column: transactions are spread in file order across the 30-day window, so timing rules (rapid pass-through, loops) are unreliable.');
    const total = parsed.rows.length;
    if (!total) errors.push('The file has a header but no transactions.');
    const limit = MAX_TXNS;
    if (total > limit) {
      const msg = `The file has ${total.toLocaleString('en-IN')} transactions; the in-browser limit is ${limit.toLocaleString('en-IN')}. Only the first ${limit.toLocaleString('en-IN')} rows are loaded.`;
      if (opts.truncate) warnings.push(msg); else errors.push(msg + ' Split the file or confirm to load the first part.');
    }
    if (errors.some((e) => e.startsWith('Missing column'))) return { errors, warnings, good: [], bad, total };
    const width = parsed.header.length;
    const good = [];
    const reasons = {};
    const note = (r, why) => { reasons[why] = (reasons[why] || 0) + 1; if (bad.length < 200) bad.push({ line: r.line, why }); };
    let fallbackT = 0, negatives = 0;
    for (const r of parsed.rows.slice(0, limit)) {
      if (r.cells.length !== width) { note(r, `expected ${width} fields, found ${r.cells.length}`); continue; }
      const src = cell(r, c.from), dst = cell(r, c.to);
      if (!src || !dst) { note(r, 'missing account id'); continue; }
      if (src === dst) { note(r, 'sender and receiver are the same account'); continue; }
      let amt = parseAmount(cell(r, c.amount));
      if (!isFinite(amt)) { note(r, 'amount is not a number'); continue; }
      if (amt < 0) { amt = -amt; negatives++; }
      let tm = null;
      if (c.time != null) {
        tm = parseTime(cell(r, c.time));
        if (!tm) { note(r, 'timestamp not recognised'); continue; }
      } else tm = { v: fallbackT++, kind: 'order' };
      good.push({ r, src, dst, amt, tm });
    }
    if (negatives) warnings.push(`${negatives} negative amounts were treated as positive transfers.`);
    const skipped = Object.values(reasons).reduce((s, n) => s + n, 0);
    if (skipped) {
      const why = Object.entries(reasons).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} × ${k}`).join('; ');
      const lines = bad.slice(0, 8).map((b) => b.line).join(', ');
      (good.length ? warnings : errors).push(`${skipped} malformed row${skipped > 1 ? 's' : ''} skipped (${why}). First at line${bad.length > 1 ? 's' : ''} ${lines}.`);
    }
    if (good.length && c.time != null) {
      const kinds = new Set(good.map((g) => g.tm.kind));
      if (kinds.size > 1) warnings.push('Timestamps mix plain numbers and dates; numbers are read as hours.');
    }
    return { errors, warnings, good, bad, total, skipped };
  }

  function validate(parsed, opts = {}) {
    if (!parsed || parsed.format === 'empty') {
      return { ok: false, errors: ['The file is empty.'], warnings: [], stats: { rows: 0 }, malformed: [] };
    }
    const s = scanRows(parsed, opts);
    const c = parsed.cols;
    const accounts = new Set();
    let value = 0;
    for (const g of s.good) { accounts.add(g.src); accounts.add(g.dst); value += g.amt; }
    const labelled = c.fromLabel != null || c.toLabel != null || c.label != null;
    if (!labelled && s.good.length) s.warnings.push('No label column (is_laundering / mule / fraud): detection runs, but precision and recall cannot be measured.');
    if (c.fromBank == null && c.toBank == null && s.good.length) s.warnings.push('No bank columns: each account is assigned to one of the six demo banks by a stable hash of its id.');
    if (accounts.size > 8000) s.warnings.push(`${accounts.size.toLocaleString('en-IN')} accounts: scoring works, but the graph view may be slow.`);
    if (c.currency != null) s.warnings.push('Amounts were converted to INR at fixed approximate rates, so rupee thresholds (e.g. structuring near ₹50,000) only roughly apply.');
    const stats = {
      format: parsed.format, rows: s.total, valid: s.good.length, skipped: s.skipped || 0, accounts: accounts.size, value: Math.round(value), labelled,
      columns: Object.fromEntries(Object.entries(c).map(([k, i]) => [k, parsed.header[i]])),
    };
    return { ok: s.errors.length === 0, errors: s.errors, warnings: s.warnings, stats, malformed: s.bad.slice(0, 50) };
  }

  // ---------- conversion to the engine's dataset shape ----------
  function toDataset(parsed, engine, opts = {}) {
    const E = engine || {};
    const BANKS = E.BANKS || BANKS_DEFAULT;
    const HOURS = E.HOURS || HOURS_DEFAULT;
    const s = scanRows(parsed, { truncate: true });
    if (!s.good.length) throw new Error(s.errors[0] || 'No valid transactions to load.');
    const c = parsed.cols;
    const codes = BANKS.map((b) => b.code);
    const byCode = new Map(BANKS.map((b) => [b.code.toLowerCase(), b.code]));
    const byName = new Map(BANKS.map((b) => [norm(b.name), b.code]));
    const bankMap = new Map();
    const mapBank = (raw, id) => {
      const key = raw || '';
      if (key && bankMap.has(key)) return bankMap.get(key);
      let code = null;
      if (key) code = byCode.get(key.toLowerCase()) || byName.get(norm(key)) || codes[fnv1a(key) % codes.length];
      else {
        const pre = String(id).split('-')[0];
        code = byCode.get(pre.toLowerCase()) || codes[fnv1a(String(id)) % codes.length];
      }
      if (key) bankMap.set(key, code);
      return code;
    };

    // time to hours
    const tVals = s.good.map((g) => g.tm);
    const anyDate = tVals.some((t) => t.kind === 'date');
    let hrs;
    if (anyDate) hrs = tVals.map((t) => (t.kind === 'date' ? t.v / 3600000 : t.v));
    else {
      let mx = -Infinity;
      for (const t of tVals) if (t.v > mx) mx = t.v;
      const unit = c.time == null ? 1 : mx > 1e11 ? 3600000 : mx > 1e8 ? 3600 : 1; // ms / s epoch, else hours
      hrs = tVals.map((t) => t.v / unit);
    }
    let lo = Infinity, hi = -Infinity;
    for (const h of hrs) { if (h < lo) lo = h; if (h > hi) hi = h; }
    const notes = [];
    let shift = 0, scale = 1;
    const nativeHours = !anyDate && c.time != null && lo >= 0 && hi <= HOURS && !(hi > 1e8);
    if (c.time == null) { scale = s.good.length > 1 ? HOURS / (s.good.length - 1) : 1; }
    else if (!nativeHours) {
      shift = lo;
      const span = hi - lo;
      const mode = opts.timeMode || 'scale';
      if (span > HOURS && mode === 'scale') {
        scale = HOURS / span;
        notes.push(`Activity spans ${(span / 24).toFixed(1)} days; times were compressed ×${scale.toFixed(3)} into the 30-day window, so 6h/24h timing rules see compressed gaps.`);
      } else if (span > HOURS) notes.push(`Activity spans ${(span / 24).toFixed(1)} days; only the first 30 days are kept.`);
    }
    const toT = (h) => +(((h - shift) * scale)).toFixed(2);

    const accounts = [], byId = new Map(), txns = [];
    const bankConflicts = new Set();
    let ageMissing = 0;
    const ensure = (id, rawBank, kindRaw, ageRaw) => {
      let a = byId.get(id);
      if (a) {
        if (rawBank && mapBank(rawBank, id) !== a.bank) bankConflicts.add(id);
        return a;
      }
      let kind = String(kindRaw || '').toLowerCase();
      if (!KINDS.has(kind)) kind = /^ATM-/i.test(id) ? 'atm' : /^CASH-/i.test(id) ? 'cashdep' : /^EXT-/i.test(id) ? 'external' : 'customer';
      const sys = SYSTEM_KINDS.has(kind);
      let age = parseFloat(ageRaw);
      if (!isFinite(age)) { age = DEFAULT_AGE; if (!sys) ageMissing++; }
      a = { id, bank: mapBank(rawBank, id), kind, age: Math.round(age), label: 0, ring: null, role: null, system: sys, name: null };
      accounts.push(a); byId.set(id, a);
      return a;
    };
    // system endpoints the engine and the UI expect (ATM / cash deposit per bank, corporate, off-ramp)
    for (const b of BANKS) {
      ensure(`ATM-${b.code}`, b.code, 'atm', null).name = `${b.name} ATM`;
      ensure(`CASH-${b.code}`, b.code, 'cashdep', null).name = `${b.name} cash deposit`;
    }
    ensure('EXT-CORP', 'AST', 'external', null).name = 'Corporate clients (external)';
    ensure('EXT-OFFRAMP', 'FRN', 'external', null).name = 'Crypto / wallet off-ramp';

    const hasAcctLabels = c.fromLabel != null || c.toLabel != null;
    const hasTxLabel = c.label != null;
    const acctLabel = new Map(), ringOf = new Map(), ringType = new Map();
    let outOfWindow = 0, tooSmall = 0, laundTx = 0;
    s.good.forEach((g, k) => {
      const t = toT(hrs[k]);
      if (t < 0 || t > HOURS) { outOfWindow++; return; }
      let amt = g.amt;
      if (c.currency != null) { const rate = TO_INR[norm(cell(g.r, c.currency))]; if (rate) amt *= rate; }
      amt = Math.round(amt);
      if (amt < 1) { tooSmall++; return; }
      const a = ensure(g.src, cell(g.r, c.fromBank), cell(g.r, c.fromKind), cell(g.r, c.fromAge));
      const b = ensure(g.dst, cell(g.r, c.toBank), cell(g.r, c.toKind), cell(g.r, c.toAge));
      const chRaw = cell(g.r, c.channel).toUpperCase();
      const ch = ['UPI', 'IMPS', 'NEFT', 'RTGS'].includes(chRaw) ? chRaw : amt >= 200000 ? 'NEFT' : amt >= 100000 ? 'IMPS' : 'UPI';
      txns.push({ id: txns.length, src: a.id, dst: b.id, amt, t, ch, note: null });
      if (hasAcctLabels) {
        const fl = parseLabel(cell(g.r, c.fromLabel)), tl = parseLabel(cell(g.r, c.toLabel));
        if (fl) acctLabel.set(a.id, 1);
        if (tl) acctLabel.set(b.id, 1);
      } else if (hasTxLabel && parseLabel(cell(g.r, c.label))) {
        laundTx++;
        acctLabel.set(a.id, 1); acctLabel.set(b.id, 1);
      }
      for (const [acc, col] of [[a, c.fromRing], [b, c.toRing]]) {
        const v = cell(g.r, col);
        if (!v) continue;
        const [rid, type] = v.split(':');
        ringOf.set(acc.id, rid);
        if (type) ringType.set(rid, type);
      }
    });
    if (!txns.length) throw new Error('No transactions fall inside the 30-day window.');

    const labelled = hasAcctLabels || hasTxLabel;
    for (const [id] of acctLabel) { const a = byId.get(id); if (!a.system) a.label = 1; }
    // rings: from ring columns if present, else connected groups of labelled accounts joined by transfers
    const rings = [];
    if (ringOf.size) {
      const groups = new Map();
      for (const a of accounts) {
        const rid = ringOf.get(a.id);
        if (!rid || a.system) continue;
        a.ring = rid;
        if (!groups.has(rid)) groups.set(rid, []);
        groups.get(rid).push(a.id);
      }
      for (const [rid, members] of groups) rings.push({ id: rid, type: ringType.get(rid) || 'imported', members });
      rings.sort((x, y) => (parseInt(x.id.slice(1), 10) || 0) - (parseInt(y.id.slice(1), 10) || 0));
    } else if (labelled) {
      const parent = new Map();
      const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
      for (const a of accounts) if (a.label) parent.set(a.id, a.id);
      for (const x of txns) if (parent.has(x.src) && parent.has(x.dst)) { const p = find(x.src), q = find(x.dst); if (p !== q) parent.set(p, q); }
      const groups = new Map();
      for (const a of accounts) if (a.label) { const r = find(a.id); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(a.id); }
      let i = 0;
      for (const members of [...groups.values()].sort((p, q) => q.length - p.length)) {
        const rid = 'L' + (++i);
        for (const m of members) byId.get(m).ring = rid;
        rings.push({ id: rid, type: 'imported', members });
      }
    }

    const warnings = s.warnings.concat(notes);
    if (outOfWindow) warnings.push(`${outOfWindow} transactions fell outside the 30-day window and were dropped.`);
    if (tooSmall) warnings.push(`${tooSmall} transactions under ₹1 were dropped.`);
    if (ageMissing && c.fromAge == null) warnings.push('No account age column: ages default to 365 days, so the new-account rule (R5) stays quiet.');
    if (bankConflicts.size) warnings.push(`${bankConflicts.size} account ids appear under more than one bank; the first bank seen is used.`);
    const rawBanks = [...bankMap.keys()];
    const unknownBanks = rawBanks.filter((k) => !byCode.has(k.toLowerCase()) && !byName.has(norm(k)));
    if (unknownBanks.length) warnings.push(`${unknownBanks.length} bank name${unknownBanks.length > 1 ? 's' : ''} not in the demo set were mapped to the six demo banks by a stable hash.`);

    const data = {
      seed: null, accounts, txns, rings,
      byId, banks: BANKS, hours: HOURS,
      unlabeled: !labelled,
      source: {
        kind: 'csv', name: parsed.name || opts.name || null, format: parsed.format,
        rows: s.total, loaded: txns.length, skipped: (s.skipped || 0) + outOfWindow + tooSmall,
        labelled, labelSource: hasAcctLabels ? 'account' : hasTxLabel ? 'transaction' : null, launderingTxns: laundTx,
        timeShiftHours: shift, timeScale: scale, bankMap: Object.fromEntries(bankMap), warnings,
      },
    };
    return data;
  }

  // ---------- export (native layout, round-trips through parse + toDataset) ----------
  const NATIVE_HEADER = ['timestamp', 'from_account', 'from_bank', 'to_account', 'to_bank', 'amount', 'channel',
    'from_kind', 'to_kind', 'from_age', 'to_age', 'from_label', 'to_label', 'from_ring', 'to_ring', 'is_laundering'];
  const q = (v) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  function toCSV(data) {
    const byId = data.byId || new Map(data.accounts.map((a) => [a.id, a]));
    const ringType = new Map((data.rings || []).map((r) => [r.id, r.type]));
    const ring = (a) => (a.ring ? (ringType.get(a.ring) ? `${a.ring}:${ringType.get(a.ring)}` : a.ring) : '');
    const out = [NATIVE_HEADER.join(',')];
    for (const x of data.txns) {
      const a = byId.get(x.src), b = byId.get(x.dst);
      out.push([x.t, x.src, a.bank, x.dst, b.bank, x.amt, x.ch, a.kind, b.kind, a.age, b.age, a.label ? 1 : 0, b.label ? 1 : 0, ring(a), ring(b), a.label || b.label ? 1 : 0].map(q).join(','));
    }
    return out.join('\n') + '\n';
  }

  // convenience: parse + validate + convert in one call
  function load(text, engine, opts = {}) {
    const parsed = parse(text, opts);
    const validation = validate(parsed, opts);
    if (!validation.ok) return { ok: false, validation, data: null };
    const data = toDataset(parsed, engine, opts);
    validation.warnings = data.source.warnings;
    validation.stats.loaded = data.txns.length;
    validation.stats.accounts = data.accounts.filter((a) => !a.system).length;
    validation.stats.rings = data.rings.length;
    validation.stats.mules = data.accounts.filter((a) => a.label).length;
    return { ok: true, validation, data };
  }

  // ---------- summary HTML ----------
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const FORMAT_NAME = { 'ibm-aml': 'IBM AML synthetic', mulescope: 'MuleScope export', paysim: 'PaySim', generic: 'Generic CSV', empty: 'Empty file' };
  function toHTML(v) {
    if (!v) return '';
    const st = v.stats || {};
    const n = (x) => (x == null ? '–' : Number(x).toLocaleString('en-IN'));
    const facts = [
      ['Format', FORMAT_NAME[st.format] || st.format || '–'],
      ['Transactions', st.loaded != null ? `${n(st.loaded)} of ${n(st.rows)}` : `${n(st.valid)} of ${n(st.rows)}`],
      ['Accounts', n(st.accounts)],
      ['Total value', st.value != null ? '₹' + n(st.value) : '–'],
      ['Ground truth', st.labelled ? `Yes${st.mules != null ? ` (${n(st.mules)} labelled accounts, ${n(st.rings)} groups)` : ''}` : 'No: metrics hidden'],
    ];
    const cols = Object.entries(st.columns || {}).map(([k, h]) => `<li><span class="csvimport-colrole">${esc(k)}</span> ← <code>${esc(h)}</code></li>`).join('');
    const list = (items, cls) => (items && items.length ? `<ul class="csvimport-${cls}">${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '');
    return `<div class="csvimport-summary ${v.ok ? 'csvimport-ok' : 'csvimport-fail'}">` +
      `<div class="csvimport-title">${v.ok ? 'File ready to analyse' : 'File could not be loaded'}</div>` +
      `<dl class="csvimport-facts">${facts.map(([k, x]) => `<dt>${esc(k)}</dt><dd>${esc(x)}</dd>`).join('')}</dl>` +
      list(v.errors, 'errors') + list(v.warnings, 'warnings') +
      (cols ? `<details class="csvimport-columns"><summary>Detected columns</summary><ul>${cols}</ul></details>` : '') +
      `</div>`;
  }

  return { parse, validate, toDataset, toCSV, load, toHTML, detectColumns, parseTime, parseAmount, MAX_TXNS, NATIVE_HEADER };
});
