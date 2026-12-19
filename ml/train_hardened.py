"""Adversarially train a hardened GraphSAGE on red-team graphs (public/redteam.js levels 0-4).

Same architecture, features and blend as the live model (ml/train.py, hybrid DirSAGE with the rule score),
trained on seeds 1-40 at every evasion level, threshold picked on seeds 41-50 (all levels pooled).
Held-out seeds 101-120 are only used afterwards, in JS, by scripts/redteam_eval.js.
Writes public/model/gnn_hardened.json; the live public/model/gnn.json is not touched.

Usage:
  node ml/export_redteam.js 1 40  ml/data/redteam-train.json
  node ml/export_redteam.js 41 50 ml/data/redteam-val.json
  python3 ml/train_hardened.py
"""
import json, os, sys, time
sys.argv = sys.argv[:1]  # train.py reads its scope from argv; keep it at the default
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from train import DirSAGE, to_data, train, predict, metrics, best_threshold, ROOT  # noqa: E402


def load(name):
    with open(os.path.join(ROOT, 'data', name)) as fh:
        return json.load(fh)


def main():
    tr, va = load('redteam-train.json'), load('redteam-val.json')
    trs = [to_data(g, True) for g in tr['graphs']]
    vas = [to_data(g, True) for g in va['graphs']]
    print(f"train graphs {len(trs)} (seeds 1-40 x levels 0-4), val graphs {len(vas)}")
    t0 = time.time()
    m = train(DirSAGE(trs[0].x.shape[1]), trs)
    pv = predict(m, vas)
    th = best_threshold(vas, pv)
    per_level = {}
    for L in range(5):
        idx = [i for i, g in enumerate(va['graphs']) if g['level'] == L]
        per_level[L] = metrics([vas[i] for i in idx], [pv[i] for i in idx], th)
        print('val level', L, {k: round(v, 3) for k, v in per_level[L].items()})
    val = metrics(vas, pv, th)
    print('val pooled', {k: round(v, 3) for k, v in val.items()}, 'threshold', th, 'train_s', round(time.time() - t0, 1))
    sd = {k: v.tolist() for k, v in m.state_dict().items()}
    out = os.path.join(ROOT, '..', 'public', 'model', 'gnn_hardened.json')
    with open(out, 'w') as fh:
        json.dump({'arch': 'DirSAGE-2x32', 'with_rule': True, 'threshold': th, 'features': tr['features'] + ['ruleScore'],
                   'training': 'adversarial: seeds 1-40 at red-team levels 0-4; threshold on seeds 41-50',
                   'val': {'pooled': val, 'per_level': per_level}, 'weights': sd}, fh)
    print('exported', os.path.relpath(out))


if __name__ == '__main__':
    main()
