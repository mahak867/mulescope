#!/usr/bin/env node
/*
 * MuleScope MCP server: lets Claude or any MCP client query MuleScope's engine.
 * Zero dependencies. Speaks MCP (JSON-RPC 2.0) over stdio, one message per line.
 * Read-only: every call scores a synthetic dataset in memory. No network, no files written, no secrets.
 *
 * Run: node mcp/server.js     (see README, "Use MuleScope from Claude (MCP)")
 */
'use strict';
const path = require('path');
const pub = (f) => path.join(__dirname, '..', 'public', f);
const E = require(pub('engine.js'));
const RT = require(pub('redteam.js'));
const SAR = require(pub('sar.js'));
const FZ = require(pub('freeze.js'));
const WI = require(pub('whatif.js'));
const MODELS = {
  rules: null,
  'rules+gnn': { consortium: require(pub('model/gnn.json')), bank: require(pub('model/gnn-bank.json')) },
  hardened: { consortium: require(pub('model/gnn_hardened.json')), bank: require(pub('model/gnn-bank.json')) },
};
const VERSION = require('../package.json').version;
const PROTOCOL = '2025-06-18';

// ---------- scoring with a small cache ----------
const cache = new Map();
function scenario(a = {}) {
  const seed = Number.isInteger(a.seed) ? a.seed : 2029;
  const threshold = Number.isFinite(a.threshold) ? Math.max(1, Math.min(99, a.threshold)) : 50;
  const model = MODELS.hasOwnProperty(a.model) ? a.model : 'rules+gnn';
  const scope = a.scope === 'bank' ? 'bank' : 'consortium';
  const level = Number.isInteger(a.redteam_level) ? Math.max(0, Math.min(4, a.redteam_level)) : 0;
  const key = [seed, threshold, model, scope, level].join('|');
  if (cache.has(key)) return cache.get(key);
  let data = E.generate({ seed });
  if (level) data = RT.evade(E, data, level, seed);
  if (!data.byId) data.byId = new Map(data.accounts.map((x) => [x.id, x]));
  const t0 = Date.now();
  const m = MODELS[model];
  const result = E.run(data, threshold, scope, m ? { gnn: m[scope] } : {});
  const out = { seed, threshold, model, scope, level, data, result, ms: Date.now() - t0 };
  if (cache.size > 24) cache.delete(cache.keys().next().value);
  cache.set(key, out);
  return out;
}
const pct = (x) => +(x * 100).toFixed(1);
const reasonList = (s) => s.reasons.filter((r) => r.pts > 0).map((r) => ({ code: r.code, label: E.REASONS[r.code] ? E.REASONS[r.code].label : r.code, points: r.pts, detail: r.text || r.detail || undefined }));
function metricsOf(sc) {
  const m = sc.result.metrics;
  return { precision_pct: pct(m.precision), recall_pct: pct(m.recall), f1: +m.f1.toFixed(3), true_positives: m.tp, false_positives: m.fp, missed: m.fn, merchant_payroll_false_positives: m.hubFP, rings_found: `${m.ringsHit}/${m.rings}` };
}
function header(sc) {
  return { seed: sc.seed, threshold: sc.threshold, model: sc.model, scope: sc.scope, redteam_level: sc.level, accounts: sc.data.accounts.length, transactions: sc.data.txns.length, alerts: sc.result.flagged.size, scored_in_ms: sc.ms, note: 'Synthetic data. Ground truth is used only to report metrics, never to score.' };
}
function needAccount(sc, id) {
  if (typeof id !== 'string' || !sc.result.scores.has(id)) throw new Error(`Unknown account "${id}". Use list_alerts to see account ids.`);
  return sc.result.scores.get(id);
}

// ---------- tools ----------
const common = {
  seed: { type: 'integer', description: 'Dataset seed (default 2029, the one the live app shows).' },
  threshold: { type: 'integer', minimum: 1, maximum: 99, description: 'Alert threshold 1-99 (default 50).' },
  model: { type: 'string', enum: ['rules', 'rules+gnn', 'hardened'], description: 'Scoring model (default rules+gnn).' },
  scope: { type: 'string', enum: ['consortium', 'bank'], description: 'consortium: shared cross-bank graph. bank: each bank sees only its own transactions.' },
  redteam_level: { type: 'integer', minimum: 0, maximum: 4, description: 'Rewrite the mule rings to evade detection first: 0 none, 1 split, 2 slow, 3 blend, 4 all.' },
};
const ro = { readOnlyHint: true, openWorldHint: false };
const TOOLS = [
  {
    name: 'get_metrics', description: 'Detection quality against the planted ground truth for one dataset: precision, recall, F1, false positives, rings found, and the legacy volume rule for comparison.',
    inputSchema: { type: 'object', properties: { ...common } }, annotations: ro,
    run(a) { const sc = scenario(a); const b = sc.result.baseline; return { ...header(sc), metrics: metricsOf(sc), legacy_volume_rule: { precision_pct: pct(b.precision), recall_pct: pct(b.recall), false_positives: b.fp } }; },
  },
  {
    name: 'list_alerts', description: 'Flagged accounts, highest risk first, with bank, score, top reason codes and the cluster each belongs to.',
    inputSchema: { type: 'object', properties: { ...common, limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Max alerts (default 20).' } } }, annotations: ro,
    run(a) {
      const sc = scenario(a); const lim = Math.max(1, Math.min(200, a.limit || 20));
      const clusterOf = new Map(); sc.result.clusters.forEach((c, i) => c.members.forEach((id) => clusterOf.set(id, `C${i + 1}`)));
      const rows = [...sc.result.flagged].map((id) => sc.result.scores.get(id)).sort((x, y) => y.score - x.score || (x.id < y.id ? -1 : 1)).slice(0, lim)
        .map((s) => ({ account: s.id, bank: sc.data.byId.get(s.id).bank, score: Math.round(s.score), reasons: reasonList(s).slice(0, 3).map((r) => `${r.code} ${r.label}`), cluster: clusterOf.get(s.id) || null }));
      return { ...header(sc), alerts: rows, shown: rows.length };
    },
  },
  {
    name: 'list_rings', description: 'Clusters of linked flagged accounts (suspected mule rings): size, banks spanned, value moved, likely typology.',
    inputSchema: { type: 'object', properties: { ...common } }, annotations: ro,
    run(a) {
      const sc = scenario(a);
      return { ...header(sc), rings: sc.result.clusters.map((c, i) => ({ cluster: `C${i + 1}`, size: c.size, banks: c.banks, value_inr: Math.round(c.value), max_score: Math.round(c.maxScore), typology: c.typology, members: c.members })) };
    },
  },
  {
    name: 'explain_account', description: 'Why one account scored what it did: every reason code with points, and a what-if showing which signals, if absent, would clear the alert.',
    inputSchema: { type: 'object', required: ['account'], properties: { account: { type: 'string', description: 'Account id, e.g. EVR-7288.' }, ...common } }, annotations: ro,
    run(a) {
      const sc = scenario(a); const s = needAccount(sc, a.account); const acc = sc.data.byId.get(a.account);
      const w = WI.compute(s.reasons, s.score, sc.threshold);
      return { ...header(sc), account: s.id, bank: acc.bank, kind: acc.kind, account_age_days: acc.age, score: Math.round(s.score), flagged: sc.result.flagged.has(s.id), reasons: reasonList(s),
        what_if: { clears_if_removed_alone: w.single, smallest_set_to_clear: w.minSet, points_below_threshold: w.gap } };
    },
  },
  {
    name: 'draft_sar', description: 'Draft a suspicious transaction report (FIU-IND STR style, markdown) for one account or a whole cluster. Account names are tokenised. A compliance officer must review it before filing.',
    inputSchema: { type: 'object', properties: { account: { type: 'string', description: 'One account id.' }, cluster: { type: 'string', description: 'Cluster id from list_rings, e.g. C3.' }, ...common } }, annotations: ro,
    run(a) {
      const sc = scenario(a); let ids, name;
      if (a.cluster) { const i = Number(String(a.cluster).replace(/^C/i, '')) - 1; const c = sc.result.clusters[i]; if (!c) throw new Error(`Unknown cluster "${a.cluster}". Use list_rings.`); ids = c.members; name = `C${i + 1}`; }
      else { needAccount(sc, a.account); ids = [a.account]; }
      const r = SAR.build({ data: sc.data, result: sc.result, engine: E, ids, clusterName: name, scope: sc.scope, model: sc.model === 'rules' ? 'rules' : 'gnn', now: new Date('2026-12-20T00:00:00Z') });
      return { report_id: r.reportId, recommended_action: r.action, policy_rule: r.policyRule, markdown: r.markdown };
    },
  },
  {
    name: 'freeze_plan', description: 'Proportionate freeze for one account: traces the victim money, then recommends full freeze, lien on the traced amount only, monitoring, or no action, with the balance left usable.',
    inputSchema: { type: 'object', required: ['account'], properties: { account: { type: 'string' }, ...common } }, annotations: ro,
    run(a) {
      const sc = scenario(a); needAccount(sc, a.account);
      const out = FZ.analyze(E, sc.data, sc.result, {}); const e = out.accounts.get(a.account);
      if (!e) return { account: a.account, action: 'NONE', note: 'No traced victim money reached this account.' };
      return { account: a.account, class: e.cls, action: e.action, balance_inr: Math.round(e.balance), traced_in_inr: Math.round(e.received), lien_inr: Math.round(e.lien), frozen_inr: Math.round(e.frozen), usable_inr: Math.round(e.usable),
        legal_basis: e.grounds ? { restraint: e.restraint, ground: e.grounds, review_by_day: e.reviewDay, authority: FZ.COURT.cite, source: FZ.COURT.source } : null,
        appeal_pack: FZ.appealPack(out, a.account) };
    },
  },
  {
    name: 'run_redteam', description: 'Rewrite the mule rings with an evasion level (1 split, 2 slow, 3 blend, 4 all) and compare rules, rules+GNN and the hardened model on the result.',
    inputSchema: { type: 'object', required: ['level'], properties: { level: { type: 'integer', minimum: 1, maximum: 4 }, seed: common.seed, threshold: common.threshold } }, annotations: ro,
    run(a) {
      const level = Math.max(1, Math.min(4, a.level | 0));
      const cmp = {}; for (const model of Object.keys(MODELS)) { const base = scenario({ ...a, model, redteam_level: 0 }); const ev = scenario({ ...a, model, redteam_level: level }); cmp[model] = { before: metricsOf(base), after: metricsOf(ev) }; }
      return { seed: Number.isInteger(a.seed) ? a.seed : 2029, level, tactic: RT.LEVELS[level].label, models: cmp };
    },
  },
];

// ---------- JSON-RPC over stdio ----------
function send(msg) { process.stdout.write(JSON.stringify(msg) + '\n'); }
function handle(req) {
  const { id, method, params = {} } = req;
  const isNote = id === undefined || id === null;
  const ok = (result) => { if (!isNote) send({ jsonrpc: '2.0', id, result }); };
  const fail = (code, message) => { if (!isNote) send({ jsonrpc: '2.0', id, error: { code, message } }); };
  if (method === 'initialize') return ok({ protocolVersion: params.protocolVersion || PROTOCOL, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'mulescope', version: VERSION }, instructions: 'MuleScope scores a synthetic six-bank ledger for money-mule rings. Start with get_metrics or list_alerts, then explain_account, list_rings, draft_sar or freeze_plan. All data is synthetic.' });
  if (method === 'ping') return ok({});
  if (method === 'tools/list') return ok({ tools: TOOLS.map(({ run, ...t }) => t) });
  if (method === 'tools/call') {
    const tool = TOOLS.find((t) => t.name === params.name);
    if (!tool) return fail(-32602, `Unknown tool: ${params.name}`);
    try { const out = tool.run(params.arguments || {}); return ok({ content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], structuredContent: out, isError: false }); }
    catch (e) { return ok({ content: [{ type: 'text', text: String(e.message || e) }], isError: true }); }
  }
  if (isNote) return; // notifications/initialized etc.
  return fail(-32601, `Method not found: ${method}`);
}
if (require.main === module) {
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let req; try { req = JSON.parse(line); } catch (e) { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
      try { handle(req); } catch (e) { send({ jsonrpc: '2.0', id: req.id ?? null, error: { code: -32603, message: String(e.message || e) } }); }
    }
  });
}
module.exports = { TOOLS, handle, scenario };
