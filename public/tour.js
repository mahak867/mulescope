/*
 * MuleScope guided tour: a ~90 second walkthrough that drives the real controls on the page.
 *
 *   MuleTour.start()   begin (waits until the first scoring pass has rendered)
 *   MuleTour.stop()    exit and restore the starting state
 *   ?tour=1            starts the tour automatically
 *
 * Each step names a target selector, a title, one or two plain sentences, a duration and,
 * optionally, a `before` action (clicks the real buttons) and an `after` action (undoes it).
 * Steps whose target is missing are skipped, so optional features can come and go.
 *
 * Runs in the browser (window.MuleTour). Under Node (require) it exposes the step list and
 * the pure layout helpers for tests; nothing touches the DOM at load time.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MuleTour = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- step definitions ----------
  // before(ctx) / after(ctx, dir) only use ctx helpers, so the list stays declarative.
  const STEPS = [
    {
      id: 'ticker', target: '#ticker', dur: 5,
      title: 'Live telemetry',
      text: 'The ticker carries the headline numbers for the graph on screen: alerts, accounts, value moved, rings caught, precision and recall. It updates every time the graph is rescored.',
    },
    {
      id: 'graph', target: '.stage', dur: 6,
      title: 'The money graph',
      text: 'Each dot is an account and each line a transfer, across six banks. Flagged mule rings sit on the outer orbit in red, and teal-ringed dots are legitimate merchant and payroll hubs.',
    },
    {
      id: 'inspector', target: '#tab-inspect [data-box="i-why"]', also: ['#stream .srow.on'], dur: 6,
      title: 'Alert stream to Inspector',
      text: 'Clicking the top alert in the stream opens it in the Inspector. Every score is explained by reason codes such as pass-through velocity, fan-out or cross-bank hops, each with its points.',
      before: (c) => { c.click('#stream .srow'); },
    },
    {
      id: 'scope', target: '#scopeSeg', also: ['.stage'], dur: 6,
      title: 'Single bank vs consortium',
      text: 'On its own a bank sees only its own book, so cross-bank links vanish and rings fall apart. The tour switches back to Consortium when you move on.',
      before: (c) => { c.state.scope = c.onValue('#scopeSeg', 'scope'); c.click('#scopeSeg [data-scope="bank"]', true); },
      after: (c) => { if (c.state.scope) c.click(`#scopeSeg [data-scope="${c.state.scope}"]`, true); },
    },
    {
      id: 'privacy', target: '#bankViewBtn', also: ['.stage'], dur: 6,
      title: 'Privacy proof',
      text: "View what Bank A sees masks every other bank's accounts and cuts the transfers into them. Banks join the shared graph only on pseudonymous tokens, never names or KYC.",
      before: (c) => { c.state.bv = c.pressed('#bankViewBtn'); if (!c.state.bv) c.click('#bankViewBtn'); },
      after: (c) => { if (c.pressed('#bankViewBtn') !== !!c.state.bv) c.click('#bankViewBtn'); },
    },
    {
      id: 'model', target: '#modelSeg', also: ['#tab-metrics [data-box="gnn"]', '#ticker'], dur: 6,
      title: 'Rules vs Rules + GNN',
      text: 'Rules alone are fully explainable; adding the in-browser GraphSAGE model lifts recall. The model can only raise a score (reason G1), so every alert keeps its reason codes.',
      before: (c) => { c.state.model = c.onValue('#modelSeg', 'model'); c.click('#modelSeg [data-model="rules"]', true); c.reveal('#tab-metrics [data-box="gnn"]'); },
      after: (c) => { if (c.state.model) c.click(`#modelSeg [data-model="${c.state.model}"]`, true); },
    },
    {
      id: 'inject-menu', target: '#injectSplit', also: ['#injectMenu'], dur: 5,
      title: 'Attack and defend scenarios',
      text: 'Inject mule ring plants a new ring into the live graph. The arrow opens presets: smurfing fan-out, a layering chain, and a busy payroll hub that must not be flagged.',
      before: (c) => { const m = c.$('#injectMenu'); if (m && m.hidden) c.click('#injectMore'); },
      after: (c) => { const m = c.$('#injectMenu'); if (m && !m.hidden) c.click('#injectMore'); },
    },
    {
      id: 'inject', target: '#toast', also: ['.stage'], dur: 6,
      title: 'Detected in milliseconds',
      text: 'A smurfing fan-out was just planted across several banks. The toast shows how many new accounts were caught, how fast, and which reason codes fired.',
      before: (c) => {
        if (c.state.injectedAt) return;
        if (!c.click('#injectMenu button[data-key="smurf-fanout"]')) c.click('#inject');
        c.state.injectedAt = Date.now();
        return c.wait(120);
      },
    },
    {
      id: 'sar', target: '.sar-panel', dur: 6,
      title: 'FIU / SAR draft',
      text: 'Generate FIU / SAR draft in the Inspector writes a suspicious activity report from the graph: accounts, money trail and reason codes. It opens here for review, copy or download.',
      before: async (c) => {
        const since = c.state.injectedAt ? Date.now() - c.state.injectedAt : 1e9;
        if (since < 1000) await c.wait(1000 - since); // the inject step re-selects the new ring after 900 ms
        c.tab('inspect');
        if (!c.$('#tab-inspect [data-sar]')) c.click('#stream .srow');
        if (c.click('#tab-inspect [data-sar]')) await c.waitFor('.sar-panel', 900);
      },
      after: (c) => c.closeModals(),
    },
    {
      id: 'copilot', target: '#copilot', dur: 6,
      title: 'Ask Copilot',
      text: 'Suggested questions are answered from this graph only, and every account cited links back to the graph. Nothing leaves the browser.',
      before: (c) => {
        c.tab('inspect');
        if (!c.$('#copilot')) c.click('#stream .srow');
        if (!c.click('#copilot .cp-chip[data-q="2"]')) c.click('#copilot .cp-chip');
        return c.wait(60);
      },
    },
    {
      id: 'freeze', target: '#tab-metrics [data-box="freeze"]', dur: 5,
      title: 'Proportionate freeze',
      text: 'Instead of freezing every account that touched fraud money, MuleScope traces it hop by hop. The ring core is frozen; everyone else gets a lien on the traced amount only.',
    },
    {
      id: 'cashout', target: '#tab-metrics [data-box="cashout"]', dur: 5,
      title: 'Money stopped before cash-out',
      text: 'Replaying 30 days hour by hour shows how much laundered money was still inside the banks when the first alert fired, against the legacy volume rule.',
    },
    {
      id: 'redteam', target: '#tab-metrics [data-box="redteam"]', dur: 5,
      title: 'Red team',
      text: 'Mules that adapt split payments, slow their hops and blend in. This box shows where rules and the standard model break, and how the hardened model holds recall.',
    },
    {
      id: 'hardened', optional: true, target: '[data-box="hardened"], #hardenedBtn, [data-model="hardened"]', targetText: 'Hardened', dur: 4,
      title: 'Hardened mode',
      text: 'Hardened mode scores with the model trained on evasive mules, for when rings start adapting to the rules.',
    },
    {
      id: 'external', target: '#tab-metrics [data-box="external"]', dur: 5,
      title: 'External benchmark',
      text: "The same pipeline retrained on IBM's public AMLSim graphs, scored with 5-fold cross-validation against the legacy volume rule.",
    },
    {
      id: 'roi', optional: true, target: '[data-box="roi"]', dur: 4,
      title: 'Impact and compliance',
      text: 'What the alerts are worth in money protected and analyst time, and how the outputs map to reporting duties.',
    },
    {
      id: 'live', optional: true, target: '#liveBtn', targetText: 'Live', dur: 4,
      title: 'Live stream',
      text: 'Live streams new transactions into the graph and scores them as they arrive.',
    },
    {
      id: 'csv', target: '.csvrow', dur: 4,
      title: 'Load your own CSV',
      text: 'Score your own transaction file in this browser; nothing is uploaded. The sample file reproduces the built-in numbers exactly.',
    },
    {
      id: 'done', target: '#tourBtn', dur: 4,
      title: 'Back to the default view',
      text: 'Everything is reset to where you started: seed 2029, threshold 50, Consortium, Rules + GNN. Replay the tour any time from here.',
      before: (c) => c.restore(),
    },
  ];

  const totalSeconds = (steps) => (steps || STEPS).reduce((t, s) => t + (+s.dur || 0), 0);

  // structural checks, shared by the Node test
  function validate(steps) {
    steps = steps || STEPS;
    const errors = [];
    const ids = new Set();
    steps.forEach((s, i) => {
      const at = `step ${i} (${s && s.id})`;
      if (!s || typeof s !== 'object') { errors.push(`${at}: not an object`); return; }
      if (typeof s.id !== 'string' || !s.id) errors.push(`${at}: missing id`);
      else if (ids.has(s.id)) errors.push(`${at}: duplicate id`); else ids.add(s.id);
      if (typeof s.title !== 'string' || !s.title.trim()) errors.push(`${at}: missing title`);
      if (typeof s.text !== 'string' || !s.text.trim()) errors.push(`${at}: missing text`);
      if (typeof s.target !== 'string' || !s.target.trim()) errors.push(`${at}: target must be a selector string`);
      if (s.also != null && (!Array.isArray(s.also) || s.also.some((x) => typeof x !== 'string' || !x.trim()))) errors.push(`${at}: also must be an array of selector strings`);
      if (s.targetText != null && typeof s.targetText !== 'string') errors.push(`${at}: targetText must be a string`);
      if (typeof s.dur !== 'number' || !(s.dur >= 3 && s.dur <= 12)) errors.push(`${at}: dur must be 3-12 s`);
      if (s.before != null && typeof s.before !== 'function') errors.push(`${at}: before must be a function`);
      if (s.after != null && typeof s.after !== 'function') errors.push(`${at}: after must be a function`);
    });
    const total = totalSeconds(steps);
    if (total < 80 || total > 100) errors.push(`durations sum to ${total} s (want 80-100)`);
    return { ok: !errors.length, errors, total };
  }

  // ---------- pure layout helpers ----------
  const overlapArea = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  function clipRect(r, vw, vh) {
    const x = Math.max(0, r.x), y = Math.max(0, r.y);
    const w = Math.min(vw, r.x + r.w) - x, h = Math.min(vh, r.y + r.h) - y;
    return w > 0 && h > 0 ? { x, y, w, h } : null;
  }
  // Card position next to the target: right, left, below, above; then the viewport corner nearest the
  // target with the least overlap on any highlighted area. Always stays inside the viewport.
  function place(target, holes, cw, ch, vw, vh, gap, pad) {
    gap = gap == null ? 12 : gap; pad = pad == null ? 8 : pad;
    holes = holes && holes.length ? holes : [target];
    const clampX = (x) => Math.max(pad, Math.min(vw - pad - cw, x));
    const clampY = (y) => Math.max(pad, Math.min(vh - pad - ch, y));
    const fits = (x, y) => x >= pad - 0.5 && y >= pad - 0.5 && x + cw <= vw - pad + 0.5 && y + ch <= vh - pad + 0.5;
    const cover = (x, y) => holes.reduce((t, h) => t + overlapArea({ x, y, w: cw, h: ch }, h), 0);
    const t = target;
    const sides = [
      ['right', t.x + t.w + gap, clampY(t.y)],
      ['left', t.x - gap - cw, clampY(t.y)],
      ['below', clampX(t.x), t.y + t.h + gap],
      ['above', clampX(t.x), t.y - gap - ch],
    ];
    for (const [side, x, y] of sides) if (fits(x, y) && cover(x, y) === 0) return { x, y, side };
    const cx = t.x + t.w / 2, cy = t.y + t.h / 2;
    const options = sides.filter(([, x, y]) => fits(x, y)).concat([
      ['corner', pad, pad], ['corner', vw - pad - cw, pad], ['corner', pad, vh - pad - ch], ['corner', vw - pad - cw, vh - pad - ch],
    ]);
    let best = null;
    for (const [side, x0, y0] of options) {
      const x = clampX(x0), y = clampY(y0);
      const own = overlapArea({ x, y, w: cw, h: ch }, t);
      const score = own * 4 + cover(x, y) + Math.hypot(x + cw / 2 - cx, y + ch / 2 - cy) * 0.01;
      if (!best || score < best.score) best = { x, y, side, score };
    }
    return { x: best.x, y: best.y, side: best.side };
  }

  // ---------- browser engine ----------
  const HAS_DOM = typeof window !== 'undefined' && typeof document !== 'undefined';
  const q = (s) => { try { return document.querySelector(s); } catch (e) { return null; } };
  const reducedMotion = () => !!((window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) || (document.body && document.body.classList.contains('reduce')));
  const NARROW = 760;
  const SVGNS = 'http://www.w3.org/2000/svg';

  const T = { active: false, token: 0, i: -1, t: 0, started: -1, shown: false, paused: false, busy: false, dirty: false, steps: STEPS, snap: null, ui: null, raf: 0, last: 0, sig: '', el: null, prog: -1 };

  function safe(fn) { try { const r = fn(); if (r && typeof r.catch === 'function') r.catch((e) => console.warn('tour:', e)); return r; } catch (e) { console.warn('tour:', e); return null; } }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  function waitFor(sel, ms) {
    return new Promise((res) => {
      const t0 = Date.now();
      (function poll() { const el = q(sel); if (el || Date.now() - t0 >= ms) res(el); else setTimeout(poll, 40); })();
    });
  }
  function clickTab(name) { const b = q(`.tabs button[data-tab="${name}"]`); if (b && !b.classList.contains('on')) b.click(); }
  function closeModals() {
    try { if (window.MuleSAR && window.MuleSAR.close) window.MuleSAR.close(); } catch (e) { /* none open */ }
    const m = q('#injectMenu'); if (m && !m.hidden) { const b = q('#injectMore'); if (b) b.click(); }
  }

  const ctx = {
    state: {},
    $: q,
    wait, waitFor, closeModals,
    tab: clickTab,
    reveal(sel) { const el = q(sel); if (el) safe(() => reveal(el)); return !!el; },
    // click an element; with onlyIfOff, skip segment buttons that are already on
    click(sel, onlyIfOff) { const el = q(sel); if (!el) return false; if (onlyIfOff && el.classList.contains('on')) return true; el.click(); return true; },
    pressed(sel) { const el = q(sel); return !!el && el.getAttribute('aria-pressed') === 'true'; },
    onValue(seg, key) { const b = q(`${seg} button.on`); return b ? b.dataset[key] : null; },
    restore() { restoreApp(T.snap); T.dirty = false; },
  };

  // ---------- snapshot / restore of the page state ----------
  function snapshot() {
    const panels = {};
    ['#tab-metrics', '#tab-inspect', '#tab-clusters', '#tab-alerts', '#tab-about', '#stream'].forEach((s) => { const el = q(s); if (el) panels[s] = el.scrollTop; });
    const boxes = {};
    document.querySelectorAll('details.box[data-box]').forEach((d) => { boxes[d.dataset.box] = d.open; });
    const tabBtn = q('.tabs button.on');
    return {
      seed: (q('#seed') || {}).value || '2029',
      th: (q('#th') || {}).value || '50',
      scope: ctx.onValue('#scopeSeg', 'scope') || 'consortium',
      model: ctx.onValue('#modelSeg', 'model') || 'gnn',
      bankView: ctx.pressed('#bankViewBtn'),
      tab: tabBtn ? tabBtn.dataset.tab : 'metrics',
      secs: [...document.querySelectorAll('details.sec')].map((d) => [d, d.open]),
      boxes, panels,
    };
  }
  function restoreApp(snap) {
    if (!snap) return;
    closeModals();
    if (ctx.pressed('#bankViewBtn') !== snap.bankView) ctx.click('#bankViewBtn');
    const th = q('#th');
    if (th && th.value !== snap.th) { th.value = snap.th; th.dispatchEvent(new Event('input', { bubbles: true })); const tv = q('#thVal'); if (tv) tv.textContent = snap.th; }
    ctx.click(`#scopeSeg [data-scope="${snap.scope}"]`, true);
    ctx.click(`#modelSeg [data-model="${snap.model}"]`, true);
    // reload the dataset last, so injected rings are gone and every number is back to its start value
    const seed = q('#seed');
    if (seed) { seed.value = snap.seed; seed.dispatchEvent(new Event('change', { bubbles: true })); }
    const toastEl = q('#toast'); if (toastEl) toastEl.classList.remove('show');
    snap.secs.forEach(([d, open]) => { if (d.isConnected && d.open !== open) d.open = open; });
    document.querySelectorAll('details.box[data-box]').forEach((d) => { const k = d.dataset.box; if (k in snap.boxes && d.open !== snap.boxes[k]) d.open = snap.boxes[k]; });
    clickTab(snap.tab);
    const scroll = () => Object.entries(snap.panels).forEach(([s, top]) => { const el = q(s); if (el) el.scrollTop = top; });
    scroll(); requestAnimationFrame(scroll);
  }

  // ---------- target resolution and reveal ----------
  function resolve(s) {
    let el = q(s.target);
    if (!el && s.targetText) {
      const re = new RegExp('^\\s*' + s.targetText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i');
      el = [...document.querySelectorAll('button')].find((b) => !b.closest('.tour-card') && re.test(b.textContent || '')) || null;
    }
    return el;
  }
  function scrollParent(el) {
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const oy = getComputedStyle(p).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight + 1) return p;
    }
    return null;
  }
  function reveal(el) {
    const panel = el.closest && el.closest('.panel');
    if (panel && panel.id && panel.id.indexOf('tab-') === 0 && !panel.classList.contains('on')) clickTab(panel.id.slice(4));
    for (let p = el; p && p !== document.body; p = p.parentElement) if (p.tagName === 'DETAILS' && !p.open) p.open = true;
    const behavior = reducedMotion() ? 'auto' : 'smooth';
    const sp = scrollParent(el);
    if (sp) {
      const pr = sp.getBoundingClientRect(), er = el.getBoundingClientRect();
      if (er.top < pr.top + 4 || er.bottom > pr.bottom - 4) {
        const top = sp.scrollTop + (er.top - pr.top) - 8;
        if (sp.scrollTo) sp.scrollTo({ top, behavior }); else sp.scrollTop = top;
      }
    }
    const r = el.getBoundingClientRect(), vh = window.innerHeight;
    const sheet = window.innerWidth < NARROW ? 200 : 0;
    if (r.top < 0 || r.top > vh - sheet - 40) { try { el.scrollIntoView({ block: 'center', behavior }); } catch (e) { el.scrollIntoView(); } }
  }

  // ---------- UI ----------
  function buildUI() {
    const ov = document.createElement('div');
    ov.className = 'tour-ov';
    ov.setAttribute('aria-hidden', 'true');
    const svg = document.createElementNS(SVGNS, 'svg');
    const defs = document.createElementNS(SVGNS, 'defs');
    const mask = document.createElementNS(SVGNS, 'mask');
    mask.setAttribute('id', 'tour-mask');
    const full = document.createElementNS(SVGNS, 'rect');
    ['x', 'y'].forEach((a) => full.setAttribute(a, '0'));
    full.setAttribute('width', '100%'); full.setAttribute('height', '100%'); full.setAttribute('fill', '#fff');
    const holes = document.createElementNS(SVGNS, 'g');
    mask.append(full, holes); defs.appendChild(mask);
    const dim = document.createElementNS(SVGNS, 'rect');
    dim.setAttribute('width', '100%'); dim.setAttribute('height', '100%'); dim.setAttribute('class', 'tour-dim'); dim.setAttribute('mask', 'url(#tour-mask)');
    const ring = document.createElementNS(SVGNS, 'rect');
    ring.setAttribute('class', 'tour-ring'); ring.setAttribute('rx', '4');
    svg.append(defs, dim, ring); ov.appendChild(svg);
    ov.addEventListener('mousedown', (e) => e.preventDefault());

    const card = document.createElement('div');
    card.className = 'tour-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Guided tour');
    card.innerHTML = `<div class="tour-top"><span class="tour-n"></span><button type="button" class="tour-x" data-a="exit" aria-label="Exit tour" title="Exit (Esc)">×</button></div>
      <h4 class="tour-t"></h4><p class="tour-p" aria-live="polite"></p>
      <div class="tour-bar" role="progressbar" aria-label="Tour progress" aria-valuemin="0" aria-valuemax="100"><i></i></div>
      <div class="tour-ctl"><button type="button" data-a="back" title="Back (Left arrow)">Back</button><button type="button" data-a="pause" title="Pause (Space)">Pause</button><button type="button" class="pri" data-a="next" title="Next (Right arrow)">Next</button></div>
      <div class="tour-keys">← → step · Space pause · Esc exit</div>`;
    card.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-a]');
      if (!b) return;
      const a = b.dataset.a;
      if (a === 'next') next(); else if (a === 'back') back(); else if (a === 'pause') togglePause(); else if (a === 'exit') stop();
    });
    if (reducedMotion()) card.classList.add('rm');
    document.body.append(ov, card);
    return { ov, svg, holes, ring, card, n: card.querySelector('.tour-n'), title: card.querySelector('.tour-t'), text: card.querySelector('.tour-p'), bar: card.querySelector('.tour-bar i'), barWrap: card.querySelector('.tour-bar'), pause: card.querySelector('[data-a="pause"]'), nextBtn: card.querySelector('[data-a="next"]'), backBtn: card.querySelector('[data-a="back"]') };
  }

  function rectOf(el, vw, vh, pad) {
    if (!el || !el.isConnected) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return null;
    return clipRect({ x: r.left - pad, y: r.top - pad, w: r.width + pad * 2, h: r.height + pad * 2 }, vw, vh);
  }

  function layout() {
    const ui = T.ui; if (!ui) return;
    const s = T.steps[T.i];
    const vw = window.innerWidth, vh = window.innerHeight;
    const narrow = vw < NARROW;
    let primary = null;
    const holes = [];
    if (T.shown && s) {
      if (!T.el || !T.el.isConnected) T.el = resolve(s);
      primary = rectOf(T.el, vw, vh, 4);
      if (primary) holes.push(primary);
      for (const sel of s.also || []) { const r = rectOf(q(sel), vw, vh, 4); if (r) holes.push(r); }
    }
    const cw = ui.card.offsetWidth, ch = ui.card.offsetHeight;
    const sig = [vw, vh, cw, ch, narrow ? 1 : 0, T.i, T.shown ? 1 : 0].concat(holes.map((h) => `${h.x | 0},${h.y | 0},${h.w | 0},${h.h | 0}`)).join('|');
    if (sig === T.sig) return;
    T.sig = sig;
    while (ui.holes.firstChild) ui.holes.removeChild(ui.holes.firstChild);
    for (const h of holes) {
      const r = document.createElementNS(SVGNS, 'rect');
      r.setAttribute('x', h.x); r.setAttribute('y', h.y); r.setAttribute('width', h.w); r.setAttribute('height', h.h); r.setAttribute('rx', '4'); r.setAttribute('fill', '#000');
      ui.holes.appendChild(r);
    }
    if (primary) { ui.ring.setAttribute('x', primary.x); ui.ring.setAttribute('y', primary.y); ui.ring.setAttribute('width', primary.w); ui.ring.setAttribute('height', primary.h); ui.ring.style.display = ''; }
    else ui.ring.style.display = 'none';
    ui.card.classList.toggle('sheet', narrow);
    if (narrow) { ui.card.style.left = ''; ui.card.style.top = ''; return; }
    const p = primary ? place(primary, holes, cw, ch, vw, vh) : { x: Math.max(8, (vw - cw) / 2), y: Math.max(8, vh - ch - 24) };
    ui.card.style.left = Math.round(p.x) + 'px';
    ui.card.style.top = Math.round(p.y) + 'px';
  }

  function renderProgress() {
    const ui = T.ui; if (!ui) return;
    const n = T.steps.length, s = T.steps[T.i];
    const frac = !s ? 0 : reducedMotion() ? (T.i + 1) / n : (T.i + (T.shown ? Math.min(1, T.t / s.dur) : 0)) / n;
    const pc = Math.round(frac * 1000) / 10;
    if (pc === T.prog) return;
    T.prog = pc;
    ui.bar.style.width = pc + '%';
    ui.barWrap.setAttribute('aria-valuenow', Math.round(pc));
  }

  function renderCard(s) {
    const ui = T.ui;
    const n = T.steps.length;
    ui.n.textContent = `${String(T.i + 1).padStart(2, '0')} / ${n}${T.paused ? ' · paused' : ''}`;
    ui.title.textContent = s.title;
    ui.text.textContent = s.text;
    ui.nextBtn.textContent = T.i >= n - 1 ? 'Finish' : 'Next';
    ui.backBtn.disabled = T.i <= 0;
    ui.pause.textContent = T.paused ? 'Resume' : 'Pause';
    ui.pause.setAttribute('aria-pressed', T.paused ? 'true' : 'false');
  }

  function frame() { return new Promise((r) => requestAnimationFrame(() => r())); }

  async function go(i, dir) {
    if (!T.active) return;
    const token = ++T.token;
    if (T.started >= 0) { const prev = T.steps[T.started]; T.started = -1; if (prev && prev.after) safe(() => prev.after(ctx, dir)); }
    T.shown = false; T.el = null;
    if (i < 0) { i = 0; dir = 'next'; }
    if (i >= T.steps.length) { finish(); return; }
    T.i = i; T.t = 0; T.busy = true; T.sig = '';
    const s = T.steps[i];
    T.started = i;
    T.dirty = true;
    if (s.before) {
      const r = safe(() => s.before(ctx));
      if (r && typeof r.then === 'function') await Promise.race([r.catch(() => {}), wait(3000)]);
    }
    if (token !== T.token || !T.active) return;
    let el = resolve(s);
    if (el) { safe(() => reveal(el)); await frame(); el = resolve(s); }
    if (token !== T.token || !T.active) return;
    const r = el && el.getBoundingClientRect();
    if (!el || !r || r.width < 1 || r.height < 1) { T.busy = false; go(dir === 'back' ? i - 1 : i + 1, dir); return; }
    T.el = el; T.shown = true; T.busy = false;
    renderCard(s);
    T.prog = -1; renderProgress();
    layout();
    const ae = document.activeElement;
    if (!ae || !T.ui.card.contains(ae)) { try { T.ui.nextBtn.focus({ preventScroll: true }); } catch (e) { T.ui.nextBtn.focus(); } }
  }

  function loop(now) {
    if (!T.active) return;
    const dt = Math.min(0.1, Math.max(0, (now - T.last) / 1000));
    T.last = now;
    if (T.shown && !T.paused && !T.busy) {
      T.t += dt;
      const s = T.steps[T.i];
      if (s && T.t >= s.dur) go(T.i + 1, 'next');
    }
    layout();
    renderProgress();
    T.raf = requestAnimationFrame(loop);
  }

  function onKey(e) {
    if (!T.active) return;
    const k = e.key;
    if (e.type === 'keyup') { if (k === ' ' || k === 'Spacebar') { e.preventDefault(); e.stopPropagation(); } return; }
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (k === 'ArrowRight') next();
    else if (k === 'ArrowLeft') back();
    else if (k === ' ' || k === 'Spacebar') togglePause();
    else if (k === 'Escape' || k === 'Esc') stop();
    else return;
    e.preventDefault(); e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  }

  function next() { if (T.active) go(T.i + 1, 'next'); }
  function back() { if (T.active && T.i > 0) go(T.i - 1, 'back'); }
  function togglePause() {
    if (!T.active) return;
    T.paused = !T.paused;
    const s = T.steps[T.i];
    if (s && T.shown) renderCard(s);
  }
  function finish() { stop(); }

  function teardownUI() {
    if (T.raf) cancelAnimationFrame(T.raf);
    T.raf = 0;
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('keyup', onKey, true);
    if (T.ui) { T.ui.ov.remove(); T.ui.card.remove(); T.ui = null; }
    document.documentElement.classList.remove('touring');
  }

  function stop() {
    if (!T.active) return;
    T.token++;
    if (T.started >= 0) { const s = T.steps[T.started]; T.started = -1; if (s && s.after) safe(() => s.after(ctx, 'exit')); }
    T.active = false; T.shown = false;
    teardownUI();
    if (T.dirty) safe(() => restoreApp(T.snap));
    T.dirty = false;
    const b = q('#tourBtn'); if (b) { b.setAttribute('aria-pressed', 'false'); try { b.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
  }

  // the app has finished its first scoring pass once the stream and ticker are filled
  const appReady = () => !!(q('#tickerTrack span') && q('#stream .srow, #stream .empty'));
  function whenReady(ms) {
    return new Promise((res) => {
      const t0 = Date.now();
      (function poll() { if (appReady()) res(true); else if (Date.now() - t0 > ms) res(false); else setTimeout(poll, 150); })();
    });
  }

  let starting = false;
  async function start(opts) {
    if (!HAS_DOM || T.active || starting) return false;
    starting = true;
    const ok = await whenReady(20000);
    starting = false;
    if (!ok || T.active) return false;
    T.steps = (opts && opts.steps) || STEPS;
    T.snap = snapshot();
    ctx.state = {};
    T.active = true; T.paused = false; T.dirty = false; T.i = -1; T.started = -1; T.sig = ''; T.prog = -1;
    closeModals();
    T.ui = buildUI();
    document.documentElement.classList.add('touring');
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    const b = q('#tourBtn'); if (b) b.setAttribute('aria-pressed', 'true');
    T.last = performance.now();
    T.raf = requestAnimationFrame(loop);
    go(Math.max(0, Math.min(T.steps.length - 1, (opts && opts.startAt) || 0)), 'next');
    return true;
  }

  function init() {
    const b = q('#tourBtn');
    if (b) b.addEventListener('click', () => (T.active ? stop() : start()));
    let auto = false;
    try { auto = new URLSearchParams(window.location.search).get('tour') === '1'; } catch (e) { auto = false; }
    if (auto) start();
  }
  if (HAS_DOM) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else setTimeout(init, 0);
  }

  return {
    STEPS, validate, totalSeconds, place, clipRect, overlapArea,
    start, stop, next, back, pause: togglePause,
    get active() { return T.active; },
  };
});
