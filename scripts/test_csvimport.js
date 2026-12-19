// CSV import: round-trip fidelity, IBM AML / PaySim / generic header detection, malformed rows, limits.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const E = require('../public/engine.js');
const C = require('../public/csvimport.js');
const gnn = require('../public/model/gnn.json');
const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);

// 1. round trip: generated dataset -> CSV -> dataset gives the same alerts and metrics
for (const seed of [2029, 501]) {
  const d0 = E.generate({ seed });
  const r = C.load(C.toCSV(d0), E);
  assert.ok(r.ok, 'round-trip load ok: ' + r.validation.errors.join('; '));
  assert.strictEqual(r.data.unlabeled, false);
  assert.strictEqual(r.validation.stats.format, 'mulescope');
  for (const [scope, opts] of [['consortium', {}], ['consortium', { gnn }], ['bank', {}]]) {
    const a = E.run(d0, 50, scope, opts), b = E.run(r.data, 50, scope, opts);
    assert.strictEqual(b.flagged.size, a.flagged.size, `seed ${seed} ${scope}: flagged count`);
    for (const k of ['precision', 'recall', 'f1', 'ringMapping']) close(b.metrics[k], a.metrics[k], 1e-9, `seed ${seed} ${scope} ${k}`);
    assert.strictEqual(b.metrics.ringsHit, a.metrics.ringsHit, 'rings hit');
    assert.strictEqual(b.clusters.length, a.clusters.length, 'cluster count');
  }
  if (seed === 2029) {
    const m = E.run(r.data, 50, 'consortium', { gnn }).metrics;
    console.log(`round trip seed 2029 (rules+GNN): ${m.flagged} alerts, ${m.ringsHit}/${m.rings} rings, P ${(m.precision * 100).toFixed(1)}% R ${(m.recall * 100).toFixed(1)}%`);
  }
}

// 2. shipped sample file loads and matches seed 2029
const sample = fs.readFileSync(path.join(__dirname, '..', 'public', 'samples', 'sample_transactions.csv'), 'utf8');
assert.ok(sample.length < 1.5 * 1048576, 'sample under 1.5 MB');
const s = C.load(sample, E, { name: 'sample_transactions.csv' });
assert.ok(s.ok);
assert.strictEqual(E.run(s.data, 50, 'consortium', { gnn }).flagged.size, E.run(E.generate({ seed: 2029 }), 50, 'consortium', { gnn }).flagged.size, 'sample = seed 2029');
assert.ok(C.toHTML(s.validation).includes('csvimport-summary'));

// 3. IBM AML synthetic header (rows below are made up for the test)
const ibm = [
  'Timestamp,From Bank,Account,To Bank,Account,Amount Received,Receiving Currency,Amount Paid,Payment Currency,Payment Format,Is Laundering',
  '2022/09/01 00:20,010,8000EBD30,010,8000EBD30,3697.34,US Dollar,3697.34,US Dollar,Reinvestment,0',
  '2022/09/01 00:20,03208,8000F4580,001,8000F5340,0.01,US Dollar,0.01,US Dollar,Cheque,0',
  '2022/09/01 00:00,03209,8000F4670,03209,8000F4670,14675.57,US Dollar,14675.57,US Dollar,Reinvestment,0',
  '2022/09/01 02:30,012,8000F5030,01217,8001A3B10,2806.97,US Dollar,2806.97,US Dollar,ACH,1',
  '2022/09/01 05:10,01217,8001A3B10,0215,80014C2E0,2700.10,Euro,2650.00,Euro,ACH,1',
  '2022/09/02 11:00,0215,80014C2E0,0110,8000AB120,"1,200.50",US Dollar,"1,200.50",US Dollar,Cash,0',
].join('\r\n');
const pi = C.parse(ibm);
assert.strictEqual(pi.format, 'ibm-aml', 'IBM header detected');
assert.deepStrictEqual([pi.cols.from, pi.cols.to, pi.cols.amount, pi.cols.label], [2, 4, 7, 10]);
const vi = C.validate(pi);
assert.ok(vi.ok, vi.errors.join('; '));
assert.ok(vi.warnings.some((w) => /same account/.test(w)), 'self-transfers reported');
const di = C.toDataset(pi, E);
assert.strictEqual(di.unlabeled, false);
assert.strictEqual(di.source.labelSource, 'transaction');
assert.ok(di.accounts.filter((a) => a.label).length === 3, 'laundering endpoints labelled');
assert.ok(di.txns.every((t) => t.t >= 0 && t.t <= E.HOURS), 'times in window');
assert.ok(di.accounts.every((a) => E.BANK_BY_CODE[a.bank]), 'banks mapped to engine codes');
assert.strictEqual(C.toDataset(C.parse(ibm), E).byId.get('8000F5030').bank, di.byId.get('8000F5030').bank, 'bank hash deterministic');
assert.strictEqual(di.txns.find((t) => t.src === '80014C2E0').amt, Math.round(1200.5 * 88), 'quoted "1,200.50" parsed and converted');
E.run(di, 50); // engine accepts it

// 4. malformed rows are reported with line numbers, good rows still load
const bad = [
  'sender,receiver,amount,date,is_fraud',
  'A1,B1,5000,2024-03-01 10:00,0',
  'A2,B2,abc,2024-03-01 11:00,0',
  'A3,,700,2024-03-01 12:00,0',
  'A4,B4,900,not-a-date,0',
  'A5,B5,100',
  '"Acct, with comma",B6,"2,500",2024-03-02 09:00,1',
  'B6,A1,2400,2024-03-02 10:30,1',
].join('\n');
const pb = C.parse(bad);
assert.strictEqual(pb.format, 'generic');
const vb = C.validate(pb);
assert.ok(vb.ok);
const msg = vb.warnings.find((w) => /malformed/.test(w));
assert.ok(msg && /4 malformed rows/.test(msg) && /line 3|lines 3/.test(msg), 'malformed summary: ' + msg);
assert.deepStrictEqual(vb.malformed.map((m) => m.line), [3, 4, 5, 6]);
const db = C.toDataset(pb, E);
assert.ok(db.byId.has('Acct, with comma'), 'comma inside quotes kept');
assert.strictEqual(db.txns.length, 3);
assert.ok(C.toHTML(vb).includes('csvimport-warnings'));

// 5. missing columns, unlabeled data, empty file, row cap
const vm = C.validate(C.parse('foo,bar\n1,2\n'));
assert.ok(!vm.ok && vm.errors.some((e) => /Missing column/.test(e)));
assert.ok(C.toHTML(vm).includes('csvimport-fail'));
const un = C.load('from,to,amount,timestamp\nX,Y,60000,1\nY,Z,59000,2\n', E);
assert.ok(un.ok && un.data.unlabeled === true && un.data.rings.length === 0, 'unlabeled flag');
assert.ok(!C.validate(C.parse('')).ok);
let big = 'from,to,amount,timestamp\n';
for (let i = 0; i < C.MAX_TXNS + 5; i++) big += `A${i % 900},B${i % 700},${1000 + i},${(i % 700) + 0.5}\n`;
const vbig = C.validate(C.parse(big));
assert.ok(!vbig.ok && /limit is 50,000/.test(vbig.errors.join(' ')), 'row cap error');
const okBig = C.validate(C.parse(big), { truncate: true });
assert.ok(okBig.ok && okBig.warnings.some((w) => /limit is 50,000/.test(w)));
assert.strictEqual(C.toDataset(C.parse(big), E).txns.length, C.MAX_TXNS);

// 6. PaySim-style headers, semicolon delimiter, epoch timestamps
const ps = C.parse('step,type,amount,nameOrig,oldbalanceOrg,nameDest,isFraud\n1,TRANSFER,181.0,C1305486145,181.0,C553264065,1\n744,PAYMENT,9839.64,C1231006815,170136.0,M1979787155,0\n');
assert.strictEqual(ps.format, 'paysim');
const dps = C.toDataset(ps, E);
assert.ok(dps.txns.every((t) => t.t >= 0 && t.t <= E.HOURS));
const semi = C.parse('Sender;Receiver;Amount;Time\nP;Q;100;1700000000\nQ;R;90;1700003600\n');
assert.strictEqual(semi.delimiter, ';');
const ds = C.toDataset(semi, E);
close(ds.txns[1].t - ds.txns[0].t, 1, 1e-9, 'epoch seconds -> hours');

console.log('csv import tests passed');
