# MuleScope

**Cross-bank money-mule network detection with explainable graph risk scoring**

**One ring, from the default demo data (seed 2029).** Ring R1 is 9 mule accounts spread over 5 banks. Over the month, ₹6.15 lakh of fraud money flows in and ₹4.31 lakh is pulled out at ATMs and wallet off-ramps. Each bank sees only its own slice, so no single bank sees a ring. MuleScope looks across the consortium and flags R1 **3.8 hours after its first laundered transfer, before any money has left**, with plain-English reasons for every account.

MuleScope builds a synthetic 30-day ledger for six fictional banks, plants mule rings among legitimate merchants, payroll and everyday customers, and scores every account with an explainable graph engine (reason-code rules plus a GraphSAGE model). Everything runs in the browser. No backend, no API keys, no real customer data.

**First 10 seconds:** opening the live site replays how ring R1 was caught, 3.8 h after its first laundered transfer and before any money left (skip with any click; replay with **10 s catch** or `?catch=1`).

**Start here:** the guided 90-second tour, https://mulescope-psi.vercel.app/?tour=1 · Live demo: https://mulescope-psi.vercel.app (no sign-in; desktop and phone)

**Demo video (2 min, narrated):** https://drive.google.com/file/d/1iaf3_4VU9NTS_Enbid9IS3YpRWKp_VQm/view

## Numbers to trust first

These are our hardest tests. Each says what it was tested on.

| Test | Tested on | Result |
|---|---|---|
| Alert precision at a real-world mule rate | Our alerts, re-weighted so mules are 2.6% of accounts (rate from a published study) | **84.0% ± 4.3** across 20 unseen datasets (83.1% on the demo data) |
| Mules that change tactics | Red team L4: split payments, slow hops and blending in, all at once, 20 unseen datasets | Rules alone **0.0%** recall; hardened model **98.4%** |
| Someone else's data, untouched | IBM AMLSim, three 20,000-account graphs | **F1 0%**: our rules look for Indian mule patterns that AMLSim doesn't simulate |
| Someone else's data, retrained | Same IBM graphs, 5-fold cross-validation | **F1 82.0% ± 1.6** vs 22.5% for the volume rule banks use |
| A laundering pattern it never saw | Trained on IBM cycles only, tested on IBM fan-in | **F1 82.0%** vs 16.8% for the volume rule |
| Time to detect each mule | 30-day hour-by-hour replay, 20 unseen datasets | Median **3.9 h**; 63.2% within a day |

On our own generator the detector is near perfect: precision about 95%, recall about 100%, average precision 0.999 over 120 unseen datasets. That proves the pipeline works end to end. It is not an estimate for a real bank, which would need calibrating on its own labels.

**Try this in 60 seconds:** press **Inject mule ring** (a new ring is planted and caught live), set **Red team** to **L4 All combined** and switch **Scoring** to **Hardened**, then press **View what Bank A sees** to compare one bank against the consortium. In the **Inspector** tab, open **Decision audit log** and press **Verify chain**, then **Tamper test**.

## What sets MuleScope apart

We read the READMEs of more than 20 other public FIN06 repositories on 19 and 20 December 2026. The right column is the strongest figure we found in any of them.

| | MuleScope | Strongest other FIN06 entry we found |
|---|---|---|
| Unseen datasets tested, threshold fixed first | **120** (seeds 101–220), plus 3 scale graphs and one 50,000-account graph | 25 |
| Largest single graph with published results | **50,253 accounts, 1.2 million transfers, scored with the GNN in 9.9 s**: precision 99.9%, recall 99.98%, 714/714 rings, 0 merchant or payroll alerts | configurable to 50,000 accounts; live demo capped at 2,000 |
| Planted rings checked | **960** across 120 datasets, plus 714 in the large graph | 100 planted scenarios |
| Ranking quality (rules + GNN, 120 datasets) | **average precision 0.999, ROC-AUC 0.999**, both with 95% CIs | average precision 0.982 |
| Graph neural network running live in the browser | **yes** (GraphSAGE, every reason code still shown) | none found |
| Mules that adapt (red team L1–L4) and a hardened model | **yes**: recall 98.4% under all tactics combined | none found |
| Proportionate freeze (lien on the traced amount, legal review clock) | **yes** | none found |
| Proof the detector never reads the answers | **yes**: `scripts/test_label_blind.js` plus a **Run the check now** button in Metrics › How we tested | one other has a test |

**Label-blind check.** Every hidden field (mule flag, ring, role, account type, names, the planted-ring list) is wiped and the same detector is run again. Every score and reason code stays identical, for rules, GraphSAGE and the hardened model, in consortium and single-bank view. Only the evaluator reads labels. The button in the app does the same on whatever dataset is on screen.

**Name.** This repository (`mahak867/mulescope`, created 19 Dec 2026 at 10:12 IST) is our FIN06 entry. Any other project called MuleScope is unrelated.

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

Figures in this table are pooled over all 20 datasets. The live app shows the per-dataset mean ± SD for the same seeds (precision 95.8 ± 1.3, recall 99.9 ± 0.5, F1 97.8 ± 0.6), and the scores for the one dataset on screen (seed 2029: precision 95.3%, recall 100%, 3 false positives).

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

### Money stopped before cash-out (seeds 101–120)

`scripts/eval_cashout.js` replays each 30-day timeline every 6 hours of simulated time and re-runs the scoring engine on only the transactions seen so far, then checks how much laundered value had already left each ring (ATM, wallet off-ramp, transfers out) when it was first flagged.

| | MuleScope (rules, streaming) | Legacy volume rule |
|---|---|---|
| Rings flagged during the month | **160 / 160** | 113 / 160 |
| Median hours from ring start to first alert | **31.9h** | 223.3h |
| Laundered value not yet cashed out at first alert | **96.7%** | 70.9% |
| Same, once most of the ring is flagged | 81.6% | – |
| Cash-out stopped by freezing only flagged accounts (lower bound) | 66.1% | 45.2% |
| Innocent accounts alerted during the replay, per dataset | **2.8** | 151 |

On the rings both flag, MuleScope alerts a median 126 hours earlier, and ₹2.09 crore less (₹10.5 lakh per dataset) leaves before the first alert. The GraphSAGE blend is not used for streaming: it was trained on complete 30-day graphs and over-alerts on accounts with little history in early windows (551 innocent accounts alerted during the seed 2029 replay, against 3 for the rules). Results are in `public/model/cashout.json`; `public/cashout.js` renders them.
### Red team: mules that adapt (seeds 101–120)

`public/redteam.js` rewrites only the planted rings (normal accounts, their transactions and every label stay as generated): L1 splits ring payments into pieces under ₹10,000, L2 makes every mule wait 26–50 h before forwarding, L3 gives mules a normal life (salary, shopping, bills, P2P) and has them keep a 10–25% cut, L4 combines all three and also skips hops on layering chains and re-homes mules at their main payee's bank. Pooled precision / recall at threshold 50:

| Level | Rules | Rules + GNN (shipped) | Rules + hardened GNN |
|---|---|---|---|
| L0 none | 95.2% / 85.5% | 95.7% / 99.8% | 95.7% / 99.7% |
| L1 split | 94.5% / 74.0% | 95.7% / 99.8% | 95.7% / 99.7% |
| L2 slow | 76.9% / 14.3% | 83.3% / 22.3% | 95.8% / 99.5% |
| L3 blend | 88.0% / 32.9% | 78.1% / 40.4% | 94.6% / 98.8% |
| L4 all | 0% / 0% | 0% / 0% | 95.0% / 98.4% |

The hardened GNN (`public/model/gnn_hardened.json`, same architecture) is trained on seeds 1–40 at all five levels with its threshold picked on seeds 41–50 (`ml/export_redteam.js`, `ml/train_hardened.py`). It ties the shipped model on validation but misses 2 more of 1,278 mules at L0 on the held-out seeds, so it is kept as an opt-in model rather than the default. It has only met the tactics it was trained on. Reproduce with `node scripts/redteam_eval.js`.

### Hardened mode, side by side

The **Scoring** control has a third option, **Hardened** (Rules | Rules + GNN | Hardened). In consortium view it scores with the hardened GraphSAGE; a single bank keeps the single-bank model (the hardened weights cover the consortium graph) and the panel says so. Rules + GNN stays the default, so the default numbers do not move.

**Red team** under Dataset rewrites the dataset on screen with one evasion level (L1–L4, fixed seed per dataset), rescores it and redraws the graph. It is marked active in the rail; **Restore** (or a new dataset, a seed change or a CSV load) brings back the original. The Metrics tab's **Default vs Hardened** box scores the current data live, consortium view, with Rules, Rules + GNN and Hardened side by side: precision, recall, mules caught, false positives and rings hit.

| Seed 2029, threshold 50 | Rules | Rules + GNN | Hardened |
|---|---|---|---|
| Unaltered data | 94.6% / 86.9%, 53/61 mules, 3 FP | 95.3% / 100%, 61/61, 3 FP | 95.3% / 100%, 61/61, 3 FP |
| Red team L4 (all tactics) | 0% / 0%, 0/61, 0/8 rings | 0% / 0%, 0/61, 0/8 rings | 93.8% / 100%, 61/61, 4 FP, 8/8 rings |

On normal data the hardened model costs nothing here; under full evasion it is the difference between catching every mule and catching none. Logic in `public/hardened.js` (`window.MuleHardened`), tests in `node scripts/test_hardened.js`.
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

**Adapting to IBM's data.** `python3 ml/train_external.py` trains on the AMLSim graphs themselves (gradient-boosted trees and a PyTorch Geometric GraphSAGE on per-account and neighbourhood features) and writes `public/model/external_trained.json`. With 5-fold stratified cross-validation on the fan-in + cycles graph (threshold picked on a validation slice of each training fold), the ensemble reaches F1 82.0% ± 1.6 (precision 97.6%, recall 70.8%, average precision 83.2%) against 22.5% for the volume rule on the same folds. Trained on the cycles graph only and tested on the fan-in graph, a laundering pattern it never saw, it reaches F1 82.0% (volume rule 16.8%). Caveats: the three AMLSim samples share one simulated normal population, so the second test checks a new laundering pattern, not new customers; when whole connected groups of laundering accounts are held out together (only 6 such groups exist in this graph) the score drops sharply, so this is an adaptation result for this simulator, not proof of transfer to real bank data. The lesson for deployment is the same: calibrate per bank on that bank's own labels.

## Why it matters

- Financial cyber fraud reported on the National Cyber Crime Reporting Portal came to ₹22,848 crore in 2024 and ₹22,495 crore in 2025 ([MHA via PIB, 11 Feb 2026](https://www.pib.gov.in/PressReleasePage.aspx?PRID=2226441)). By 31 Jan 2026, 27.37 lakh layer-1 mule accounts had been shared through I4C's Suspect Registry ([PIB, 24 Mar 2026](https://www.pib.gov.in/PressReleasePage.aspx?PRID=2244499)).
- RBI's innovation hub built **MuleHunter.AI** for mule account detection and RBI encouraged banks to work with it ([RBI, 6 Dec 2024](https://www.rbi.org.in/scripts/BS_PressReleaseDisplay.aspx?prid=59245)); it was live in 23 banks by 17 Dec 2025 ([RBI Trend and Progress 2024-25](https://rbidocs.rbi.org.in/rdocs/Publications/PDFs/0RTP291220258C89B9E5F3F240AEB82AC25A1707A8C6.PDF)). A mule ring rarely lives inside one bank.
- MuleScope shows the gap directly: a single bank alone catches about half the mules and almost never sees a whole ring. Joining the graph across banks maps rings end to end.

## Impact & compliance

The Metrics tab has an **Impact & compliance** box (`public/roi.js`, tests in `scripts/test_roi.js`).

**ROI estimator.** Pick bank size, mule-routed fraud per year, how much alerted money is actually held and returned, and how much of the synthetic gain you expect to carry over to production. It combines those with MuleScope's own measured ratios: false positives vs the legacy volume rule (3 vs 143 on seed 2029), money still inside the ring at first alert in the cash-out replay (96.7% vs about 50% for the volume rule once its missed rings are counted), and single-bank vs consortium recall (53.7% vs 85.6%, rules only). With the defaults (50 lakh accounts, ₹50 Cr exposure, 30% held and returned, 50% of the gain carries over, 40 legacy false alerts per lakh accounts per month, 0.5 h per false alert at ₹800/h) the estimate is about **₹3.5 Cr protected and ~5,900 analyst hours saved per year** against a pricing sketch of ₹1.45 Cr per year (₹4 / 2 / 1 per account per year in tiers plus a ₹25 L consortium fee; ₹50 L onboarding, payback about 2.4 months). For one bank alone the same inputs give about ₹0.8 Cr. Every figure is an estimate from synthetic measurements and stated assumptions, not a forecast.

**Compliance mapping.** How MuleScope is designed to support, not certify:

| Need | How MuleScope supports it |
|---|---|
| RBI: AI/ML mule detection (MuleHunter.AI, RBIH) [1][2] | Explainable account-level mule scores plus a cross-bank graph, alongside existing monitoring |
| FIU-IND: STR within seven working days of being satisfied a transaction is suspicious; monthly CTR by the 15th for cash above ₹10 lakh; filing via FINnet 2.0 / FINGate 2.0 [3][4] | One-click STR-style draft (`sar.js`) for a compliance officer to review and file |
| DPDP Act 2023 s.8(5) reasonable security safeguards; DPDP Rules 2025 r.6(1)(a) encryption, masking or virtual tokens, r.7 breach to the Board within 72 hours; most Rules apply 18 months after 14 Nov 2025 [5][6] | Banks join on salted SHA-256 tokens, so raw identifiers stay inside each bank (`privacy.js`). Tokens are pseudonymous and should still be treated as personal data |
| I4C / NCRP and CFCFRMS: ₹8,690 Cr saved across 24.65 lakh complaints by 31 Jan 2026 [7][8] | Ring maps from victim entry to cash-out to act on complaints and registry matches (no live integration) |
| Proportionate action on innocent receivers | Lien on the traced amount instead of a full freeze (`freeze.js`) |
| Human in the loop | Reason codes on every alert; drafts require compliance approval |

Sources (accessed 19 Dec 2026): [1] [RBI, Statement on Developmental and Regulatory Policies, 6 Dec 2024](https://www.rbi.org.in/scripts/BS_PressReleaseDisplay.aspx?prid=59245) · [2] [RBI, Report on Trend and Progress of Banking in India 2024-25](https://rbidocs.rbi.org.in/rdocs/Publications/PDFs/0RTP291220258C89B9E5F3F240AEB82AC25A1707A8C6.PDF) · [3] [FIU-IND reporting brochure](https://fiuindia.gov.in/pdfs/downloads/Brochures%20on%20FIU.pdf) · [4] [FIU-IND FINnet 2.0](https://fiuindia.gov.in/files/misc/finnet2.html) · [5] [DPDP Act 2023](https://www.meity.gov.in/static/uploads/2024/02/Digital-Personal-Data-Protection-Act-2023.pdf) · [6] [DPDP Rules 2025](https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf) · [7] [PIB, 11 Feb 2026](https://www.pib.gov.in/PressReleasePage.aspx?PRID=2226441) · [8] [PIB, 24 Mar 2026](https://www.pib.gov.in/PressReleasePage.aspx?PRID=2244499). Not legal advice.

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

**10-second catch:** on a first visit the app replays planted ring R1 of the default dataset on the graph and timeline, with the measured alert time from `public/model/cashout.json`. Any click, key or zoom ends it and restores the view; `?catch=0` skips it, `?catch=1` forces it.

**Guided tour:** press **Tour** in the header, or open the app with `?tour=1` (e.g. `http://localhost:3000/?tour=1`), for a 90-second walkthrough that drives the real controls (arrow keys step, Space pauses, Esc exits) and then restores the default view. Steps live in `public/tour.js`; `node scripts/test_tour.js` checks them.

## Proportionate freeze (lien on the traced amount, not the whole account)

Freezing every account that received a slice of fraud money locks out shopkeepers, businesses and payroll recipients who were simply paid. `public/freeze.js` (`window.MuleFreeze`) follows the money and recommends the lightest action that still secures it:

- **Trace:** starts from reported victim credits into a flagged cluster (or, for rings with no reported credit, every credit entering the ring from outside), then walks transfers in time order with a **pro-rata (balance-share) rule**: each debit carries the sender's tainted share of balance at that moment. Hops inside one ring are free; up to 3 hops beyond it are followed. Whatever reaches an ATM or off-ramp, or leaves the horizon, is booked to a named bucket, so value is conserved (checked in `scripts/test_freeze.js`). A harsher `taint-first` rule is available for comparison.
- **Classify:** mule (flagged ring core), likely complicit, innocent receiver (KYC merchant / payroll / business, or a normal-history account that kept the money), victim / origin, unclear.
- **Recommend:** Full freeze (ring core), Lien on ₹X only (traced amount still held), Monitor, or No action, each with plain-English reasons, plus a text appeal pack listing what was traced, what is held and which documents would support release.

Seed 2029, threshold 50 (rules + GNN): a freeze-everything policy locks **180 accounts and ₹1.17 crore**. The proportionate policy fully freezes the **61** ring-core accounts, puts **39 liens totalling ₹90,837**, monitors 45 and leaves 35 alone: **₹15.4 lakh restricted**, and **₹1.00 crore of balances held by 107 innocent receivers stays usable**. Decision support only: the bank and the investigating agency decide.

Each action also carries its **legal basis**, following the Rajasthan High Court's order in SB Civil Writ Petition 2679/2026 (20 Aug 2026, [Moneylife report](https://www.moneylife.in/article/no-blanket-freezing-of-bank-accounts-in-cybercrime-cases-rajasthan-hc-sets-rules/81455.html)) and the MHA SOP of 2 Jan 2026: a lien on the disputed amount by default; a full freeze only with a recorded ground (deliberate mule, repeated suspicious credits passed on, or funds that cannot be segregated); a review day within 30 days; and a grievance route by electronic or video means. The ground, review day and the holder's rights appear in the Inspector and in section 5 of the appeal pack. 119 accounts that a freeze-everything policy would lock stay operational.
## Live stream with investigator feedback

Press **Live** in the *Temporal flow* dock to watch the 30-day ledger arrive as traffic (about 48 s at 1x; 2x and 4x, pause and single-step are available). `public/stream.js` (`window.MuleStream`) re-runs the unchanged engine every 6 simulated hours on the transactions seen so far and emits time-stamped events: an alert when an account first crosses the threshold, and a notice when a new multi-account network forms. The graph shows only accounts and links seen so far, new alerts pulse (not under reduced motion), and the dock shows the simulated clock, transactions seen, alerts raised, active alerts and money flagged. **Exit live** puts back the normal full-data view.

- **Warm-up hold.** The GraphSAGE model was trained on complete 30-day graphs and over-alerts on thin histories (seed 2029: 218 innocent accounts would alert during the replay). An alert carried only by the model, with reason codes alone below the threshold, is *held* on the watchlist until the account has 15 transfers in view. The end-of-window run releases every hold.
- **Same answer at the end.** For seed 2029 the stream ends on exactly the full-data result: **64 active alerts, ₹2.39 Cr through alerts**. Along the way it raises **69 alerts** (8 on legitimate accounts, 5 of which clear again as more history arrives) and announces 10 new networks.
- **Investigator feedback.** Each live alert, and the Inspector for any flagged account, has **Confirm mule** and **False alarm** buttons (kept for the session only). A threshold suggestion is computed from the labelled scores: the highest threshold that drops the most dismissed alerts while keeping every confirmed mule, bounded to 10–90 and at most +25 per step, explained in one line such as *"3 false alarms dismissed: threshold 50 → 56 would remove 2 of them, keeps all 5 confirmed"*. If a confirmed mule falls below the threshold, it suggests lowering instead. Nothing changes until **Apply** is pressed, and **Undo** puts the previous threshold back.

Tests: `node scripts/test_stream.js` (end state equals the full run, events are time-ordered, retune math on small fixtures).

## Load your own transactions

`public/csvimport.js` (`window.MuleCSV`) reads a CSV in the browser; nothing is uploaded. It detects columns by name (sender / receiver account, amount, timestamp, optional banks and a label such as `is_laundering`, `mule` or `fraud`), and also understands the IBM AML synthetic header and PaySim's `nameOrig` / `nameDest` / `step` / `isFraud`. Unknown bank names map to the six demo banks by a stable hash, timestamps are scaled into the 30-day window, and files without labels run with truth-based metrics switched off. Malformed rows are skipped and reported by line; files are capped at 50,000 transactions. Try `public/samples/sample_transactions.csv` (synthetic, seed 2029, written by `scripts/make_sample_csv.js`): it reproduces the built-in numbers exactly. Tests: `node scripts/test_csvimport.js`.

Format support credits: IBM AMLworld synthetic transactions (Altman et al., [arXiv 2306.16424](https://arxiv.org/abs/2306.16424)) for the column layout, and PaySim (Lopez-Rojas et al., 2016) for its column names. No rows from either dataset are included.

## Investigator queue metrics

Investigators work a queue from the top, so the Metrics tab reports precision and recall in the top 25, 50 and 100 alerts, the way the RBIH NFPC study scores mule detectors ([arXiv 2610.21314](https://arxiv.org/abs/2610.21314)). That study's real Indian bank data has a 2.6% mule rate; our generator plants about 10%. The queue box therefore also reweights innocent accounts to 2.6%: across 20 unseen datasets, precision at threshold 50 is 95.8% as generated and **84.0% ± 4.3 at the real-world rate**. Top 50 alerts: 100% precision. Scoring is unchanged (`public/queue.js`, `scripts/queue_stats.js`).

## Grounded copilot

Every Copilot answer is checked in the browser: each reason code and account it cites must appear in the graph facts the tools returned, or the answer is marked not grounded. This follows the citation constraint in [arXiv 2607.17586](https://arxiv.org/abs/2607.17586), where grounded alert narratives lifted analyst yield from 61% to 89%. Analysts rate each answer 👍 or 👎; ratings stay in the browser.

## Use MuleScope from Claude or any AI agent (MCP)

`mcp/server.js` is a zero-dependency [Model Context Protocol](https://modelcontextprotocol.io) server over stdio. It runs the same engine as the site, read-only, on synthetic data. Seven tools: `get_metrics`, `list_alerts`, `list_rings`, `explain_account` (reasons plus what-if), `draft_sar`, `freeze_plan` (with legal basis and appeal pack) and `run_redteam`.

```bash
claude mcp add mulescope -- node /path/to/mulescope/mcp/server.js
```

Claude Desktop (`claude_desktop_config.json`):

```json
{ "mcpServers": { "mulescope": { "command": "node", "args": ["/path/to/mulescope/mcp/server.js"] } } }
```

Then ask: "List today's rings", "Why is EVR-7288 flagged?", "Draft a SAR for cluster C1". `node scripts/test_mcp.js` checks the protocol and every tool.

## Run locally

```bash
npx serve public          # open http://localhost:3000
npm test                  # quality gate
npm run eval              # metrics across 20 unseen seeds
npm run mcp               # MCP server over stdio
```

## Project layout

```
public/index.html   UI shell
public/app.js       canvas force graph, panels, live demo controls
public/engine.js    synthetic data generator, features, scoring, evaluation (browser + Node)
scripts/evaluate.js multi-seed evaluation, single-bank vs consortium
public/cashout.js   streaming replay: time to first alert, value still inside rings (browser + Node)
scripts/eval_cashout.js  20-seed cash-out timing evaluation -> public/model/cashout.json
scripts/test.js     CI quality gate
public/redteam.js   evasion levels 0-4 on planted rings, robustness benchmark and table
public/hardened.js  hardened mode: model choice, live Rules / Rules + GNN / Hardened comparison
public/freeze.js    proportionate freeze / lien recommendations and appeal pack
scripts/test_freeze.js  tests for public/freeze.js
public/blind.js     label-blind check: rescore with every hidden label wiped (browser + Node)
scripts/test_label_blind.js  proves scores never depend on labels
scripts/scale_auc_stats.js  50,000-account run and ROC-AUC -> public/model/scale.json
public/csvimport.js CSV import (own transaction files), sample in public/samples/
public/stream.js    live stream replay, alert events, investigator feedback and threshold retune
public/roi.js       impact estimator and regulatory mapping (Metrics tab)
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
| Equitable tracing rules (pro-rata and first-in-first-out, as discussed in trust-law tracing cases) | n/a | The balance-share and taint-first rules in `public/freeze.js` (own implementation) |
| [OpenMined/PSI](https://github.com/OpenMined/PSI) | 154 | Planned private set intersection for privacy-safe cross-bank joins |
