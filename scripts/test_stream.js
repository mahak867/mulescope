// Live stream module: end state equals the normal full-data run, events are time-ordered,
// feedback toggles, and the threshold retune math on small fixtures.
const assert = require('assert');
const E = require('../public/engine.js');
const M = require('../public/stream.js');
const gnn = require('../public/model/gnn.json');

const d = E.generate({ seed: 2029 });
const nTx = d.txns.length;
const full = E.run(d, 50, 'consortium', { gnn });
assert.strictEqual(full.flagged.size, 64);

const s = M.create(E, d, { threshold: 50, scope: 'consortium', gnn, step: 6 });
assert.strictEqual(s.times[s.times.length - 1], 720);
assert.strictEqual(s.times.length, 120);
let lastT = -1, steps = 0;
while (!s.done) {
  const r = s.next();
  steps++;
  assert.ok(r.T > lastT, 'steps advance in time');
  lastT = r.T;
  for (const id of r.view.flagged) assert.ok(s.seen(id, r.T), `${id}: only accounts with a transfer in view can alert`);
  for (const id of r.view.flagged) assert.ok(r.res.flagged.has(id), 'the view never adds alerts the engine did not raise');
}
assert.strictEqual(s.next(), null, 'stream ends');
assert.strictEqual(d.txns.length, nTx, 'stream must not change the transaction list');

// end of window: identical to the normal full-data result
const end = s.resultAt(720);
assert.strictEqual(end.T, 720);
assert.strictEqual(end.view.flagged.size, 64);
assert.deepStrictEqual([...end.view.flagged].sort(), [...full.flagged].sort());
assert.strictEqual(end.view.held.length, 0);
for (const k of ['tp', 'fp', 'fn', 'precision', 'recall', 'ringsHit']) assert.strictEqual(end.view.metrics[k], full.metrics[k], `metric ${k}`);
assert.strictEqual(end.view.clusters.length, full.clusters.length);
for (const [id, sc] of full.scores) assert.strictEqual(end.res.scores.get(id).score, sc.score, `${id}: score`);
const st = s.stats(720);
assert.strictEqual(st.txns, nTx);
assert.strictEqual(st.active, 64);
let money = 0;
for (const id of full.flagged) money += full.scores.get(id).f.inAmt;
assert.strictEqual(st.money, money);
assert.strictEqual(M.inrShort(money), '₹2.39 Cr');

// events: time-ordered, one alert per account, every final alert was raised at some point
const ev = s.events;
for (let i = 1; i < ev.length; i++) assert.ok(ev[i].t >= ev[i - 1].t, 'events are time-ordered');
const alerts = ev.filter((e) => e.type === 'alert');
assert.strictEqual(new Set(alerts.map((e) => e.id)).size, alerts.length, 'an account alerts once');
for (const id of full.flagged) assert.ok(alerts.some((e) => e.id === id), `${id}: final alert raised in the stream`);
for (const e of alerts) assert.ok(e.score >= 50 && e.codes.length > 0);
assert.ok(ev.some((e) => e.type === 'cluster' && e.size >= 2), 'new networks are announced');
assert.strictEqual(st.alerts, alerts.length);
const fpRaised = alerts.filter((e) => !d.byId.get(e.id).label).length;
// counters are monotone where they should be
let prev = { txns: 0, alerts: 0 };
for (const T of [0, 30, 100, 250, 400, 719, 720]) {
  const x = s.stats(T);
  assert.ok(x.txns >= prev.txns && x.alerts >= prev.alerts, 'counters never go back');
  prev = x;
}
assert.ok(s.txnsSeen(-1) === 0 && s.txnsSeen(720) === nTx);
assert.strictEqual(s.resultAt(3), null, 'nothing scored before the first step');

// a threshold change mid-stream re-scores the current step only and keeps past events
const s2 = M.create(E, d, { threshold: 50, gnn, step: 24 });
s2.runUntil(240);
const before = s2.events.length;
const r2 = s2.setThreshold(70);
assert.ok(r2 && r2.T === 240 && s2.threshold === 70);
for (const id of r2.view.flagged) assert.ok(r2.res.scores.get(id).score >= 70);
assert.ok(s2.events.length >= before);
assert.strictEqual(s2.setThreshold(70), null, 'same threshold is a no-op');

// rules-only stream: no holds (every flag is carried by reason codes)
const s3 = M.create(E, d, { threshold: 50, step: 48 });
while (!s3.done) { const r = s3.next(); assert.strictEqual(r.view.held.length, 0); }
assert.deepStrictEqual([...s3.resultAt(720).view.flagged].sort(), [...E.run(d, 50, 'consortium').flagged].sort());

// ---------- feedback ----------
const fb = new Map();
assert.deepStrictEqual(M.feedback(fb, 'A', 'mule', { t: 10, score: 80 }), { label: 'mule', t: 10, score: 80 });
M.feedback(fb, 'B', 'false');
assert.strictEqual(fb.get('B').label, 'false');
M.feedback(fb, 'B', 'mule');
assert.strictEqual(fb.get('B').label, 'mule', 'switching label');
assert.strictEqual(M.feedback(fb, 'B', 'mule'), null);
assert.ok(!fb.has('B'), 'same label again clears it');
assert.throws(() => M.feedback(fb, 'C', 'maybe'));

// ---------- retune math ----------
const lab = (pairs) => new Map(pairs.map(([id, l]) => [id, { label: l }]));
const scoreMap = (o) => new Map(Object.entries(o).map(([id, v]) => [id, { id, score: v }]));
// 5 confirmed (lowest 60), 4 dismissed: 52, 55, 58 removable; 66 sits above the lowest confirmed
let sc = scoreMap({ c1: 62, c2: 70, c3: 88, c4: 95, c5: 60, f1: 52, f2: 55, f3: 58, f4: 66, u1: 51, u2: 57, u3: 61, u4: 40 });
let labels = lab([['c1', 'mule'], ['c2', 'mule'], ['c3', 'mule'], ['c4', 'mule'], ['c5', 'mule'], ['f1', 'false'], ['f2', 'false'], ['f3', 'false'], ['f4', 'false']]);
let r = M.retune({ labels, scores: sc, th: 50 });
assert.strictEqual(r.ok, true);
assert.strictEqual(r.to, 59);
assert.strictEqual(r.removes, 3);
assert.strictEqual(r.unreviewedDropped, 2); // u1 51, u2 57
assert.strictEqual(r.text, '4 false alarms dismissed: threshold 50 → 59 would remove 3 of them, keeps all 5 confirmed (also clears 2 unreviewed alerts)');
// the example from the product brief: 3 dismissed, 2 removable, 5 confirmed kept
sc = scoreMap({ c1: 56, c2: 61, c3: 70, c4: 80, c5: 91, f1: 52, f2: 55, f3: 63 });
labels = lab([['c1', 'mule'], ['c2', 'mule'], ['c3', 'mule'], ['c4', 'mule'], ['c5', 'mule'], ['f1', 'false'], ['f2', 'false'], ['f3', 'false']]);
r = M.retune({ labels, scores: sc, th: 50 });
assert.strictEqual(r.text, '3 false alarms dismissed: threshold 50 → 56 would remove 2 of them, keeps all 5 confirmed');
assert.ok(r.to <= Math.min(56, 61, 70, 80, 91), 'never drops a confirmed mule');
// bounded: no confirmed mule, the raise is capped at +25 and at 90
r = M.retune({ labels: lab([['f', 'false']]), scores: scoreMap({ f: 97 }), th: 50 });
assert.strictEqual(r.ok, false);
assert.ok(/needs more than \+25/.test(r.text));
r = M.retune({ labels: lab([['f', 'false']]), scores: scoreMap({ f: 68 }), th: 50 });
assert.strictEqual(r.to, 69);
assert.ok(/no mule confirmed yet/.test(r.text));
r = M.retune({ labels: lab([['f', 'false']]), scores: scoreMap({ f: 89 }), th: 80 });
assert.strictEqual(r.to, 90, 'upper bound 90');
r = M.retune({ labels: lab([['f', 'false']]), scores: scoreMap({ f: 92 }), th: 80 });
assert.strictEqual(r.ok, false);
// a dismissed alert above the lowest confirmed mule cannot be removed safely
r = M.retune({ labels: lab([['c', 'mule'], ['f', 'false']]), scores: scoreMap({ c: 60, f: 75 }), th: 50 });
assert.strictEqual(r.ok, false);
assert.ok(/lowest confirmed mule \(60\)/.test(r.text));
// already below threshold
r = M.retune({ labels: lab([['f', 'false']]), scores: scoreMap({ f: 40 }), th: 50 });
assert.strictEqual(r.ok, false);
assert.ok(/already below threshold 50/.test(r.text));
// confirmed mule below the threshold: suggest lowering (never lose a confirmed mule)
r = M.retune({ labels: lab([['c', 'mule'], ['f', 'false']]), scores: scoreMap({ c: 52, f: 54, u: 53 }), th: 59 });
assert.strictEqual(r.ok, true);
assert.strictEqual(r.to, 52);
assert.strictEqual(r.restores, 1);
assert.strictEqual(r.reraises, 1);
assert.strictEqual(r.text, '1 confirmed mule below the threshold: threshold 59 → 52 would flag it again, re-raises 1 dismissed alert (adds 1 unreviewed alert)');
// nothing labelled
assert.strictEqual(M.retune({ labels: new Map(), scores: sc, th: 50 }).ok, false);
// unlabelled accounts missing from the score map are skipped
r = M.retune({ labels: lab([['zz', 'false']]), scores: scoreMap({}), th: 50 });
assert.strictEqual(r.dismissed, 0);

// HTML helpers escape and carry the data attributes the UI wires
const h = M.eventHTML({ type: 'alert', t: 30.5, id: 'X<1>', score: 77, codes: ['R1', 'G1'] }, new Map([['X<1>', { label: 'false' }]]), true);
assert.ok(h.includes('X&lt;1&gt;') && !h.includes('X<1>') && h.includes('data-fb="mule"') && h.includes('D2 06:30') && h.includes('fbbtn on false'));
assert.ok(M.retuneHTML({ ok: true, to: 56, text: 't' }, 50).includes('data-retune="apply"'));
assert.ok(M.retuneHTML({ ok: true, to: 56, text: 't' }, 50).includes('data-retune="undo"'));

console.log(`stream ok: ${steps} steps of 6h, end state ${end.view.flagged.size} alerts (${M.inrShort(st.money)}) = full run; ${alerts.length} alerts raised (${fpRaised} on legitimate accounts), ${ev.length - alerts.length} new networks; retune fixtures pass`);
