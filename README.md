# MuleScope · FIN06 Cross-Bank Mule Network Detection

**Hackday 2.0 (Decodep) · Challenge ID: FIN06 · Team: Mahak & Roshini**

MuleScope finds money-mule networks that hide across several banks. It builds a synthetic 30-day ledger for six fictional banks, plants realistic mule rings among legitimate merchants, payroll and everyday customers, and scores every account with an explainable graph engine. Every alert comes with plain-English reason codes, mule clusters are mapped end to end, and precision, recall and false positives are measured live against the planted ground truth.

Everything runs in the browser. No backend, no API keys, no real data.

![MuleScope overview](docs/img/overview.png)

Pitch deck: [docs/MuleScope_FIN06_Hackday2.pptx](docs/MuleScope_FIN06_Hackday2.pptx)

## Results (threshold 50, 20 unseen seeds)

| | MuleScope | Legacy volume rule | One bank alone |
|---|---|---|---|
| Precision | **95.2%** (±1.5) | 11.1% | 92.5% |
| Recall | **85.6%** (±5.8) | 29.6% | 53.7% |
| False positives per dataset | **2.8** | 151 | – |
| Merchant / payroll false positives | **0** | 71 | – |
| Planted rings found | **99.4%** | – | – |
| Ring members mapped into one cluster | **86.1%** | – | 15.5% |

Each dataset has ~615 accounts, ~13,300 transactions and ~64 planted mules. Weights were tuned on seed 2029 only; the numbers above come from seeds 101–120, which the rules never saw. Reproduce with `npm run eval`.

## Why it matters

- Indians lost about ₹22,495 crore to cyber fraud in 2025, and over 1.3 million mule accounts have been frozen (news reports citing I4C / MHA).
- RBI launched **MuleHunter.AI** and asked banks to collaborate on mule detection, because a mule ring rarely lives inside one bank.
- MuleScope shows the gap directly: a single bank alone catches about half the mules and almost never sees a whole ring. Joining the graph across banks lifts recall to ~86% and maps rings end to end.

## What is in the synthetic graph

**Planted typologies** (inspired by IBM's AMLworld patterns and smurfing research):

1. **Collector fan-out:** scam victims pay new accounts that split and forward within hours, then cash out via ATM or a crypto/wallet off-ramp.
2. **Cross-bank layering:** a compromised account pushes funds through 4–6 banks, losing a small cut per hop.
3. **Round-tripping:** a fake invoice cycles through a 3–5 account loop.
4. **Structuring / smurfing:** cash deposits of ₹45,000–₹49,999 funnelled into one aggregator.
5. Camouflage: ~40% of mules are "rented" accounts with salary and normal spending, and some rings wait longer between hops.

**Hard negatives** that fool naive rules: merchants with daily settlement, billers, payroll, business supplier payments, salary sweeps to one's own account at another bank, migrant remittances, chit-fund organisers, cash-heavy street vendors, landlords collecting rent near ₹50,000, brand-new student accounts and young small businesses.

## How scoring works

Each account gets points from transparent signals, then a network pass:

| Code | Signal | What it measures |
|---|---|---|
| R1 | Rapid pass-through | Share of inflow forwarded, and how much leaves within 6h / 24h |
| R2 | Fan-in → fan-out | Large credits from many senders split to several accounts |
| R3 | Cross-bank hops | Share of outflow routed to other banks |
| R4 | Structuring | Repeated transfers between ₹45,000 and ₹49,999 |
| R5 | New account, high velocity | Young account moving large value |
| R6 | Circular flow | Time-ordered, value-conserving 3–5 hop loop back to origin |
| R7 | Cash-out | Inflow drained via ATM or off-ramp |
| R8 | Linked to risky cluster | Share of money flow with high-risk counterparties (graph propagation) |
| H1 | Legitimate hub profile | Merchant / payroll-like behaviour reduces the score |

Alerts above the threshold are grouped into clusters (connected components among flagged accounts) and labelled with a typology. Analysts can export a case file as CSV.

**Single bank vs consortium:** in single-bank mode, each bank only knows counterparties inside its own book, so cross-bank loops and network links disappear. In consortium mode, banks join the graph on pseudonymous account tokens (salted, keyed hashes), with amounts and timestamps only, no names or KYC.

## Demo script (3 minutes)

1. Open the app: ~615 accounts across 6 banks. Point at the red clusters and the teal-ringed merchant hubs.
2. **Metrics tab:** 95% precision, 86% recall, about 3 false positives. The legacy volume rule raises ~150 false alarms, ~70 on merchants and payroll.
3. Switch **Single bank → Consortium**: recall jumps from ~54% to ~86%, and rings join up.
4. Click a cluster, then an account: reason codes, money trail and the moving flow of funds.
5. Press **⚡ Inject mule ring**: a brand-new ring is planted and caught in milliseconds.
6. Toggle **vs truth** to show true positives, false positives and missed mules honestly.

## Run locally

```bash
npx serve public          # open http://localhost:3000
npm test                  # quality gate
npm run eval              # metrics across 20 unseen seeds
```

## Project layout

```
public/index.html   UI shell
public/app.js       canvas force graph, panels, live demo controls
public/engine.js    synthetic data generator, features, scoring, evaluation (browser + Node)
scripts/evaluate.js multi-seed evaluation, single-bank vs consortium
scripts/test.js     CI quality gate
```

## Next steps

Graph neural network (GNN) scorer trained on the synthetic graphs alongside the rules, streaming scoring on live UPI/IMPS events, privacy-preserving joins (private set intersection) between banks, analyst feedback loop to retune weights, and an API compatible with the I4C suspect registry.

All data is synthetic. Bank names are fictional.

## Prior art we built on

| Project | Stars (Dec 2026) | How MuleScope uses it |
|---|---|---|
| [d3/d3](https://github.com/d3/d3) | 114k | Force-directed graph, zoom and charts in the demo (vendored, no CDN) |
| [IBM-Labs/AMLSim](https://github.com/IBM-Labs/AMLSim) and IBM AMLworld ([arXiv 2306.16424](https://arxiv.org/abs/2306.16424)) | 418 | Laundering typologies we plant: fan-in, fan-out, layering chains, cycles |
| [safe-graph/graph-fraud-detection-papers](https://github.com/safe-graph/graph-fraud-detection-papers) | 1.9k | Survey of graph fraud methods behind the propagation and camouflage design |
| [pyg-team/pytorch_geometric](https://github.com/pyg-team/pytorch_geometric) | 24k | Planned GNN scorer (next step), following IBM's Multi-GNN work |
| [yzhao062/pyod](https://github.com/yzhao062/pyod) / [pygod-team/pygod](https://github.com/pygod-team/pygod) | 10k / 1.5k | Candidate unsupervised baselines for unlabelled bank data |
| [neo4j/graph-data-science](https://github.com/neo4j/graph-data-science) | 830 | Target graph store for multi-hop queries at bank scale |
| [OpenMined/PSI](https://github.com/OpenMined/PSI) | 154 | Planned private set intersection for privacy-safe cross-bank joins |
