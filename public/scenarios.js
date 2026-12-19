/*
 * MuleScope scenarios — preset typologies injected into an existing dataset.
 * Self-contained: mirrors the engine's id format, channel rule and ring shape,
 * and never touches the engine's own generator, scoring or model.
 * Runs in the browser (window.MuleScenarios) and in Node (require).
 * All data is synthetic. No real accounts, banks or people.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MuleScenarios = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const HOURS = 24 * 30;
  const BANKS = ['AST', 'BAN', 'COR', 'DEC', 'EVR', 'FRN'];

  // ---------- seeded randomness (same mulberry32 approach as the engine) ----------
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
    return {
      next: r,
      uni: (a, b) => a + (b - a) * r(),
      int: (a, b) => Math.floor(a + (b - a + 1) * r()),
      pick: (arr) => arr[Math.floor(r() * arr.length)],
      chance: (p) => r() < p,
      shuffle: (arr) => {
        for (let i = arr.length - 1; i > 0; i--) {
          const j = Math.floor(r() * (i + 1));
          [arr[i], arr[j]] = [arr[j], arr[i]];
        }
        return arr;
      },
    };
  }

  // ---------- dataset helpers (same conventions as the engine's injectRing) ----------
  function context(data, rng) {
    const accounts = data.accounts, txns = data.txns;
    if (!data.byId) data.byId = new Map(accounts.map((a) => [a.id, a]));
    if (!data.rings) data.rings = [];
    const byId = data.byId;
    const usedNums = new Set(accounts.map((a) => a.id));
    const newIds = [], newTxnIds = [];
    const acct = (kind, o = {}) => {
      const bank = o.bank || rng.pick(BANKS);
      let id; do { id = `${bank}-${rng.int(1000, 9999)}`; } while (usedNums.has(id));
      usedNums.add(id);
      const a = { id, bank, kind, age: Math.round(o.age ?? 500), label: o.label ?? 0, ring: o.ring ?? null, role: o.role ?? null, system: false, name: null };
      accounts.push(a); byId.set(id, a); newIds.push(id);
      return a;
    };
    const tx = (src, dst, amt, t, note) => {
      if (t < 0 || t > HOURS || amt < 1) return null;
      amt = Math.round(amt);
      const ch = amt >= 200000 ? 'NEFT' : amt >= 100000 ? 'IMPS' : 'UPI';
      const x = { id: txns.length, src: src.id, dst: dst.id, amt, t: +t.toFixed(2), ch, note: note || null };
      txns.push(x); newTxnIds.push(x.id);
      return x;
    };
    const sys = (id) => {
      const a = byId.get(id);
      if (!a) throw new Error(`MuleScenarios: dataset is missing system account ${id}`);
      return a;
    };
    const otherBank = (b) => rng.pick(BANKS.filter((x) => x !== b));
    const customers = accounts.filter((a) => a.kind === 'customer' && !a.role && a.age > 100 && !a.label);
    return { accounts, txns, byId, rings: data.rings, newIds, newTxnIds, acct, tx, sys, otherBank, customers };
  }

  // drain an account's balance via ATM (in ₹10k–25k notes runs) or a wallet off-ramp
  function cashOut(c, rng, a, amt, t) {
    if (rng.chance(0.5)) {
      let left = amt;
      while (left > 2000) {
        const w = Math.min(left, rng.int(10, 25) * 1000);
        c.tx(a, c.sys('ATM-' + a.bank), w, t, 'atm');
        left -= w; t += rng.uni(0.2, 1.5);
      }
    } else c.tx(a, c.sys('EXT-OFFRAMP'), amt, t, 'wallet top-up');
  }

  // ---------- presets ----------

  // 1) one origin takes a corporate lump, splits it to 12 fresh mules across >= 4 banks within hours,
  //    each mule forwards almost all of it within hours (cash-out or a second tier that cashes out)
  function smurfFanout(data, rng) {
    const c = context(data, rng);
    const ringId = 'R' + (c.rings.length + 1);
    const members = [];
    const mule = (role, o) => { const a = c.acct('mule', { label: 1, ring: ringId, role, ...o }); members.push(a.id); return a; };

    const origin = mule('aggregator', { age: rng.uni(25, 140) });
    // 12 fan-out mules spread round-robin over the other banks (>= 4 distinct banks guaranteed)
    const banks = rng.shuffle(BANKS.filter((b) => b !== origin.bank));
    const smurfs = Array.from({ length: 12 }, (_, i) => mule('smurf', { bank: banks[i % banks.length], age: rng.uni(10, 160) }));
    // second tier: 3 consolidators that cash out; each smurf in the second half forwards to one
    const tier2 = Array.from({ length: 3 }, () => mule('cash-out', { age: rng.uni(15, 150) }));
    for (const t2 of tier2) if (t2.bank === origin.bank) t2.bank = c.otherBank(t2.bank);

    const rounds = rng.int(2, 3);
    let t = rng.uni(60, 200);
    for (let r = 0; r < rounds; r++) {
      const per = smurfs.map(() => rng.uni(42000, 49500));
      const lump = per.reduce((s, x) => s + x, 0) / rng.uni(0.96, 0.99);
      const src = c.sys('EXT-CORP');
      c.tx(src, origin, lump, t, 'fake invoice');
      let ts = t + rng.uni(0.3, 1.5);
      smurfs.forEach((s, i) => {
        c.tx(origin, s, per[i], ts, 'transfer');
        const fwdT = ts + rng.uni(0.5, 4);
        const fwd = per[i] * rng.uni(0.93, 0.98);
        if (i < 6) cashOut(c, rng, s, fwd, fwdT);
        else c.tx(s, tier2[i % tier2.length], fwd, fwdT, 'transfer');
        ts += rng.uni(0.05, 0.4);
      });
      for (const t2 of tier2) {
        // cash out what this consolidator received in this round
        const got = c.txns.filter((x) => x.dst === t2.id && x.t >= t).reduce((s, x) => s + x.amt, 0);
        if (got > 0) cashOut(c, rng, t2, got * rng.uni(0.9, 0.98), ts + rng.uni(4, 8));
      }
      t += rng.uni(40, 110);
      if (t > HOURS - 30) break;
    }
    c.rings.push({ id: ringId, type: 'smurf', members });
    return {
      res: c, focusId: origin.id, expectFlag: true,
      summary: `${origin.id} took ${rounds} corporate lump sums and split each across 12 new accounts on ${new Set(smurfs.map((s) => s.bank)).size} banks within hours; every split was cashed out or consolidated and withdrawn the same day.`,
    };
  }

  // 2) A -> B -> C -> D pass-through on four banks, each hop within 1–6h, value decaying per hop,
  //    repeated over several days; some passes return to A, closing a loop
  function layeringChain(data, rng) {
    const c = context(data, rng);
    const ringId = 'R' + (c.rings.length + 1);
    const members = [];
    const banks = rng.shuffle(BANKS.slice()).slice(0, 4);
    const roles = ['compromised source', 'layer', 'layer', 'layer'];
    const chain = banks.map((bank, i) => {
      const a = c.acct('mule', { label: 1, ring: ringId, role: roles[i], bank, age: i === 0 ? rng.uni(60, 170) : rng.uni(20, 160) });
      members.push(a.id); return a;
    });
    const [A, , , D] = chain;
    const victims = rng.shuffle(c.customers.slice()).slice(0, rng.int(4, 6));
    const reps = rng.int(3, 5);
    let t = rng.uni(48, 160);
    for (let rep = 0; rep < reps; rep++) {
      let amt = 0, tt = t;
      for (const v of rng.shuffle(victims.slice()).slice(0, rng.int(1, 3))) {
        const a = rng.uni(60000, 140000); amt += a;
        c.tx(v, A, a, tt, 'victim payment'); tt += rng.uni(0.1, 0.8);
      }
      for (let h = 1; h < chain.length; h++) {
        tt += rng.uni(1, 6); amt *= rng.uni(0.975, 0.995);
        c.tx(chain[h - 1], chain[h], amt, tt, 'transfer');
      }
      tt += rng.uni(1, 6);
      if (rep % 2 === 1) {
        // return leg closes the loop; A then cashes the round-tripped value out
        amt *= rng.uni(0.975, 0.995);
        c.tx(D, A, amt, tt, 'transfer');
        cashOut(c, rng, A, amt * rng.uni(0.9, 0.98), tt + rng.uni(1, 5));
      } else cashOut(c, rng, D, amt * rng.uni(0.9, 0.98), tt);
      t += rng.uni(24, 60);
      if (t > HOURS - 40) break;
    }
    c.rings.push({ id: ringId, type: 'layering', members });
    return {
      res: c, focusId: A.id, expectFlag: true,
      summary: `Victim money entered ${A.id} and passed ${chain.map((x) => x.bank).join(' → ')} in 1–6h hops, ${reps} times over several days, losing a little value per hop; alternate passes looped back to the origin before cash-out.`,
    };
  }

  // 3) legitimate high-volume payroll hub: old account, funded days ahead by corporate clients,
  //    pays the same staff a steady salary on fixed dates (1st and 16th of the window)
  function payrollSpoof(data, rng) {
    const c = context(data, rng);
    const hub = c.acct('payroll', { age: rng.uni(1200, 4000), role: 'payroll-hub' });
    const staff = rng.shuffle(c.customers.slice()).slice(0, rng.int(55, 75));
    const pay = new Map(staff.map((s) => [s.id, rng.uni(24000, 60000) / 2]));
    const half = [...pay.values()].reduce((s, x) => s + x, 0);
    const corp = c.sys('EXT-CORP');
    const payDays = [1, 16];
    for (const day of payDays) {
      // client money lands 3–5 days before payday, so the hub always holds a balance
      const fundT = Math.max(1, (day - rng.uni(3, 5)) * 24);
      c.tx(corp, hub, half * rng.uni(1.08, 1.18), fundT, 'client payment');
      for (const s of staff) c.tx(hub, s, pay.get(s.id) * rng.uni(0.995, 1.005), day * 24 + rng.uni(9, 11), 'salary');
    }
    // statutory and vendor payments, also scheduled
    c.tx(hub, corp, half * 0.12, 20 * 24 + rng.uni(10, 16), 'statutory dues');
    return {
      res: c, focusId: hub.id, expectFlag: false,
      summary: `${hub.id} is a ${Math.round(hub.age / 365)}-year-old payroll account paying ${staff.length} employees twice a month (≈ ₹${Math.round(half * 2).toLocaleString('en-IN')} total), funded days ahead by corporate clients. High volume, but a legitimate disbursement hub.`,
    };
  }

  const PRESETS = {
    'smurf-fanout': { label: 'Smurfing fan-out', short: 'One account splits a lump sum across 12 new mules on several banks', fn: smurfFanout },
    'layering-chain': { label: 'Layering chain', short: 'A → B → C → D pass-through across four banks, repeated', fn: layeringChain },
    'payroll-spoof': { label: 'Payroll spoof (legit hub)', short: 'High-volume legitimate payroll hub that must not be flagged', fn: payrollSpoof },
  };
  const LIST = Object.entries(PRESETS).map(([key, p]) => ({ key, label: p.label, short: p.short }));

  function inject(data, key, seed) {
    const p = PRESETS[key];
    if (!p) throw new Error(`MuleScenarios: unknown scenario "${key}"`);
    const rng = makeRng(seed ?? Date.now());
    const out = p.fn(data, rng);
    return { key, label: p.label, newIds: out.res.newIds, newTxnIds: out.res.newTxnIds, expectFlag: out.expectFlag, focusId: out.focusId, summary: out.summary };
  }

  return { inject, LIST };
});
