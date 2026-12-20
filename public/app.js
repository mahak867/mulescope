/* MuleScope UI — canvas force graph + analyst panels. */
(function () {
  'use strict';
  const E = window.MuleEngine;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const inr = (x) => '₹' + Math.round(x).toLocaleString('en-IN');
  const inrShort = (x) => x >= 1e7 ? '₹' + (x / 1e7).toFixed(2) + ' Cr' : x >= 1e5 ? '₹' + (x / 1e5).toFixed(1) + ' L' : inr(x);
  const pct = (x) => (x * 100).toFixed(1) + '%';
  const when = (t) => { const d = Math.floor(t / 24) + 1, h = Math.floor(t % 24), m = Math.floor((t % 1) * 60); return `D${d} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`; };
  const COLORS = { slate: '#2b3445', red: '#ff4d5e', amber: '#ffb020', violet: '#b18cff', teal: '#36c5d6', green: '#3ddc97', accent: '#4cc2e6' };
  const TYPO_COLOR = { 'Round-tripping loop': '#b18cff', 'Structuring / smurfing': '#ffb020', 'Collector fan-out': '#ff4d5e', 'Cross-bank layering': '#ff7a45', 'Pass-through network': '#ff6b81' };
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const HUB_KINDS = new Set(['merchant', 'biller', 'payroll', 'business']);
  const RING_TYPES = ['collector', 'layering', 'smurf', 'cycle'];

  const S = {
    seed: 2029, th: 50, scope: 'consortium', view: 'risk', model: 'gnn', models: null,
    data: null, res: null, other: null, selected: null, focus: null, focusLabel: '',
    pulse: new Map(), injectCount: 0, motion: !reduceMotion, magnet: !reduceMotion, hover: null, bankView: null, bv: null, copilot: null,
  };

  // ---------- data / scoring ----------
  function load(seed) {
    S.seed = seed; S.csv = null; S.injectCount = 0; S.trail = null;
    S.data = E.generate({ seed });
    S.selected = null; S.focus = null; S.copilot = null; S.pulse.clear();
    S.rt = null; rtSync();
    rescore();
    auditFreezeBase();
    buildGraph(true);
    renderAll();
  }
  // GNN weights for the active scoring mode (Hardened uses its own consortium model; a single bank keeps gnn-bank)
  function gnnFor(scope) {
    if (!S.models || S.model === 'rules') return null;
    return window.MuleHardened ? window.MuleHardened.pickModel(S.models, S.model, scope).model : S.models[scope];
  }
  function rescore() {
    if (S.live) liveExit(true); // any rescoring control ends the live stream first
    const t0 = performance.now();
    const useGnn = S.model !== 'rules' && S.models;
    const opt = (scope) => { const g = gnnFor(scope); return g ? { gnn: g } : {}; };
    const note = document.getElementById('modelNote');
    if (note) note.hidden = !(S.model === 'hardened' && S.scope === 'bank');
    S.res = E.run(S.data, S.th, S.scope, opt(S.scope));
    S.lastMs = performance.now() - t0;
    const otherScope = S.scope === 'bank' ? 'consortium' : 'bank';
    S.other = E.run(S.data, S.th, otherScope, opt(otherScope));
    S.alt = S.models ? E.run(S.data, S.th, S.scope, useGnn ? {} : { gnn: S.models[S.scope] }) : null;
  }

  // ---------- graph ----------
  const canvas = $('#graph');
  const ctx = canvas.getContext('2d');
  let W = 0, H = 0, DPR = 1, transform = d3.zoomIdentity;
  const COARSE = window.matchMedia('(pointer: coarse)').matches; // touch screens get a bigger tap target
  const NARROW = window.matchMedia('(max-width: 900px)');
  let nodes = [], links = [], nodeById = new Map(), adj = new Map(), sim = null;

  function resize() {
    const r = canvas.getBoundingClientRect();
    DPR = Math.min(window.devicePixelRatio || 1, 2); // cap: 3x phones draw 2.25x the pixels for no visible gain
    W = r.width; H = r.height;
    canvas.width = W * DPR; canvas.height = H * DPR;
  }

  function buildGraph(fresh) {
    const prev = fresh ? new Map() : new Map(nodes.map((n) => [n.id, n]));
    const vol = new Map();
    const pair = new Map();
    for (const x of S.data.txns) {
      const a = S.data.byId.get(x.src), b = S.data.byId.get(x.dst);
      vol.set(x.src, (vol.get(x.src) || 0) + x.amt); vol.set(x.dst, (vol.get(x.dst) || 0) + x.amt);
      if (a.system || b.system) continue;
      const k = x.src < x.dst ? x.src + '|' + x.dst : x.dst + '|' + x.src;
      let p = pair.get(k);
      if (!p) { p = { source: x.src, target: x.dst, amt: 0, n: 0, dirs: new Set(), cross: a.bank !== b.bank, times: [] }; pair.set(k, p); }
      p.amt += x.amt; p.n++; p.dirs.add(x.src); p.times.push(x.t);
    }
    nodes = S.data.accounts.filter((a) => !a.system).map((a) => {
      const old = prev.get(a.id);
      const v = vol.get(a.id) || 1000;
      const n = { id: a.id, a, vol: v, r: 1.6 + Math.max(0, Math.log10(v) - 3) * 1.15 };
      if (old) { n.x = old.x; n.y = old.y; n.vx = old.vx; n.vy = old.vy; }
      else if (!fresh) { n.x = (Math.random() - 0.5) * 60; n.y = (Math.random() - 0.5) * 60; }
      return n;
    });
    nodeById = new Map(nodes.map((n) => [n.id, n]));
    links = [...pair.values()];
    for (const l of links) l.times.sort((p, q) => p - q);
    adj = new Map(nodes.map((n) => [n.id, new Set()]));
    for (const l of links) { adj.get(l.source).add(l.target); adj.get(l.target).add(l.source); }

    if (sim) sim.stop();
    sim = d3.forceSimulation(nodes)
      .force('link', d3.forceLink(links).id((d) => d.id).distance((l) => (l.amt / l.n >= 10000 ? (isFlagged(l.source) && isFlagged(l.target) ? 24 : 16) : 46)).strength((l) => (l.amt / l.n >= 10000 ? 0.7 : 0.025)))
      .force('charge', d3.forceManyBody().strength(-16).distanceMax(260))
      .force('x', d3.forceX(0).strength((d) => (isFlagged(d) ? 0 : 0.05)))
      .force('y', d3.forceY(0).strength((d) => (isFlagged(d) ? 0 : 0.05)))
      .force('radial', d3.forceRadial((d) => (isFlagged(d) ? 340 : 0), 0, 0).strength((d) => (isFlagged(d) ? 0.09 : 0)))
      .force('collide', d3.forceCollide((d) => (isFlagged(d) ? d.r * 0.85 + 7 : d.r + 1)).iterations(2))
      .alphaDecay(0.03)
      .stop();
    if (fresh) { for (let i = 0; i < 220; i++) sim.tick(); }
    sim.alpha(fresh ? 0.25 : 0.5).restart();
    if (fresh) fitTo(nodes, 0, true);
    pulseKey = '';
  }

  // layout only: alerts drift to an outer orbit so mule clusters separate from the legitimate economy
  const isFlagged = (d) => S.res.flagged.has(d.id);
  function relayout() {
    if (!sim) return;
    for (const f of ['x', 'y', 'radial']) { const fo = sim.force(f); fo.strength(fo.strength()); }
    sim.alpha(0.4).restart();
  }

  // live stream: an alert is what the stream raised (warm-up holds stay on the watchlist)
  const isAlert = (s) => (S.live ? S.res.flagged.has(s.id) : s.score >= S.th);
  function nodeColor(n) {
    const s = S.res.scores.get(n.id);
    const flagged = isAlert(s);
    if (S.view === 'outcome') {
      const lab = n.a.label;
      if (lab && flagged) return COLORS.red;
      if (!lab && flagged) return COLORS.amber;
      if (lab && !flagged) return COLORS.violet;
      return COLORS.slate;
    }
    if (flagged) return d3.interpolateRgb('#ff8a3d', '#ff2d55')((s.score - S.th) / Math.max(1, 100 - S.th));
    if (s.score >= S.th - 15) return '#8a6a3a';
    return COLORS.slate;
  }

  // ---------- renderer: recessed micro-nodes, cluster halos, flow pulses ----------
  let dash = 0, pulseEdges = [], pulseKey = '';
  function pickPulseEdges() {
    const key = S.res.flagged.size + '|' + S.scope + '|' + links.length + '|' + S.th + '|' + S.model + '|' + (S.bankView || '') + (S.live ? '|L' + S.live.T : '');
    if (key === pulseKey) return pulseEdges;
    pulseKey = key;
    const flagged = S.res.flagged, bankScope = S.scope === 'bank';
    const cand = [];
    for (const l of links) {
      if (cutLink(l) || lvHide(l)) continue;
      const risky = flagged.has(l.source.id) && flagged.has(l.target.id);
      const fast = l.amt / l.n >= 10000;
      if (!(risky || (fast && l.cross))) continue;
      cand.push({ l, risky, w: (risky ? 1e9 : 0) + l.amt, speed: 0.12 + Math.min(0.35, Math.log10(l.amt / l.n) / 18), off: Math.random() });
    }
    cand.sort((a, b) => b.w - a.w);
    pulseEdges = cand.slice(0, 420);
    return pulseEdges;
  }
  // privacy proof: what one bank sees on its own (other banks' accounts masked, links into them severed)
  const masked = (n) => S.bv && !S.bv.visibleIds.has(n.id);
  function cutLink(l) { return (S.scope === 'bank' && l.cross) || (S.bv && (masked(l.source) || masked(l.target))); }
  // live stream: links and accounts not yet seen at the simulated clock stay hidden or dimmed
  const lvHide = (l) => S.live && l.times[0] > S.live.t;
  const lvUnseen = (n) => S.live && !S.live.isSeen(n.id);
  function drawR(n, isF) {
    const base = isF ? n.r * 0.85 + 1.6 : 0.8 + Math.max(0, n.r - 1.6) * 0.42;
    const k = transform.k;
    const r = k > 1 ? base * Math.pow(k, -0.6) : base; // screen size grows only as k^0.4 when zoomed in
    return OR.on ? r * (n.ps || 1) : r; // orbit: perspective scale, back hemisphere slightly smaller
  }
  const zs = () => (transform.k > 1 ? Math.pow(transform.k, -0.6) : 1); // same damping for halo padding
  // edge endpoints: every drawn edge stops at the rim of a visible node, with an arrowhead on the receiving side
  const endR = (n) => Math.max(drawR(n, S.res.flagged.has(n.id)), 3 * zs());
  function rimSeg(a, b, gap) {
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
    const ra = endR(a) + gap, rb = endR(b) + gap;
    if (!(d > ra + rb)) return null;
    const ux = dx / d, uy = dy / d;
    return { x0: a.x + ux * ra, y0: a.y + uy * ra, x1: b.x - ux * rb, y1: b.y - uy * rb, ux, uy };
  }
  function arrowHead(x, y, ux, uy, sz) {
    const w = sz * 0.55;
    ctx.moveTo(x, y);
    ctx.lineTo(x - ux * sz - uy * w, y - uy * sz + ux * w);
    ctx.lineTo(x - ux * sz + uy * w, y - uy * sz - ux * w);
    ctx.closePath();
  }
  // one edge with clean ends: line trimmed to both rims, arrowheads where money arrives
  function flowEdge(l, stroke, width, dashed) {
    const fwd = l.dirs.has(l.source.id), both = l.dirs.size > 1;
    const a = fwd ? l.source : l.target, b = fwd ? l.target : l.source;
    const g = rimSeg(a, b, 0.8 * zs());
    if (!g) return;
    const k = transform.k, sz = Math.min(7, 3.6 + width * k) * zs();
    ctx.beginPath(); ctx.moveTo(g.x0, g.y0); ctx.lineTo(g.x1 - g.ux * sz * 0.6, g.y1 - g.uy * sz * 0.6);
    if (dashed) { ctx.setLineDash([4 / k, 4 / k]); ctx.lineDashOffset = -dash / k; }
    ctx.strokeStyle = stroke; ctx.lineWidth = width / k; ctx.stroke();
    if (dashed) ctx.setLineDash([]);
    ctx.beginPath(); arrowHead(g.x1, g.y1, g.ux, g.uy, sz);
    if (both) arrowHead(g.x0, g.y0, -g.ux, -g.uy, sz);
    ctx.fillStyle = stroke; ctx.fill();
  }

  // magnetic cursor: purely visual per-node offsets (mx, my) on a damped spring; base layout positions are never changed
  const MAG = { sx: 0, sy: 0, on: false, R: 140, MAX: 20 };
  function magnetStep() {
    const k = transform.k, active = S.magnet && MAG.on;
    const wx = (MAG.sx - W / 2 - transform.x) / k, wy = (MAG.sy - H / 2 - transform.y) / k;
    const pulled = [];
    for (const n of nodes) {
      let tx = 0, ty = 0;
      if (active) {
        const dx = (wx - n.x) * k, dy = (wy - n.y) * k, d = Math.hypot(dx, dy);
        if (d < MAG.R && d > 0.5) {
          const fall = 1 - d / MAG.R;
          const pull = Math.min(MAG.MAX * fall * fall, d * 0.45);
          tx = (dx / d) * pull / k; ty = (dy / d) * pull / k;
          pulled.push({ n, d });
        }
      }
      if (n.mx === undefined) { n.mx = n.my = n.vx2 = n.vy2 = 0; }
      if (!tx && !ty && !n.mx && !n.my && !n.vx2 && !n.vy2) continue;
      n.vx2 = (n.vx2 + (tx - n.mx) * 0.14) * 0.74;
      n.vy2 = (n.vy2 + (ty - n.my) * 0.14) * 0.74;
      n.mx += n.vx2; n.my += n.vy2;
      if (!tx && !ty && Math.abs(n.mx) + Math.abs(n.vx2) + Math.abs(n.my) + Math.abs(n.vy2) < 0.01 / k) n.mx = n.my = n.vx2 = n.vy2 = 0;
    }
    pulled.sort((a, b) => a.d - b.d);
    return active ? { wx, wy, near: pulled.slice(0, 6) } : null;
  }
  // 360° orbit camera: purely visual. Each node gets a stable depth (z) from its detected cluster and risk;
  // the view rotates by yaw then pitch around the graph's centroid with a weak perspective that fades in from
  // zero, so yaw = pitch = 0 renders exactly the flat layout. Simulation positions are never changed.
  const OR = { yaw: 0, pitch: 0, vy: 0, vp: 0, drag: null, auto: false, mode: 'orbit', anim: null, on: false, order: [], backA: 1, zRes: null, zNodes: null, last: 0, suppress: false };
  const OR_D = 1400, OR_PMAX = (80 * Math.PI) / 180, OR_K = 0.006, OR_AUTO = 0.00012; // rad per px, rad per ms
  const wrapPi = (a) => { a %= 2 * Math.PI; if (a > Math.PI) a -= 2 * Math.PI; else if (a <= -Math.PI) a += 2 * Math.PI; return a; };
  const clampP = (p) => Math.max(-OR_PMAX, Math.min(OR_PMAX, p));
  function hash01(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967296; }
  function orbitDepths() {
    if (OR.zRes === S.res && OR.zNodes === nodes) return;
    OR.zRes = S.res; OR.zNodes = nodes;
    const level = new Map(), LV = [0, 2, -2, 1, -1]; // neighbouring clusters land on different depth layers
    let i = 0;
    for (const c of S.res.clusters) { if (c.size < 2) continue; const z = LV[i % LV.length] * 160; i++; for (const id of c.members) level.set(id, z); }
    for (const n of nodes) {
      const h = hash01(n.id) * 2 - 1;
      const lz = level.get(n.id);
      if (lz !== undefined) n.oz = lz + h * 12;
      else if (S.res.flagged.has(n.id)) n.oz = h * 120;
      else { const sc = S.res.scores.get(n.id); n.oz = h * 90 * (0.4 + 0.6 * (1 - (sc ? sc.score : 0) / 100)); }
    }
  }
  function orbitStep(now) {
    const dt = OR.last ? Math.min(64, now - OR.last) : 16;
    OR.last = now;
    if (OR.anim) {
      const t = Math.min(1, (now - OR.anim.t0) / OR.anim.ms), e = d3.easeCubicInOut(t);
      OR.yaw = OR.anim.y0 * (1 - e); OR.pitch = OR.anim.p0 * (1 - e);
      if (t >= 1) { OR.yaw = 0; OR.pitch = 0; OR.anim = null; }
      return;
    }
    if (OR.drag) return;
    if (OR.vy || OR.vp) {
      if (!S.motion || reduceMotion) OR.vy = OR.vp = 0;
      else {
        OR.yaw = wrapPi(OR.yaw + OR.vy * dt); OR.pitch = clampP(OR.pitch + OR.vp * dt);
        const damp = Math.pow(0.9, dt / 16); OR.vy *= damp; OR.vp *= damp;
        if (Math.abs(OR.vy) + Math.abs(OR.vp) < 2e-6) OR.vy = OR.vp = 0;
      }
    }
    if (OR.auto && S.motion) OR.yaw = wrapPi(OR.yaw + OR_AUTO * dt);
  }
  // projected positions go to n.qx/n.qy, depth to n.pz, size factor to n.ps, alpha factor to n.pa
  function project() {
    const yaw = wrapPi(OR.yaw), pitch = OR.pitch;
    if (!yaw && !pitch) { OR.on = false; return false; }
    orbitDepths();
    const w = Math.min(1, Math.max(Math.abs(yaw), Math.abs(pitch)) / 0.3);
    let cx = 0, cy = 0, m = 0;
    for (const n of nodes) { if (!Number.isFinite(n.x) || !Number.isFinite(n.y)) continue; cx += n.x; cy += n.y; m++; }
    if (m) { cx /= m; cy /= m; }
    const cyw = Math.cos(yaw), syw = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    for (const n of nodes) {
      const dx = n.x - cx, dy = n.y - cy, z = n.oz || 0;
      const x1 = dx * cyw + z * syw, z1 = -dx * syw + z * cyw;
      const y2 = dy * cp - z1 * sp, z2 = dy * sp + z1 * cp;
      const f = Math.max(0.55, Math.min(1.6, 1 + (w * z2) / OR_D));
      n.qx = cx + x1 * f; n.qy = cy + y2 * f; n.pz = z2;
      const back = w * Math.min(1, Math.max(0, -z2 / 360));
      n.ps = f * (1 - 0.15 * back); n.pa = 1 - 0.45 * back;
    }
    OR.order = nodes.slice().sort((a, b) => a.pz - b.pz); // back to front
    OR.backA = 1 - 0.5 * w;
    OR.on = true;
    return true;
  }
  // batched edge strokes: in orbit, the back hemisphere is stroked first and dimmer
  function edgePasses(fn) {
    if (!OR.on) { fn(null); return; }
    const ga = ctx.globalAlpha;
    ctx.globalAlpha = ga * OR.backA; fn((l) => l.source.pz + l.target.pz < 0);
    ctx.globalAlpha = ga; fn((l) => !(l.source.pz + l.target.pz < 0));
  }
  function findRendered(x, y, rad) {
    let best = null, bd = rad * rad;
    const proj = OR.on;
    for (const n of nodes) {
      if (masked(n) || lvUnseen(n)) continue;
      const px = proj && n.px != null ? n.px : n.x + (n.mx || 0), py = proj && n.py != null ? n.py : n.y + (n.my || 0);
      const dx = px - x, dy = py - y, d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = n; }
    }
    return best;
  }
  // orbit lock: in Orbit mode the orb's centre stays in the middle of the view. Wheel and pinch change only the
  // scale (the cursor position is ignored) and dragging only rotates the orb on its own axis. Selecting an
  // account frees the camera to frame it; clearing the selection glides back to the centre.
  const CAM = { x: null, y: null, last: 0 };
  function orbitLock(now) {
    const dt = CAM.last ? Math.min(64, now - CAM.last) : 16;
    CAM.last = now;
    if (OR.mode !== 'orbit' || S.focus) { CAM.x = null; return; }
    let cx = 0, cy = 0, m = 0;
    for (const n of nodes) { if (Number.isFinite(n.x) && Number.isFinite(n.y)) { cx += n.x; cy += n.y; m++; } }
    if (!m) return;
    const k = transform.k, tx = -(cx / m) * k, ty = -(cy / m) * k;
    if (CAM.x == null) { CAM.x = transform.x; CAM.y = transform.y; }
    const a = reduceMotion ? 1 : 1 - Math.pow(0.8, dt / 16);
    CAM.x += (tx - CAM.x) * a; CAM.y += (ty - CAM.y) * a;
    if (Math.abs(tx - CAM.x) + Math.abs(ty - CAM.y) < 0.5) { CAM.x = tx; CAM.y = ty; }
    transform = d3.zoomIdentity.translate(CAM.x, CAM.y).scale(k);
    canvas.__zoom = transform; // keep d3.zoom's stored state in step, so the next wheel starts from here
  }
  function draw() {
    const now = performance.now();
    let swapped = false;
    try {
      orbitStep(now);
      orbitLock(now);
      if (project()) { for (const n of nodes) { n.rx = n.x; n.ry = n.y; n.x = n.qx; n.y = n.qy; } swapped = true; }
      const mag = magnetStep();
      for (const n of nodes) if (n.mx) { n.x += n.mx; n.y += n.my; }
      for (const n of nodes) { n.px = n.x; n.py = n.y; }
      try { drawFrame(now, mag); } finally { for (const n of nodes) if (n.mx) { n.x -= n.mx; n.y -= n.my; } }
    } finally {
      if (swapped) for (const n of nodes) { n.x = n.rx; n.y = n.ry; }
      requestAnimationFrame(draw);
    }
  }
  function drawFrame(now, mag) {
    if (S.motion) dash = (dash + 0.6) % 1000;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.translate(W / 2 + transform.x, H / 2 + transform.y);
    ctx.scale(transform.k, transform.k);
    const k = transform.k;
    const flagged = S.res.flagged;
    const focus = S.focus;
    const bankScope = S.scope === 'bank';

    // hairline background edges
    edgePasses((side) => {
      ctx.beginPath();
      for (const l of links) {
        if (side && !side(l)) continue;
        if (cutLink(l) || lvHide(l)) continue;
        if (focus && focus.has(l.source.id) && focus.has(l.target.id)) continue;
        if (flagged.has(l.source.id) && flagged.has(l.target.id)) continue;
        ctx.moveTo(l.source.x, l.source.y); ctx.lineTo(l.target.x, l.target.y);
      }
      ctx.strokeStyle = focus ? 'rgba(110,130,160,0.02)' : 'rgba(110,130,160,0.05)';
      ctx.lineWidth = 0.5 / k;
      ctx.stroke();
    });

    // cross-bank edges a single bank cannot see: ghost dashes
    if (bankScope || S.bv) {
      ctx.beginPath();
      for (const l of links) {
        const sev = S.bv ? (masked(l.source) !== masked(l.target)) && (flagged.has(l.source.id) || flagged.has(l.target.id)) : l.cross && flagged.has(l.source.id) && flagged.has(l.target.id);
        if (sev && !lvHide(l)) { ctx.moveTo(l.source.x, l.source.y); ctx.lineTo(l.target.x, l.target.y); }
      }
      ctx.setLineDash([3 / k, 5 / k]);
      ctx.strokeStyle = 'rgba(177,140,255,0.25)';
      ctx.lineWidth = 0.7 / k; ctx.stroke(); ctx.setLineDash([]);
    }

    // risky edges (between two alerts)
    edgePasses((side) => {
      ctx.beginPath();
      for (const l of links) {
        if (side && !side(l)) continue;
        if (cutLink(l) || lvHide(l)) continue;
        if (!(flagged.has(l.source.id) && flagged.has(l.target.id))) continue;
        if (focus && !(focus.has(l.source.id) && focus.has(l.target.id))) continue;
        const g = rimSeg(l.source, l.target, 0.5 * zs());
        if (g) { ctx.moveTo(g.x0, g.y0); ctx.lineTo(g.x1, g.y1); }
      }
      ctx.strokeStyle = focus ? 'rgba(255,77,94,0.12)' : 'rgba(255,77,94,0.32)';
      ctx.lineWidth = 0.8 / k; ctx.stroke();
    });

    // focused edges: moving dashes in the direction of money
    // hovering one account inside the focus set fades the edges that do not touch it
    const hv = S.hover;
    if (focus) {
      const hvIn = hv && focus.has(hv);
      for (const l of links) {
        if (!(focus.has(l.source.id) && focus.has(l.target.id))) continue;
        if (cutLink(l)) continue;
        const risky = flagged.has(l.source.id) && flagged.has(l.target.id);
        const touch = hvIn && (l.source.id === hv || l.target.id === hv);
        ctx.globalAlpha = hvIn && !touch ? 0.18 : 1;
        const col = risky ? 'rgba(255,77,94,0.9)' : touch ? 'rgba(120,214,240,0.95)' : 'rgba(76,194,230,0.6)';
        flowEdge(l, col, Math.min(2.6, 0.7 + Math.log10(l.amt) / 3.5) + (touch ? 0.4 : 0), true);
      }
      ctx.globalAlpha = 1;
    } else if (hv) {
      // no focus: hovering an account lights its own edges, ends on each counterparty's rim
      for (const l of links) {
        if (l.source.id !== hv && l.target.id !== hv) continue;
        if (cutLink(l) || lvHide(l)) continue;
        const risky = flagged.has(l.source.id) && flagged.has(l.target.id);
        flowEdge(l, risky ? 'rgba(255,90,105,0.9)' : 'rgba(110,205,235,0.75)', 0.9, false);
      }
    }

    // flow pulses: particles travel sender → receiver on high-velocity cross-bank and alert-to-alert edges
    if (S.motion && !focus) {
      const t = now / 1000;
      const drawSet = (risky) => {
        ctx.beginPath();
        for (const p of pickPulseEdges()) {
          if (p.risky !== risky) continue;
          const l = p.l;
          const fwd = l.dirs.has(l.source.id);
          const a = fwd ? l.source : l.target, b = fwd ? l.target : l.source;
          const ph = (t * p.speed + p.off) % 1;
          const ph0 = Math.max(0, ph - 0.06);
          ctx.moveTo(a.x + (b.x - a.x) * ph0, a.y + (b.y - a.y) * ph0);
          ctx.lineTo(a.x + (b.x - a.x) * ph, a.y + (b.y - a.y) * ph);
        }
        ctx.strokeStyle = risky ? 'rgba(255,110,120,0.95)' : 'rgba(76,194,230,0.8)';
        ctx.lineWidth = (risky ? 1.8 : 1.3) / k;
        ctx.lineCap = 'round';
        ctx.stroke();
        ctx.lineCap = 'butt';
      };
      drawSet(false); drawSet(true);
    }

    // scenario trails: bright comets along the edges a just-injected scenario created
    if (S.trail && S.motion) {
      const age = (now - S.trail.t0) / 1000;
      if (age > 14) S.trail = null;
      else {
        const t = now / 1000, fade = age > 11 ? (14 - age) / 3 : 1;
        ctx.beginPath();
        for (const l of S.trail.links) {
          if (cutLink(l)) continue;
          const fwd = l.dirs.has(l.source.id);
          const a = fwd ? l.source : l.target, b = fwd ? l.target : l.source;
          for (let j = 0; j < 2; j++) {
            const ph = (t * 0.9 + j * 0.5 + (l.amt % 97) / 97) % 1, ph0 = Math.max(0, ph - 0.12);
            ctx.moveTo(a.x + (b.x - a.x) * ph0, a.y + (b.y - a.y) * ph0);
            ctx.lineTo(a.x + (b.x - a.x) * ph, a.y + (b.y - a.y) * ph);
          }
        }
        ctx.strokeStyle = S.trail.defend ? `rgba(110,240,180,${0.95 * fade})` : `rgba(255,140,150,${0.95 * fade})`;
        ctx.lineWidth = 2.2 / k; ctx.lineCap = 'round'; ctx.stroke(); ctx.lineCap = 'butt';
      }
    }

    // timeline window: links with a transfer in the last 12 hours before the cursor light up
    if (S.tc != null) {
      const lo = S.tc - 12, hi = S.tc;
      const active = (l) => { const ts = l.times; let a = 0, b = ts.length; while (a < b) { const m = (a + b) >> 1; if (ts[m] < lo) a = m + 1; else b = m; } return a < ts.length && ts[a] <= hi; };
      ctx.beginPath();
      const hot = [];
      for (const l of links) {
        if (cutLink(l) || lvHide(l)) continue;
        if (!active(l)) continue;
        if (flagged.has(l.source.id) && flagged.has(l.target.id)) hot.push(l);
        else { ctx.moveTo(l.source.x, l.source.y); ctx.lineTo(l.target.x, l.target.y); }
      }
      ctx.strokeStyle = 'rgba(76,194,230,0.55)'; ctx.lineWidth = 0.9 / k; ctx.stroke();
      ctx.beginPath();
      for (const l of hot) { ctx.moveTo(l.source.x, l.source.y); ctx.lineTo(l.target.x, l.target.y); }
      ctx.strokeStyle = 'rgba(255,90,105,1)'; ctx.lineWidth = 1.8 / k; ctx.stroke();
    }

    // nodes: recessed micro-nodes for normal accounts, crisp halos on alerts, rings on edge endpoints
    let hvNb = null;
    if (!focus && hv) {
      hvNb = new Set();
      for (const l of links) { if (l.source.id === hv) hvNb.add(l.target.id); else if (l.target.id === hv) hvNb.add(l.source.id); }
    }
    for (const n of (OR.on ? OR.order : nodes)) {
      if (masked(n)) {
        ctx.globalAlpha = OR.on ? 0.16 * (n.pa || 1) : 0.16; ctx.beginPath(); ctx.arc(n.x, n.y, 0.9, 0, Math.PI * 2);
        ctx.strokeStyle = '#5b6578'; ctx.lineWidth = 0.5 / k; ctx.stroke(); continue;
      }
      if (lvUnseen(n)) { ctx.globalAlpha = 0.12; ctx.beginPath(); ctx.arc(n.x, n.y, 0.8, 0, Math.PI * 2); ctx.fillStyle = '#3a4456'; ctx.fill(); continue; }
      const s = S.res.scores.get(n.id);
      const isF = flagged.has(n.id);
      const dim = focus && !focus.has(n.id);
      const end = !isF && ((focus && focus.has(n.id)) || (!focus && hvNb && hvNb.has(n.id)));
      const r = end ? endR(n) : drawR(n, isF);
      ctx.globalAlpha = dim ? 0.1 : isF || end ? 1 : 0.75;
      if (OR.on) ctx.globalAlpha *= n.pa || 1;
      if (isF && !dim) {
        ctx.beginPath(); ctx.arc(n.x, n.y, r + 3.2 * zs(), 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,60,90,0.08)'; ctx.fill();
        ctx.lineWidth = 0.6 / k; ctx.strokeStyle = 'rgba(255,110,120,0.55)'; ctx.stroke();
      }
      ctx.beginPath(); ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
      if (end) {
        // endpoint cap: dark core with a ring in the account's colour, so every edge visibly lands somewhere
        // plain accounts (slate) get a bright accent ring so the end reads against the dark canvas
        const nc = nodeColor(n), ring = nc === COLORS.slate ? 'rgba(143,211,234,0.95)' : nc;
        ctx.fillStyle = '#0d131b'; ctx.fill();
        ctx.lineWidth = 1.4 / k; ctx.strokeStyle = ring; ctx.stroke();
        ctx.beginPath(); ctx.arc(n.x, n.y, r * 0.45, 0, Math.PI * 2);
        ctx.fillStyle = ring; ctx.fill();
      } else {
        ctx.fillStyle = nodeColor(n); ctx.fill();
      }
      if (s.f.hub) { ctx.lineWidth = 1 / k; ctx.strokeStyle = COLORS.teal; ctx.stroke(); }
      if (S.hover === n.id && !isF) { ctx.lineWidth = 1 / k; ctx.strokeStyle = 'rgba(217,222,232,0.8)'; ctx.stroke(); }
      if (S.selected === n.id) { ctx.beginPath(); ctx.arc(n.x, n.y, r + 2.2 * zs(), 0, Math.PI * 2); ctx.lineWidth = 1.4 / k; ctx.strokeStyle = '#e8f6fc'; ctx.stroke(); }
      const p = S.pulse.get(n.id);
      if (p) {
        const age = (now - p) / 1000;
        if (age > 9) S.pulse.delete(n.id);
        else {
          const ph = (age % 1.2) / 1.2;
          ctx.beginPath(); ctx.arc(n.x, n.y, r + (3 + ph * 14) * zs(), 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(76,194,230,${0.9 * (1 - ph)})`; ctx.lineWidth = 1.4 / k; ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;

    // magnet halo and tethers to the closest pulled nodes, tinted by risk state
    if (mag && mag.near.length) {
      const g = ctx.createRadialGradient(mag.wx, mag.wy, 0, mag.wx, mag.wy, MAG.R / k);
      g.addColorStop(0, 'rgba(76,194,230,0.07)'); g.addColorStop(1, 'rgba(76,194,230,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(mag.wx, mag.wy, MAG.R / k, 0, Math.PI * 2); ctx.fill();
      for (const { n, d } of mag.near) {
        const sc = S.res.scores.get(n.id).score;
        const col = flagged.has(n.id) ? '255,90,105' : sc >= S.th - 15 ? '214,160,80' : '120,140,170';
        ctx.beginPath(); ctx.moveTo(mag.wx, mag.wy); ctx.lineTo(n.x, n.y);
        ctx.strokeStyle = `rgba(${col},${(0.5 * (1 - d / MAG.R)).toFixed(3)})`; ctx.lineWidth = 0.6 / k; ctx.stroke();
      }
    }

    // cluster halos: one hairline circle per multi-account cluster
    const halos = [];
    for (const c of S.res.clusters) {
      if (c.size < 2) continue;
      const pts = c.members.map((id) => nodeById.get(id)).filter((q) => q && !masked(q));
      if (pts.length < (S.bv ? 2 : 1)) continue;
      let cx = 0, cy = 0;
      for (const q of pts) { cx += q.x; cy += q.y; }
      cx /= pts.length; cy /= pts.length;
      let rad = 0;
      for (const q of pts) rad = Math.max(rad, Math.hypot(q.x - cx, q.y - cy));
      rad += 9 * zs();
      const inFocus = !focus || pts.some((q) => focus.has(q.id));
      const col = TYPO_COLOR[c.typology] || COLORS.red;
      ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.globalAlpha = inFocus ? 0.5 : 0.1;
      ctx.strokeStyle = col; ctx.lineWidth = 0.7 / k; ctx.setLineDash([2 / k, 3 / k]); ctx.stroke(); ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      if (inFocus) halos.push({ c, cx, cy, rad, col, pts });
    }

    // account labels: placed in screen space, highest priority first, never overlapping each other
    ctx.font = `${10 / k}px IBM Plex Mono, monospace`;
    ctx.textBaseline = 'middle';
    {
      const cand = [];
      for (const n of nodes) {
        if (masked(n)) continue;
        const s = S.res.scores.get(n.id);
        const isF = flagged.has(n.id);
        const show = S.selected === n.id || (focus && focus.has(n.id) && (isF || k > 1.3)) || (!focus && k > 2.2 && isF) || (!focus && k > 1.4 && s.f.hub && n.r > 6.5);
        if (!show) continue;
        const pri = (S.selected === n.id ? 1e6 : 0) + (S.hover === n.id ? 5e5 : 0) + (isF ? 1000 : 0) + s.score;
        cand.push({ n, s, isF, pri });
      }
      cand.sort((a, b) => b.pri - a.pri);
      const placed = [], fs = 10, pad = 2;
      const hit = (b) => placed.some((q) => b.x0 < q.x1 && b.x1 > q.x0 && b.y0 < q.y1 && b.y1 > q.y0);
      // node discs count as obstacles too, so labels don't sit on top of other accounts
      const discs = cand.map((c) => {
        const sx = W / 2 + transform.x + c.n.x * k, sy = H / 2 + transform.y + c.n.y * k, rr = drawR(c.n, c.isF) * k;
        return { x0: sx - rr, x1: sx + rr, y0: sy - rr, y1: sy + rr, id: c.n.id };
      });
      const onDisc = (b, id) => discs.some((q) => q.id !== id && b.x0 < q.x1 && b.x1 > q.x0 && b.y0 < q.y1 && b.y1 > q.y0);
      for (const c of cand) {
        const { n, s, isF } = c;
        const txt = n.id + (isF ? ` · ${s.score}` : '');
        const tw = ctx.measureText(txt).width * k; // screen px
        const sx = W / 2 + transform.x + n.x * k, sy = H / 2 + transform.y + n.y * k;
        const off = drawR(n, isF) * k + 4;
        const opts = [
          { x: sx + off, y: sy, a: 'left' },
          { x: sx - off, y: sy, a: 'right' },
          { x: sx, y: sy - off - fs / 2, a: 'center' },
          { x: sx, y: sy + off + fs / 2, a: 'center' },
        ];
        const forced = S.selected === n.id || S.hover === n.id;
        let pick = null;
        for (const o of opts) {
          const x0 = o.a === 'left' ? o.x : o.a === 'right' ? o.x - tw : o.x - tw / 2;
          const b = { x0: x0 - pad, x1: x0 + tw + pad, y0: o.y - fs / 2 - pad, y1: o.y + fs / 2 + pad };
          if (b.x1 > W - 8 || b.x0 < 8) continue; // stay inside the canvas, clear of the inspector edge
          if (hit(b) || onDisc(b, n.id)) continue;
          pick = { o, b }; break;
        }
        if (!pick && forced) {
          const o = sx + off + tw > W - 8 ? opts[1] : opts[0];
          const x0 = o.a === 'left' ? o.x : o.x - tw;
          pick = { o, b: { x0, x1: x0 + tw, y0: o.y - fs / 2, y1: o.y + fs / 2 } };
        }
        if (!pick) continue;
        placed.push(pick.b);
        ctx.fillStyle = s.f.hub && !isF ? 'rgba(143,230,240,0.85)' : 'rgba(217,222,232,0.92)';
        ctx.textAlign = pick.o.a;
        ctx.fillText(txt, (pick.o.x - W / 2 - transform.x) / k, (pick.o.y - H / 2 - transform.y) / k);
      }
      ctx.textAlign = 'left';
    }

    // cluster tags (screen space): compact "C9 · 5" at rest, full callout for the active cluster,
    // greedy collision avoidance against other tags with a short leader line when a tag is nudged
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.font = '500 10px IBM Plex Mono, monospace';
    ctx.textBaseline = 'middle';
    {
      const hoverC = S.hover && S.res.flagged.has(S.hover) ? clusterOf(S.hover) : null;
      const selC = S.selected && S.res.flagged.has(S.selected) ? clusterOf(S.selected) : null;
      const trailIds = S.trail ? new Set(S.trail.links.flatMap((l) => [l.source.id, l.target.id])) : null;
      const isActive = (h) => (hoverC && hoverC.name === h.c.name) || (selC && selC.name === h.c.name) ||
        (trailIds && h.pts.some((q) => trailIds.has(q.id))) ||
        (focus && S.focus.size <= 40 && h.pts.some((q) => focus.has(q.id)));
      const items = halos.map((h) => {
        const active = isActive(h);
        const label = active ? `${h.c.name} · ${h.c.typology} · ${h.c.size}` : `${h.c.name} · ${h.c.size}`;
        const ax = W / 2 + transform.x + h.cx * k, ay = H / 2 + transform.y + (h.cy - h.rad) * k;
        return { h, active, label, ax, ay, w: ctx.measureText(label).width + 10 };
      }).filter((it) => it.ax > -80 && it.ax < W + 80 && it.ay > -20 && it.ay < H + 20);
      items.sort((a, b) => (b.active - a.active) || (b.h.c.size - a.h.c.size));
      const boxes = [];
      const overlaps = (b) => boxes.some((o) => b.x0 < o.x1 + 3 && b.x1 > o.x0 - 3 && b.y0 < o.y1 + 2 && b.y1 > o.y0 - 2);
      const offs = [[0, 0], [0, -16], [0, 16], [0, -32], [0, 32], [-1, 0], [1, 0], [-1, -16], [1, -16], [-1, 16], [1, 16], [0, -48], [0, 48]];
      for (const it of items) {
        let pick = null;
        for (const [fx, dy] of offs) {
          const cx = it.ax + fx * (it.w + 6);
          const b = { x0: cx - it.w / 2, x1: cx + it.w / 2, y0: it.ay - 16 + dy, y1: it.ay - 2 + dy };
          if (b.y0 < 40 || b.y1 > H - 2) continue; // keep clear of the HUD chips
          if (!overlaps(b)) { pick = b; break; }
        }
        if (!pick) { if (!it.active) continue; const y0 = Math.max(40, it.ay - 16); pick = { x0: it.ax - it.w / 2, x1: it.ax + it.w / 2, y0, y1: y0 + 14 }; }
        boxes.push(pick);
        const col = it.h.col;
        const mx = (pick.x0 + pick.x1) / 2, my = pick.y1;
        if (Math.abs(mx - it.ax) > 2 || Math.abs(pick.y1 - (it.ay - 2)) > 2) {
          ctx.beginPath(); ctx.moveTo(mx, pick.y1 > it.ay ? pick.y0 : my); ctx.lineTo(it.ax, it.ay);
          ctx.strokeStyle = col; ctx.globalAlpha = 0.45; ctx.lineWidth = 0.8; ctx.stroke(); ctx.globalAlpha = 1;
        }
        ctx.fillStyle = 'rgba(8,10,15,0.88)'; ctx.fillRect(pick.x0, pick.y0, it.w, 14);
        ctx.strokeStyle = col; ctx.globalAlpha = it.active ? 0.85 : 0.45; ctx.lineWidth = 1;
        ctx.strokeRect(pick.x0 + 0.5, pick.y0 + 0.5, it.w - 1, 13); ctx.globalAlpha = it.active ? 1 : 0.8;
        ctx.fillStyle = col; ctx.fillText(it.label, pick.x0 + 5, pick.y0 + 7); ctx.globalAlpha = 1;
      }
    }
  }

  // hover tooltip
  const tip = $('#tip');
  canvas.addEventListener('mousemove', (ev) => {
    if (!sim) return;
    const r = canvas.getBoundingClientRect();
    const x = (ev.clientX - r.left - W / 2 - transform.x) / transform.k;
    const y = (ev.clientY - r.top - H / 2 - transform.y) / transform.k;
    MAG.sx = ev.clientX - r.left; MAG.sy = ev.clientY - r.top; MAG.on = !ev.buttons;
    const n = ev.buttons ? null : findRendered(x, y, 10 / transform.k);
    S.hover = n ? n.id : null;
    if (!n) { tip.hidden = true; return; }
    const s = S.res.scores.get(n.id), a = n.a, f = s.f;
    const c = S.res.flagged.has(n.id) ? clusterOf(n.id) : null;
    const st = isAlert(s) ? ['Alert', COLORS.red] : s.score >= S.th - 15 ? ['Watchlist', COLORS.amber] : ['Normal', COLORS.green];
    const top = s.reasons.filter((q) => q.pts > 0).slice(0, 2);
    tip.innerHTML = `<div style="display:flex;justify-content:space-between;gap:10px"><b>${n.id}</b><b style="color:${st[1]}">${s.score} · ${st[0]}</b></div>
      <div class="k"><span>Bank</span><span>${E.BANK_BY_CODE[a.bank].name}</span></div>
      <div class="k"><span>In / out</span><span>${inrShort(f.inAmt)} / ${inrShort(f.outAmt)}</span></div>
      ${c && c.size > 1 ? `<div class="k"><span>Cluster</span><span>${c.name}</span></div>` : ''}
      ${f.hub ? '<div class="k"><span>Profile</span><span style="color:#8fe6f0">legit hub</span></div>' : ''}
      ${top.map((q) => `<div style="color:var(--muted);margin-top:3px"><code style="color:#ff9aa4">${q.code}</code> ${E.REASONS[q.code].label}</div>`).join('')}`;
    tip.hidden = false;
    const px = ev.clientX - r.left + 14, py = ev.clientY - r.top + 14;
    tip.style.left = Math.min(px, W - tip.offsetWidth - 8) + 'px';
    tip.style.top = Math.min(py, H - tip.offsetHeight - 8) + 'px';
  });
  canvas.addEventListener('mouseleave', () => { tip.hidden = true; S.hover = null; MAG.on = false; });
  canvas.addEventListener('mousedown', (ev) => {
    MAG.on = false;
    stopAuto(); // any drag or click pauses auto-orbit
    if (ev.button !== 0 || OR.mode === 'pan' || (ev.shiftKey && S.focus)) return; // d3.zoom pans (see zoom filter)
    ev.preventDefault();
    OR.anim = null; OR.vy = OR.vp = 0;
    OR.drag = { x: ev.clientX, y: ev.clientY, lx: ev.clientX, ly: ev.clientY, lt: performance.now(), moved: false };
    canvas.style.cursor = 'grabbing';
  });
  function rotateTo(x, y) {
    const g = OR.drag;
    if (!g) return;
    if (!g.moved && Math.hypot(x - g.x, y - g.y) > 3) g.moved = true;
    if (!g.moved) return;
    const t = performance.now(), dt = Math.max(1, t - g.lt);
    const dyaw = (x - g.lx) * OR_K, dpitch = -(y - g.ly) * OR_K;
    OR.yaw = wrapPi(OR.yaw + dyaw); OR.pitch = clampP(OR.pitch + dpitch);
    OR.vy = 0.6 * (dyaw / dt) + 0.4 * OR.vy; OR.vp = 0.6 * (dpitch / dt) + 0.4 * OR.vp;
    g.lx = x; g.ly = y; g.lt = t;
  }
  window.addEventListener('mousemove', (ev) => rotateTo(ev.clientX, ev.clientY));
  // touch: one finger spins the orb (pinch still zooms through d3.zoom; under the orbit lock it cannot pan)
  canvas.addEventListener('touchstart', (ev) => {
    if (OR.mode !== 'orbit' || S.focus || ev.touches.length !== 1) { OR.drag = null; return; }
    stopAuto(); OR.anim = null; OR.vy = OR.vp = 0;
    const t = ev.touches[0];
    OR.drag = { x: t.clientX, y: t.clientY, lx: t.clientX, ly: t.clientY, lt: performance.now(), moved: false };
  }, { passive: true });
  canvas.addEventListener('touchmove', (ev) => { if (OR.drag && ev.touches.length === 1) rotateTo(ev.touches[0].clientX, ev.touches[0].clientY); else OR.drag = null; }, { passive: true });
  canvas.addEventListener('touchend', () => endDrag(), { passive: true });
  window.addEventListener('mouseup', () => endDrag());
  function endDrag() {
    const g = OR.drag;
    if (!g) return;
    OR.drag = null;
    canvas.style.cursor = '';
    if (g.moved) { OR.suppress = true; setTimeout(() => { OR.suppress = false; }, 0); } // a drag never selects
    if (!g.moved || performance.now() - g.lt > 80 || reduceMotion || !S.motion) OR.vy = OR.vp = 0; // inertia only on a flick
  }
  canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());
  function stopAuto() { if (OR.auto) { OR.auto = false; renderTools(); } }
  // animate yaw/pitch back to the flat view (snaps under reduced motion)
  function resetAngles(ms) {
    OR.vy = OR.vp = 0; OR.anim = null;
    const y0 = wrapPi(OR.yaw), p0 = OR.pitch;
    if (!y0 && !p0) { OR.yaw = 0; return; }
    if (!ms || reduceMotion) { OR.yaw = 0; OR.pitch = 0; return; }
    OR.anim = { y0, p0, t0: performance.now(), ms };
  }
  function resetView() {
    stopAuto();
    fitTo(S.focus ? [...S.focus].map((id) => nodeById.get(id)).filter(Boolean) : nodes, 600, true);
  }

  // ---------- timeline dock: hourly value, value through alerts, cluster first-seen markers ----------
  const tl = $('#timeline'), tctx = tl.getContext('2d');
  let TW = 0, TH = 0, tlBins = null, tlMarks = [], tlPlay = null;
  const BIN = 6; // hours per bar
  function tlCompute() {
    const nb = Math.ceil(E.HOURS / BIN);
    const all = new Float64Array(nb), risk = new Float64Array(nb);
    const fl = S.res.flagged;
    for (const x of S.data.txns) {
      const i = Math.min(nb - 1, Math.floor(x.t / BIN));
      all[i] += x.amt;
      if (fl.has(x.src) || fl.has(x.dst)) risk[i] += x.amt;
    }
    tlBins = { all, risk, nb };
    tlMarks = [];
    for (const c of S.res.clusters) {
      if (c.size < 2) continue;
      const mem = new Set(c.members);
      let t0 = Infinity;
      for (const x of S.data.txns) if (mem.has(x.src) && mem.has(x.dst) && x.t < t0) t0 = x.t;
      if (t0 < Infinity) tlMarks.push({ t: t0, c });
    }
  }
  function tlResize() {
    const r = tl.getBoundingClientRect();
    TW = r.width; TH = r.height;
    tl.width = TW * DPR; tl.height = TH * DPR;
    tlDraw();
  }
  function tlDraw() {
    if (!tlBins || !TW) return;
    tctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    tctx.clearRect(0, 0, TW, TH);
    const pl = 8, pr = 8, pt = 8, pb = 14;
    const w = TW - pl - pr, h = TH - pt - pb;
    const { all, risk, nb } = tlBins;
    const max = Math.max(...all) || 1;
    const bw = w / nb;
    for (let i = 0; i < nb; i++) {
      const x = pl + i * bw;
      const ha = Math.sqrt(all[i] / max) * h, hr = Math.sqrt(risk[i] / max) * h;
      tctx.fillStyle = '#20384a'; tctx.fillRect(x + 0.5, pt + h - ha, Math.max(1, bw - 1), ha);
      if (hr > 0) { tctx.fillStyle = 'rgba(255,77,94,0.85)'; tctx.fillRect(x + 0.5, pt + h - hr, Math.max(1, bw - 1), hr); }
    }
    tctx.font = '9px IBM Plex Mono, monospace'; tctx.fillStyle = '#545c6c'; tctx.textBaseline = 'alphabetic';
    for (let d = 0; d <= 30; d += 5) { const x = pl + (d * 24 / E.HOURS) * w; tctx.fillRect(x, pt + h, 1, 3); tctx.fillText('D' + (d + 1), Math.min(x + 2, TW - 22), TH - 3); }
    for (const m of tlMarks) {
      const x = pl + (m.t / E.HOURS) * w;
      tctx.fillStyle = TYPO_COLOR[m.c.typology] || COLORS.amber;
      tctx.fillRect(x, pt, 1.5, h);
      tctx.beginPath(); tctx.moveTo(x, pt); tctx.lineTo(x + 6, pt + 3); tctx.lineTo(x, pt + 6); tctx.fill();
    }
    if (S.tc != null) {
      const x1 = pl + (S.tc / E.HOURS) * w, x0 = pl + (Math.max(0, S.tc - 12) / E.HOURS) * w;
      tctx.fillStyle = 'rgba(76,194,230,0.12)'; tctx.fillRect(x0, pt, x1 - x0, h);
      if (S.live) { tctx.fillStyle = 'rgba(10,13,19,0.72)'; tctx.fillRect(x1, 0, TW - x1, TH); } // live: the future has not arrived yet
      tctx.fillStyle = '#4cc2e6'; tctx.fillRect(x1 - 0.5, pt - 4, 1.5, h + 6);
    }
    $('#tlCursor').textContent = S.tc != null ? `${when(Math.max(0, S.tc - 12))} → ${when(S.tc)}` : '';
  }
  function tlSet(t) { S.tc = t == null ? null : Math.max(0, Math.min(E.HOURS, t)); tlDraw(); }
  function tlFromEvent(ev) { const r = tl.getBoundingClientRect(); return ((ev.clientX - r.left - 8) / (TW - 16)) * E.HOURS; }
  let tlDrag = false;
  tl.addEventListener('mousedown', (ev) => { tlStop(); tlDrag = true; tlSet(tlFromEvent(ev)); });
  window.addEventListener('mousemove', (ev) => { if (tlDrag) tlSet(tlFromEvent(ev)); });
  window.addEventListener('mouseup', () => { tlDrag = false; });
  tl.addEventListener('mousemove', (ev) => {
    if (tlDrag || !tlBins) return;
    const t = tlFromEvent(ev), i = Math.max(0, Math.min(tlBins.nb - 1, Math.floor(t / BIN)));
    const near = tlMarks.find((m) => Math.abs(m.t - t) < BIN);
    tl.title = `${when(i * BIN)}–${when(i * BIN + BIN)} · ${inrShort(tlBins.all[i])} moved · ${inrShort(tlBins.risk[i])} through alerts` + (near ? `\n${near.c.name} ${near.c.typology} first seen ${when(near.t)}` : '');
  });
  function tlStop() { if (tlPlay) { cancelAnimationFrame(tlPlay); tlPlay = null; } $('#tlPlay').textContent = '▶ Replay'; }
  $('#tlPlay').onclick = () => {
    if (S.live) liveExit();
    if (tlPlay) { tlStop(); return; }
    if (S.tc == null || S.tc >= E.HOURS) S.tc = 12;
    $('#tlPlay').textContent = '❚❚ Pause';
    let last = performance.now();
    const step = (now) => { const dt = (now - last) / 1000; last = now; tlSet(S.tc + dt * 24); if (S.tc >= E.HOURS) { tlStop(); return; } tlPlay = requestAnimationFrame(step); };
    tlPlay = requestAnimationFrame(step);
  };
  $('#tlClear').onclick = () => { if (S.live) liveExit(); tlStop(); tlSet(null); };

  // ---------- live stream: the 30 days replayed as production traffic, with investigator feedback ----------
  // Every 6 simulated hours the unchanged engine re-scores the transactions seen so far (public/stream.js).
  // The graph shows only accounts and links seen so far; exit restores the normal full-data view exactly.
  const MS = window.MuleStream;
  const LIVE_RATE = E.HOURS / 48; // simulated hours per second at 1x: 30 days in about 48 s
  function fbStore() {
    if (!S.fb || S.fbData !== S.data) { S.fb = new Map(); S.fbData = S.data; S.retuneUndo = null; }
    return S.fb;
  }
  function retuneNow() {
    if (!MS || !fbStore().size) return null;
    return MS.retune({ labels: fbStore(), scores: S.res.scores, th: S.th });
  }
  function fbBlockHTML(id) {
    if (!MS) return '';
    const r = retuneNow();
    return `<div class="fb-row"><span>Investigator review</span>${MS.fbButtons(id, fbStore().get(id))}</div>${MS.retuneHTML(r, S.retuneUndo)}`;
  }
  function liveStatsText() {
    const L = S.live, st = L.stream.stats(L.t);
    return `<b>${when(Math.min(L.t, L.stream.hours - 1 / 60))}</b> · ${st.txns.toLocaleString('en-IN')} txns · <b>${st.alerts}</b> alerts raised · ${st.active} active${st.held ? ` · ${st.held} held` : ''} · <b>${inrShort(st.money)}</b> flagged`;
  }
  function renderLiveFeed() {
    const L = S.live; if (!L || !MS) return;
    $('#streamCount').textContent = `live · ${L.stream.stats(L.t).alerts}`;
    const box = $('#stream');
    {
      const evs = L.stream.eventsUntil(L.t).slice(-80).reverse();
      box.innerHTML = `<div id="lvRetune">${MS.retuneHTML(retuneNow(), S.retuneUndo)}</div><div id="lvFeed">${evs.map((ev) => MS.eventHTML(ev, fbStore(), false)).join('')}</div>` +
        (evs.length ? '' : '<p class="empty lv-empty" style="padding:8px 12px">Waiting for the first alert. Thin-history model alerts are held until the account has ' + L.stream.holdTxns + ' transfers.</p>');
    }
  }
  function liveAppend(evs) {
    const feed = $('#lvFeed'); if (!feed || !evs.length) return;
    const e0 = $('#stream .lv-empty'); if (e0) e0.remove();
    feed.insertAdjacentHTML('afterbegin', evs.slice().reverse().map((ev) => MS.eventHTML(ev, fbStore(), S.motion)).join(''));
    while (feed.children.length > 80) feed.lastElementChild.remove();
  }
  function refreshFb(id) {
    $$('#stream .lv-ev').forEach((row) => { if (row.dataset.id === id) { const fb = row.querySelector('.fb'); if (fb) fb.outerHTML = MS.fbButtons(id, fbStore().get(id)); } });
    const rt = $('#lvRetune'); if (rt) rt.innerHTML = MS.retuneHTML(retuneNow(), S.retuneUndo);
    const ib = $('#inspFb'); if (ib && S.selected) ib.innerHTML = fbBlockHTML(S.selected);
  }
  function setThreshold(v) {
    const el = $('#th');
    el.value = v;
    el.dispatchEvent(new Event('input'));
  }
  function onFbClick(ev) {
    const b = ev.target.closest('[data-fb], [data-retune]');
    if (!b || !MS) return;
    ev.stopPropagation();
    if (b.dataset.fb) {
      const id = b.dataset.id, s = S.res.scores.get(id);
      MS.feedback(fbStore(), id, b.dataset.fb, { t: S.live ? S.live.t : null, score: s ? s.score : null });
      refreshFb(id);
      return;
    }
    if (b.dataset.retune === 'apply') {
      const r = retuneNow();
      if (!r || !r.ok) return;
      S.retuneUndo = S.th; setThreshold(r.to);
      toast(`<b>Threshold ${r.from} → ${r.to}</b> applied from investigator feedback. Undo restores ${r.from}.`);
    } else if (b.dataset.retune === 'undo' && S.retuneUndo != null) {
      const back = S.retuneUndo; S.retuneUndo = null; setThreshold(back);
    }
    refreshFb(S.selected);
  }
  $('#stream').addEventListener('click', (ev) => {
    if (!S.live) return;
    const go = ev.target.closest('[data-go]');
    if (go) { selectAccount(go.dataset.go); return; }
    onFbClick(ev);
  });
  $('#tab-inspect').addEventListener('click', onFbClick);

  function liveApply(step) {
    const L = S.live; if (!step || !L) return;
    S.res = step.view; L.T = step.T; pulseKey = '';
    if (S.motion && !reduceMotion) { const now = performance.now(); for (const ev of step.events) if (ev.type === 'alert') S.pulse.set(ev.id, now); }
    liveAppend(step.events);
    renderStrip(); renderGraphInfo(); tlCompute();
    $('#streamCount').textContent = `live · ${L.stream.stats(L.t).alerts}`;
  }
  function liveUi() {
    const L = S.live, on = !!L;
    $('#tlLive').textContent = on ? '■ Exit live' : '● Live';
    $('#tlLive').classList.toggle('on', on);
    $('#liveCtl').hidden = !on;
    $('#liveStats').hidden = !on;
    for (const sel of ['#tlCursor', '#tlPlay', '#tlClear', '.dock-legend']) { const el = $(sel); if (el) el.hidden = on; }
    if (!on) return;
    $('#livePause').textContent = L.playing ? '❚❚ Pause' : (L.t >= L.stream.hours ? '↺ Restart' : '▶ Play');
    $('#liveStep').disabled = L.playing || L.stream.done;
    $$('#liveSpeed button').forEach((b) => b.classList.toggle('on', +b.dataset.sp === L.speed));
  }
  function liveTick(now) {
    const L = S.live; if (!L) return;
    const dt = Math.min(0.1, Math.max(0, (now - L.last) / 1000)); L.last = now;
    const st = L.stream;
    if (L.playing) {
      const target = L.t + dt * LIVE_RATE * L.speed;
      if (!st.done && st.times[st.computed] <= target) liveApply(st.next()); // at most one scoring run per frame
      L.t = st.done ? Math.min(target, st.hours) : Math.min(target, st.times[st.computed] - 1e-6);
      if (st.done && L.t >= st.hours) { L.playing = false; liveUi(); toast(`<b>End of window.</b> ${S.res.flagged.size} active alerts, the same as the full-data run. ${st.stats(L.t).alerts} alerts were raised along the way.`); }
    }
    S.tc = L.t; tlDraw();
    const txt = liveStatsText();
    if (txt !== L.txt) { L.txt = txt; $('#liveStats').innerHTML = txt; }
    L.raf = requestAnimationFrame(liveTick);
  }
  function liveStart() {
    if (!MS || S.live) return;
    tlStop();
    const useGnn = S.model !== 'rules' && S.models;
    const stream = MS.create(E, S.data, { threshold: S.th, scope: S.scope, gnn: useGnn ? gnnFor(S.scope) : null, step: 6 });
    const L = { stream, t: 0, T: 0, speed: S.live0speed || 1, playing: true, raf: null, last: performance.now(), txt: '',
      saved: { res: S.res, tc: S.tc, th: S.th, selected: S.selected, focus: S.focus, focusLabel: S.focusLabel } };
    L.isSeen = (id) => stream.seen(id, L.t);
    S.live = L;
    S.selected = null; S.focus = null; $('#focusbar').hidden = true; S.pulse.clear();
    const first = stream.next();
    L.t = first.T;
    liveApply(first);
    renderLiveFeed(); renderInspector(); renderLegend(); liveUi();
    L.raf = requestAnimationFrame(liveTick);
    toast('<b>Live stream.</b> The 30 days arrive as traffic; every 6 simulated hours the same engine re-scores what it has seen. Review alerts with Confirm mule or False alarm.', 6000);
  }
  function liveExit(silent) {
    const L = S.live; if (!L) return;
    cancelAnimationFrame(L.raf);
    S.live = null; S.live0speed = L.speed;
    S.res = L.saved.res; S.tc = L.saved.tc;
    S.pulse.clear(); pulseKey = '';
    liveUi();
    if (silent) return; // a rescoring control (new data, scope, model, injection) takes over from here
    S.selected = L.saved.selected; S.focus = L.saved.focus; S.focusLabel = L.saved.focusLabel;
    $('#focusbar').hidden = !S.focus; if (S.focus) $('#focusLabel').textContent = S.focusLabel;
    if (S.th !== L.saved.th) { rescore(); renderAll(); relayout(); } else renderAll();
  }
  function liveThreshold() {
    const L = S.live; if (!L) return;
    liveApply(L.stream.setThreshold(S.th));
    renderLegend(); refreshFb(S.selected);
  }
  if (MS && $('#tlLive')) {
    $('#tlLive').onclick = () => (S.live ? liveExit() : liveStart());
    $('#livePause').onclick = () => {
      const L = S.live; if (!L) return;
      if (!L.playing && L.t >= L.stream.hours) { liveExit(); liveStart(); return; }
      L.playing = !L.playing; L.last = performance.now(); liveUi();
    };
    $('#liveStep').onclick = () => {
      const L = S.live; if (!L || L.playing || L.stream.done) return;
      const r = L.stream.next(); L.t = r.T; liveApply(r); liveUi();
    };
    $$('#liveSpeed button').forEach((b) => (b.onclick = () => { if (S.live) { S.live.speed = +b.dataset.sp; liveUi(); } }));
  } else if ($('#tlLive')) $('#tlLive').hidden = true;

  function renderTools() {
    const n = S.motion ? pickPulseEdges().length : 0;
    const orbit = OR.mode === 'orbit';
    $('#graphTools').innerHTML = `<button class="tag ${S.motion ? 'on' : ''}" id="motionBtn" title="Pause or resume animation (also respects reduced-motion settings)">${S.motion ? `Pulses: on · <b>${n}</b>` : 'Pulses: paused'}</button><button class="tag ${S.magnet ? 'on' : ''}" id="magnetBtn" title="Nearby nodes drift toward the cursor (visual only)">Magnet</button><button class="tag on" id="modeBtn" title="${orbit ? 'The orb stays centred: drag rotates it on its axis, scroll or pinch zooms. Click for Pan.' : 'Left-drag pans. Click for Orbit.'}">${orbit ? 'Orbit' : 'Pan'}</button><button class="tag ${OR.auto ? 'on' : ''}" id="autoBtn" title="Slow auto-orbit; stops on any drag, click or inspect${S.motion ? '' : ' (animation is paused)'}">Auto</button><button class="tag" id="fitBtn" title="Reset rotation and fit graph to view (or double-click empty canvas)">Fit</button>`;
    $('#magnetBtn').onclick = () => { S.magnet = !S.magnet; renderTools(); };
    $('#motionBtn').onclick = () => { S.motion = !S.motion; document.body.classList.toggle('reduce', !S.motion); if (!S.motion) OR.vy = OR.vp = 0; renderTools(); };
    $('#modeBtn').onclick = () => { OR.mode = orbit ? 'pan' : 'orbit'; renderTools(); };
    $('#autoBtn').onclick = () => { OR.auto = !OR.auto; if (OR.auto) { OR.anim = null; OR.vy = OR.vp = 0; } renderTools(); };
    $('#fitBtn').onclick = resetView;
    const hint = $('#hint');
    if (hint) hint.textContent = orbit ? 'Drag to rotate · scroll to zoom (stays centred) · double-click to reset · click an account' : 'Drag to pan · scroll to zoom · double-click to reset · click an account';
  }

  // resetAngle: also animate the orbit back to the flat view and fit the flat layout;
  // otherwise, while orbiting, fit what is on screen (the projected positions)
  function fitTo(list, ms = 600, resetAngle = false) {
    if (!list.length) return;
    if (resetAngle) resetAngles(ms);
    const proj = !resetAngle && OR.on;
    const xs = list.map((n) => (proj && n.qx != null ? n.qx : n.x)), ys = list.map((n) => (proj && n.qy != null ? n.qy : n.y));
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const k = Math.min(4, 0.85 * Math.min(W / Math.max(40, x1 - x0), H / Math.max(40, y1 - y0)));
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const t = d3.zoomIdentity.translate(-cx * k, -cy * k).scale(k);
    d3.select(canvas).transition().duration(ms).call(zoom.transform, t);
  }

  // drag pans only with the right button, Shift, or in Pan mode; plain left-drag orbits (wheel always zooms)
  const zoom = d3.zoom().scaleExtent([0.2, 12]).filter((ev) => {
    if (ev.type === 'wheel') return true;
    if (ev.type === 'mousedown') return OR.mode === 'pan' ? ev.button === 0 || ev.button === 2 : !!S.focus && (ev.button === 2 || (ev.button === 0 && ev.shiftKey));
    return !ev.ctrlKey && !ev.button;
  }).on('zoom', (ev) => { transform = ev.transform; const z = document.getElementById('zoomPct'); if (z) z.textContent = Math.round(transform.k * 100) + '%'; });
  d3.select(canvas).call(zoom).on('dblclick.zoom', null);
  canvas.addEventListener('click', (ev) => {
    if (OR.suppress) { OR.suppress = false; return; }
    const r = canvas.getBoundingClientRect();
    const x = (ev.clientX - r.left - W / 2 - transform.x) / transform.k;
    const y = (ev.clientY - r.top - H / 2 - transform.y) / transform.k;
    const n = findRendered(x, y, (COARSE ? 24 : 14) / transform.k);
    if (n) { selectAccount(n.id, true); if (NARROW.matches && !S.toldBelow) { S.toldBelow = true; toast('Account details are in the Inspector below the graph.', 3500); } }
    else if (S.focus) clearFocus();
  });

  canvas.addEventListener('dblclick', (ev) => {
    const r = canvas.getBoundingClientRect();
    const x = (ev.clientX - r.left - W / 2 - transform.x) / transform.k;
    const y = (ev.clientY - r.top - H / 2 - transform.y) / transform.k;
    if (findRendered(x, y, 14 / transform.k)) return;
    ev.preventDefault();
    resetView();
  });

  function setFocus(ids, label, fit = true) {
    S.focus = new Set(ids);
    S.focusLabel = label;
    $('#focusbar').hidden = false;
    $('#focusLabel').textContent = label;
    if (fit) fitTo(ids.map((id) => nodeById.get(id)).filter(Boolean));
  }
  function clearFocus() {
    S.focus = null; S.selected = null;
    $('#focusbar').hidden = true;
    renderInspector();
    fitTo(nodes);
  }
  $('#clearFocus').onclick = clearFocus;

  function selectAccount(id, fromGraph) {
    stopAuto();
    S.selected = id;
    const ids = [id, ...(adj.get(id) || [])];
    setFocus(ids, `${id} and ${ids.length - 1} direct counterparties`, !fromGraph || ids.length > 1);
    renderInspector();
    showTab('inspect');
    $$('#stream .srow').forEach((el) => el.classList.toggle('on', el.dataset.id === id));
  }

  // ---------- panels ----------
  function showTab(name) {
    $$('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
    $$('.panel').forEach((p) => p.classList.toggle('on', p.id === 'tab-' + name));
  }
  $$('.tabs button').forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));

  function renderStrip() {
    const accts = S.data.accounts.filter((a) => !a.system);
    let value = 0;
    for (const x of S.data.txns) value += x.amt;
    let atRisk = 0;
    for (const id of S.res.flagged) atRisk += S.res.scores.get(id).f.inAmt;
    const m = S.res.metrics;
    let crossHi = 0;
    for (const x of S.data.txns) { if (x.amt < 10000) continue; const a = S.data.byId.get(x.src), b = S.data.byId.get(x.dst); if (!a.system && !b.system && a.bank !== b.bank) crossHi++; }
    const cells = [
      ['Alerts', S.res.flagged.size + ' active', 'w lead'],
      ['Accounts', accts.length.toLocaleString('en-IN')],
      ['Banks', E.BANKS.length],
      ['Transactions', S.data.txns.length.toLocaleString('en-IN')],
      ['Value moved', inrShort(value)],
      ['Planted rings', S.data.unlabeled ? '–' : `${m.ringsHit}/${m.rings}`, 'g'],
      ['Value through alerts', inrShort(atRisk), 'w'],
      ['Precision (synthetic)', S.data.unlabeled ? '–' : pct(m.precision), 'g'],
      ['Recall (synthetic)', S.data.unlabeled ? '–' : pct(m.recall), 'g'],
      ['False positives', S.data.unlabeled ? '–' : m.fp],
      ['Cross-bank transfers ≥ ₹10k', crossHi.toLocaleString('en-IN')],
      ['Visibility', S.scope === 'bank' ? 'single bank' : 'consortium'],
      ['Model', !S.models || S.model === 'rules' ? 'rules' : S.model === 'hardened' && S.scope !== 'bank' ? 'rules + hardened GraphSAGE' : 'rules + GraphSAGE'],
      ['Scored in', S.lastMs.toFixed(0) + ' ms'],
    ];
    const one = cells.map(([k, v, c]) => `<span class="${c || ''}">${k}<b>${v}</b></span>`).join('');
    $('#tickerTrack').innerHTML = one + one;
    $('#statusText').textContent = `Scored ${accts.length} accounts in ${S.lastMs.toFixed(0)} ms`;
  }

  // per-account daily money flow (30 bins), for the alert-stream sparklines
  function dailyFlow() {
    if (S.daily && S.daily.n === S.data.txns.length) return S.daily.map;
    const map = new Map();
    const days = Math.ceil(E.HOURS / 24);
    const add = (id, t, amt) => { let a = map.get(id); if (!a) { a = new Float64Array(days); map.set(id, a); } a[Math.min(days - 1, Math.floor(t / 24))] += amt; };
    for (const x of S.data.txns) { add(x.src, x.t, x.amt); add(x.dst, x.t, x.amt); }
    S.daily = { n: S.data.txns.length, map };
    return map;
  }
  function spark(arr, color) {
    if (!arr) return '<svg></svg>';
    const max = Math.max(...arr) || 1, w = 64, h = 18, n = arr.length;
    const pts = [...arr].map((v, i) => `${(i / (n - 1) * w).toFixed(1)},${(h - 1 - (v / max) * (h - 3)).toFixed(1)}`).join(' ');
    return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polyline points="0,${h - 1} ${pts} ${w},${h - 1}" fill="${color}18" stroke="none"/><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1"/></svg>`;
  }
  function renderStream() {
    if (S.live) { renderLiveFeed(); return; }
    const rows = [...S.res.flagged].map((id) => S.res.scores.get(id)).sort((a, b) => b.score - a.score);
    $('#streamCount').textContent = rows.length;
    const daily = dailyFlow();
    const sev = (sc) => (sc >= 90 ? COLORS.red : sc >= 70 ? '#ff7a45' : COLORS.amber);
    const SHORT = { G1: 'GNN', R1: 'Pass-through', R2: 'Fan-in/out', R3: 'Cross-bank', R4: 'Structuring', R5: 'New + velocity', R6: 'Circular', R7: 'Cash-out', R8: 'Risky links', H1: 'Legit hub' };
    $('#stream').innerHTML = rows.map((s) => {
      const top = s.reasons.find((r) => r.pts > 0);
      const c = sev(s.score);
      return `<div class="srow${S.selected === s.id ? ' on' : ''}" data-id="${s.id}"><i class="sev" style="background:${c}"></i><div class="who" title="${top ? E.REASONS[top.code].label : ''}"><b>${s.id}</b><small>${top ? top.code + ' · ' + (SHORT[top.code] || E.REASONS[top.code].label) : ''}</small></div>${spark(daily.get(s.id), c)}<span class="sc" style="color:${c}">${s.score}</span></div>`;
    }).join('') || '<p class="empty" style="padding:8px 12px">No alerts at this threshold.</p>';
    $$('#stream .srow').forEach((el) => (el.onclick = () => selectAccount(el.dataset.id)));
  }

  function computeBankView() {
    S.bv = S.bankView && window.MulePrivacy ? window.MulePrivacy.bankView(S.data, S.bankView) : null;
    if (!S.bv) return;
    const real = S.data.accounts.filter((a) => !a.system);
    const mules = real.filter((a) => a.label);
    S.bv.accts = real.filter((a) => S.bv.visibleIds.has(a.id)).length;
    S.bv.total = real.length;
    S.bv.mulesSeen = mules.filter((a) => S.bv.visibleIds.has(a.id)).length;
    S.bv.mules = mules.length;
    pulseKey = '';
  }
  function renderGraphInfo() {
    const multi = S.res.clusters.filter((c) => c.size > 1).length;
    const bv = S.bv, rv = S.ringVis || { bank: 0, cons: 0 };
    const bvTag = bv ? `<span class="tag bvtag">Viewing as ${E.BANK_BY_CODE[S.bankView].name}: <b>${bv.accts}</b>/${bv.total} accounts · <b>${bv.mulesSeen}</b>/${bv.mules} mules in its book · <b>${bv.severedEdges.toLocaleString('en-IN')}</b> transfers severed · ring visibility <b>${pct(rv.bank)}</b> vs <b>${pct(rv.cons)}</b> shared</span>` : '';
    $('#graphInfo').innerHTML = `<span class="tag"><b>${nodes.length}</b> accounts · <b>${links.length}</b> links</span><span class="tag">Clusters <b>${multi}</b></span><span class="tag">Zoom <b id="zoomPct">${Math.round(transform.k * 100)}%</b></span>${bvTag}`;
  }

  function renderLegend() {
    const rows = S.view === 'risk'
      ? [['#ff2d55', `Flagged (score ≥ ${S.th})`], ['#8a6a3a', S.live ? 'Watchlist or held (thin history)' : 'Watchlist (within 15)'], [COLORS.slate, 'Normal'], ['ring', 'Legit hub profile (merchant / payroll)']]
      : [[COLORS.red, 'True positive (planted mule caught)'], [COLORS.amber, 'False positive'], [COLORS.violet, 'Missed mule'], [COLORS.slate, 'True negative'], ['ring', 'Legit hub profile']];
    let html = rows.map(([c, t]) => `<div><i class="${c === 'ring' ? 'ring' : ''}" style="${c === 'ring' ? '' : 'background:' + c}"></i>${t}</div>`).join('');
    if (S.bv) html += `<div><i style="background:transparent;border:1px solid #5b6578"></i>Account at another bank (masked)</div><div><i style="background:transparent;border-top:2px dashed #b18cff;border-radius:0;height:0"></i>Transfer into another bank (severed)</div>`;
    else if (S.scope === 'bank') html += `<div><i style="background:transparent;border-top:2px dashed #b18cff;border-radius:0;height:0"></i>Cross-bank link a single bank cannot see</div>`;
    $('#legend').innerHTML = html;
  }

  function curveSvg(curve) {
    const w = 380, h = 150, pl = 28, pb = 20, pt = 8;
    const x = (th) => pl + ((th - 5) / 90) * (w - pl - 8);
    const y = (v) => pt + (1 - v) * (h - pt - pb);
    const line = (key) => curve.map((p, i) => `${i ? 'L' : 'M'}${x(p.th).toFixed(1)},${y(p[key]).toFixed(1)}`).join('');
    const grid = [0, 0.25, 0.5, 0.75, 1].map((v) => `<line x1="${pl}" x2="${w - 8}" y1="${y(v)}" y2="${y(v)}" stroke="#1a202c"/><text x="2" y="${y(v) + 3}">${v * 100 | 0}%</text>`).join('');
    const ticks = [10, 30, 50, 70, 90].map((t) => `<text x="${x(t) - 6}" y="${h - 5}">${t}</text>`).join('');
    return `<svg viewBox="0 0 ${w} ${h}">${grid}${ticks}
      <path d="${line('precision')}" fill="none" stroke="#3ddc97" stroke-width="1.6"/>
      <path d="${line('recall')}" fill="none" stroke="#4cc2e6" stroke-width="1.6"/>
      <path d="${line('f1')}" fill="none" stroke="#ffb020" stroke-width="1.4" stroke-dasharray="4 3"/>
      <line x1="${x(S.th)}" x2="${x(S.th)}" y1="${pt}" y2="${h - pb}" stroke="#ff4d5e" stroke-dasharray="3 3"/>
      <text x="${pl + 6}" y="${pt + 10}" style="fill:#3ddc97">precision</text><text x="${pl + 76}" y="${pt + 10}" style="fill:#4cc2e6">recall</text><text x="${pl + 130}" y="${pt + 10}" style="fill:#ffb020">F1</text></svg>`;
  }

  // ---------- held-out spread: mean ± SD across the 20 unseen datasets (seeds 101-120) ----------
  const HO_KEY = { rules: 'rules', gnn: 'rules+gnn', hardened: 'hardened' };
  function heldout(mode) {
    const h = S.ext && S.ext.heldout;
    if (!h || S.data.unlabeled || S.csv) return null;
    const row = h.levels.find((r) => r.level === (S.rt ? S.rt.level : 0));
    return row ? row[HO_KEY[mode] || 'rules'] || null : null;
  }
  const sdTxt = (v) => (v[1] * 100).toFixed(1);
  const pm = (v) => (v ? `<em class="pm" title="Standard deviation across 20 unseen datasets (seeds 101–120)">±${sdTxt(v)}</em>` : '');
  function whisker(label, v) {
    const m = v[0] * 100, s = v[1] * 100, lo = Math.max(0, m - s), hi = Math.min(100, m + s);
    return `<div class="wb"><span>${label}</span><div class="wb-track"><i class="wb-range" style="left:${lo}%;width:${Math.max(0.6, hi - lo)}%"></i><i class="wb-mean" style="left:${m}%"></i></div><b class="num">${m.toFixed(1)}<em class="pm">±${s.toFixed(1)}</em></b></div>`;
  }
  function heldoutStrip(mode) {
    const v = heldout(mode);
    if (!v) return '';
    const lv = S.rt ? S.rt.level : 0;
    const name = { rules: 'Rules', gnn: 'Rules + GNN', hardened: 'Hardened' }[mode] || mode;
    return `<div class="heldout"><div class="heldout-h">${name}${lv ? ` · red team L${lv}` : ''} on 20 unseen datasets <span>mean ± SD, seeds 101–120${S.ext && S.ext.rigor ? ` · <button class="linkish" data-jump="rigor">100 more + scale run</button>` : ''}</span></div>${whisker('Precision', v.precision)}${whisker('Recall', v.recall)}${whisker('F1', v.f1)}</div>`;
  }

  function renderMetrics() {
    const m = S.res.metrics, b = S.res.baseline;
    const bank = S.scope === 'bank' ? S.res : S.other, cons = S.scope === 'bank' ? S.other : S.res;
    const fpReduction = b.fp ? 1 - m.fp / b.fp : 0;
    const gm = S.alt ? (S.model !== 'rules' ? m : S.alt.metrics) : null, rm = S.alt ? (S.model !== 'rules' ? S.alt.metrics : m) : null;
    const ho = S.scope === 'consortium' ? heldout(S.model) : null;
    const hoR = heldout('rules'), hoG = heldout(S.model === 'rules' ? 'gnn' : S.model);
    const hs = S.ext && S.ext.heldout && S.ext.heldout.ringMapping;
    $('#tab-metrics').innerHTML = `
      ${proofStrip()}
      ${box('quality', 'Detection quality', 'on our synthetic data, vs planted labels', `
      <div class="kpis">
        <div class="kpi good"><span>Precision</span><b>${pct(m.precision)}${pm(ho && ho.precision)}</b><small>${m.tp} of ${m.flagged} alerts are mules</small></div>
        <div class="kpi good"><span>Recall</span><b>${pct(m.recall)}${pm(ho && ho.recall)}</b><small>${m.tp} of ${m.tp + m.fn} mules caught</small></div>
        <div class="kpi ${m.fp > 5 ? 'bad' : ''}"><span>False pos.</span><b>${m.fp}</b><small>${m.hubFP} on merchants / payroll · FPR ${pct(m.fpr)}</small></div>
        <div class="kpi"><span>Rings</span><b>${m.ringsHit}/${m.rings}</b><small>F1 ${m.f1.toFixed(3)}${ho ? ` <em class="pm" title="Mean ± SD across 20 unseen datasets">(${(ho.f1[0] * 100).toFixed(1)}±${sdTxt(ho.f1)} unseen)</em>` : ''}</small></div>
      </div>
      ${S.scope === 'consortium' ? heldoutStrip(S.model) : ''}
      ${apLine()}
      <div class="confusion">
        <div><b style="color:var(--red)">${m.tp}</b><span>True positive</span></div>
        <div><b style="color:var(--amber)">${m.fp}</b><span>False positive</span></div>
        <div><b style="color:var(--violet)">${m.fn}</b><span>Missed</span></div>
        <div><b>${m.tn}</b><span>True negative</span></div>
      </div>`)}
      ${box('legacy', 'vs legacy volume rule', `−${pct(fpReduction)} false positives`, `
      <table class="compare">
        <tr><th></th><th>MuleScope</th><th>Volume rule</th></tr>
        <tr><td>Precision</td><td class="us">${pct(m.precision)}</td><td class="them">${pct(b.precision)}</td></tr>
        <tr><td>Recall</td><td class="us">${pct(m.recall)}</td><td class="them">${pct(b.recall)}</td></tr>
        <tr><td>False positives</td><td class="us">${m.fp}</td><td class="them">${b.fp}</td></tr>
        <tr><td>Merchants / payroll flagged</td><td class="us">${m.hubFP}</td><td class="them">${b.hubFP}</td></tr>
      </table>
      <div class="callout">The volume rule (≥25 counterparties or ≥₹5 L moved) raised <b>${b.fp}</b> false alarms, <b>${b.hubFP}</b> of them on legitimate merchants and payroll. MuleScope cuts false positives by <b>${pct(fpReduction)}</b> while catching ${(m.recall / Math.max(0.001, b.recall)).toFixed(1)}× more mules.</div>`)}
      ${fairnessBox()}
      ${(S.ringVis = { bank: bank.metrics.ringMapping, cons: cons.metrics.ringMapping }, '')}${box('scope', 'Single bank vs consortium', `${pct(bank.metrics.ringMapping)} → ${pct(cons.metrics.ringMapping)} ring visibility`, `
      <table class="compare">
        <tr><th></th><th>One bank alone</th><th>Consortium</th></tr>
        <tr class="lead"><td>Ring members mapped together</td><td class="them">${pct(bank.metrics.ringMapping)}</td><td class="us">${pct(cons.metrics.ringMapping)}</td></tr>
        ${hs && !S.csv ? `<tr><td>Same, 20 unseen datasets</td><td class="them num">${(hs.bank[0] * 100).toFixed(1)}<em class="pm">±${sdTxt(hs.bank)}</em></td><td class="us num">${(hs.consortium[0] * 100).toFixed(1)}<em class="pm">±${sdTxt(hs.consortium)}</em></td></tr>` : ''}
        <tr><td>Recall</td><td class="them">${pct(bank.metrics.recall)}</td><td class="us">${pct(cons.metrics.recall)}</td></tr>
        <tr><td>Precision</td><td>${pct(bank.metrics.precision)}</td><td class="us">${pct(cons.metrics.precision)}</td></tr>
      </table>
      <div class="note">Each bank still flags its own mule accounts on local signals, so recall stays high. What it misses is ${pct(1 - bank.metrics.ringMapping)} of the cross-bank ring structure and the shared cash-out paths.</div>
      <div class="callout">Each bank sees only its own book. Loops and hops that cross banks stay invisible until banks join the graph on <b>pseudonymous account tokens</b>, with no raw customer data shared.</div>`)}
      ${S.alt ? box('gnn', 'Rules vs + graph neural network', `recall ${pct(rm.recall)} → ${pct(gm.recall)}`, `
      <table class="compare">
        <tr><th></th><th>Rules only</th><th>${S.model === 'hardened' && S.scope !== 'bank' ? 'Rules + hardened' : 'Rules + GNN'}</th></tr>
        <tr><td>Recall</td><td>${pct(rm.recall)}</td><td class="us">${pct(gm.recall)}</td></tr>
        <tr><td>Precision</td><td>${pct(rm.precision)}</td><td class="us">${pct(gm.precision)}</td></tr>
        <tr><td>False positives</td><td>${rm.fp}</td><td class="us">${gm.fp}</td></tr>
        ${hoR && hoG && S.scope === 'consortium' ? `<tr><td>F1, 20 unseen datasets</td><td class="num">${(hoR.f1[0] * 100).toFixed(1)}<em class="pm">±${sdTxt(hoR.f1)}</em></td><td class="us num">${(hoG.f1[0] * 100).toFixed(1)}<em class="pm">±${sdTxt(hoG.f1)}</em></td></tr>` : ''}
      </table>
      <div class="callout">A <b>GraphSAGE</b> model trained with PyTorch Geometric on 40 synthetic graphs runs here in your browser. It can raise a score (reason <code>G1</code>) but never removes a reason code, so mule patterns it never saw in training are still caught by the rules.</div>`) : ''}
      ${box('curve', 'Precision / recall by threshold', `threshold ${S.th}`, `<div class="chart">${curveSvg(S.res.curve)}</div>`)}
      ${queueBox()}
      ${rigorBox()}
      ${extraBoxes()}
    `;
    if (S.data.unlabeled) $('#tab-metrics').insertAdjacentHTML('afterbegin', `<div class="callout">This file has no mule labels, so precision, recall and the comparisons below can't be measured. Scores, clusters and reasons are still live.</div>`);
    wireBoxes('#tab-metrics');
    $$('#tab-metrics [data-jump]').forEach((b) => (b.onclick = () => jumpToBox(b.dataset.jump)));
    const br = $('#blindRun');
    if (br && window.MuleBlind) br.onclick = () => {
      const out = $('#blindOut');
      out.textContent = 'scoring twice…';
      setTimeout(() => {
        const useGnn = S.model !== 'rules' && S.models;
        const c = window.MuleBlind.check(E, S.data, S.th, S.scope, useGnn ? { gnn: gnnFor(S.scope) } : {});
        out.innerHTML = c.changed ? `<span class="bad">${c.changed} of ${c.accounts} accounts changed (first ${c.first})</span>` : `<span class="ok">✓ ${c.accounts} accounts, 0 scores changed · ${c.ms} ms</span>`;
      }, 20);
    };
    if (window.MuleROI && S.roi) window.MuleROI.wire($('#tab-metrics'), S.roi, roiMeasured());
    $$('#tab-metrics tr[data-id]').forEach((tr) => (tr.onclick = () => selectAccount(tr.dataset.id)));
  }

  // ---------- rigour: 95% intervals, 100 extra unseen seeds, scale run, money-weighted recall, ablation ----------
  function rigorBox() {
    const g = S.ext && S.ext.rigor;
    if (!g || S.data.unlabeled) return '';
    const esc = (t) => String(t).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    const n1 = (v) => (v * 100).toFixed(1);
    const ci = (s) => `<td class="num">${n1(s.mean)}<em class="pm" title="95% t-interval across datasets">${n1(s.ci95[0])}–${n1(s.ci95[1])}</em></td>`;
    const row = (name, sub, x) => `<tr><td>${name}<small class="sub">${sub}</small></td>${ci(x.precision)}${ci(x.recall)}${ci(x.f1)}</tr>`;
    const sc = g.scale;
    const g2 = S.ext.extra && S.ext.extra.averagePrecision;
    const bg = S.ext.scale && S.ext.scale.big;
    const auc = S.ext.scale && S.ext.scale.rocAuc;
    const abl = g.ablation.map((a) => `<tr${a.code === 'none' ? ' class="lead"' : ''}><td>${a.code === 'none' ? 'Nothing removed' : `<code>${esc(a.code)}</code> ${esc(a.label)}`}</td><td class="num">${a.rules ? n1(a.rules.f1) : '–'}</td><td class="num">${n1(a.gnn.f1)}</td></tr>`).join('');
    return box('rigor', 'How we tested', `${g.test.gnnL0.f1.n + g.extended.gnnL0.f1.n} unseen datasets · ${((S.ext.scale && S.ext.scale.big) ? S.ext.scale.big.accounts : sc.accounts).toLocaleString('en-IN')}-account run · label-blind`, `
      <div class="callout">The threshold was fixed at 50 before any test data was scored. The graph neural network learned on seeds 1–40 and picked its cut-off on 41–50. None of the datasets below were used for training or tuning. Small grey figures are 95% confidence intervals.</div>
      <table class="compare rigor"><tr><th>Rules + GNN</th><th>Precision</th><th>Recall</th><th>F1</th></tr>
        ${row('Test set', `${g.test.gnnL0.f1.n} datasets, seeds ${g.test.seeds}`, g.test.gnnL0)}
        ${row('Extra check', `${g.extended.gnnL0.f1.n} more datasets, seeds ${g.extended.seeds}`, g.extended.gnnL0)}
        ${row('Scale run', `${sc.runs.length} graphs of ${sc.accounts.toLocaleString('en-IN')} accounts, ${sc.rings} rings, ${(sc.txns / 1000).toFixed(0)}k transfers, scored in ${(sc.ms / 1000).toFixed(1)} s`, sc)}
        ${bg ? `<tr class="lead"><td>Large scale run<small class="sub">one graph of ${bg.accounts.toLocaleString('en-IN')} accounts, ${bg.rings} rings, ${(bg.txns / 1e6).toFixed(1)} million transfers, scored with the GNN in ${(bg.ms / 1000).toFixed(1)} s; ${bg.ringsHit}/${bg.rings} rings caught, ${bg.fp} false alarms, ${bg.hubFP} on merchants or payroll</small></td><td class="num">${n1(bg.precision)}</td><td class="num">${n1(bg.recall)}</td><td class="num">${n1(bg.f1)}</td></tr>` : ''}
      </table>
      <div class="callout blind"><b>Label-blind:</b> the detector never sees the answers. Wipe every hidden label (mule flag, ring, role, account type) and every score and reason stays identical; only the evaluator reads labels. <button class="tag" id="blindRun">Run the check now</button> <span id="blindOut"></span></div>
      <table class="compare"><tr><th></th><th>MuleScope</th><th>Baseline</th></tr>
        <tr><td>Recall under all red-team tactics<small class="sub">hardened model vs rules, ${g.extended.hardenedL4.recall.n} datasets</small></td><td class="us num">${n1(g.extended.hardenedL4.recall.mean)}%</td><td class="them num">${n1(g.extended.rulesL4.recall.mean)}%</td></tr>
        <tr><td>Money-weighted recall<small class="sub">share of rupees paid into mules that reach a flagged account, vs volume rule</small></td><td class="us num">${n1(g.extended.moneyRecall.mean)}%</td><td class="them num">${n1(g.extended.moneyRecallVolume.mean)}%</td></tr>
      </table>
      ${g2 ? `<table class="compare rigor"><tr><th>Average precision<small class="sub">area under the precision-recall curve; ties counted against us</small></th><th>Mean</th><th>95% CI</th></tr>
        ${['test', 'extended', 'all'].map((k) => { const x = g2[k]; return `<tr${k === 'all' ? ' class="lead"' : ''}><td>${k === 'test' ? 'Test set' : k === 'extended' ? 'Extra check' : 'All unseen'}<small class="sub">${x.n} datasets, seeds ${x.seeds}</small></td><td class="us num">${x.mean.toFixed(4)}</td><td class="num">${x.ci95[0].toFixed(4)}–${Math.min(1, x.ci95[1]).toFixed(4)}</td></tr>`; }).join('')}
        ${auc ? `<tr><td>ROC-AUC<small class="sub">area under the ROC curve, ties count half; ${auc.all.n} datasets, seeds ${auc.all.seeds}</small></td><td class="us num">${auc.all.mean.toFixed(4)}</td><td class="num">${auc.all.ci95[0].toFixed(4)}–${Math.min(1, auc.all.ci95[1]).toFixed(4)}</td></tr>` : ''}
      </table>` : ''}
      <table class="compare"><tr><th>Signal switched off</th><th>F1 rules only</th><th>F1 rules + GNN</th></tr>${abl}</table>
      <p class="note">Mean F1 on seeds ${g.test.seeds}. In rules-only mode every rule earns its place: dropping <code>R1</code> cuts F1 to ${n1(g.ablation.find((a) => a.code === 'R1').rules.f1)}%. With the GNN on, it covers for any single missing rule. We keep all rules because they still catch patterns the GNN never trained on, and each one gives investigators a reason code.</p>`);
  }

  // what-if: which signals, if absent, would clear this account
  function whatIfBox(s) {
    if (!window.MuleWhatIf || !s.reasons.some((r) => r.pts > 0)) return '';
    const w = window.MuleWhatIf.compute(s.reasons, s.score, S.th);
    const nm = (c) => (E.REASONS[c] ? E.REASONS[c].label : c);
    const rows = w.rows.map((r) => `<tr><td><code>${r.code}</code> ${nm(r.code)}</td><td class="num">${r.pts > 0 ? '+' : ''}${r.pts}</td><td class="num">${r.without}</td><td>${w.flagged ? (r.clears ? '<span class="wi clr">would clear</span>' : '<span class="wi hold">still flagged</span>') : ''}</td></tr>`).join('');
    const head = !w.flagged ? `Below the threshold by <b>${w.gap}</b> points. One more signal of that size would raise an alert.`
      : w.single.length ? `Removing <b>${w.single.length === 1 ? 'one signal' : 'any one of ' + w.single.length + ' signals'}</b> would clear it: ${w.single.map((c) => `<code>${c}</code>`).join(', ')}. The case rests on ${w.single.length === 1 ? 'that one signal' : 'those signals'}, so check ${w.single.length === 1 ? 'it' : 'them'} first.`
      : `No single signal clears it. It takes removing <b>${w.minSet.length}</b> together (${w.minSet.map((c) => `<code>${c}</code>`).join(' + ')}) to drop the score to ${w.after}. The evidence is independent, which makes the alert hard to argue away.`;
    return box('i-whatif', 'What if', w.flagged ? (w.single.length ? `${w.single.length} signal${w.single.length > 1 ? 's' : ''} would clear it` : `needs ${w.minSet.length} signals removed to clear`) : `${w.gap} points under threshold`, `
      <p class="note">${head}</p>
      <table class="compare whatif"><tr><th>Signal removed</th><th>Points</th><th>Score</th><th></th></tr>${rows}</table>
      <p class="note">Threshold ${S.th}. Scores add up per signal, so this is exact for the rules; <code>R8</code> also depends on neighbours and <code>G1</code> on the model, so treat those rows as close estimates.</p>`);
  }

  // average precision line in the quality card, links to the full table in How we tested
  function apLine() {
    const ap = S.ext && S.ext.extra && S.ext.extra.averagePrecision;
    if (!ap || S.data.unlabeled) return '';
    return `<button class="apline" data-jump="rigor"><span>Average precision</span><b>${ap.all.mean.toFixed(3)}</b><small>95% CI ${ap.all.ci95[0].toFixed(4)}–${Math.min(1, ap.all.ci95[1]).toFixed(4)} across ${ap.all.n} unseen datasets</small></button>`;
  }

  // time to detect each mule, from a 30-day hour-by-hour replay on unseen datasets
  // ---------- investigator queue: top-k precision / recall and precision at a real-world mule rate ----------
  function queueBox() {
    if (!window.MuleQueue || !S.res || !S.data) return '';
    const Q = window.MuleQueue, q = Q.compute(S.data, S.res.scores, S.th), h = S.ext.queue;
    const hk = (k) => (h ? h.top.find((t) => t.k === k) : null);
    const pr = (x) => (x == null ? 'n/a' : pct(x));
    const rows = q.top.map((t) => { const u = hk(t.k); return `<tr><td>Top ${t.k} alerts</td><td class="num">${pct(t.precision)}${t.ceiling < 1 ? `<em class="pm" title="Only ${q.pos} mules exist in this dataset, so ${pct(t.ceiling)} is the most any model can reach">max ${pct(t.ceiling)}</em>` : ''}</td><td class="num">${pct(t.recall)}</td><td class="us num">${u ? `${(u.precision[0] * 100).toFixed(1)} / ${(u.recall[0] * 100).toFixed(1)}` : 'n/a'}</td></tr>`; }).join('');
    const atR = h ? `${(h.precisionAtRate[0] * 100).toFixed(1)}<em class="pm">±${sdTxt(h.precisionAtRate)}</em>` : 'n/a';
    return box('queue', 'Investigator queue', `precision ${pr(q.precisionAtRate)} at a 2.6% mule rate`, `
      <table class="tbl"><tr><th></th><th>Precision</th><th>Recall</th><th>20 unseen datasets (P / R)</th></tr>${rows}
        <tr><td>At threshold ${S.th}, as generated (${pct(q.prevalence)} mules)</td><td class="num">${pct(q.precision)}</td><td class="num">${pct(q.pos ? q.tp / q.pos : 0)}</td><td class="us num">${h ? (h.precision[0] * 100).toFixed(1) : 'n/a'}</td></tr>
        <tr><td>Same alerts if mules were 2.6% of accounts</td><td class="num">${pr(q.precisionAtRate)}</td><td class="num">same</td><td class="us num">${atR}</td></tr>
      </table>
      <div class="callout">Investigators work a queue from the top, so this reports the top 25, 50 and 100 alerts the way the <a href="https://arxiv.org/abs/2610.21314" target="_blank" rel="noopener">RBIH NFPC study</a> scores detectors. Our generator plants about ${pct(q.prevalence)} mules; in RBIH's real Indian bank data only 2.6% of labelled accounts are mules. The last row reweights innocent accounts to that rate (each false alarm counts about ${((q.pos / q.neg) * ((1 - Q.REAL_RATE) / Q.REAL_RATE)).toFixed(1)} times), so it is the honest precision to expect in production. Scoring is unchanged.</div>`);
  }
  function detectBox() {
    const t = S.ext && S.ext.extra && S.ext.extra.timing;
    if (!t || S.data.unlabeled) return '';
    const lbl = (h) => h < 24 ? h + 'h' : h === 24 ? '1 day' : Math.round(h / 24) + ' days';
    const bars = t.checkpoints.map((c) => `<div class="tt-row"><span class="tt-h">${lbl(c.hours)}</span><div class="tt-bars"><i class="us" style="width:${(c.recall * 100).toFixed(1)}%"></i><i class="them" style="width:${(c.legacy * 100).toFixed(1)}%"></i></div><span class="tt-v"><b>${pct(c.recall)}</b> <em>${pct(c.legacy)}</em></span></div>`).join('');
    return box('detect', 'Time to detect each mule', `median ${t.medianHours.toFixed(1)}h · ${pct(t.within24h)} inside a day`, `
      <div class="kpis">
        <div class="kpi good"><span>Median</span><b>${t.medianHours.toFixed(1)}h</b><small>first laundered transfer to alert</small></div>
        <div class="kpi good"><span>Inside 24h</span><b>${pct(t.within24h)}</b><small>volume rule ${pct(t.legacy.within24h)}</small></div>
        <div class="kpi"><span>Flagged</span><b>${t.flagged.toLocaleString('en-IN')}</b><small>of ${t.mules.toLocaleString('en-IN')} mules · volume rule ${t.legacy.flagged}</small></div>
      </div>
      <div class="tt-legend"><span><i class="us"></i>MuleScope</span><span><i class="them"></i>Volume rule</span><span>share of mules flagged, by time since each mule's first laundered transfer</span></div>
      <div class="tt">${bars}</div>
      <p class="note">Replayed in ${t.step}-hour steps over 30 days of transfers, on unseen datasets (seeds ${t.seeds.replace('-', '–')}). Each clock starts at that mule's own first non-cover transfer. This streaming replay uses the rules only, so its 30-day figure (${pct(t.checkpoints[t.checkpoints.length - 1].recall)}) sits below the full-graph recall with the GNN.</p>`);
  }

  // false alarms split by bank, account age and account type: live dataset plus 20 unseen datasets
  function fairnessBox() {
    const f = S.ext && S.ext.extra && S.ext.extra.fairness;
    if (!f || S.data.unlabeled) return '';
    const KIND = { customer: 'Personal', business: 'Business', merchant: 'Merchant', payroll: 'Payroll', biller: 'Biller' };
    let inn = 0, fa = 0;
    for (const a of S.data.accounts) { if (a.system || a.label || !KIND[a.kind]) continue; inn++; if (S.res.flagged.has(a.id)) fa++; }
    const bname = (c) => (E.BANK_BY_CODE[c] ? E.BANK_BY_CODE[c].name : c);
    const worst = Math.max(...f.bank.map((g) => g.rate), ...f.age.map((g) => g.rate), ...f.kind.map((g) => g.rate), 0.0001);
    const tbl = (head, rows, nm) => `<table class="compare fair"><tr><th>${head}</th><th>Innocent</th><th>False alarms</th><th>Rate</th></tr>${rows.map((g) => `<tr><td>${nm ? nm(g.group) : g.group}</td><td class="num">${g.accounts.toLocaleString('en-IN')}</td><td class="num">${g.falseAlarms}</td><td class="num"><span class="fbar"><i style="width:${(g.rate / worst * 100).toFixed(0)}%"></i></span>${(g.rate * 100).toFixed(2)}%</td></tr>`).join('')}</table>`;
    return box('fairness', 'False alarms by group', `${(f.rate * 100).toFixed(2)}% of innocent accounts · no group above ${(worst * 100).toFixed(2)}%`, `
      <div class="callout">A false alarm freezes an honest customer's money, so we check who pays for them. On this dataset <b>${fa}</b> of ${inn.toLocaleString('en-IN')} innocent accounts are flagged at threshold ${S.th}. Across ${f.seeds.replace('-', '–')} unseen datasets it is <b>${f.falseAlarms}</b> of ${f.innocent.toLocaleString('en-IN')} (${(f.rate * 100).toFixed(2)}%). Merchants, billers and payroll accounts, the classic victims of volume rules, had none.</div>
      ${tbl('Bank', f.bank, bname)}${tbl('Account age', f.age)}${tbl('Account type', f.kind)}
      <p class="note">Rules + GraphSAGE at threshold ${f.threshold}. Rates are per innocent account in each group. Real deployments should repeat this split on customer segments the bank is required to protect.</p>`);
  }

  // three credibility checks at the top of Metrics, each a link to its full box
  function proofStrip() {
    if (S.data.unlabeled) return '';
    const items = [];
    // hardest tests first: real-world mule rate, adaptive mules, outside data; then impact
    if (window.MuleQueue && S.res) { const q = window.MuleQueue.compute(S.data, S.res.scores, S.th); if (q && q.precisionAtRate != null) items.push(['queue', 'At a real-world mule rate', pct(q.precisionAtRate), 'alert precision if mules were 2.6% of accounts']); }
    const rt = S.ext && S.ext.redteam;
    if (rt) { const lv = rt.levels[rt.levels.length - 1]; items.push(['redteam', `Red team L${lv.level}`, `${pct(lv.rules.recall)} \u2192 ${pct(lv.hardened.recall)}`, 'recall vs mules that adapt, rules to hardened']); }
    const xt = S.ext && S.ext.external_trained;
    if (xt) { const cv = xt.tests.crossValidation.rows, ens = cv.find((r) => /Ensemble/.test(r.model)), leg = cv.find((r) => /Legacy/.test(r.model)); if (ens && leg) items.push(['external', 'IBM AMLSim, retrained', `F1 ${pct(ens.f1)}`, `vs ${pct(leg.f1)} volume rule \u00b7 0% before retraining`]); }
    const fr = freezeResult();
    if (fr && fr.headline) items.push(['freeze', 'Proportionate freeze', inrShort(fr.headline.innocentUsable), 'innocent balances kept usable']);
    if (!items.length) return '';
    return `<div class="proofs-h">Hardest tests first</div><div class="proofs">${items.map(([k, t, v, n]) => `<button class="proof-i" data-jump="${k}"><span>${t}</span><b>${v}</b><small>${n}</small></button>`).join('')}</div>`;
  }
  function jumpToBox(key) {
    const d = $(`#tab-metrics [data-box="${key}"]`);
    if (!d) return;
    d.open = true; S.closed.delete(key);
    d.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  }

  // ---------- investigation suite: proportionate freeze, cash-out timing, red team ----------
  function freezeResult() {
    if (!window.MuleFreeze) return null;
    if (S.freeze && S.freeze.res === S.res) return S.freeze.r;
    let r = null;
    try { r = window.MuleFreeze.analyze(E, S.data, S.res); } catch (err) { console.error(err); }
    S.freeze = { res: S.res, r };
    return r;
  }
  function extraBoxes() {
    let out = '';
    const fr = freezeResult();
    if (fr) {
      const h = fr.headline || {};
      out += box('freeze', 'Proportionate freeze', 'lien on traced money, not the whole account', `${window.MuleFreeze.headlineHTML(fr)}
        <div class="callout">Instead of freezing every account that touched fraud money, MuleScope traces the money hop by hop. It recommends a full freeze only for the mule ring core and a <b>lien on the traced amount</b> for everyone else, so shopkeepers, payroll accounts and other innocent receivers keep the rest of their balance. Click a row to inspect, and open an account's release request in the Inspector.</div>
        ${window.MuleFreeze.summaryHTML(fr, { limit: 10 })}`);
    }
    const co = S.ext && S.ext.cashout;
    if (co && window.MuleCashout) {
      const a = co.aggregate;
      const live = S.seed === 2029 && !S.injectCount && !S.csv;
      out += box('cashout', 'Money stopped before cash-out', `${Math.round(a.medianHoursEarlier)}h earlier than the volume rule`, `
        <div class="callout">Replaying 30 days hour by hour on ${a.seeds} unseen datasets, MuleScope raised its first alert a median <b>${a.medianHoursToFirst.toFixed(0)}h</b> after a ring started (volume rule: ${a.legacy.medianHoursToFirst.toFixed(0)}h, and it missed ${a.rings - a.legacy.ringsFlagged} of ${a.rings} rings). At that moment <b>${pct(a.savedPct)}</b> of laundered money had not yet been cashed out (volume rule: ${pct(a.legacy.savedPct)}). On rings both caught, MuleScope stopped <b>${inrShort(a.extraProtected)}</b> more from leaving first.</div>
        ${live ? window.MuleCashout.toHTML(co.seed2029) : '<p class="empty">The per-ring replay table is shown for the default dataset (seed 2029).</p>'}`);
    }
    out += detectBox();
    const rt = S.ext && S.ext.redteam;
    if (rt && window.MuleRedteam) {
      const lv = rt.levels[rt.levels.length - 1];
      out += box('redteam', 'Red team: mules that adapt', `all tactics: recall ${pct(lv['rules+gnn'].recall)} → ${pct(lv.hardened.recall)} hardened`, `
        <div class="callout">We attacked our own detector: mules split payments, wait longer between hops, mix in normal spending, and do all of it at once. Rules and the standard model break under slow and combined tactics. A <b>hardened GraphSAGE</b>, trained on evasive mules from separate training datasets, keeps recall at ${pct(lv.hardened.recall)} with precision ${pct(lv.hardened.precision)}. Tested on ${rt.nSeeds} unseen datasets.</div>
        ${window.MuleRedteam.toHTML(rt, S.ext.heldout)}`);
    }
    const hz = hardenedCompare();
    if (hz) {
      const rtd = S.data.redteam && S.data.redteam.level > 0 ? S.data.redteam : null;
      out += box('hardened', 'Default vs Hardened', rtd ? `red team L${rtd.level}: ${window.MuleHardened.headline(hz)}` : 'live on this data', window.MuleHardened.toHTML(hz, { redteam: rtd, current: S.model }));
    }
    const xt = S.ext && S.ext.external_trained;
    if (xt && window.MuleExternal) {
      const cv = xt.tests.crossValidation.rows, ens = cv.find((r) => /Ensemble/.test(r.model)), leg = cv.find((r) => /Legacy/.test(r.model));
      const ut = xt.tests.unseenTypology.rows[0];
      out += box('external', 'External benchmark: IBM AMLSim', `F1 ${pct(ens.f1)} vs ${pct(leg.f1)} legacy`, `
        <div class="callout">Our rules are tuned to Indian mule patterns, so on IBM's public AMLSim data they score F1 0% untrained. Retrained on IBM's own graphs, the same pipeline (gradient-boosted trees + GraphSAGE) reaches <b>F1 ${pct(ens.f1)}</b> with precision ${pct(ens.precision)} in 5-fold cross-validation, against ${pct(leg.f1)} for the volume rule. Trained only on cycle laundering, it still catches an unseen fan-in pattern at <b>F1 ${pct(ut.f1)}</b>. The lesson: calibrate per bank on its own labels.</div>
        ${window.MuleExternal.trainedHTML(xt, S.ext.external)}`);
    }
    if (window.MuleROI) {
      try { out += box('roi', 'Impact & compliance', 'estimates · Indian regulatory fit', window.MuleROI.panelHTML(S.roi = S.roi || {}, roiMeasured(), S.scope)); } catch (err) { console.error(err); }
    }
    return out;
  }
  function roiMeasured() {
    const r = S.res, live = r && !S.data.unlabeled && r.baseline && r.baseline.fp > 0;
    return window.MuleROI.measuredFrom({ cashout: S.ext && S.ext.cashout, fpOurs: live ? r.metrics.fp : undefined, fpLegacy: live ? r.baseline.fp : undefined, fpLabel: S.csv ? 'imported file' : `seed ${S.seed}` });
  }
  // Rules, Rules + GNN and Hardened on the current data (consortium view), reusing runs rescore() already made
  function hardenedCompare() {
    if (!window.MuleHardened || !S.models || !S.models.hardened || !S.data || S.data.unlabeled) return null;
    const k = S.data.txns.length + '|' + S.data.rings.length + '|' + S.th;
    if (S.hz && S.hz.data === S.data && S.hz.k === k) return S.hz.cmp;
    const known = {};
    if (S.scope === 'consortium') { known[S.model] = S.res; if (S.alt) known[S.model === 'rules' ? 'gnn' : 'rules'] = S.alt; }
    let cmp = null;
    try { cmp = window.MuleHardened.compare(E, S.data, S.models, S.th, known); } catch (err) { console.error(err); }
    S.hz = { data: S.data, k, cmp };
    return cmp;
  }
  // ---------- decision audit log (append-only, hash-chained, tokens only) ----------
  const MODE_NAME = { rules: 'Rules', gnn: 'Rules + GNN', hardened: 'Hardened' };
  S.audit = window.MuleAudit ? window.MuleAudit.create() : null;
  S.auditView = {};
  const auditTok = (id) => (window.MulePrivacy ? window.MulePrivacy.token(id) : id);
  function auditReasons(id) {
    const s = S.res && S.res.scores.get(id);
    return s ? s.reasons.filter((r) => r.pts > 0).sort((a, b) => b.pts - a.pts).slice(0, 3).map((r) => r.code) : [];
  }
  function audit(action, id, detail, reasons) {
    if (!S.audit) return;
    const sc = id && S.res && S.res.scores.get(id);
    S.audit.add({ accountToken: id ? auditTok(id) : '–', action, score: sc ? sc.score : null, threshold: S.th, reasonCodes: reasons || (id ? auditReasons(id) : []), modelMode: MODE_NAME[S.model] || S.model, detail: detail || '' });
    S.auditView = {};
  }
  function auditFlagged(ids, why) { ids.filter((m) => S.res.flagged.has(m)).forEach((m) => audit('Flagged', m, why)); }
  // freeze / lien recommendations as of the last logged decision; diff after anything that can change them
  function freezeSnap() {
    const fr = freezeResult(), m = new Map();
    if (fr) for (const [id, e] of fr.accounts) if (e.action === 'FULL' || e.action === 'LIEN') m.set(id, e);
    return m;
  }
  function auditFreezeBase() { S.auditFz = S.audit ? freezeSnap() : null; }
  function auditFreezeDiff(cause) {
    if (!S.audit || !S.auditFz) return;
    const now = freezeSnap(), prev = S.auditFz, out = [];
    for (const [id, e] of now) { const p = prev.get(id); if (!p || p.action !== e.action) out.push([e.action === 'FULL' ? 'Full freeze' : 'Lien', id, e.actionLabel]); }
    for (const [id] of prev) if (!now.has(id)) out.push(['Released', id, 'no traced fraud money at current settings']);
    const CAP = 25;
    out.slice(0, CAP).forEach(([a, id, d]) => audit(a, id, `${d} · ${cause}`));
    if (out.length > CAP) audit('Freeze update', null, `${out.length - CAP} more freeze changes · ${cause}`, []);
    S.auditFz = now;
  }
  function downloadAudit(kind) {
    if (!S.audit) return;
    const list = S.audit.entries();
    const body = kind === 'json' ? window.MuleAudit.toJSON(list) : window.MuleAudit.toCSV(list);
    const url = URL.createObjectURL(new Blob([body], { type: kind === 'json' ? 'application/json' : 'text/csv' }));
    const a = document.createElement('a'); a.href = url; a.download = `mulescope-audit-log.${kind}`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function auditBox() {
    if (!S.audit) return '';
    return box('i-audit', 'Decision audit log', `${S.audit.size()} records · hash-chained`, `<div class="audit-wrap">${auditHTML()}</div>`);
  }
  // verify / tamper test / restore work on the view only; the real log is never modified
  const auditList = () => (S.auditView.tampered ? S.auditView.tampered.list : S.audit.entries());
  const auditHTML = () => window.MuleAudit.toHTML(auditList(), 14, S.auditView);
  function redrawAudit(root) { const w = $(root + ' .audit-wrap'); if (w) { w.innerHTML = auditHTML(); wireAudit(root); } }
  async function auditAction(kind, root) {
    if (kind === 'csv' || kind === 'json') return downloadAudit(kind);
    if (kind === 'tamper') S.auditView = { tampered: window.MuleAudit.tamper(S.audit.entries()) };
    if (kind === 'restore') S.auditView = {};
    S.auditView.badge = await window.MuleAudit.verifyAsync(auditList());
    redrawAudit(root);
  }
  function wireAudit(root) { $$(root + ' [data-audit]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); auditAction(b.dataset.audit, root); })); }

  function openAppeal(id) {
    const fr = freezeResult();
    if (!fr || !window.MuleSAR) return;
    audit('Release request', id, (fr.accounts.get(id) || {}).actionLabel || 'appeal pack');
    try { window.MuleSAR.open({ title: `Release request · ${id}`, markdown: window.MuleFreeze.appealPack(fr, id), reportId: `release-request-${id}` }); }
    catch (err) { console.error(err); toast('The release request could not be built for this account.'); }
  }

  // collapsible cards that remember their open/closed state across re-renders
  // Metrics opens short: only detection quality is expanded; every other card shows its one-line summary
  S.closed = new Set(['legacy', 'fairness', 'scope', 'gnn', 'curve', 'queue', 'rigor', 'freeze', 'cashout', 'detect', 'redteam', 'hardened', 'external', 'roi']);
  function box(key, title, note, body) {
    return `<details class="box" data-box="${key}"${S.closed.has(key) ? '' : ' open'}><summary>${title}${note ? `<em>${note}</em>` : ''}</summary><div class="in">${body}</div></details>`;
  }
  function wireBoxes(root) {
    $$(root + ' details.box').forEach((d) => d.addEventListener('toggle', () => { if (d.open) S.closed.delete(d.dataset.box); else S.closed.add(d.dataset.box); }));
  }

  function scoreStyle(sc) {
    const c = sc >= S.th ? COLORS.red : sc >= S.th - 15 ? COLORS.amber : COLORS.slate;
    return `background:${c}22;color:${sc >= S.th - 15 ? c : 'var(--muted)'};border:1px solid ${c}66`;
  }


  // ---------- investigator case file (one ring, printable, no data leaves the browser) ----------
  // one-click FIU / SAR draft for an account or a cluster (built from the current graph state only)
  function openSar(ids, clusterName) {
    try {
      const report = window.MuleSAR.build({ data: S.data, result: S.res, engine: E, ids, clusterName, scope: S.scope, model: S.model === 'hardened' ? 'gnn' : S.model });
      window.MuleSAR.open(report);
      if (clusterName) audit('SAR drafted', ids[0], `cluster ${clusterName} · ${ids.length} accounts`); else audit('SAR drafted', ids[0], 'single account');
      if ($('#tab-inspect')) renderInspector();
    } catch (err) { console.error(err); toast('The SAR draft could not be built for this selection.'); }
  }
  function openCaseFile(c) {
    const mem = new Set(c.members);
    const esc = (t) => String(t).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    const inside = S.data.txns.filter((x) => mem.has(x.src) && mem.has(x.dst)).sort((a, b) => a.t - b.t);
    const entering = S.data.txns.filter((x) => !mem.has(x.src) && mem.has(x.dst) && !S.data.byId.get(x.src).system);
    const exiting = S.data.txns.filter((x) => mem.has(x.src) && !mem.has(x.dst));
    const cashOut = exiting.filter((x) => { const d = S.data.byId.get(x.dst); return d.system && (d.kind === 'atm' || d.id === 'EXT-OFFRAMP'); });
    const sum = (arr) => arr.reduce((t, x) => t + x.amt, 0);
    const all = [...inside, ...entering, ...exiting];
    const t0 = Math.min(...all.map((x) => x.t)), t1 = Math.max(...all.map((x) => x.t));
    const role = (id) => {
      const f = S.res.scores.get(id).f;
      if (f.cashShare >= 0.5) return 'Cash-out';
      const extIn = entering.filter((x) => x.dst === id).length;
      if (extIn >= 3) return 'Collector';
      return 'Layer / pass-through';
    };
    const rows = c.members.map((id) => S.res.scores.get(id)).sort((a, b) => b.score - a.score).map((s) => `<tr><td><b>${s.id}</b></td><td>${esc(E.BANK_BY_CODE[S.data.byId.get(s.id).bank].name)}</td><td>${role(s.id)}</td><td>${S.data.byId.get(s.id).age} d</td><td class="n">${s.score}</td><td>${s.reasons.filter((r) => r.pts > 0).slice(0, 3).map((r) => `<div><code>${r.code}</code> ${esc(r.detail)}</div>`).join('')}</td></tr>`).join('');
    const trail = inside.slice(0, 60).map((x) => `<tr><td>${when(x.t)}</td><td>${x.src}</td><td>→</td><td>${x.dst}</td><td class="n">${inr(x.amt)}</td></tr>`).join('');
    const banks = c.banks.map((b) => E.BANK_BY_CODE[b].name);
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Case file ${c.name}</title><style>
      body{font:13px/1.5 'IBM Plex Mono',ui-monospace,monospace;color:#16182a;max-width:960px;margin:32px auto;padding:0 24px}
      h1{font:700 26px Syne,system-ui,sans-serif;margin:0}h2{font:700 15px Syne,system-ui,sans-serif;margin:26px 0 8px;border-bottom:2px solid #5350D1;padding-bottom:4px}
      .sub{color:#666}.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-top:16px}.grid div{border:1px solid #ddd;border-radius:8px;padding:10px}.grid b{display:block;font-size:18px}
      table{width:100%;border-collapse:collapse}td,th{border-bottom:1px solid #eee;padding:6px 6px;text-align:left;vertical-align:top}th{font-size:11px;text-transform:uppercase;color:#777}
      .n{text-align:right;font-weight:600}code{background:#eeeefb;color:#3b38b8;padding:0 4px;border-radius:4px}ol li{margin:4px 0}.note{color:#777;font-size:11px;margin-top:30px}
      @media print{button{display:none}}</style></head><body>
      <button onclick="print()" style="float:right;padding:8px 14px;border-radius:8px;border:1px solid #5350D1;background:#5350D1;color:#fff;cursor:pointer">Print / save PDF</button>
      <h1>Case file · ${c.name}</h1><div class="sub">Suspected ${esc(c.typology)} network · generated by MuleScope · synthetic data · dataset seed ${S.seed}</div>
      <div class="grid"><div><span>Accounts</span><b>${c.size}</b></div><div><span>Banks involved</span><b>${c.banks.length}</b></div><div><span>Value entering</span><b>${inrShort(sum(entering))}</b></div><div><span>Cashed out</span><b>${inrShort(sum(cashOut))}</b></div></div>
      <h2>Summary</h2><p>${c.size} accounts across ${esc(banks.join(', '))} moved ${inrShort(c.value)} between each other from ${when(t0)} to ${when(t1)} (${Math.max(1, Math.round((t1 - t0) / 24))} day window). ${entering.length} inbound payments from ${new Set(entering.map((x) => x.src)).size} outside accounts entered the network, and ${pct(sum(cashOut) / Math.max(1, sum(entering)))} of that value left as ATM or off-ramp withdrawals.</p>
      <h2>Accounts and reasons</h2><table><tr><th>Account</th><th>Bank</th><th>Likely role</th><th>Age</th><th class="n">Score</th><th>Top reasons</th></tr>${rows}</table>
      <h2>Money trail inside the network${inside.length > 60 ? ` (first 60 of ${inside.length})` : ''}</h2><table><tr><th>When</th><th>From</th><th></th><th>To</th><th class="n">Amount</th></tr>${trail}</table>
      <h2>Suggested next steps</h2><ol><li>Place a debit hold on the highest-scoring accounts pending review at each bank listed.</li><li>Request KYC and device records for the collector and cash-out accounts from ${esc(banks.join(', '))}.</li><li>Trace the ${new Set(entering.map((x) => x.src)).size} paying accounts as possible victims and contact them.</li><li>Prepare a suspicious transaction report with this file attached.</li></ol>
      <div class="note">All accounts and transactions are synthetic. Scores and reasons come from MuleScope's reason-code engine${S.model !== 'rules' && S.models ? ' and its GraphSAGE model' : ''}; they support, not replace, an analyst's judgement.</div></body></html>`;
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    const w = window.open(url, '_blank');
    if (!w) { const a = document.createElement('a'); a.href = url; a.download = `mulescope-case-${c.name}.html`; a.click(); }
  }

  function renderClusters() {
    const multi = S.res.clusters.filter((c) => c.size > 1);
    const singles = S.res.clusters.filter((c) => c.size === 1);
    $('#clCount').textContent = multi.length ? ` ${multi.length}` : '';
    const card = (c) => `
      <div class="card" data-cl="${c.id}">
        <div class="top"><span class="name">${c.name} · ${c.typology}</span><span class="scorepill" style="${scoreStyle(c.maxScore)}">${c.maxScore}</span></div>
        <div class="meta">${c.size} accounts · ${c.banks.length} bank${c.banks.length > 1 ? 's' : ''} · ${inrShort(c.value)} moved inside</div>
        <div>${c.banks.map((b) => `<span class="chip">${b}</span>`).join('')}${c.truthRing ? `<span class="chip t">truth: ${c.truthRing} · ${Math.round(c.purity * 100)}% pure</span>` : '<span class="chip" style="color:var(--amber)">no planted ring</span>'}${c.size > 1 ? `<button class="casebtn" data-case="${c.id}">Case file ↗</button>` : ''}${window.MuleSAR ? `<button class="sarbtn" data-sarcl="${c.id}">SAR draft</button>` : ''}</div>
      </div>`;
    $('#tab-clusters').innerHTML = `
      <h3>Mule clusters (${multi.length})</h3>
      ${multi.map(card).join('') || '<p class="empty">No multi-account clusters at this threshold.</p>'}
      <h3>Isolated alerts (${singles.length})</h3>
      ${singles.map(card).join('') || '<p class="empty">None.</p>'}`;
    $$('#tab-clusters .casebtn').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); openCaseFile(S.res.clusters.find((x) => x.id === b.dataset.case)); }));
    $$('#tab-clusters [data-sarcl]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); const cl = S.res.clusters.find((x) => x.id === b.dataset.sarcl); openSar(cl.members, cl.size > 1 ? cl.name : null); }));
    $$('#tab-clusters .card').forEach((el) => {
      el.onclick = () => {
        const c = S.res.clusters.find((x) => x.id === el.dataset.cl);
        $$('#tab-clusters .card').forEach((x) => x.classList.remove('on')); el.classList.add('on');
        S.selected = c.members[0];
        setFocus(c.members, `${c.name} · ${c.typology} · ${c.size} accounts across ${c.banks.length} banks`);
      };
    });
  }

  function clusterOf(id) { return S.res.clusters.find((c) => c.members.includes(id)); }

  function renderAlerts() {
    const rows = [...S.res.flagged].map((id) => S.res.scores.get(id)).sort((a, b) => b.score - a.score);
    $('#alCount').textContent = rows.length ? ` ${rows.length}` : '';
    $('#tab-alerts').innerHTML = `
      <div class="row-actions"><span>${rows.length} accounts at score ≥ ${S.th}</span><button class="ghost small" id="csv">Export case file (CSV)</button></div>
      <table class="alerts"><tr><th>Account</th><th>Bank</th><th>Score</th><th>Why</th></tr>
      ${rows.map((s) => `<tr data-id="${s.id}"><td>${s.id}</td><td>${S.data.byId.get(s.id).bank}</td><td><span class="scorepill" style="${scoreStyle(s.score)}">${s.score}</span></td><td>${s.reasons.filter((r) => r.pts > 0).slice(0, 3).map((r) => r.code).join(' ')}</td></tr>`).join('')}
      </table>`;
    $$('#tab-alerts tr[data-id]').forEach((tr) => (tr.onclick = () => selectAccount(tr.dataset.id)));
    $('#csv').onclick = () => exportCsv(rows);
  }

  function exportCsv(rows) {
    const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
    const lines = [['account', 'bank', 'score', 'cluster', 'typology', 'inflow_inr', 'outflow_inr', 'reasons'].join(',')];
    for (const s of rows) {
      const c = clusterOf(s.id);
      lines.push([s.id, S.data.byId.get(s.id).bank, s.score, c ? c.name : '', c ? c.typology : '', Math.round(s.f.inAmt), Math.round(s.f.outAmt), esc(s.reasons.map((r) => `${r.code} ${E.REASONS[r.code].label} (${r.pts > 0 ? '+' : ''}${r.pts}): ${r.detail}`).join(' | '))].join(','));
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `mulescope-alerts-seed${S.seed}-th${S.th}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // ---------- investigator copilot (deterministic, graph-grounded, in-browser) ----------
  function copilotRefs(out) {
    out.querySelectorAll('.pa-ref').forEach((x) => {
      x.title = window.MulePrivacy ? `${x.dataset.go} · token ${window.MulePrivacy.token(x.dataset.go)}` : x.dataset.go;
      x.onclick = (ev) => {
        ev.preventDefault();
        const go = x.dataset.go;
        if (!nodeById.has(go)) return;
        S.pulse.set(go, performance.now());
        setFocus([go, ...(adj.get(go) || [])], `${go} (from Copilot)`);
      };
      x.ondblclick = (ev) => { ev.preventDefault(); if (nodeById.has(x.dataset.go)) selectAccount(x.dataset.go); };
    });
    // analyst rating of each answer, kept only in this browser
    const KEY = 'mulescope.cpRatings';
    const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || { up: 0, down: 0 }; } catch (e) { return { up: 0, down: 0 }; } };
    out.querySelectorAll('.pa-vote').forEach((b) => (b.onclick = () => {
      const r = load(); r[b.dataset.vote] = (r[b.dataset.vote] || 0) + 1;
      try { localStorage.setItem(KEY, JSON.stringify(r)); } catch (e) { /* storage off */ }
      const box = b.closest('.pa-rate');
      box.querySelectorAll('.pa-vote').forEach((v) => { v.disabled = true; v.classList.toggle('on', v === b); });
      box.querySelector('.pa-rated').textContent = `Rated · ${r.up} 👍 ${r.down} 👎 in this browser`;
      if (S.copilot) S.copilot.html = out.innerHTML;
    }));
  }
  async function askCopilot(q, id, c) {
    const out = $('#cpOut');
    if (!out || !q.trim()) return;
    out.innerHTML = '<p class="cp-wait">Reading the graph…</p>';
    const t0 = performance.now();
    try {
      const ctx = window.PilotAgents.context({
        data: S.data, result: S.res, engine: E, selectedId: id, clusterId: c && c.size > 1 ? c.id : undefined,
        scope: S.scope, threshold: S.th, gnnModel: gnnFor(S.scope),
      });
      const ans = await window.PilotAgents.ask(q, ctx);
      if (S.selected !== id) return;
      const ms = Math.round(performance.now() - t0);
      const html = `<div class="cp-q">${q.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]))}<span>${ms} ms</span></div>` + window.PilotAgents.render(ans, { label: (x) => x });
      S.copilot = { id, html };
      out.innerHTML = html;
      copilotRefs(out);
      const refs = (ans.refs || []).filter((r) => nodeById.has(r));
      if (refs.length > 1) { const now = performance.now(); refs.forEach((r) => S.pulse.set(r, now)); setFocus(refs, `Copilot · ${refs.length} accounts cited`); }
    } catch (e) {
      out.innerHTML = '<p class="cp-wait">Copilot could not answer that from this graph. Try one of the suggested questions.</p>';
    }
  }
  function wireCopilot(id, c) {
    if (!window.PilotAgents || !$('#copilot')) return;
    $$('#copilot .cp-chip').forEach((b) => (b.onclick = () => { const q = window.PilotAgents.CHIPS[+b.dataset.q]; $('#cpInput').value = q; askCopilot(q, id, c); }));
    $('#cpForm').onsubmit = (ev) => { ev.preventDefault(); askCopilot($('#cpInput').value, id, c); };
    copilotRefs($('#cpOut'));
  }

  function renderInspector() {
    const el = $('#tab-inspect');
    if (!S.selected) { el.innerHTML = '<p class="empty">Click any account on the graph, or a row in Alerts.</p>' + auditBox(); wireAudit('#tab-inspect'); wireBoxes('#tab-inspect'); return; }
    const id = S.selected, a = S.data.byId.get(id), s = S.res.scores.get(id), f = s.f;
    const flagged = isAlert(s);
    const col = flagged ? COLORS.red : s.score >= S.th - 15 ? COLORS.amber : COLORS.green;
    const c = clusterOf(id);
    const tx = S.data.txns.filter((x) => x.src === id || x.dst === id).sort((p, q) => p.t - q.t);
    const big = tx.filter((x) => x.amt >= 3000);
    const shown = (big.length >= 6 ? big : tx).slice(0, 16);
    const label = (oid) => { const o = S.data.byId.get(oid); return o.system ? `<span style="color:var(--muted)">${o.name}</span>` : `<a data-go="${oid}">${oid}</a>`; };
    el.innerHTML = `
      <div class="insp-head">
        <div><h2>${id}</h2><p>${E.BANK_BY_CODE[a.bank].name} · account age ${a.age} days${s.gnn != null ? ` · GNN ${Math.round(s.gnn * 100)}% mule-like` : ''}</p>
          ${c && c.size > 1 ? `<span class="chip r">${c.name} · ${c.typology}</span>` : ''}${f.hub ? '<span class="chip h">hub profile</span>' : ''}</div>
        <div class="bigscore"><b style="color:${col}">${s.score}</b><span>${flagged ? 'Alert' : s.score >= S.th - 15 ? 'Watchlist' : 'Normal'}</span></div>
      </div>
      <div class="bar"><i style="width:${s.score}%;background:${col}"></i></div>
      ${flagged || fbStore().has(id) ? `<div class="insp-fb" id="inspFb">${fbBlockHTML(id)}</div>` : ''}
      ${window.MuleSAR && (flagged || (c && c.size > 1)) ? `<div class="insp-actions">${flagged ? `<button class="sarbtn" data-sar="acct">Generate FIU / SAR draft</button>` : ''}${c && c.size > 1 ? `<button class="sarbtn" data-sar="cluster">SAR draft · ${c.name} (${c.size})</button>` : ''}</div>` : ''}
      ${window.PilotAgents ? `<div class="copilot" id="copilot">
        <div class="cp-head"><span>Ask Copilot</span><small>Answers from this graph only · no data leaves your browser</small></div>
        <div class="cp-chips">${window.PilotAgents.CHIPS.map((q, i) => `<button class="cp-chip" data-q="${i}">${q}</button>`).join('')}</div>
        <form class="cp-form" id="cpForm"><input id="cpInput" type="text" maxlength="200" autocomplete="off" placeholder="Ask about ${id}, its ring or any account ID" aria-label="Ask Copilot" /><button type="submit">Ask</button></form>
        <div class="cp-out" id="cpOut" aria-live="polite">${S.copilot && S.copilot.id === id ? S.copilot.html : ''}</div>
      </div>` : ''}
      ${box('i-ego', 'Counterparty network', `${(adj.get(id) || new Set()).size} direct`, `<div class="ego">${egoSvg(id)}</div><div class="hist">${histSvg(id)}</div>`)}
      ${box('i-why', 'Why this score', `${s.reasons.filter((r) => r.pts > 0).length} signals`, s.reasons.length ? s.reasons.map((r) => `<div class="reason ${r.pts < 0 ? 'neg' : r.code === 'R8' ? 'net' : r.code === 'G1' ? 'gnn' : ''}"><code>${r.code}</code><div><b>${E.REASONS[r.code].label}</b><small>${r.detail}</small></div><span class="pts">${r.pts > 0 ? '+' : ''}${r.pts}</span></div>`).join('') : '<p class="empty">No risk signals.</p>')}
      ${whatIfBox(s)}
      ${(() => { const fr = freezeResult(); if (!fr) return ''; const row = fr.accounts.get(id); return box('i-freeze', 'Proportionate action', row ? row.actionLabel : 'no traced money', window.MuleFreeze.inspectorHTML(fr, id) + (row ? `<div class="insp-actions"><button class="sarbtn" data-appeal="1">Release request (appeal pack)</button></div>` : '')); })()}
      ${box('i-prof', 'Profile', '', `<div class="stats">
        <div><span>Inflow</span><b>${inrShort(f.inAmt)}</b></div>
        <div><span>Outflow</span><b>${inrShort(f.outAmt)}</b></div>
        <div><span>Forwarded</span><b>${f.inAmt ? Math.round(Math.min(1.2, f.passRatio) * 100) + '%' : '–'}</b></div>
        <div><span>Median dwell</span><b>${f.medianDwell != null ? f.medianDwell.toFixed(1) + 'h' : '–'}</b></div>
        <div><span>Payers / payees</span><b>${f.uniqIn} / ${f.uniqOut}</b></div>
        <div><span>Cross-bank out</span><b>${Math.round(f.crossShare * 100)}%</b></div>
      </div>`)}
      ${box('i-trail', 'Money trail', shown.length < tx.length ? `${shown.length} of ${tx.length}` : `${tx.length} transfers`, `<div class="trail">${shown.map((x) => { const inb = x.dst === id; return `<div><span style="color:var(--muted)">${when(x.t)}</span><span class="${inb ? 'in' : 'out'}">${inb ? '←' : '→'}</span><span>${label(inb ? x.src : x.dst)}</span><b class="${inb ? 'in' : 'out'}">${inr(x.amt)}</b></div>`; }).join('')}</div>`)}
      ${window.MulePrivacy ? (() => { const pf = window.MulePrivacy.proof(a); return `<div class="proof"><span>Token hash proof</span><code>${pf.line}</code><small>Only the hash and token ${pf.token} leave ${E.BANK_BY_CODE[a.bank].name}. No name, phone, PAN or account number crosses a bank boundary.</small></div>`; })() : ''}
      ${auditBox()}
      <div class="truth">Synthetic ground truth: ${a.label ? `<b style="color:var(--red)">planted mule</b> · ${a.role} in ring ${a.ring}` : `legitimate ${HUB_KINDS.has(a.kind) ? a.kind : a.role ? a.role.replace('-', ' ') : 'customer'}`}. Not used by the scorer.</div>`;
    $$('#tab-inspect a[data-go], #tab-inspect [data-go]').forEach((x) => (x.onclick = () => selectAccount(x.dataset.go)));
    $$('#tab-inspect [data-sar]').forEach((b) => (b.onclick = () => (b.dataset.sar === 'cluster' ? openSar(c.members, c.name) : openSar([id], null))));
    $$('#tab-inspect [data-appeal]').forEach((b) => (b.onclick = () => openAppeal(id)));
    wireCopilot(id, c);
    wireAudit('#tab-inspect');
    wireBoxes('#tab-inspect');
  }

  // ego network of the selected account: neighbours on a ring, sized by value exchanged, coloured by risk
  function egoSvg(id) {
    const w = 360, h = 150, cx = w / 2, cy = h / 2;
    const flows = new Map();
    for (const x of S.data.txns) {
      if (x.src !== id && x.dst !== id) continue;
      const o = x.src === id ? x.dst : x.src;
      if (S.data.byId.get(o).system) continue;
      const e = flows.get(o) || { in: 0, out: 0 };
      if (x.dst === id) e.in += x.amt; else e.out += x.amt;
      flows.set(o, e);
    }
    const list = [...flows.entries()].sort((a, b) => (b[1].in + b[1].out) - (a[1].in + a[1].out)).slice(0, 14);
    if (!list.length) return '<p class="empty">No account-to-account transfers.</p>';
    const max = Math.max(...list.map(([, e]) => e.in + e.out));
    const me = S.res.scores.get(id);
    const col = (sc) => (sc >= S.th ? COLORS.red : sc >= S.th - 15 ? COLORS.amber : '#4a5a70');
    let g = '';
    list.forEach(([o, e], i) => {
      const ang = (i / list.length) * Math.PI * 2 - Math.PI / 2;
      const x = cx + Math.cos(ang) * 120, y = cy + Math.sin(ang) * 52;
      const sc = S.res.scores.get(o).score;
      const cross = S.data.byId.get(o).bank !== S.data.byId.get(id).bank;
      const wdt = 0.6 + 2.4 * ((e.in + e.out) / max);
      const c = col(sc);
      g += `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${e.out >= e.in ? '#ffb020' : '#3ddc97'}" stroke-opacity=".55" stroke-width="${wdt.toFixed(2)}" ${cross ? 'stroke-dasharray="3 2"' : ''}/>`;
      g += `<g data-go="${o}" style="cursor:pointer"><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${sc >= S.th ? 5 : 3.5}" fill="${c}" ${sc >= S.th ? `stroke="${c}" stroke-opacity=".4" stroke-width="4"` : ''}/><text x="${(x + (x < cx ? -7 : 7)).toFixed(1)}" y="${(y + 3).toFixed(1)}" text-anchor="${x < cx ? 'end' : 'start'}">${o}</text></g>`;
    });
    g += `<circle cx="${cx}" cy="${cy}" r="9" fill="${col(me.score)}" stroke="#e8f6fc" stroke-width="1.2"/>`;
    return `<svg viewBox="0 0 ${w} ${h}">${g}</svg>`;
  }
  // daily inflow (up) and outflow (down) for the selected account
  function histSvg(id) {
    const days = Math.ceil(E.HOURS / 24), inn = new Float64Array(days), out = new Float64Array(days);
    for (const x of S.data.txns) {
      const d = Math.min(days - 1, Math.floor(x.t / 24));
      if (x.dst === id) inn[d] += x.amt; else if (x.src === id) out[d] += x.amt;
    }
    const max = Math.max(...inn, ...out) || 1, w = 360, h = 56, mid = 26, bw = w / days;
    let g = `<line x1="0" x2="${w}" y1="${mid}" y2="${mid}" stroke="#1a202c"/>`;
    for (let d = 0; d < days; d++) {
      const a = (inn[d] / max) * 22, b = (out[d] / max) * 22;
      if (a) g += `<rect x="${(d * bw + 1).toFixed(1)}" y="${(mid - a).toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${a.toFixed(1)}" fill="#3ddc97" fill-opacity=".8"/>`;
      if (b) g += `<rect x="${(d * bw + 1).toFixed(1)}" y="${mid}" width="${(bw - 2).toFixed(1)}" height="${b.toFixed(1)}" fill="#ffb020" fill-opacity=".8"/>`;
    }
    g += `<text x="0" y="${h - 1}">D1</text><text x="${w - 22}" y="${h - 1}">D30</text><text x="${w / 2 - 50}" y="${h - 1}">daily in ▲ / out ▼</text>`;
    return `<svg viewBox="0 0 ${w} ${h}">${g}</svg>`;
  }

  function renderAbout() {
    $('#tab-about').innerHTML = `<div class="about">
      <h3>What this is</h3>
      <p><b>Cross-bank mule network detection</b>. A synthetic 30-day ledger across six fictional banks, with legitimate hubs and planted mule rings, scored by an explainable graph engine that runs entirely in your browser.</p>
      <h3>Two detectors, one score</h3>
      <p><b>Reason codes</b> are transparent rules built from known laundering patterns. A <b>GraphSAGE</b> graph neural network, trained with PyTorch Geometric on 40 synthetic graphs (separate seeds), runs in the browser and looks at each account's money-flow neighbourhood. The GNN can only raise a score, so every alert keeps its reasons, and patterns the GNN never saw in training are still caught by the rules.</p>
      <h3>Planted typologies</h3>
      <ul><li><b>Collector fan-out</b>: scam victims pay new accounts that split and forward within hours, then cash out.</li>
      <li><b>Cross-bank layering</b>: a compromised account pushes funds through 4–6 banks, losing a small cut per hop.</li>
      <li><b>Round-tripping</b>: a fake invoice cycles through 3–5 accounts and returns.</li>
      <li><b>Structuring / smurfing</b>: cash deposits of ₹45,000–₹49,999 funnelled to one aggregator.</li>
      <li>Some mules are rented accounts with salary and normal spending; some rings wait longer between hops.</li></ul>
      <h3>Hard negatives</h3>
      <p>Merchants with daily settlement, payroll, billers, salary sweeps to own accounts, migrant remittances, chit-fund organisers, cash-heavy vendors, landlords collecting rent near ₹50,000 and brand-new student accounts.</p>
      <h3>Reason codes</h3>
      <ul>${Object.entries(E.REASONS).map(([k, r]) => `<li><code>${k}</code> <b>${r.label}</b>: ${r.desc}</li>`).join('')}</ul>
      <h3>Honest evaluation</h3>
      <p>Weights were tuned on one seed and tested on 20 unseen seeds (threshold 50): precision <b>95.2%</b>, recall <b>85.6%</b>, ~3 false positives among ~615 accounts, 99% of planted rings found. A single bank alone reaches only <b>53.7%</b> recall.</p>
      <h3>Privacy</h3>
      <p>In a real consortium each bank would share salted, keyed hashes of account IDs plus transfer amounts and times, never names or KYC. The graph join happens on tokens.</p>
      <p style="color:var(--dim)">All data is synthetic. No real accounts, people or banks.</p></div>`;
  }

  function renderAll() {
    computeBankView(); renderStrip(); renderStream(); renderMetrics(); renderGraphInfo(); renderTools(); tlCompute(); tlDraw(); renderLegend(); renderClusters(); renderAlerts(); renderInspector(); renderAbout();
  }

  // ---------- controls ----------
  $('#th').oninput = (e) => {
    S.th = +e.target.value; $('#thVal').textContent = S.th;
    if (S.live) { liveThreshold(); return; }
    rescore(); renderAll(); clearTimeout(S.relayT); S.relayT = setTimeout(relayout, 250);
  };
  $('#th').addEventListener('change', () => auditFreezeDiff(`threshold ${S.th}`));
  $$('#scopeSeg button').forEach((b) => (b.onclick = () => {
    $$('#scopeSeg button').forEach((x) => x.classList.toggle('on', x === b));
    S.scope = b.dataset.scope; rescore(); renderAll(); relayout();
    toast(S.scope === 'bank'
      ? `<b>Single-bank view.</b> Each bank sees only its own book. Recall drops to ${pct(S.res.metrics.recall)} and rings fall apart.`
      : `<b>Consortium view.</b> Banks join the graph on pseudonymous tokens. Recall ${pct(S.res.metrics.recall)}, rings mapped end to end.`);
  }));
  $('#bankViewBtn').onclick = () => {
    if (!window.MulePrivacy) return;
    S.bankView = S.bankView ? null : 'AST';
    $('#bankViewBtn').classList.toggle('on', !!S.bankView);
    $('#bankViewBtn').setAttribute('aria-pressed', !!S.bankView);
    renderAll();
    if (S.bv) toast(`<div class="tline">Bank A view · ${E.BANK_BY_CODE[S.bankView].name}</div>Other banks' accounts are masked and <b>${S.bv.severedEdges.toLocaleString('en-IN')}</b> transfers into them are cut. On its own, a bank maps <b>${pct(S.ringVis.bank)}</b> of ring members together; sharing pseudonymous tokens maps <b>${pct(S.ringVis.cons)}</b>.`, 7000);
  };
  $$('#modelSeg button').forEach((b) => (b.onclick = () => {
    if (!S.models && b.dataset.model !== 'rules') { toast('The graph neural network model did not load, so scoring uses rules only.'); return; }
    if (b.dataset.model === 'hardened' && !S.models.hardened) { toast('The hardened model did not load. Rules + GNN is still available.'); return; }
    $$('#modelSeg button').forEach((x) => x.classList.toggle('on', x === b));
    S.model = b.dataset.model; rescore(); auditFreezeDiff(`model ${MODE_NAME[S.model]}`); renderAll(); relayout();
    if (S.model === 'hardened') toast(`<b>Hardened.</b> Recall ${pct(S.res.metrics.recall)}, precision ${pct(S.res.metrics.precision)}. ${S.scope === 'bank' ? 'Single bank view keeps the single-bank model; hardened weights cover the consortium graph.' : 'GraphSAGE trained on mules that split, slow down and blend in. Try Red team under Dataset.'}`, 6000);
    else toast(S.model === 'gnn'
      ? `<b>Rules + GNN.</b> Recall ${pct(S.res.metrics.recall)}, precision ${pct(S.res.metrics.precision)}. Reason codes stay; the model adds G1 where its neighbourhood view sees a mule.`
      : `<b>Rules only.</b> Recall ${pct(S.res.metrics.recall)}, precision ${pct(S.res.metrics.precision)}. Every score is explained by reason codes alone.`);
  }));
  $$('#viewSeg button').forEach((b) => (b.onclick = () => {
    $$('#viewSeg button').forEach((x) => x.classList.toggle('on', x === b));
    S.view = b.dataset.view; renderLegend();
  }));

  // ---------- load your own transactions (CSV, parsed in the browser) ----------
  if (window.MuleCSV && $('#csvBtn')) {
    $('#csvBtn').onclick = () => $('#csvFile').click();
    $('#csvFile').onchange = (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        let out;
        try { out = window.MuleCSV.load(String(reader.result), E, { name: file.name }); } catch (err) { console.error(err); toast('That file could not be read as CSV.'); return; }
        $('#csvInfo').innerHTML = window.MuleCSV.toHTML(out.validation);
        if (!out.ok) { toast('The file was not loaded. See the import notes under Dataset.'); return; }
        S.csv = file.name; S.data = out.data; S.injectCount = 0; S.rt = null; rtSync();
        S.selected = null; S.focus = null; S.copilot = null; S.pulse.clear();
        rescore(); buildGraph(true); renderAll();
        toast(`Loaded ${file.name}: ${S.data.txns.length.toLocaleString('en-IN')} transactions, ${S.res.flagged.size} alerts.`);
      };
      reader.readAsText(file);
      ev.target.value = '';
    };
  }
  S.ext = {};
  ['cashout', 'redteam', 'external', 'external_trained', 'heldout', 'rigor', 'extra', 'queue', 'scale'].forEach((k) => fetch(`model/${k}.json`).then((r) => (r.ok ? r.json() : null)).then((j) => { if (j) { S.ext[k] = j; if (S.res) renderMetrics(); } }).catch(() => {}));
  // ---------- red team this data: rewrite the planted rings with evasion tactics, then compare models ----------
  function rtSync() {
    const sel = document.getElementById('rtLevel'), btn = document.getElementById('rtRestore'), info = document.getElementById('rtInfo');
    if (!sel) return;
    const lv = S.rt ? S.rt.level : 0;
    sel.value = String(lv);
    sel.disabled = !window.MuleRedteam || !window.MuleHardened || !!(S.data && S.data.unlabeled);
    sel.classList.toggle('on', lv > 0);
    if (btn) btn.hidden = !lv;
    if (info) {
      const L = lv && window.MuleRedteam ? window.MuleRedteam.LEVELS[lv] : null;
      info.hidden = !L;
      info.innerHTML = L ? `<b>Red team active</b> · L${lv} ${L.label}: ${L.short}. Planted rings rewritten; normal accounts untouched.` : '';
    }
  }
  function rtApply(level) {
    if (!window.MuleRedteam || !window.MuleHardened || !S.data || S.data.unlabeled) { rtSync(); return; }
    const base = S.rt ? S.rt.orig : S.data;
    if (!level) { S.data = base; S.rt = null; }
    else {
      try { S.data = window.MuleHardened.redteam(window.MuleRedteam, E, base, level, base.seed ?? S.seed); }
      catch (err) { console.error(err); toast('The red-team rewrite failed on this dataset.'); rtSync(); return; }
      S.rt = { orig: base, level };
    }
    S.selected = null; S.focus = null; S.copilot = null; S.pulse.clear();
    rescore(); auditFreezeBase();
    audit('Red team', null, level ? `L${level} ${S.data.redteam.label} applied · recall ${pct(S.res.metrics.recall)}` : 'original data restored', []);
    buildGraph(false); renderAll(); rtSync(); relayout();
    const hz = hardenedCompare();
    if (!level) toast(`<b>Original data restored.</b> Recall ${pct(S.res.metrics.recall)}, ${S.res.flagged.size} alerts.`);
    else if (hz && hz.by.gnn && hz.by.hardened) toast(`<b>Red team L${level}: ${S.data.redteam.label}.</b><br>Rules + GNN catches <b>${hz.by.gnn.caught}/${hz.by.gnn.mules}</b> mules (recall ${pct(hz.by.gnn.recall)}). Hardened catches <b>${hz.by.hardened.caught}/${hz.by.hardened.mules}</b> (recall ${pct(hz.by.hardened.recall)}). See Metrics · Default vs Hardened.`, 8000);
    else toast(`<b>Red team L${level} applied.</b> Recall ${pct(S.res.metrics.recall)}, ${S.res.flagged.size} alerts.`);
  }
  if (window.MuleRedteam && $('#rtLevel')) {
    $('#rtLevel').innerHTML = window.MuleRedteam.LEVELS.map((L) => `<option value="${L.level}">${L.level ? `L${L.level} ${L.label}` : 'Off (original data)'}</option>`).join('');
    $('#rtLevel').onchange = (e) => rtApply(+e.target.value || 0);
    if ($('#rtRestore')) $('#rtRestore').onclick = () => rtApply(0);
  }
  $('#regen').onclick = () => { const s = Math.floor(Math.random() * 9000) + 1000; $('#seed').value = s; load(s); };
  $('#seed').onchange = (e) => load(+e.target.value || 2029);
  $('#inject').onclick = () => {
    const type = RING_TYPES[S.injectCount++ % RING_TYPES.length];
    const ringId = E.injectRing(S.data, type, S.seed * 31 + S.injectCount);
    rescore(); buildGraph(false);
    const ring = S.data.rings.find((r) => r.id === ringId);
    const caught = ring.members.filter((m) => S.res.flagged.has(m));
    const banks = new Set(ring.members.map((m) => S.data.byId.get(m).bank));
    audit('Ring injected', ring.members[0], `${type} ring ${ringId} · ${ring.members.length} accounts, ${banks.size} banks · ${caught.length} caught`, []);
    auditFlagged(ring.members, `in injected ring ${ringId}`);
    auditFreezeDiff(`ring ${ringId} injected`);
    const now = performance.now();
    ring.members.forEach((m) => S.pulse.set(m, now));
    renderAll();
    const cl = caught.length ? clusterOf(caught[0]) : null;
    toast(`<b>New ${type} ring planted (${ringId}).</b><br>${ring.members.length} accounts across ${banks.size} banks. Caught <b>${caught.length}/${ring.members.length}</b> in ${S.lastMs.toFixed(0)} ms${cl && cl.size > 1 ? ` as cluster ${cl.name}` : ''}.`, 6500);
    setTimeout(() => {
      const ids = new Set(ring.members);
      for (const m of ring.members) for (const nb of adj.get(m) || []) if (S.res.flagged.has(nb)) ids.add(nb);
      S.selected = caught[0] || ring.members[0];
      setFocus([...ids], `Injected ${type} ring ${ringId}: ${caught.length}/${ring.members.length} caught`);
      renderInspector(); showTab('inspect');
    }, 900);
  };

  // ---------- attack & defend scenario presets ----------
  const SC = window.MuleScenarios;
  const menu = $('#injectMenu'), more = $('#injectMore');
  const SHORTR = { G1: 'GNN', R1: 'Velocity pass-through', R2: 'Fan-in/out', R3: 'Cross-bank', R4: 'Structuring', R5: 'New-account velocity', R6: 'Circular flow', R7: 'Cash-out', R8: 'Risky links', H1: 'Legit hub' };
  if (!SC) { more.hidden = true; $('#injectSplit').style.gridTemplateColumns = '1fr'; }
  else {
    menu.innerHTML = '<div class="mh">Attack &amp; defend scenarios</div>' + SC.LIST.map((p) => `<button role="menuitem" data-key="${p.key}"><b>${p.label}<i style="color:${p.key === 'payroll-spoof' ? COLORS.green : COLORS.red}">${p.key === 'payroll-spoof' ? 'Defend' : 'Attack'}</i></b><small>${p.short}</small></button>`).join('');
    const setMenu = (open) => { menu.hidden = !open; more.setAttribute('aria-expanded', open); if (open) menu.querySelector('button').focus(); };
    more.onclick = (e) => { e.stopPropagation(); setMenu(menu.hidden); };
    document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target)) setMenu(false); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { setMenu(false); more.focus(); } });
    $$('#injectMenu button').forEach((b) => (b.onclick = () => { setMenu(false); runScenario(b.dataset.key); }));
  }
  function runScenario(key) {
    S.injectCount++;
    const r = SC.inject(S.data, key, S.seed * 131 + S.injectCount);
    rescore(); buildGraph(false);
    const ids = new Set(r.newIds);
    const now = performance.now();
    r.newIds.forEach((m) => S.pulse.set(m, now));
    S.trail = { t0: now, defend: !r.expectFlag, links: links.filter((l) => ids.has(l.source.id || l.source) || ids.has(l.target.id || l.target)) };
    renderAll();
    const caught = r.newIds.filter((m) => S.res.flagged.has(m));
    const ms = S.lastMs.toFixed(0);
    audit('Scenario run', r.focusId, `${r.label} · ${r.expectFlag ? `${caught.length}/${r.newIds.length} flagged` : S.res.flagged.has(r.focusId) ? 'hub flagged' : 'hub correctly not flagged'}`, []);
    auditFlagged(r.newIds, `scenario ${r.label}`);
    auditFreezeDiff(`scenario ${r.label}`);
    let html;
    if (r.expectFlag) {
      const cnt = new Map();
      for (const m of caught) for (const q of S.res.scores.get(m).reasons) if (q.pts > 0) cnt.set(q.code, (cnt.get(q.code) || 0) + 1);
      const top = [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([c]) => (c === 'G1' ? 'G1' : SHORTR[c] || c));
      const cl = caught.length ? clusterOf(caught[0]) : null;
      html = `<div class="tline">${caught.length ? `Detected in ${ms}ms · ${top.join(' + ')}` : `Missed in ${ms}ms`}</div><b>${r.label}:</b> ${caught.length}/${r.newIds.length} new accounts flagged${cl && cl.size > 1 ? ` as cluster ${cl.name}` : ''}.`;
    } else {
      const s = S.res.scores.get(r.focusId);
      const h1 = s.reasons.find((q) => q.code === 'H1');
      const okFlag = !S.res.flagged.has(r.focusId);
      html = `<div class="tline">${okFlag ? `Not flagged in ${ms}ms · ${h1 ? 'H1 legit hub' : 'no mule signals'}` : `Flagged in ${ms}ms`}</div><b>${r.label}:</b> score ${s.score}/100 for a hub moving ${inrShort(s.f.inAmt + s.f.outAmt)} to ${s.f.uniqOut} payees. The legacy volume rule would raise an alert here.`;
    }
    toast(html, 7500, !r.expectFlag);
    setTimeout(() => {
      const fids = new Set(r.newIds);
      if (r.expectFlag) { for (const m of r.newIds) for (const nb of adj.get(m) || []) { if (S.res.flagged.has(nb)) fids.add(nb); } }
      else { for (const nb of adj.get(r.focusId) || []) { if (fids.size < 30) fids.add(nb); } }
      S.selected = r.focusId;
      setFocus([...fids], `${r.label}: ${r.expectFlag ? `${caught.length}/${r.newIds.length} caught` : S.res.flagged.has(r.focusId) ? 'flagged' : 'correctly not flagged'}`);
      renderInspector(); showTab('inspect');
    }, 900);
  }

  let toastTimer;
  function toast(html, ms = 4500, defend = false) {
    const t = $('#toast');
    t.classList.toggle('defend', defend);
    t.innerHTML = html; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
  }

  // ---------- 10-second catch: on a first visit, replay how planted ring R1 was caught ----------
  // Uses only the default dataset's planted ring and the measured cash-out replay (model/cashout.json).
  // Any click, key or zoom ends it and puts the view back as it was. ?catch=1 forces it, ?catch=0 skips it.
  const CATCH = { on: false, raf: 0, prev: null, el: null, timer: 0 };
  function catchRing() {
    if (S.seed !== 2029 || S.csv || S.rt || S.live || !S.data || !S.res) return null;
    const ring = S.data.rings.find((r) => r.id === 'R1');
    const co = S.ext && S.ext.cashout && S.ext.cashout.seed2029;
    const row = co && co.rings.find((r) => r.id === 'R1');
    if (!ring || !row) return null;
    const banks = new Set(ring.members.map((id) => (S.data.byId.get(id) || {}).bank).filter(Boolean)).size;
    return { ring, row, banks };
  }
  function catchSteps(c) {
    const r = c.row, n = c.ring.members.length;
    return [
      { dur: 2600, title: `A mule ring forms: ${n} accounts across ${c.banks} banks`, sub: 'Each bank sees only its own few. Pooled on pseudonymous tokens, MuleScope sees all of them.', t0: Math.max(12, r.start - 36), t1: r.start },
      { dur: 3000, title: `First laundered transfer, ${when(r.start)}`, sub: 'Money starts hopping between accounts at different banks.', t0: r.start, t1: r.firstFlag },
      { dur: 2800, title: `Flagged ${r.hoursToFirst.toFixed(1)} h later, before any cash-out`, sub: `₹${r.exitedBeforeFlag} had left when the alert fired. Over 30 days this ring took in ${inrShort(r.entered)} and pushed ${inrShort(r.exited)} out through ATMs and off-ramps.`, pulse: true },
      { dur: 2600, title: 'Freeze the core, lien the rest', sub: 'From here an analyst freezes the ring core and puts a lien on the traced amount at innocent receivers. Press Tour for the full walkthrough.' },
    ];
  }
  function catchUI(steps) {
    const el = document.createElement('div');
    el.className = 'catch'; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite');
    el.innerHTML = `<div class="catch-top"><span class="catch-tag">10-second catch · seed 2029 · ring R1</span><button type="button" class="ghost small catch-skip">Skip</button></div>
      <b class="catch-title"></b><p class="catch-sub"></p>
      <div class="catch-dots">${steps.map(() => '<i></i>').join('')}</div><div class="catch-bar"><span></span></div>`;
    el.querySelector('.catch-skip').onclick = () => catchStop();
    $('.stage').appendChild(el);
    return el;
  }
  function catchShow(i, steps) {
    const el = CATCH.el, st = steps[i];
    el.querySelector('.catch-title').textContent = st.title;
    el.querySelector('.catch-sub').textContent = st.sub;
    el.querySelectorAll('.catch-dots i').forEach((d, k) => d.classList.toggle('on', k <= i));
  }
  function catchStart(waited = 0) {
    if (CATCH.on || (window.MuleTour && window.MuleTour.active)) return false;
    const c = catchRing();
    if (!c) { if (waited < 4000) CATCH.timer = setTimeout(() => catchStart(waited + 250), 250); return false; }
    try { sessionStorage.setItem('ms_catch', '1'); } catch (e) { /* storage off */ }
    tlStop();
    CATCH.on = true;
    CATCH.prev = { focus: S.focus ? [...S.focus] : null, label: S.focusLabel, selected: S.selected, tc: S.tc };
    const steps = catchSteps(c), total = steps.reduce((t, s) => t + s.dur, 0);
    CATCH.el = catchUI(steps);
    const btn = $('#catchBtn'); if (btn) btn.setAttribute('aria-pressed', 'true');
    S.selected = null;
    setFocus(c.ring.members, `Ring R1 · ${c.row.typology} · ${c.ring.members.length} accounts across ${c.banks} banks`);
    let i = -1;
    const t0 = performance.now();
    const frame = (now) => {
      if (!CATCH.on) return;
      const e = now - t0;
      let acc = 0, k = 0;
      while (k < steps.length - 1 && e >= acc + steps[k].dur) { acc += steps[k].dur; k++; }
      const st = steps[k], p = Math.max(0, Math.min(1, (e - acc) / st.dur));
      if (k !== i) {
        i = k; catchShow(k, steps);
        if (st.pulse) { const ts = performance.now(); c.ring.members.forEach((id) => S.pulse.set(id, ts)); }
      }
      if (st.t0 != null) tlSet(st.t0 + (st.t1 - st.t0) * (1 - Math.pow(1 - p, 2)));
      const bar = CATCH.el && CATCH.el.querySelector('.catch-bar span');
      if (bar) bar.style.width = `${Math.min(100, (e / total) * 100).toFixed(1)}%`;
      if (e >= total) { catchStop(); return; }
      CATCH.raf = requestAnimationFrame(frame);
    };
    CATCH.raf = requestAnimationFrame(frame);
    return true;
  }
  function catchStop() {
    clearTimeout(CATCH.timer);
    if (!CATCH.on) return;
    CATCH.on = false;
    cancelAnimationFrame(CATCH.raf);
    if (CATCH.el) { CATCH.el.remove(); CATCH.el = null; }
    const btn = $('#catchBtn'); if (btn) btn.setAttribute('aria-pressed', 'false');
    const p = CATCH.prev; CATCH.prev = null;
    if (!p) return;
    tlSet(p.tc);
    if (p.focus) { S.selected = p.selected; setFocus(p.focus, p.label); renderInspector(); }
    else clearFocus();
  }
  // a user's own click, key or zoom ends the catch at once (the Skip and replay buttons handle themselves)
  document.addEventListener('pointerdown', (ev) => { if (CATCH.on && !ev.target.closest('.catch, #catchBtn')) catchStop(); }, true);
  document.addEventListener('keydown', () => { if (CATCH.on) catchStop(); }, true);
  $('.stage').addEventListener('wheel', () => { if (CATCH.on) catchStop(); }, { passive: true, capture: true });
  const catchBtnEl = $('#catchBtn');
  if (catchBtnEl) catchBtnEl.onclick = () => { if (CATCH.on) { catchStop(); return; } if (S.seed !== 2029 || S.csv || S.rt) { toast('The 10-second catch replays the default dataset, seed 2029. Reload the page to see it.', 5000, true); return; } catchStart(); };
  function catchAuto() {
    let p; try { p = new URLSearchParams(window.location.search); } catch (e) { return false; }
    if (p.get('catch') === '1') return true;
    if (p.get('tour') === '1' || p.get('catch') === '0' || !S.motion) return false;
    try { if (sessionStorage.getItem('ms_catch')) return false; } catch (e) { /* storage off: play once */ }
    return true;
  }

  window.addEventListener('resize', () => { resize(); tlResize(); });
  if (!S.motion) document.body.classList.add('reduce');
  resize();
  tlResize();
  Promise.all(['model/gnn.json', 'model/gnn-bank.json'].map((u) => fetch(u).then((r) => (r.ok ? r.json() : Promise.reject(r.status)))))
    .then(([consortium, bank]) => { S.models = { consortium, bank }; return fetch('model/gnn_hardened.json').then((r) => (r.ok ? r.json() : null)).then((h) => { if (h) S.models.hardened = h; }).catch(() => {}); })
    .catch(() => { S.model = 'rules'; $$('#modelSeg button').forEach((x) => x.classList.toggle('on', x.dataset.model === 'rules')); })
    .finally(() => { load(S.seed); requestAnimationFrame(draw); if (catchAuto()) setTimeout(() => catchStart(), 1200); });
})();
