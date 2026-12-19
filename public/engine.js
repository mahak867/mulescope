/*
 * MuleScope engine — cross-bank mule network detection
 * Synthetic multi-bank transaction graph + explainable risk scoring.
 * Runs unchanged in the browser (window.MuleEngine) and in Node (require).
 * All data is synthetic. No real accounts, banks or people.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MuleEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- seeded randomness ----------
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function makeRng(seed) {
    const r = mulberry32(seed >>> 0);
    const api = {
      next: r,
      uni: (a, b) => a + (b - a) * r(),
      int: (a, b) => Math.floor(a + (b - a + 1) * r()),
      pick: (arr) => arr[Math.floor(r() * arr.length)],
      chance: (p) => r() < p,
      // log-normal around a median
      logn: (median, sigma) => {
        const u = Math.max(1e-9, r()), v = r();
        const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
        return median * Math.exp(sigma * z);
      },
      shuffle: (arr) => {
        for (let i = arr.length - 1; i > 0; i--) {
          const j = Math.floor(r() * (i + 1));
          [arr[i], arr[j]] = [arr[j], arr[i]];
        }
        return arr;
      },
    };
    return api;
  }

  const BANKS = [
    { code: 'AST', name: 'Aster Bank' },
    { code: 'BAN', name: 'Banyan Bank' },
    { code: 'COR', name: 'Coral Co-op Bank' },
    { code: 'DEC', name: 'Deccan Trust Bank' },
    { code: 'EVR', name: 'Everest Small Finance' },
    { code: 'FRN', name: 'Fern Payments Bank' },
  ];
  const BANK_BY_CODE = Object.fromEntries(BANKS.map((b) => [b.code, b]));
  const HOURS = 24 * 30; // 30-day window
  const STRUCT_LO = 45000, STRUCT_HI = 50000; // just under a ₹50,000 reporting line

  const REASONS = {
    G1: { label: 'Graph neural network', desc: 'GraphSAGE model (PyTorch Geometric) trained on synthetic graphs flags the account from its neighbourhood' },
    R1: { label: 'Rapid pass-through', desc: 'Most inflow leaves again within hours' },
    R2: { label: 'Fan-in → fan-out', desc: 'Large credits from many senders, split onward' },
    R3: { label: 'Cross-bank hops', desc: 'Outflow mostly routed to other banks' },
    R4: { label: 'Structuring', desc: 'Repeated amounts just under ₹50,000' },
    R5: { label: 'New account, high velocity', desc: 'Young account moving large value' },
    R6: { label: 'Circular flow', desc: 'Funds return to origin through a loop' },
    R7: { label: 'Cash-out', desc: 'Inflow drained via ATM or off-ramp' },
    R8: { label: 'Linked to risky cluster', desc: 'Heavy flows with high-risk accounts' },
    H1: { label: 'Legitimate hub profile', desc: 'Merchant / payroll-like behaviour (score reduced)' },
  };

  // ---------- generator ----------
  function generate(opts = {}) {
    const seed = opts.seed ?? 2029;
    const rng = makeRng(seed);
    const nCustomers = opts.customers ?? 420;
    const nMerchants = opts.merchants ?? 26;
    const nRings = opts.rings ?? 8;
    const ev = Math.max(0, Math.min(3, opts.evasion || 0)); // red-team level: how hard the mules try to look normal

    const accounts = [];
    const byId = new Map();
    const txns = [];
    const rings = [];
    const usedNums = new Set();

    function newId(bank) {
      let n;
      do { n = rng.int(1000, 9999); } while (usedNums.has(bank + n));
      usedNums.add(bank + n);
      return `${bank}-${n}`;
    }
    function acct(kind, o = {}) {
      const bank = o.bank || rng.pick(BANKS).code;
      const a = {
        id: o.id || newId(bank), bank, kind,
        age: Math.round(o.age ?? rng.uni(200, 3000)),
        label: o.label ?? 0, ring: o.ring ?? null, role: o.role ?? null,
        system: !!o.system, name: o.name || null,
      };
      accounts.push(a); byId.set(a.id, a);
      return a;
    }
    function tx(src, dst, amt, t, note) {
      if (t < 0 || t > HOURS || amt < 1) return null;
      amt = Math.round(amt);
      const ch = amt >= 200000 ? 'NEFT' : amt >= 100000 ? 'IMPS' : 'UPI';
      const x = { id: txns.length, src: src.id, dst: dst.id, amt, t: +t.toFixed(2), ch, note: note || null };
      txns.push(x);
      return x;
    }
    const otherBank = (b) => rng.pick(BANKS.filter((x) => x.code !== b)).code;

    // system endpoints (not scored, not drawn as accounts)
    const ATM = {}, CASHDEP = {};
    for (const b of BANKS) {
      ATM[b.code] = acct('atm', { id: `ATM-${b.code}`, bank: b.code, system: true, name: `${b.name} ATM` });
      CASHDEP[b.code] = acct('cashdep', { id: `CASH-${b.code}`, bank: b.code, system: true, name: `${b.name} cash deposit` });
    }
    const EXT_CORP = acct('external', { id: 'EXT-CORP', bank: 'AST', system: true, name: 'Corporate clients (external)' });
    const OFFRAMP = acct('external', { id: 'EXT-OFFRAMP', bank: 'FRN', system: true, name: 'Crypto / wallet off-ramp' });

    // --- legitimate population ---
    const payrolls = Array.from({ length: 8 }, () => acct('payroll', { age: rng.uni(800, 4000) }));
    const businesses = [];
    const merchants = Array.from({ length: nMerchants }, () => {
      const m = acct('merchant', { age: rng.uni(400, 5000) });
      const biz = acct('business', { age: m.age + rng.uni(0, 800), bank: rng.chance(0.5) ? m.bank : otherBank(m.bank) });
      m.settle = biz.id; businesses.push(biz);
      return m;
    });
    const billers = Array.from({ length: 10 }, () => {
      const b = acct('biller', { age: rng.uni(1000, 5000) });
      const biz = acct('business', { age: b.age, bank: b.bank });
      b.settle = biz.id; businesses.push(biz);
      return b;
    });
    const customers = Array.from({ length: nCustomers }, () => acct('customer', { age: rng.uni(150, 4000) }));
    // merchant popularity (zipf-like)
    const mWeights = merchants.map((_, i) => 1 / Math.pow(i + 1, 0.8));
    const mTotal = mWeights.reduce((s, w) => s + w, 0);
    function pickMerchant() {
      let x = rng.next() * mTotal;
      for (let i = 0; i < merchants.length; i++) { x -= mWeights[i]; if (x <= 0) return merchants[i]; }
      return merchants[merchants.length - 1];
    }

    // salaries
    const payrollOut = new Map(payrolls.map((p) => [p.id, 0]));
    const salary = new Map();
    for (const c of customers) {
      if (rng.chance(0.82)) {
        const p = rng.pick(payrolls);
        const amt = rng.logn(42000, 0.45);
        const t = rng.uni(24, 34);
        tx(p, c, amt, t, 'salary');
        payrollOut.set(p.id, payrollOut.get(p.id) + amt);
        salary.set(c.id, { amt, t });
      } else {
        // self-employed: invoices from businesses
        for (let k = 0; k < rng.int(2, 3); k++) tx(rng.pick(businesses), c, rng.logn(18000, 0.6), rng.uni(10, HOURS - 10), 'invoice');
      }
    }
    for (const p of payrolls) tx(EXT_CORP, p, payrollOut.get(p.id) * rng.uni(1.05, 1.2), rng.uni(2, 20), 'client payment');

    // spending, bills, P2P, cash
    for (const c of customers) {
      const n = rng.int(10, 28);
      for (let k = 0; k < n; k++) tx(c, pickMerchant(), Math.min(20000, Math.max(20, rng.logn(650, 0.95))), rng.uni(30, HOURS), 'purchase');
      const bs = rng.shuffle(billers.slice()).slice(0, rng.int(2, 4));
      for (const b of bs) tx(c, b, rng.logn(1500, 0.5), rng.uni(30, HOURS), 'bill');
      for (let k = 0; k < rng.int(1, 4); k++) {
        let d; do { d = rng.pick(customers); } while (d === c);
        tx(c, d, Math.max(100, rng.logn(2500, 1.0)), rng.uni(30, HOURS), 'p2p');
      }
      if (rng.chance(0.55)) for (let k = 0; k < rng.int(1, 3); k++) tx(c, ATM[c.bank], rng.int(5, 100) * 100, rng.uni(30, HOURS), 'atm');
    }
    // merchant & biller settlement (daily / weekly), businesses pay suppliers & staff
    const inflowByDay = new Map();
    for (const x of txns) {
      const d = byId.get(x.dst);
      if (d.kind === 'merchant' || d.kind === 'biller') {
        const day = Math.floor(x.t / 24);
        const key = d.id + '|' + day;
        inflowByDay.set(key, (inflowByDay.get(key) || 0) + x.amt);
      }
    }
    for (const m of merchants) {
      for (let day = 0; day < 30; day++) {
        const v = inflowByDay.get(m.id + '|' + day);
        if (v) tx(m, byId.get(m.settle), v * 0.98, day * 24 + rng.uni(21.5, 23.5), 'settlement');
      }
    }
    for (const b of billers) {
      for (let wk = 0; wk < 4; wk++) {
        let v = 0;
        for (let day = wk * 7; day < wk * 7 + 7; day++) v += inflowByDay.get(b.id + '|' + day) || 0;
        if (v) tx(b, byId.get(b.settle), v * 0.99, (wk * 7 + 7) * 24 - rng.uni(1, 6), 'settlement');
      }
    }
    for (const biz of businesses) {
      for (let k = 0; k < rng.int(2, 5); k++) {
        let s; do { s = rng.pick(businesses); } while (s === biz);
        tx(biz, s, rng.logn(30000, 0.6), rng.uni(48, HOURS), 'supplier');
      }
      for (let k = 0; k < rng.int(0, 3); k++) tx(biz, rng.pick(customers), rng.logn(22000, 0.4), rng.uni(48, HOURS), 'wages');
    }

    // --- hard negatives (legit behaviour that looks suspicious) ---
    // 1) people who sweep salary to their own savings at another bank within hours
    const salaried = customers.filter((c) => salary.has(c.id));
    for (const c of rng.shuffle(salaried.slice()).slice(0, 14)) {
      const s = salary.get(c.id);
      const sav = acct('customer', { bank: otherBank(c.bank), age: rng.uni(300, 3000), role: 'self-sweep' });
      tx(c, sav, s.amt * rng.uni(0.7, 0.92), s.t + rng.uni(0.3, 3), 'self transfer');
      c.role = 'self-sweep';
    }
    // 2) brand new students / gig workers, small volume
    for (let k = 0; k < 12; k++) {
      const st = acct('customer', { age: rng.uni(3, 45), role: 'new-student' });
      tx(rng.pick(customers), st, rng.logn(6000, 0.4), rng.uni(30, 300), 'pocket money');
      for (let j = 0; j < rng.int(3, 8); j++) tx(st, pickMerchant(), rng.logn(500, 0.7), rng.uni(300, HOURS), 'purchase');
    }
    // 3) landlords collecting rent just under ₹50,000 from several tenants
    for (let k = 0; k < 3; k++) {
      const ll = acct('customer', { age: rng.uni(1000, 4000), role: 'landlord' });
      const tenants = rng.shuffle(customers.slice()).slice(0, rng.int(3, 4));
      let total = 0;
      for (const tn of tenants) { const a = rng.uni(46000, 49500); total += a; tx(tn, ll, a, rng.uni(24 * 2, 24 * 6), 'rent'); }
      if (k === 0) { // sweeps rent to own account at another bank: a deliberate near-miss
        const own = acct('customer', { bank: otherBank(ll.bank), age: rng.uni(800, 3000), role: 'landlord-savings' });
        tx(ll, own, total * 0.93, 24 * 6 + rng.uni(1, 3), 'self transfer');
      }
    }
    // 4) young but genuine small businesses with real sales
    for (let k = 0; k < 3; k++) {
      const sb = acct('customer', { age: rng.uni(15, 50), role: 'new-business' });
      for (let j = 0; j < rng.int(25, 40); j++) tx(rng.pick(customers), sb, rng.logn(2500, 0.6), rng.uni(30, HOURS), 'sale');
      for (let j = 0; j < rng.int(3, 5); j++) tx(sb, rng.pick(businesses), rng.logn(20000, 0.4), rng.uni(100, HOURS), 'supplier');
    }

    // 5) chit-fund / group-pooling organisers: many contributions in, one lump sum out the same day
    for (let k = 0; k < 4; k++) {
      const org = acct('customer', { age: rng.uni(400, 4000), role: 'chit-organiser' });
      const members = rng.shuffle(customers.slice()).slice(0, rng.int(8, 12));
      for (let round = 0; round < 2; round++) {
        const t0 = rng.uni(48 + round * 300, 250 + round * 300);
        let pot = 0;
        for (const m of members) { const a = rng.int(5, 10) * 1000; pot += a; tx(m, org, a, t0 + rng.uni(0, 6), 'chit contribution'); }
        tx(org, rng.pick(members), pot * 0.97, t0 + rng.uni(6, 12), 'chit payout');
      }
    }
    // 6) cash-heavy street vendors: many small UPI receipts, most withdrawn at the ATM (some are young accounts)
    for (let k = 0; k < 6; k++) {
      const v = acct('customer', { age: k < 3 ? rng.uni(60, 170) : rng.uni(400, 3000), role: 'cash-vendor' });
      let got = 0;
      for (let j = 0; j < rng.int(22, 40); j++) { const a = rng.logn(1800, 0.5); got += a; tx(rng.pick(customers), v, a, rng.uni(30, HOURS - 30), 'sale'); }
      let left = got * rng.uni(0.6, 0.9), t = rng.uni(60, 120);
      while (left > 3000 && t < HOURS) { const w = Math.min(left, rng.int(5, 20) * 1000); tx(v, ATM[v.bank], w, t, 'atm'); left -= w; t += rng.uni(30, 90); }
    }
    // 7) migrant workers sending most of their salary home to family at another bank
    for (const c of rng.shuffle(salaried.filter((x) => !x.role)).slice(0, 8)) {
      const s = salary.get(c.id);
      const fam = acct('customer', { bank: otherBank(c.bank), age: rng.uni(500, 4000), role: 'family' });
      tx(c, fam, s.amt * rng.uni(0.6, 0.85), s.t + rng.uni(1, 20), 'remittance');
      tx(fam, rng.pick(billers), rng.logn(15000, 0.4), s.t + rng.uni(24, 200), 'school fee');
      c.role = 'remitter';
    }

    const gen = { rng, accounts, byId, txns, rings, customers, ATM, CASHDEP, OFFRAMP, EXT_CORP, acct, tx, otherBank, payrolls, pickMerchant, ev };
    const types = ['collector', 'layering', 'collector', 'smurf', 'cycle', 'layering', 'collector', 'collector', 'cycle', 'smurf'];
    for (let i = 0; i < nRings; i++) plantRing(gen, types[i % types.length]);

    return finalize({ seed, accounts, txns, rings, evasion: ev });
  }

  function finalize(d) {
    d.byId = new Map(d.accounts.map((a) => [a.id, a]));
    d.banks = BANKS;
    d.hours = HOURS;
    return d;
  }

  // planted suspicious typologies (all labelled 1)
  function plantRing(gen, type) {
    const { rng, customers, ATM, CASHDEP, OFFRAMP, EXT_CORP, acct, tx, otherBank, rings, payrolls, pickMerchant } = gen;
    // red-team knobs (0 = naive mules, 3 = mules that know the rules): wait longer, look more normal,
    // keep part of the money, stay under the reporting band, let loops leak value
    const ev = gen.ev || 0;
    const keep = ev >= 2 ? () => rng.uni(0.62, 0.8) : () => 1;
    const ringId = 'R' + (rings.length + 1);
    const members = [];
    // rented accounts: ~40% of mules also look like ordinary people (salary + everyday spending)
    const camouflage = (a) => {
      if (!rng.chance(Math.min(0.95, 0.4 + 0.2 * ev))) return;
      if (payrolls && payrolls.length && rng.chance(0.6)) tx(rng.pick(payrolls), a, rng.logn(30000, 0.4), rng.uni(24, 34), 'salary');
      else tx(rng.pick(customers), a, rng.logn(9000, 0.6), rng.uni(24, 200), 'p2p');
      for (let k = 0; k < rng.int(6, 14) * (1 + ev); k++) tx(a, pickMerchant ? pickMerchant() : rng.pick(customers), rng.logn(700, 0.8), rng.uni(30, HOURS), 'purchase');
    };
    const mule = (role, o = {}) => { const a = acct('mule', { label: 1, ring: ringId, role, ...o }); members.push(a.id); camouflage(a); return a; };
    const slow = (rng.chance(0.35) ? 4 : 1) * (1 + 2 * ev); // some rings deliberately wait longer between hops
    const victimsOf = (n) => rng.shuffle(customers.filter((c) => !c.role).slice()).slice(0, n);
    const cashOut = (a, amt, t) => {
      if (rng.chance(0.5)) {
        let left = amt;
        while (left > 2000) { const w = Math.min(left, rng.int(10, 25) * 1000); tx(a, ATM[a.bank], w, t, 'atm'); left -= w; t += rng.uni(0.2, 2); }
      } else tx(a, OFFRAMP, amt, t, 'wallet top-up');
    };

    if (type === 'collector') {
      const collectors = Array.from({ length: rng.int(2, 3) }, () => mule('collector', { age: rng.uni(3, 45) }));
      const layers = Array.from({ length: rng.int(3, 5) }, () => mule('layer', { age: rng.uni(10, 120) }));
      const cashouts = Array.from({ length: rng.int(2, 3) }, () => mule('cash-out', { age: rng.uni(15, 150) }));
      for (const l of layers) if (collectors.some((c) => c.bank === l.bank)) l.bank = otherBank(l.bank);
      const sleeper = rng.chance(0.6) ? mule('sleeper', { age: rng.uni(60, 400) }) : null;
      const victims = victimsOf(rng.int(9, 18));
      for (const v of victims) {
        const t0 = rng.uni(48, HOURS - 60);
        const amt = Math.min(200000, Math.max(3000, rng.logn(26000, 0.7)));
        const c = rng.pick(collectors);
        tx(v, c, amt, t0, 'victim payment');
        let t1 = t0 + rng.uni(0.3, 5) * slow;
        const fwd = amt * rng.uni(0.88, 0.97) * keep();
        const parts = rng.chance(0.5) ? 2 : 1;
        for (let p = 0; p < parts; p++) {
          const l = rng.pick(layers);
          const a = fwd / parts;
          tx(c, l, a, t1, 'transfer');
          const t2 = t1 + rng.uni(0.5, 6) * slow;
          const co = rng.pick(cashouts);
          const a2 = a * rng.uni(0.9, 0.98) * keep();
          if (sleeper && rng.chance(0.12)) {
            tx(l, sleeper, a2, t2, 'transfer');
            tx(sleeper, co, a2 * 0.98, t2 + rng.uni(1, 8), 'transfer');
            cashOut(co, a2 * 0.98 * rng.uni(0.7, 1), t2 + rng.uni(10, 20));
          } else {
            tx(l, co, a2, t2, 'transfer');
            cashOut(co, a2 * rng.uni(0.7, 1), t2 + rng.uni(1, 12));
          }
          t1 += rng.uni(0.1, 1);
        }
      }
    } else if (type === 'layering') {
      const source = mule('compromised source', { age: rng.uni(300, 2500) });
      const hops = [];
      let bank = source.bank;
      for (let h = 0; h < rng.int(4, 6); h++) { bank = otherBank(bank); hops.push(mule('layer', { bank, age: rng.uni(20, 220) })); }
      const victims = victimsOf(rng.int(3, 6));
      for (let burst = 0; burst < rng.int(2, 4); burst++) {
        let t = rng.uni(60, HOURS - 48);
        let amt = 0;
        for (const v of rng.shuffle(victims.slice()).slice(0, rng.int(1, 3))) {
          const a = Math.max(15000, rng.logn(70000, 0.5)); amt += a; tx(v, source, a, t, 'victim payment'); t += rng.uni(0.1, 1);
        }
        let prev = source;
        for (const h of hops) {
          t += rng.uni(0.4, 3) * slow; amt *= rng.uni(0.97, 0.995) * keep();
          tx(prev, h, amt, t, 'transfer'); prev = h;
        }
        cashOut(prev, amt * rng.uni(0.85, 1), t + rng.uni(0.5, 4));
      }
    } else if (type === 'cycle') {
      const k = rng.int(3, 5);
      const loop = Array.from({ length: k }, () => mule('round-tripper', { age: rng.uni(30, 500) }));
      for (let i = 1; i < k; i++) if (loop[i].bank === loop[i - 1].bank) loop[i].bank = otherBank(loop[i].bank);
      let amt = rng.uni(200000, 800000);
      let t = rng.uni(30, 200);
      tx(EXT_CORP, loop[0], amt, t, 'fake invoice');
      const laps = rng.int(3, 5);
      for (let lap = 0; lap < laps; lap++) {
        for (let i = 0; i < k; i++) {
          t += rng.uni(2, 24) * (1 + ev);
          amt *= ev >= 3 ? rng.uni(0.72, 0.84) : rng.uni(0.98, 1.0);
          tx(loop[i], loop[(i + 1) % k], amt, t, 'transfer');
        }
      }
      cashOut(loop[0], amt * 0.5, t + rng.uni(2, 10));
    } else if (type === 'smurf') {
      const agg = mule('aggregator', { age: rng.uni(20, 120) });
      const smurfs = Array.from({ length: rng.int(6, 9) }, () => mule('smurf', { age: rng.uni(30, 300) }));
      let total = 0, lastT = 0;
      for (const s of smurfs) {
        for (let j = 0; j < rng.int(2, 3); j++) {
          const t = rng.uni(48, HOURS - 60);
          const a = ev >= 2 ? rng.uni(28000, 43000) : rng.uni(STRUCT_LO + 500, STRUCT_HI - 100);
          tx(CASHDEP[s.bank], s, a, t, 'cash deposit');
          const a2 = ev >= 2 ? a * rng.uni(0.9, 0.99) : rng.uni(STRUCT_LO + 200, Math.min(a, STRUCT_HI - 50));
          const t2 = t + rng.uni(1, 8);
          tx(s, agg, a2, t2, 'transfer');
          total += a2; lastT = Math.max(lastT, t2);
        }
      }
      const outs = rng.int(2, 3);
      for (let j = 0; j < outs; j++) {
        const t = Math.min(HOURS, lastT + rng.uni(1, 10) + j);
        if (j === 0) tx(agg, OFFRAMP, total * 0.45, t, 'wallet top-up');
        else cashOut(agg, (total * 0.5) / (outs - 1), t);
      }
    }
    rings.push({ id: ringId, type, members });
    return ringId;
  }

  // inject one more ring into an existing dataset (live demo)
  function injectRing(data, type, seed) {
    const rng = makeRng(seed ?? Date.now());
    const accounts = data.accounts, txns = data.txns, byId = data.byId;
    const usedNums = new Set(accounts.map((a) => a.id));
    const otherBank = (b) => rng.pick(BANKS.filter((x) => x.code !== b)).code;
    const acct = (kind, o = {}) => {
      const bank = o.bank || rng.pick(BANKS).code;
      let id; do { id = `${bank}-${rng.int(1000, 9999)}`; } while (usedNums.has(id));
      usedNums.add(id);
      const a = { id, bank, kind, age: Math.round(o.age ?? 500), label: o.label ?? 0, ring: o.ring ?? null, role: o.role ?? null, system: false, name: null };
      accounts.push(a); byId.set(id, a); return a;
    };
    const tx = (src, dst, amt, t, note) => {
      if (t < 0 || t > HOURS || amt < 1) return null;
      amt = Math.round(amt);
      const ch = amt >= 200000 ? 'NEFT' : amt >= 100000 ? 'IMPS' : 'UPI';
      const x = { id: txns.length, src: src.id, dst: dst.id, amt, t: +t.toFixed(2), ch, note: note || null };
      txns.push(x); return x;
    };
    const ATM = {}, CASHDEP = {};
    for (const b of BANKS) { ATM[b.code] = byId.get('ATM-' + b.code); CASHDEP[b.code] = byId.get('CASH-' + b.code); }
    const customers = accounts.filter((a) => a.kind === 'customer' && !a.role && a.age > 100);
    const payrolls = accounts.filter((a) => a.kind === 'payroll');
    const merchants = accounts.filter((a) => a.kind === 'merchant');
    const gen = { rng, customers, ATM, CASHDEP, OFFRAMP: byId.get('EXT-OFFRAMP'), EXT_CORP: byId.get('EXT-CORP'), acct, tx, otherBank, rings: data.rings, payrolls, pickMerchant: () => rng.pick(merchants), ev: data.evasion || 0 };
    return plantRing(gen, type || 'collector');
  }

  // ---------- feature extraction ----------
  const clamp01 = (x) => Math.max(0, Math.min(1, x));
  function median(arr) {
    if (!arr.length) return 0;
    const s = arr.slice().sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  // scope 'consortium': all banks' graphs joined on pseudonymous account tokens.
  // scope 'bank': each bank only knows counterparties inside its own book (others are opaque).
  function extractFeatures(data, scope) {
    const local = scope === 'bank';
    const byId = data.byId;
    const F = new Map();
    for (const a of data.accounts) {
      if (a.system) continue;
      F.set(a.id, {
        id: a.id, age: a.age, bank: a.bank,
        inAmt: 0, outAmt: 0, inCnt: 0, outCnt: 0,
        senders: new Set(), receivers: new Set(), largeSenders: new Set(),
        inAmts: [], outAmts: [], events: [], structCount: 0,
        crossOut: 0, acctOut: 0, cashOut: 0, flows: new Map(),
      });
    }
    for (const x of data.txns) {
      const s = byId.get(x.src), d = byId.get(x.dst);
      const fs = F.get(x.src), fd = F.get(x.dst);
      const inBand = x.amt >= STRUCT_LO && x.amt < STRUCT_HI;
      if (fs) {
        fs.outAmt += x.amt; fs.outCnt++; fs.outAmts.push(x.amt);
        fs.events.push({ t: x.t, dir: -1, amt: x.amt });
        if (inBand) fs.structCount++;
        if (d.system) { if (d.kind === 'atm' || d.id === 'EXT-OFFRAMP') fs.cashOut += x.amt; }
        else {
          fs.receivers.add(x.dst); fs.acctOut += x.amt;
          if (d.bank !== s.bank) fs.crossOut += x.amt;
          if (!local || d.bank === s.bank) fs.flows.set(x.dst, (fs.flows.get(x.dst) || 0) + x.amt);
        }
      }
      if (fd) {
        fd.inAmt += x.amt; fd.inCnt++;
        fd.events.push({ t: x.t, dir: 1, amt: x.amt });
        fd.inAmts.push(x.amt);
        if (inBand) fd.structCount++;
        if (!s.system) {
          fd.senders.add(x.src);
          if (x.amt >= 5000) fd.largeSenders.add(x.src);
          if (!local || d.bank === s.bank) fd.flows.set(x.src, (fd.flows.get(x.src) || 0) + x.amt);
        }
      }
    }
    for (const f of F.values()) {
      f.events.sort((a, b) => a.t - b.t);
      // how much outflow is covered by inflow received shortly before it (6h and 24h windows)
      const covered = (WIN) => {
        const window = [];
        let fast = 0;
        for (const e of f.events) {
          if (e.dir === 1) { window.push({ t: e.t, left: e.amt }); continue; }
          while (window.length && e.t - window[0].t > WIN) window.shift();
          let need = e.amt;
          for (const w of window) { if (need <= 0) break; const take = Math.min(w.left, need); w.left -= take; need -= take; fast += take; }
        }
        return fast;
      };
      const fast = covered(6), fast24 = covered(24);
      const dwell = [];
      let lastIn = null;
      for (const e of f.events) { if (e.dir === 1) lastIn = e.t; else if (lastIn !== null) dwell.push(e.t - lastIn); }
      f.uniqIn = f.senders.size; f.uniqOut = f.receivers.size; f.largeIn = f.largeSenders.size;
      f.passRatio = f.inAmt > 0 ? Math.min(1.2, f.outAmt / f.inAmt) : 0;
      f.fastShare = f.outAmt > 0 ? fast / f.outAmt : 0;
      f.fast24 = f.outAmt > 0 ? fast24 / f.outAmt : 0;
      f.medianDwell = dwell.length ? median(dwell) : null;
      f.crossShare = f.acctOut > 0 ? f.crossOut / f.acctOut : 0;
      f.cashShare = f.inAmt > 0 ? f.cashOut / f.inAmt : 0;
      f.medianIn = median(f.inAmts);
      f.velocity = f.inAmt + f.outAmt;
      f.collectionHub = f.uniqIn >= 20 && f.medianIn <= 5000 && f.age >= 180;
      f.medianOut = median(f.outAmts);
      f.disburseHub = f.uniqOut >= 20 && f.medianOut >= 8000 && f.age >= 180;
      f.hub = f.collectionHub || f.disburseHub;
    }
    markCycles(F, data, local);
    return F;
  }

  // time-respecting, value-conserving loops (3–5 hops) on transfers ≥ ₹10,000 between non-hub accounts:
  // each hop happens after the previous one (within 72h) and carries 85–102% of its value.
  function markCycles(F, data, local) {
    const outTx = new Map();
    for (const x of data.txns) {
      if (x.amt < 10000) continue;
      const a = F.get(x.src), b = F.get(x.dst);
      if (!a || !b || a.hub || b.hub) continue;
      if (local && a.bank !== b.bank) continue;
      if (!outTx.has(x.src)) outTx.set(x.src, []);
      outTx.get(x.src).push(x);
    }
    for (const l of outTx.values()) l.sort((p, q) => p.t - q.t);
    const inCycle = new Set();
    let budget = 200000; // safety cap on search steps
    for (const [start, list] of outTx) {
      for (const first of list) {
        const stack = [[first, [start]]];
        while (stack.length && budget-- > 0) {
          const [edge, path] = stack.pop();
          const node = edge.dst;
          if (node === start) { if (path.length >= 3) path.forEach((p) => inCycle.add(p)); continue; }
          if (path.length >= 5 || path.includes(node)) continue;
          for (const nx of outTx.get(node) || []) {
            if (nx.t <= edge.t || nx.t - edge.t > 72) continue;
            const ratio = nx.amt / edge.amt;
            if (ratio < 0.85 || ratio > 1.02) continue;
            stack.push([nx, path.concat(node)]);
          }
        }
      }
    }
    for (const f of F.values()) f.inCycle = inCycle.has(f.id);
  }

  // ---------- scoring ----------
  const pct = (x) => Math.round(x * 100) + '%';
  const inr = (x) => '₹' + Math.round(x).toLocaleString('en-IN');

  function score(data, scope) {
    const F = extractFeatures(data, scope);
    const out = new Map();
    for (const f of F.values()) {
      const reasons = [];
      const add = (code, pts, detail) => { if (pts > 0.5 || code === 'H1') reasons.push({ code, pts: Math.round(pts), detail }); };
      if (f.inAmt > 0 && f.outAmt > 0) {
        const speed = Math.max(clamp01((f.fastShare - 0.3) / 0.5), 0.6 * clamp01((f.fast24 - 0.4) / 0.5));
        const r1 = 30 * clamp01((f.passRatio - 0.7) / 0.25) * speed;
        add('R1', r1, `Forwarded ${pct(Math.min(1, f.passRatio))} of inflow; ${pct(f.fastShare)} left within 6h, ${pct(f.fast24)} within 24h` + (f.medianDwell != null ? ` (median dwell ${f.medianDwell.toFixed(1)}h)` : ''));
      }
      if (f.largeIn >= 3 && f.uniqOut >= 2 && f.passRatio >= 0.7 && f.fast24 >= 0.5) {
        add('R2', Math.min(25, 8 + 2 * f.largeIn), `${f.largeIn} senders paid ≥ ₹5,000; split to ${f.uniqOut} accounts`);
      }
      if (f.crossShare >= 0.6 && f.acctOut > 20000) {
        add('R3', 12 * f.crossShare, `${pct(f.crossShare)} of account-to-account outflow went to other banks`);
      }
      if (f.structCount >= 3) {
        add('R4', Math.min(25, 6 * f.structCount - 6), `${f.structCount} transfers between ₹45,000 and ₹49,999`);
      }
      if (f.age < 180 && f.velocity > 60000) {
        const v = 20 * clamp01((180 - f.age) / 140) * clamp01(Math.log10(f.velocity / 60000) + 0.5);
        add('R5', v, `${f.age}-day-old account moved ${inr(f.velocity)}`);
      }
      if (f.inCycle) add('R6', 35, 'Part of a time-ordered 3–5 hop loop that returns ~same value to its origin');
      if (f.cashShare >= 0.6 && f.inAmt > 30000) {
        add('R7', 25 * clamp01((f.cashShare - 0.5) / 0.4), `${pct(Math.min(1, f.cashShare))} of inflow withdrawn via ATM / off-ramp`);
      }
      let base = reasons.reduce((s, r) => s + r.pts, 0);
      if (f.hub) {
        const cut = Math.min(base, 40);
        reasons.push({ code: 'H1', pts: -Math.round(cut), detail: f.collectionHub ? `${f.uniqIn} distinct payers, median ticket ${inr(f.medianIn)}, ${f.age}-day history` : `Pays ${f.uniqOut} distinct accounts, ${f.age}-day history` });
        base -= cut;
      }
      out.set(f.id, { id: f.id, base, reasons, f });
    }
    // network propagation: share of an account's flow that touches high-risk accounts
    for (const s of out.values()) {
      const f = s.f;
      const total = f.inAmt + f.outAmt - f.cashOut;
      if (total <= 0) { s.linked = 0; continue; }
      let acc = 0, risky = 0;
      for (const [nid, amt] of f.flows) {
        const n = out.get(nid);
        if (n && n.base >= 40) { acc += (amt / total) * n.base; risky++; }
      }
      s.linked = Math.min(22, 0.4 * acc);
      s.riskyNeighbours = risky;
    }
    for (const s of out.values()) {
      if (s.linked > 0.5) s.reasons.push({ code: 'R8', pts: Math.round(s.linked), detail: `${s.riskyNeighbours} high-risk counterpart${s.riskyNeighbours > 1 ? 'ies' : 'y'} in its money flow` });
      s.score = Math.max(0, Math.min(100, Math.round(s.base + s.linked)));
      s.reasons.sort((a, b) => b.pts - a.pts);
    }
    return out;
  }

  // legacy rule: big volume or many counterparties
  function baseline(data, scores) {
    const flagged = new Set();
    for (const s of scores.values()) {
      const f = s.f;
      if (f.uniqIn + f.uniqOut >= 25 || f.velocity >= 500000) flagged.add(s.id);
    }
    return flagged;
  }

  // ---------- evaluation ----------
  function flaggedAt(scores, th) {
    const set = new Set();
    for (const s of scores.values()) if (s.score >= th) set.add(s.id);
    return set;
  }
  function evaluate(data, flagged) {
    let tp = 0, fp = 0, fn = 0, tn = 0, hubFP = 0;
    const HUB_KINDS = new Set(['merchant', 'biller', 'payroll', 'business']);
    for (const a of data.accounts) {
      if (a.system) continue;
      const f = flagged.has(a.id);
      if (a.label && f) tp++; else if (a.label) fn++; else if (f) { fp++; if (HUB_KINDS.has(a.kind)) hubFP++; } else tn++;
    }
    const precision = tp + fp ? tp / (tp + fp) : 0;
    const recall = tp + fn ? tp / (tp + fn) : 0;
    const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
    const fpr = fp + tn ? fp / (fp + tn) : 0;
    const ringsHit = data.rings.filter((r) => r.members.some((m) => flagged.has(m))).length;
    return { tp, fp, fn, tn, precision, recall, f1, fpr, hubFP, flagged: flagged.size, ringsHit, rings: data.rings.length };
  }
  function prCurve(data, scores) {
    const pts = [];
    for (let th = 5; th <= 95; th += 5) pts.push({ th, ...evaluate(data, flaggedAt(scores, th)) });
    return pts;
  }

  // ---------- clusters among flagged accounts ----------
  function clusters(data, scores, flagged, scope) {
    const local = scope === 'bank';
    const linked = (x) => flagged.has(x.src) && flagged.has(x.dst) && (!local || data.byId.get(x.src).bank === data.byId.get(x.dst).bank);
    const parent = new Map();
    const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
    for (const id of flagged) parent.set(id, id);
    const value = new Map();
    for (const x of data.txns) {
      if (linked(x)) {
        const a = find(x.src), b = find(x.dst);
        if (a !== b) parent.set(a, b);
      }
    }
    const groups = new Map();
    for (const id of flagged) { const r = find(id); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(id); }
    for (const x of data.txns) {
      if (linked(x)) { const r = find(x.src); value.set(r, (value.get(r) || 0) + x.amt); }
    }
    const typology = (codes) => {
      if (codes.R6) return 'Round-tripping loop';
      if (codes.R4) return 'Structuring / smurfing';
      if (codes.R2) return 'Collector fan-out';
      if (codes.R3 && codes.R1) return 'Cross-bank layering';
      return 'Pass-through network';
    };
    const list = [];
    for (const [root, ids] of groups) {
      const codes = {};
      let max = 0;
      for (const id of ids) { const s = scores.get(id); max = Math.max(max, s.score); for (const r of s.reasons) if (r.pts > 0) codes[r.code] = (codes[r.code] || 0) + 1; }
      const banks = new Set(ids.map((id) => data.byId.get(id).bank));
      const ringCount = {};
      for (const id of ids) { const r = data.byId.get(id).ring; if (r) ringCount[r] = (ringCount[r] || 0) + 1; }
      const truthRing = Object.entries(ringCount).sort((a, b) => b[1] - a[1])[0];
      list.push({ id: root, members: ids.sort((a, b) => scores.get(b).score - scores.get(a).score), size: ids.length, banks: [...banks], value: value.get(root) || 0, maxScore: max, typology: typology(codes), truthRing: truthRing ? truthRing[0] : null, purity: truthRing ? truthRing[1] / ids.length : 0 });
    }
    list.sort((a, b) => b.size - a.size || b.maxScore - a.maxScore);
    list.forEach((c, i) => (c.name = c.size > 1 ? `C${i + 1}` : `S${i + 1}`));
    return list;
  }


  // numeric feature vector shared by the trained GNN (Python) and its in-browser inference (JS)
  const FEATURES = ['inAmt', 'outAmt', 'inCnt', 'outCnt', 'uniqIn', 'uniqOut', 'largeIn', 'passRatio', 'fastShare', 'fast24',
    'medianDwell', 'crossShare', 'cashShare', 'structCount', 'velocity', 'age', 'collectionHub', 'disburseHub', 'inCycle', 'medianIn', 'medianOut'];
  const L = (v) => Math.log1p(Math.max(0, v || 0));
  function featureVector(f) {
    return [L(f.inAmt) / 15, L(f.outAmt) / 15, L(f.inCnt) / 6, L(f.outCnt) / 6, L(f.uniqIn) / 5, L(f.uniqOut) / 5, L(f.largeIn) / 4,
      Math.min(1.2, f.passRatio), f.fastShare, f.fast24, f.medianDwell == null ? 1 : Math.min(1, L(f.medianDwell) / 6),
      f.crossShare, Math.min(1.2, f.cashShare), L(f.structCount) / 3, L(f.velocity) / 16, L(f.age) / 8,
      f.collectionHub ? 1 : 0, f.disburseHub ? 1 : 0, f.inCycle ? 1 : 0, L(f.medianIn) / 12, L(f.medianOut) / 12];
  }
  // graph tensors for ML: scored accounts, features, directed money-flow edges (src -> dst), labels
  function graphTensors(data, scores, local = false) {
    const ids = [...scores.keys()];
    const idx = new Map(ids.map((id, i) => [id, i]));
    const x = ids.map((id) => featureVector(scores.get(id).f));
    const seen = new Set(), src = [], dst = [];
    for (const t of data.txns) {
      const a = idx.get(t.src), b = idx.get(t.dst);
      if (a === undefined || b === undefined || a === b) continue;
      if (local && data.byId.get(t.src).bank !== data.byId.get(t.dst).bank) continue;
      const k = a * 100000 + b;
      if (seen.has(k)) continue;
      seen.add(k); src.push(a); dst.push(b);
    }
    const y = ids.map((id) => data.byId.get(id).label || 0);
    const hub = ids.map((id) => (scores.get(id).f.hub ? 1 : 0));
    const rule = ids.map((id) => scores.get(id).score);
    const ringType = new Map(data.rings.map((r) => [r.id, r.type]));
    const ring = ids.map((id) => ringType.get(data.byId.get(id).ring) || null);
    return { ids, x, src, dst, y, hub, rule, ring };
  }

  // in-browser inference for the GraphSAGE model trained with PyTorch Geometric (ml/train.py -> public/model/gnn.json)
  function gnnPredict(model, data, scores, local = false) {
    const g = graphTensors(data, scores, local);
    const W = model.weights;
    const n = g.ids.length;
    let x = g.x.map((v, i) => (model.with_rule ? v.concat([g.rule[i] / 100]) : v));
    const inN = Array.from({ length: n }, () => []), outN = Array.from({ length: n }, () => []);
    for (let k = 0; k < g.src.length; k++) { inN[g.dst[k]].push(g.src[k]); outN[g.src[k]].push(g.dst[k]); }
    const mean = (h, nb) => { const d = h[0].length; const m = new Array(d).fill(0); if (!nb.length) return m; for (const j of nb) for (let c = 0; c < d; c++) m[c] += h[j][c]; for (let c = 0; c < d; c++) m[c] /= nb.length; return m; };
    const lin = (w, b, v) => w.map((row, r) => row.reduce((s, wv, c) => s + wv * v[c], b ? b[r] : 0));
    const layer = (h, a, bName) => h.map((hi, i) => {
      const s = lin(W[a + '.lin_l.weight'], W[a + '.lin_l.bias'], mean(h, inN[i]));
      const r = lin(W[a + '.lin_r.weight'], null, hi);
      const o = lin(W[bName + '.lin_l.weight'], W[bName + '.lin_l.bias'], mean(h, outN[i]));
      return s.map((v, c) => Math.max(0, v + r[c] + o[c]));
    });
    const h1 = layer(x, 'in1', 'out1');
    const h2 = layer(h1, 'in2', 'out2');
    const out = new Map();
    h2.forEach((h, i) => { const z = lin(W['head.weight'], W['head.bias'], h)[0]; out.set(g.ids[i], 1 / (1 + Math.exp(-z))); });
    return out;
  }

  // blend: the GNN can raise a score (reason G1) but never lowers what the reason codes found
  function applyGnn(model, data, scores, scope) {
    const p = gnnPredict(model, data, scores, scope === 'bank');
    for (const s of scores.values()) {
      const prob = p.get(s.id) || 0;
      s.gnn = prob; s.ruleScore = s.score;
      const g = Math.round(Math.min(1, (prob * 0.5) / model.threshold) * 100);
      if (g > s.score) {
        s.reasons.push({ code: 'G1', pts: g - s.score, detail: `Graph neural network rates it ${pct(prob)} mule-like from its money-flow neighbourhood` });
        s.reasons.sort((a, b) => b.pts - a.pts);
        s.score = g;
      }
    }
  }

  function run(data, threshold = 50, scope = 'consortium', opts = {}) {
    const scores = score(data, scope);
    if (opts.gnn) applyGnn(opts.gnn, data, scores, scope);
    const flagged = flaggedAt(scores, threshold);
    const cl = clusters(data, scores, flagged, scope);
    const metrics = evaluate(data, flagged);
    // ring mapping: share of each planted ring's detected members that land in one cluster
    const where = new Map();
    for (const c of cl) for (const m of c.members) where.set(m, c.id);
    let mapped = 0, ringsWith = 0;
    for (const r of data.rings) {
      const hit = r.members.filter((m) => flagged.has(m));
      if (!hit.length) continue;
      ringsWith++;
      const counts = {};
      for (const m of hit) counts[where.get(m)] = (counts[where.get(m)] || 0) + 1;
      mapped += Math.max(...Object.values(counts)) / r.members.length;
    }
    metrics.ringMapping = ringsWith ? mapped / data.rings.length : 0;
    return { scope, model: opts.gnn ? 'gnn' : 'rules', scores, flagged, metrics, baseline: evaluate(data, baseline(data, scores)), curve: prCurve(data, scores), clusters: cl };
  }

  return { generate, injectRing, score, run, featureVector, graphTensors, gnnPredict, FEATURES, evaluate, flaggedAt, clusters, prCurve, baseline, BANKS, BANK_BY_CODE, REASONS, HOURS };
});
