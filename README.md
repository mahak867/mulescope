# MuleScope

**Cross-bank money-mule network detection with explainable graph risk scoring**

MuleScope finds money-mule networks that hide across several banks. It builds a synthetic 30-day ledger for six fictional banks, plants realistic mule rings among legitimate merchants, payroll and everyday customers, and scores every account with an explainable graph engine. Every alert comes with plain-English reason codes, mule clusters are mapped end to end, and precision, recall and false positives are measured live against the planted ground truth.

Everything runs in the browser. No backend, no API keys, no real data.

## Results (threshold 50, 20 unseen datasets)

| | Rules + GNN (default) | Rules only | Legacy volume rule |
|---|---|---|---|
| Precision | **95.7%** | 95.2% | 11.1% |
| Recall | **99.8%** | 85.6% | 29.6% |
| False positives per dataset | **2.9** | 2.8 | 151 |
| Merchant / payroll false positives | **0** | 0 | 71 |
| Planted rings found | **100%** | 99.4% | – |
| Ring members mapped into one cluster | **99.3%** | 86.1% | – |

**One bank alone** (same models, only that bank's own transactions): rules recall 53.7%; with its own GNN, recall rises to 99.1% but only **23%** of each ring is mapped together, against 99% with the shared graph. A single bank can spot its own suspicious accounts but cannot see the ring.

Each dataset has ~615 accounts, ~13,300 transactions and ~64 planted mules. Rule weights were tuned on seed 2029; the GNN trained on seeds 1–40 and picked its threshold on 41–50. All numbers come from seeds 101–120, which neither ever saw. Reproduce with `npm run eval` and `ml/train.py`.

### Model benchmark (seeds 101–120)

| Model | Precision | Recall | F1 | PR-AUC | FP / dataset |
|---|---|---|---|---|---|
| Reason-code rules | 0.952 | 0.855 | 0.901 | 0.967 | 2.75 |
| PyOD Isolation Forest (unsupervised) | 0.337 | 0.901 | 0.490 | 0.292 | 113 |
| MLP on account features (no graph) | 0.991 | 0.998 | 0.995 | 1.000 | 0.55 |
| GraphSAGE (PyTorch Geometric) | 0.999 | 0.998 | 0.999 | 1.000 | 0.05 |
| **Rules + GraphSAGE (shipped)** | 0.957 | 0.998 | 0.977 | 0.999 | 2.85 |

**Mule patterns never seen in training** (train without one ring type, measure recall on it):

| Unseen type | Rules | GraphSAGE alone | Rules + GraphSAGE |
|---|---|---|---|
| Collector fan-out | 82.8% | 98.6% | **98.6%** |
| Cross-bank layering | 82.3% | 100% | **100%** |
| Round-trip loop | 100% | 100% | **100%** |
| Structuring / smurfing | 94.9% | **45.1%** | **99.4%** |

Honest reading: supervised models score near-perfectly on held-out synthetic graphs, which mostly shows our generator's mules are learnable. The unseen-pattern test matters more: the GNN alone misses half of a laundering style it never saw, while the rules still catch it. That is why MuleScope blends them, and why the GNN can only raise a score, never remove a reason code.

### External validation

MuleScope was scored, unchanged, on transaction graphs it was not built from: the three 20,000-account sample outputs that IBM ships in [IBM/AMLSim](https://github.com/IBM/AMLSim) (`sample/20K_*.tgz`, commit `7338a4b`, Apache-2.0). IBM's AMLworld HI-Small / LI-Small files could not be downloaded from our build environment, and simulating fresh AMLSim data needs a MASON jar that is not on GitHub, so these pre-generated samples are the external set.

Method: `scripts/fetch_amlsim.sh` pulls the samples into `ml/data/` (git-ignored); `node scripts/external_eval.js` maps `nodes.csv` / `transactions.csv` (from, to, amount, day step, laundering label) onto MuleScope's data model, runs the same rules and the same GraphSAGE weights (no retraining, no rule edits) and writes `public/model/external.json`. One simulator step is one day. Amounts are rescaled label-free (calibration graph's median transfer matched to the engine's median, ×4.44). The decision threshold was picked on the **cycles graph only** and applied unchanged to the two test graphs. The source has no bank, account age or cash channel, so rules R3, R5 and R7 cannot fire. All numbers are **account-level** (AMLSim samples label accounts, not transfers).

| Graph (accounts / laundering) | Rules @50 F1 | Rules @5 (calibrated) F1 | Average precision (chance) | Rules + GNN @50 F1 | Legacy volume rule P / R |
|---|---|---|---|---|---|
| 200 cycles (20,000 / 945), calibration | 0.0% | 0.0% | 4.7% (4.7%) | 0.0% | 18.9% / 19.3% |
| 200 fan-in (20,000 / 954), test | 0.0% | 0.0% | 4.8% (4.8%) | 0.0% | 17.0% / 16.6% |
| 200 fan-in + 200 cycles (20,000 / 1,804), test | 0.0% | 0.0% | 9.0% (9.0%) | 0.0% | 31.4% / 17.5% |

Honest reading: **MuleScope does not transfer to AMLSim.** Its reason codes look for Indian mule signatures (fast pass-through, ₹5,000+ fan-in, value-conserving time-ordered loops, sub-₹50,000 structuring, cash-out). AMLSim's laundering accounts mostly differ by having more counterparties (about 14 incoming vs 5.5 for normal accounts), with small amounts and little same-day pass-through (7.5% of outflow within 24h). So the rules almost never fire, average precision equals the base rate, and the GNN, trained only on our synthetic graphs, is at chance too (feature drift is large: e.g. cross-bank share, large-sender count and volume all shift by more than 2.5 standard deviations). The plain degree / volume rule does better here (F1 17–22%). Rescaling amounts does not rescue it: the best calibration-graph F1 across scales is 11.3%, and that comes from tiny AMLSim amounts landing in the structuring band by coincidence.

For context only: the published Multi-GNN results on IBM AMLworld HI-Small are a minority-class F1 of about 64.8% (Multi-GIN+EU) and 68.2% (Multi-PNA+EU) (Egressy et al., AAAI 2024, [arXiv 2306.11586](https://arxiv.org/abs/2306.11586); re-check against the paper's table before quoting). Those are supervised models trained on that data and scored per transaction on a different simulator, so this is not a head-to-head. The takeaway for a deployment: rules and the GNN have to be refit on a bank's own labelled history before use.

## Why it matters

- Indians lost about ₹22,495 crore to cyber fraud in 2025, and over 1.3 million mule accounts have been frozen (news reports citing I4C / MHA).
- RBI launched **MuleHunter.AI** and asked banks to collaborate on mule detection, because a mule ring rarely lives inside one bank.
- MuleScope shows the gap directly: a single bank alone catches about half the mules and almost never sees a whole ring. Joining the graph across banks maps rings end to end.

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
| G1 | Graph neural network | GraphSAGE (PyTorch Geometric) rates the account mule-like from its money-flow neighbourhood; can only raise a score |

Alerts above the threshold are grouped into clusters (connected components among flagged accounts) and labelled with a typology. Analysts can export alerts as CSV, and each cluster has a one-click printable case file: accounts with likely roles (collector, layer, cash-out), reasons, the money trail inside the ring, value in and cashed out, and suggested next steps.

**Single bank vs consortium:** in single-bank mode, each bank only knows counterparties inside its own book, so cross-bank loops and network links disappear. In consortium mode, banks join the graph on pseudonymous account tokens (salted, keyed hashes), with amounts and timestamps only, no names or KYC.

## Walkthrough (3 minutes)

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

Temporal GNN over timestamped edges, adversarial mules that copy merchant behaviour, streaming scoring on live UPI/IMPS events, privacy-preserving joins (private set intersection) between banks, analyst feedback loop to retune weights, and an API compatible with the I4C suspect registry.

All data is synthetic. Bank names are fictional.

## Prior art we built on

| Project | Stars (Dec 2026) | How MuleScope uses it |
|---|---|---|
| [d3/d3](https://github.com/d3/d3) | 114k | Force-directed graph, zoom and charts in the demo (vendored, no CDN) |
| [IBM-Labs/AMLSim](https://github.com/IBM-Labs/AMLSim) and IBM AMLworld ([arXiv 2306.16424](https://arxiv.org/abs/2306.16424)) | 418 | Laundering typologies we plant: fan-in, fan-out, layering chains, cycles |
| [safe-graph/graph-fraud-detection-papers](https://github.com/safe-graph/graph-fraud-detection-papers) | 1.9k | Survey of graph fraud methods behind the propagation and camouflage design |
| [pyg-team/pytorch_geometric](https://github.com/pyg-team/pytorch_geometric) | 24k | GraphSAGE scorer trained in `ml/train.py`, run in the browser (`public/model/`) |
| [yzhao062/pyod](https://github.com/yzhao062/pyod) / [pygod-team/pygod](https://github.com/pygod-team/pygod) | 10k / 1.5k | Isolation Forest baseline in the model benchmark |
| [neo4j/graph-data-science](https://github.com/neo4j/graph-data-science) | 830 | Target graph store for multi-hop queries at bank scale |
| [OpenMined/PSI](https://github.com/OpenMined/PSI) | 154 | Planned private set intersection for privacy-safe cross-bank joins |
