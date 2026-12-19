// Spawns the MCP server over stdio and checks the protocol and every tool's core answer.
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');
const srv = spawn(process.execPath, [path.join(__dirname, '..', 'mcp', 'server.js')], { stdio: ['pipe', 'pipe', 'inherit'] });
let buf = '', id = 0; const wait = new Map();
srv.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue; const m = JSON.parse(line); if (wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } } });
const rpc = (method, params) => new Promise((res) => { const n = ++id; wait.set(n, res); srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); });
const call = async (name, args) => (await rpc('tools/call', { name, arguments: args || {} })).result;
(async () => {
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  assert.strictEqual(init.result.serverInfo.name, 'mulescope');
  srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const list = (await rpc('tools/list', {})).result.tools;
  assert.strictEqual(list.length, 7);
  assert(list.every((t) => t.annotations && t.annotations.readOnlyHint), 'all tools read-only');
  const m = (await call('get_metrics')).structuredContent;
  assert.strictEqual(m.metrics.precision_pct, 95.3); assert.strictEqual(m.metrics.recall_pct, 100);
  assert.strictEqual(m.metrics.false_positives, 3); assert.strictEqual(m.metrics.rings_found, '8/8');
  const al = (await call('list_alerts', { limit: 5 })).structuredContent; assert.strictEqual(al.alerts.length, 5); assert.strictEqual(al.shown, 5);
  const ex = (await call('explain_account', { account: 'EVR-7288' })).structuredContent; assert.deepStrictEqual(ex.reasons.map((r) => r.code), ['R2', 'R1', 'R3']); assert.deepStrictEqual(ex.what_if.smallest_set_to_clear, ['R2']);
  const sar = (await call('draft_sar', { cluster: 'C1' })).structuredContent; assert(/^SAR-/.test(sar.report_id)); assert(/FIU-IND/.test(sar.recommended_action));
  const fz = (await call('freeze_plan', { account: 'FRN-4448' })).structuredContent; assert.strictEqual(fz.action, 'LIEN'); assert(fz.usable_inr > fz.lien_inr); assert(fz.legal_basis && /Rajasthan/.test(fz.legal_basis.authority));
  const rt = (await call('run_redteam', { level: 4 })).structuredContent; assert.strictEqual(rt.models.rules.after.recall_pct, 0); assert.strictEqual(rt.models.hardened.after.rings_found, '8/8');
  const bad = await call('explain_account', { account: 'NOPE-0000' }); assert.strictEqual(bad.isError, true);
  const nm = await rpc('no/such', {}); assert.strictEqual(nm.error.code, -32601);
  console.log('mcp ok: 7 tools, metrics P 95.3 R 100 FP 3, SAR', sar.report_id, ', lien FRN-4448, unknown account isError');
  srv.kill();
})().catch((e) => { console.error(e); srv.kill(); process.exit(1); });
