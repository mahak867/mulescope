// Guided tour: step definitions are well formed, the total runs 80-100 s, every selector a core step
// uses exists in the page or the code that renders it, and the card placement stays inside the
// viewport without covering the highlighted target at common desktop widths. Runs without a DOM.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Tour = require('../public/tour.js');

const S = Tour.STEPS;
assert.ok(Array.isArray(S) && S.length >= 12, 'tour has steps');

// 1. structure
const v = Tour.validate();
assert.ok(v.ok, 'validate: ' + v.errors.join('; '));
assert.ok(v.total >= 80 && v.total <= 100, `total ${v.total} s`);
assert.strictEqual(Tour.totalSeconds(), v.total);
const core = S.filter((s) => !s.optional);
const coreTotal = Tour.totalSeconds(core);
assert.ok(coreTotal >= 70 && coreTotal <= 100, `core total ${coreTotal} s`);

for (const s of S) {
  assert.strictEqual(typeof s.target, 'string', `${s.id}: target is a string`);
  for (const sel of [s.target, ...(s.also || [])]) {
    assert.strictEqual(typeof sel, 'string', `${s.id}: selector is a string`);
    // balanced brackets and quotes
    let depth = 0, quote = null;
    for (const ch of sel) {
      if (quote) { if (ch === quote) quote = null; continue; }
      if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '[') depth++;
      else if (ch === ']') depth--;
      assert.ok(depth >= 0, `${s.id}: bad selector ${sel}`);
    }
    assert.ok(depth === 0 && !quote, `${s.id}: unbalanced selector ${sel}`);
  }
  // one or two plain sentences, no emoji
  const sentences = s.text.split(/(?<=[.!?])\s+/).filter(Boolean);
  assert.ok(sentences.length >= 1 && sentences.length <= 2, `${s.id}: ${sentences.length} sentences`);
  assert.ok(s.text.length <= 220, `${s.id}: text is short (${s.text.length})`);
  assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(s.title + s.text), `${s.id}: no emoji`);
}
const ids = S.map((s) => s.id);
['ticker', 'graph', 'inspector', 'scope', 'privacy', 'model', 'inject', 'sar', 'copilot', 'freeze', 'cashout', 'redteam', 'external', 'csv', 'done'].forEach((k) => assert.ok(ids.includes(k), `has step ${k}`));
['hardened', 'roi', 'live'].forEach((k) => assert.ok(S.find((s) => s.id === k).optional, `${k} is optional`));
assert.strictEqual(ids[ids.length - 1], 'done', 'last step restores the default view');
assert.ok(/2029/.test(S[S.length - 1].text) && /50/.test(S[S.length - 1].text), 'last step names the defaults');
// steps that change state also undo it when you move on
['scope', 'privacy', 'model', 'inject-menu', 'sar'].forEach((k) => assert.strictEqual(typeof S.find((s) => s.id === k).after, 'function', `${k} has after()`));

// 2. every id, class and data value a core step relies on exists in the page or its renderers
const pub = path.join(__dirname, '..', 'public');
const src = ['index.html', 'app.js', 'sar.js', 'scenarios.js', 'pilotAgents.js'].map((f) => fs.readFileSync(path.join(pub, f), 'utf8')).join('\n');
const tourSrc = fs.readFileSync(path.join(pub, 'tour.js'), 'utf8');
const tokens = (sel) => {
  const out = [];
  sel.replace(/#([\w-]+)/g, (_, x) => out.push(['id', x]));
  sel.replace(/(^|[\s>])\.([\w-]+)|(?<=\w)\.([\w-]+)/g, (_, a, x, y) => out.push(['class', x || y]));
  sel.replace(/\[data-(\w+)="([^"]+)"\]/g, (_, k, val) => out.push(['data', val]));
  return out;
};
for (const s of core) {
  const sels = [s.target, ...(s.also || [])];
  const fnSrc = String(s.before || '') + String(s.after || '');
  fnSrc.replace(/'([#.][^']+)'|`([#.][^`]+)`/g, (_, a, b) => { if (!/\$\{/.test(a || b)) sels.push(a || b); });
  for (const sel of sels) for (const [kind, name] of tokens(sel)) {
    const hit = kind === 'id' ? new RegExp(`id=\\\\?["']${name}\\\\?["']|#${name}\\b`).test(src)
      : kind === 'class' ? new RegExp(`\\b${name}\\b`).test(src)
      : src.includes(name);
    assert.ok(hit, `${s.id}: ${kind} "${name}" from "${sel}" not found in the app`);
  }
}
const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
assert.ok(/id="tourBtn"/.test(html), 'header has the Tour button');
assert.ok(html.indexOf('tour.js') > -1 && html.indexOf('tour.js') < html.indexOf('app.js'), 'tour.js loads before app.js');
assert.ok(/tour'\) === '1'/.test(tourSrc), 'auto-start keyed on ?tour=1');
assert.ok(/prefers-reduced-motion/.test(tourSrc), 'respects reduced motion');
assert.ok(!/https?:\/\//.test(tourSrc.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, '')), 'no external URLs');

// 3. card placement at common desktop widths, using the app's own column widths
function layoutAt(vw, vh) {
  const rail = vw <= 1180 ? 220 : 252, side = vw <= 1180 ? 360 : 400, top = 68;
  return {
    ticker: { x: 0, y: 40, w: vw, h: 28 },
    stage: { x: rail, y: top, w: vw - rail - side, h: vh - top - 150 },
    scopeSeg: { x: 12, y: 112, w: rail - 24, h: 26 },
    stream: { x: 0, y: 420, w: rail, h: 44 },
    sideBox: { x: vw - side + 12, y: 160, w: side - 24, h: vh - 200 },
    toast: { x: vw - side - 350, y: 108, w: 340, h: 70 },
    tourBtn: { x: vw - 250, y: 9, w: 56, h: 22 },
    csvrow: { x: 12, y: 360, w: rail - 24, h: 24 },
    sar: { x: (vw - 760) / 2, y: 60, w: 760, h: vh - 120 },
  };
}
const CW = 300, CH = 176;
for (const [vw, vh] of [[1280, 720], [1280, 800], [1440, 900], [1680, 1050], [1920, 1080]]) {
  const L = layoutAt(vw, vh);
  const cases = [
    ['ticker', L.ticker, []], ['stage', L.stage, []], ['scope+stage', L.scopeSeg, [L.stage]], ['inspector', L.sideBox, [L.stream]],
    ['toast', L.toast, [L.stage]], ['box', L.sideBox, []], ['tour', L.tourBtn, []], ['csv', L.csvrow, []], ['sar', L.sar, []],
  ];
  for (const [name, t, also] of cases) {
    const holes = [t, ...also];
    const p = Tour.place(t, holes, CW, CH, vw, vh);
    assert.ok(p.x >= 8 && p.y >= 8 && p.x + CW <= vw - 8 && p.y + CH <= vh - 8, `${vw}x${vh} ${name}: card inside viewport (${p.x},${p.y})`);
    const own = Tour.overlapArea({ x: p.x, y: p.y, w: CW, h: CH }, t);
    if (name !== 'sar') assert.strictEqual(own, 0, `${vw}x${vh} ${name}: card does not cover the target (${p.side})`);
    else assert.ok(own < CW * CH, `${vw}x${vh} sar: card keeps clear where it can`);
  }
}
// near the right edge it flips to the left; near the bottom it goes above
let p = Tour.place({ x: 1700, y: 300, w: 200, h: 40 }, null, CW, CH, 1920, 1080);
assert.strictEqual(p.side, 'left');
p = Tour.place({ x: 200, y: 1000, w: 1500, h: 60 }, null, CW, CH, 1920, 1080);
assert.ok(p.side === 'above' && p.y + CH <= 1000, 'flips above near the bottom');
assert.deepStrictEqual(Tour.clipRect({ x: -10, y: -10, w: 30, h: 30 }, 100, 100), { x: 0, y: 0, w: 20, h: 20 });
assert.strictEqual(Tour.clipRect({ x: 200, y: 0, w: 30, h: 30 }, 100, 100), null);

// 4. start/stop are safe without a DOM
assert.strictEqual(Tour.active, false);
Promise.resolve(Tour.start()).then((r) => {
  assert.strictEqual(r, false, 'start() is a no-op without a DOM');
  Tour.stop();
  console.log(`tour tests passed (${S.length} steps, ${v.total} s total, ${coreTotal} s without optional steps)`);
});
