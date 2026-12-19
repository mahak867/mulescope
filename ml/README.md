# ML pipeline

Trains a GraphSAGE model (PyTorch Geometric) on MuleScope's synthetic graphs, benchmarks it against the reason-code engine and a PyOD Isolation Forest, and exports the weights for in-browser inference.

```bash
pip install -r ml/requirements.txt
for s in consortium bank; do
  sfx=$([ $s = bank ] && echo -bank)
  node ml/export_graphs.js 1 40    ml/data/train$sfx.json $s   # training graphs
  node ml/export_graphs.js 41 50   ml/data/val$sfx.json   $s   # threshold tuning
  node ml/export_graphs.js 101 120 ml/data/test$sfx.json  $s   # held-out test
  python3 ml/train.py $s                                     # writes ml/results/ and public/model/
done
```

- `export_graphs.js` uses the same engine as the app, so features match the browser exactly.
- `train.py` model: two-layer directed GraphSAGE (separate sender and receiver aggregation, 32 hidden units), class-weighted BCE, threshold picked on validation graphs.
- The browser runs the exported model in plain JS (`gnnPredict` in `public/engine.js`); `scripts/test.js` checks the blend.

Hardened (adversarially trained) model, written to `public/model/gnn_hardened.json` (the live `gnn.json` is untouched):

```bash
node ml/export_redteam.js 1 40  ml/data/redteam-train.json   # seeds 1-40 at red-team levels 0-4
node ml/export_redteam.js 41 50 ml/data/redteam-val.json     # threshold tuning
python3 ml/train_hardened.py
node scripts/redteam_eval.js                                 # held-out seeds 101-120 -> public/model/redteam.json
```
