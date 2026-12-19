"""Train and benchmark mule detectors on MuleScope's synthetic multi-bank graphs.

Models compared on the same held-out graphs (seeds 101-120, never used for training or tuning):
  rules      - MuleScope's explainable reason-code engine (threshold 50)
  iforest    - PyOD Isolation Forest, unsupervised, on the same account features
  mlp        - supervised neural net on account features only (no graph)
  graphsage  - PyTorch Geometric GraphSAGE over the directed money-flow graph
  hybrid     - GraphSAGE that also sees the rule score (rules + learned graph context)

Learned models pick their decision threshold on validation graphs (seeds 41-50) to maximise F1.
Usage: python3 ml/train.py  (after node ml/export_graphs.js ... ; see ml/README.md)
"""
import json, os, random, sys, time
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch_geometric.data import Data
from torch_geometric.nn import SAGEConv
from sklearn.metrics import average_precision_score
from pyod.models.iforest import IForest

ROOT = os.path.dirname(os.path.abspath(__file__))
SEED = 7
random.seed(SEED); np.random.seed(SEED); torch.manual_seed(SEED)
torch.set_num_threads(max(1, os.cpu_count() or 1))


SCOPE = sys.argv[1] if len(sys.argv) > 1 else 'consortium'
SUFFIX = '' if SCOPE == 'consortium' else '-' + SCOPE


def load(name):
    with open(os.path.join(ROOT, 'data', f'{name}{SUFFIX}.json')) as fh:
        return json.load(fh)


def to_data(g, with_rule):
    x = torch.tensor(g['x'], dtype=torch.float32)
    if with_rule:
        x = torch.cat([x, torch.tensor(g['rule'], dtype=torch.float32).unsqueeze(1) / 100], 1)
    ei = torch.tensor([g['src'], g['dst']], dtype=torch.long)
    return Data(x=x, edge_index=ei, y=torch.tensor(g['y'], dtype=torch.float32),
                hub=torch.tensor(g['hub']), rule=torch.tensor(g['rule'], dtype=torch.float32))


class DirSAGE(nn.Module):
    """GraphSAGE with separate aggregation of money senders (in) and receivers (out)."""

    def __init__(self, d_in, hidden=32):
        super().__init__()
        self.in1, self.out1 = SAGEConv(d_in, hidden), SAGEConv(d_in, hidden, root_weight=False)
        self.in2, self.out2 = SAGEConv(hidden, hidden), SAGEConv(hidden, hidden, root_weight=False)
        self.head = nn.Linear(hidden, 1)

    def forward(self, x, ei):
        rev = ei.flip(0)
        # SAGEConv aggregates messages from source to target: edge src->dst gives dst its senders.
        h = F.relu(self.in1(x, ei) + self.out1(x, rev))
        h = F.dropout(h, 0.1, self.training)
        h = F.relu(self.in2(h, ei) + self.out2(h, rev))
        return self.head(h).squeeze(-1)


class MLP(nn.Module):
    def __init__(self, d_in, hidden=32):
        super().__init__()
        self.net = nn.Sequential(nn.Linear(d_in, hidden), nn.ReLU(), nn.Linear(hidden, hidden), nn.ReLU(), nn.Linear(hidden, 1))

    def forward(self, x, ei=None):
        return self.net(x).squeeze(-1)


def train(model, train_set, epochs=150, lr=0.01):
    opt = torch.optim.Adam(model.parameters(), lr=lr, weight_decay=1e-4)
    pos = sum(float(d.y.sum()) for d in train_set); n = sum(d.y.numel() for d in train_set)
    pw = torch.tensor((n - pos) / pos)
    for ep in range(epochs):
        model.train(); random.shuffle(train_set)
        for d in train_set:
            opt.zero_grad()
            out = model(d.x, d.edge_index)
            mk = getattr(d, 'mask', None)
            if mk is not None: out, yy = out[mk], d.y[mk]
            else: yy = d.y
            loss = F.binary_cross_entropy_with_logits(out, yy, pos_weight=pw)
            loss.backward(); opt.step()
    return model


@torch.no_grad()
def predict(model, ds):
    model.eval()
    return [torch.sigmoid(model(d.x, d.edge_index)).numpy() for d in ds]


def metrics(ds, probs, th):
    tp = fp = fn = hubfp = 0; aps = []
    for d, p in zip(ds, probs):
        y = d.y.numpy().astype(int); f = p >= th
        tp += int((f & (y == 1)).sum()); fp += int((f & (y == 0)).sum()); fn += int((~f & (y == 1)).sum())
        hubfp += int((f & (y == 0) & (d.hub.numpy() == 1)).sum())
        aps.append(average_precision_score(y, p))
    P = tp / max(1, tp + fp); R = tp / max(1, tp + fn)
    return dict(precision=P, recall=R, f1=2 * P * R / max(1e-9, P + R), fp_per_graph=fp / len(ds),
                hub_fp=hubfp, pr_auc=float(np.mean(aps)))


def best_threshold(ds, probs):
    grid = np.linspace(0.05, 0.95, 91)
    return float(max(grid, key=lambda t: metrics(ds, probs, t)['f1']))


def main():
    tr, va, te = load('train'), load('val'), load('test')
    print(f"graphs: train {len(tr['graphs'])}, val {len(va['graphs'])}, test {len(te['graphs'])}; features {len(tr['features'])}")
    results, models = {}, {}

    # rules: the shipped engine at its default threshold
    te_plain = [to_data(g, False) for g in te['graphs']]
    results['rules'] = metrics(te_plain, [d.rule.numpy() / 100 for d in te_plain], 0.5)

    # PyOD Isolation Forest (unsupervised): fit on train features, threshold on val
    Xtr = np.concatenate([np.array(g['x']) for g in tr['graphs']])
    va_plain = [to_data(g, False) for g in va['graphs']]
    iso = IForest(n_estimators=300, random_state=SEED).fit(Xtr)
    def iso_probs(ds):
        return [iso.predict_proba(d.x.numpy())[:, 1] for d in ds]
    th = best_threshold(va_plain, iso_probs(va_plain))
    results['iforest'] = {**metrics(te_plain, iso_probs(te_plain), th), 'threshold': th}

    for name, cls, with_rule in [('mlp', MLP, False), ('graphsage', DirSAGE, False), ('hybrid', DirSAGE, True)]:
        trs = [to_data(g, with_rule) for g in tr['graphs']]
        vas = [to_data(g, with_rule) for g in va['graphs']]
        tes = [to_data(g, with_rule) for g in te['graphs']]
        t0 = time.time()
        m = train(cls(trs[0].x.shape[1]), trs)
        th = best_threshold(vas, predict(m, vas))
        results[name] = {**metrics(tes, predict(m, tes), th), 'threshold': th, 'train_s': round(time.time() - t0, 1)}
        models[name] = (m, th, with_rule)
        print(name, 'done', results[name])

    # ensemble: flag if the rule engine OR the hybrid GNN flags (rules cover patterns the GNN never saw)
    m, th, _ = models['hybrid']
    tes = [to_data(g, True) for g in te['graphs']]
    ens = [np.maximum(d.rule.numpy() / 100, np.minimum(1, p * 0.5 / th)) for d, p in zip(tes, predict(m, tes))]
    results['ensemble'] = metrics(tes, ens, 0.5)

    print(f'\nheld-out test, seeds 101-120, scope {SCOPE}')
    print(f"{'model':10} {'prec':>6} {'recall':>6} {'F1':>6} {'PR-AUC':>7} {'FP/graph':>8} {'hubFP':>5}")
    for k, r in results.items():
        print(f"{k:10} {r['precision']:6.3f} {r['recall']:6.3f} {r['f1']:6.3f} {r['pr_auc']:7.3f} {r['fp_per_graph']:8.2f} {r['hub_fp']:5d}")

    os.makedirs(os.path.join(ROOT, 'results'), exist_ok=True)

    # novel-typology test: train without one ring type, measure recall on that type in the test graphs
    loto = {}
    types = [] if SCOPE != 'consortium' else sorted({t for g in te['graphs'] for t in g['ring'] if t})
    for held in types:
        row = {}
        te_ring = [np.array([t == held for t in g['ring']]) for g in te['graphs']]
        def held_recall(probs, th):
            hit = sum(int(((p >= th) & m).sum()) for p, m in zip(probs, te_ring)); tot = sum(int(m.sum()) for m in te_ring)
            return hit / max(1, tot)
        row['rules'] = held_recall([d.rule.numpy() / 100 for d in te_plain], 0.5)
        for name, cls, with_rule in [('mlp', MLP, False), ('graphsage', DirSAGE, False), ('hybrid', DirSAGE, True)]:
            def drop(g):  # relabel held-out ring members as unlabelled negatives would leak; drop them from the loss instead
                d = to_data(g, with_rule); d.mask = torch.tensor([t != held for t in g['ring']]); return d
            trs = [drop(g) for g in tr['graphs']]
            vas = [drop(g) for g in va['graphs']]
            tes = [to_data(g, with_rule) for g in te['graphs']]
            m = train(cls(trs[0].x.shape[1]), trs, epochs=80)
            th = best_threshold(vas, predict(m, vas))
            pr = predict(m, tes)
            row[name] = held_recall(pr, th)
            if name == 'hybrid':
                row['ensemble'] = held_recall([np.maximum(d.rule.numpy() / 100, np.minimum(1, p * 0.5 / th)) for d, p in zip(tes, pr)], 0.5)
        loto[held] = row
        print('unseen', held, {k: round(v, 3) for k, v in row.items()})
    results_loto = loto
    with open(os.path.join(ROOT, 'results', f'benchmark{SUFFIX}.json'), 'w') as fh:
        json.dump({'scope': SCOPE, 'test_seeds': '101-120', 'train_seeds': '1-40', 'val_seeds': '41-50', 'results': results, 'unseen_typology_recall': results_loto}, fh, indent=2)

    # export the hybrid GraphSAGE for in-browser inference
    m, th, with_rule = models['hybrid']
    sd = {k: v.tolist() for k, v in m.state_dict().items()}
    out = os.path.join(ROOT, '..', 'public', 'model', f'gnn{SUFFIX}.json')
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, 'w') as fh:
        json.dump({'arch': 'DirSAGE-2x32', 'with_rule': with_rule, 'threshold': th, 'features': tr['features'] + (['ruleScore'] if with_rule else []),
                   'test': results['hybrid'], 'weights': sd}, fh)
    print('exported', os.path.relpath(out), 'keys', list(sd))


if __name__ == '__main__':
    main()
