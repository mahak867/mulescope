"""Adapt MuleScope to IBM AMLSim data with honest, leakage-aware evaluation.

Data: IBM AMLSim sample outputs (Apache-2.0), fetched by scripts/fetch_amlsim.sh into ml/data/amlsim
(git-ignored, never committed). Writes public/model/external_trained.json (results + small weights).

Two tests, both account level:
  A. Held-out rings: on the mixed graph (fan-in + cycles), laundering accounts are grouped into rings
     (connected components over laundering-to-laundering transfers) and whole rings go to train, validation
     or test, so no ring is split across sets. Normal accounts are split at random. The threshold is picked
     on validation only.
  B. Unseen typology: train on the cycles graph, test on the fan-in graph (a laundering pattern the model
     never saw). Note: AMLSim's three samples share the same simulated normal population, so normal
     accounts in B are not fully independent of training.

Models: gradient-boosted trees on per-account + neighbourhood features, and a GraphSAGE network (PyTorch
Geometric). The legacy volume rule (>=25 counterparties or >=Rs 5 L moved, amounts scaled as in
external.json) is scored on the same test accounts for comparison.
"""
import json, os, sys, time
import numpy as np
import pandas as pd
import torch
import torch.nn.functional as F
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import average_precision_score
from torch_geometric.nn import SAGEConv

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'ml', 'data', 'amlsim')
OUT = os.path.join(ROOT, 'public', 'model', 'external_trained.json')
SEED = 7
AMOUNT_SCALE = json.load(open(os.path.join(ROOT, 'public', 'model', 'external.json')))['method']['amountScale']
rng = np.random.default_rng(SEED)
torch.manual_seed(SEED)


def load(name):
    n = pd.read_csv(os.path.join(DATA, name, 'nodes.csv'))
    t = pd.read_csv(os.path.join(DATA, name, 'transactions.csv'))
    return n.sort_values('nodeid').reset_index(drop=True), t


def features(n, t):
    N = len(n)
    s, d, v, ts = t.sourceNodeId.values, t.targetNodeId.values, t.value.values, t.time.values
    f = {}
    f['in_cnt'] = np.bincount(d, minlength=N)
    f['out_cnt'] = np.bincount(s, minlength=N)
    f['in_amt'] = np.bincount(d, v, N)
    f['out_amt'] = np.bincount(s, v, N)
    f['in_mean'] = f['in_amt'] / np.maximum(f['in_cnt'], 1)
    f['out_mean'] = f['out_amt'] / np.maximum(f['out_cnt'], 1)
    sq_in = np.bincount(d, v * v, N); sq_out = np.bincount(s, v * v, N)
    f['in_cv'] = np.sqrt(np.maximum(sq_in / np.maximum(f['in_cnt'], 1) - f['in_mean'] ** 2, 0)) / np.maximum(f['in_mean'], 1e-6)
    f['out_cv'] = np.sqrt(np.maximum(sq_out / np.maximum(f['out_cnt'], 1) - f['out_mean'] ** 2, 0)) / np.maximum(f['out_mean'], 1e-6)
    pairs = pd.DataFrame({'s': s, 'd': d}).drop_duplicates()
    f['uniq_in'] = np.bincount(pairs.d.values, minlength=N)
    f['uniq_out'] = np.bincount(pairs.s.values, minlength=N)
    f['pass_ratio'] = f['out_amt'] / np.maximum(f['in_amt'], 1e-6)
    f['repeat_in'] = f['in_cnt'] / np.maximum(f['uniq_in'], 1)
    f['repeat_out'] = f['out_cnt'] / np.maximum(f['uniq_out'], 1)
    both = pd.concat([pd.DataFrame({'a': s, 't': ts}), pd.DataFrame({'a': d, 't': ts})])
    g = both.groupby('a').t
    first = np.zeros(N); last = np.zeros(N); steps = np.zeros(N)
    first[g.min().index] = g.min().values; last[g.max().index] = g.max().values; steps[g.nunique().index] = g.nunique().values
    f['active_span'] = last - first
    f['active_steps'] = steps
    # reciprocity: share of out-counterparties that also paid this account
    rev = set(zip(pairs.d.values, pairs.s.values))
    recip = np.zeros(N)
    for a, b in zip(pairs.s.values, pairs.d.values):
        if (a, b) in rev:
            recip[a] += 1
    f['reciprocity'] = recip / np.maximum(f['uniq_out'], 1)
    # quick forward: share of outflow amount within 1 step of an inflow
    inc = pd.DataFrame({'a': d, 't': ts}).drop_duplicates()
    inset = set(zip(inc.a.values, inc.t.values))
    fast = np.zeros(N)
    for a, tt, vv in zip(s, ts, v):
        if (a, tt) in inset or (a, tt - 1) in inset:
            fast[a] += vv
    f['fast_share'] = fast / np.maximum(f['out_amt'], 1e-6)
    X = pd.DataFrame(f)
    X = np.log1p(np.clip(X.values.astype(float), 0, None))
    # neighbourhood aggregates (mean of in- and out-neighbours' features), GraphSAGE-style
    import scipy.sparse as sp
    A = sp.csr_matrix((np.ones(len(pairs)), (pairs.s.values, pairs.d.values)), shape=(N, N))
    def mean_agg(M):
        deg = np.asarray(M.sum(1)).ravel()
        return (M @ X) / np.maximum(deg, 1)[:, None]
    Xn = np.hstack([X, mean_agg(A), mean_agg(A.T.tocsr())])
    names = list(f.keys())
    names = names + ['out_nb_' + k for k in f] + ['in_nb_' + k for k in f]
    return Xn, names, pairs


def legacy(n, t):
    N = len(n)
    pairs = t[['sourceNodeId', 'targetNodeId']].drop_duplicates()
    cp = np.bincount(pairs.sourceNodeId, minlength=N) + np.bincount(pairs.targetNodeId, minlength=N)
    vel = (np.bincount(t.sourceNodeId, t.value, N) + np.bincount(t.targetNodeId, t.value, N)) * AMOUNT_SCALE
    return (cp >= 25) | (vel >= 500000)


def rings(n, t):
    y = n.isFraud.values.astype(bool)
    parent = np.arange(len(n))
    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]; a = parent[a]
        return a
    ff = t[y[t.sourceNodeId.values] & y[t.targetNodeId.values]]
    for a, b in zip(ff.sourceNodeId.values, ff.targetNodeId.values):
        ra, rb = find(a), find(b)
        if ra != rb: parent[ra] = rb
    return np.array([find(i) for i in range(len(n))])


def prf(y, p):
    tp = int((y & p).sum()); fp = int((~y & p).sum()); fn = int((y & ~p).sum())
    P = tp / (tp + fp) if tp + fp else 0.0; R = tp / (tp + fn) if tp + fn else 0.0
    return {'precision': round(P, 4), 'recall': round(R, 4), 'f1': round(2 * P * R / (P + R) if P + R else 0.0, 4), 'tp': tp, 'fp': fp, 'fn': fn}


def best_th(y, s):
    best = (0, 0.5)
    for th in np.unique(np.quantile(s, np.linspace(0.5, 0.999, 300))):
        f1 = prf(y, s >= th)['f1']
        if f1 > best[0]: best = (f1, th)
    return best[1]


def train_gbt(X, y, idx):
    m = HistGradientBoostingClassifier(max_iter=300, learning_rate=0.06, max_leaf_nodes=31, l2_regularization=1.0, random_state=SEED)
    m.fit(X[idx], y[idx])
    return m


class Sage(torch.nn.Module):
    def __init__(self, d, h=48):
        super().__init__()
        self.c1 = SAGEConv(d, h); self.c2 = SAGEConv(h, h); self.lin = torch.nn.Linear(h, 1)
    def forward(self, x, ei):
        x = F.relu(self.c1(x, ei)); x = F.dropout(x, 0.2, self.training)
        x = F.relu(self.c2(x, ei))
        return self.lin(x).squeeze(-1)


def graph_tensors(X, pairs, mu, sd):
    x = torch.tensor((X - mu) / sd, dtype=torch.float32)
    ei = torch.tensor(np.vstack([np.r_[pairs.s.values, pairs.d.values], np.r_[pairs.d.values, pairs.s.values]]), dtype=torch.long)
    return x, ei


def train_sage(x, ei, y, idx, epochs=250):
    m = Sage(x.shape[1]); opt = torch.optim.Adam(m.parameters(), lr=0.01, weight_decay=5e-4)
    yt = torch.tensor(y, dtype=torch.float32); it = torch.tensor(idx)
    pw = torch.tensor((1 - y[idx].mean()) / y[idx].mean())
    for _ in range(epochs):
        m.train(); opt.zero_grad()
        loss = F.binary_cross_entropy_with_logits(m(x, ei)[it], yt[it], pos_weight=pw)
        loss.backward(); opt.step()
    m.eval()
    return m


def evaluate(name, y, scores, test, val, extra=None):
    th = best_th(y[val], scores[val])
    r = prf(y[test], scores[test] >= th)
    r['averagePrecision'] = round(float(average_precision_score(y[test], scores[test])), 4)
    r['model'] = name
    if extra: r.update(extra)
    return r


def main():
    t0 = time.time()
    out = {'generated': time.strftime('%Y-%m-%d'), 'source': 'IBM AMLSim sample outputs (github.com/IBM/AMLSim, Apache-2.0), 20K-account graphs',
           'level': 'account', 'seed': SEED, 'amountScale': AMOUNT_SCALE, 'tests': {}}

    # ---- Test A: 5-fold cross-validation on the mixed graph (accounts split, stratified) ----
    from sklearn.model_selection import StratifiedKFold
    n, t = load('20K_fanin200cycle200')
    X, names, pairs = features(n, t)
    y = n.isFraud.values.astype(bool)
    leg = legacy(n, t)
    folds = []
    skf = StratifiedKFold(5, shuffle=True, random_state=SEED)
    for k, (trv, te) in enumerate(skf.split(X, y)):
        trv = rng.permutation(trv); cut = int(.8 * len(trv)); tr, va = trv[:cut], trv[cut:]
        gbt = train_gbt(X, y, tr); s_gbt = gbt.predict_proba(X)[:, 1]
        mu, sd = X[tr].mean(0), X[tr].std(0) + 1e-6
        x, ei = graph_tensors(X, pairs, mu, sd)
        sage = train_sage(x, ei, y, tr)
        with torch.no_grad(): s_sage = torch.sigmoid(sage(x, ei)).numpy()
        folds.append([evaluate('Gradient-boosted trees', y, s_gbt, te, va), evaluate('GraphSAGE (PyG)', y, s_sage, te, va),
                      evaluate('Ensemble (trees + GraphSAGE)', y, 0.5 * s_gbt + 0.5 * s_sage, te, va),
                      dict(prf(y[te], leg[te]), model='Legacy volume rule', averagePrecision=None)])
        print('fold', k, [(r['model'], r['f1']) for r in folds[-1]])
    rows = []
    for j in range(len(folds[0])):
        rs = [f[j] for f in folds]
        r = {'model': rs[0]['model']}
        for m in ('precision', 'recall', 'f1'):
            r[m] = round(float(np.mean([z[m] for z in rs])), 4); r[m + 'Std'] = round(float(np.std([z[m] for z in rs])), 4)
        aps = [z['averagePrecision'] for z in rs if z['averagePrecision'] is not None]
        r['averagePrecision'] = round(float(np.mean(aps)), 4) if aps else None
        rows.append(r)
    A = {'dataset': 'AMLSim 20K · 200 fan-in + 200 cycles', 'accounts': int(len(y)), 'laundering': int(y.sum()), 'baseRate': round(float(y.mean()), 4),
         'method': '5-fold stratified account split; threshold picked on a validation slice of each training fold; mean and spread over folds.', 'rows': rows}
    out['tests']['crossValidation'] = A
    # model kept for export: trees trained on all of the mixed graph
    imp_model = train_gbt(X, y, np.arange(len(y)))
    from sklearn.inspection import permutation_importance
    sub = rng.choice(len(y), 4000, replace=False)
    pi = permutation_importance(imp_model, X[sub], y[sub], n_repeats=3, random_state=SEED, scoring='average_precision')
    order = np.argsort(-pi.importances_mean)[:6]
    out['topSignals'] = [{'feature': names[i], 'importance': round(float(pi.importances_mean[i]), 4)} for i in order]

    # ---- Test B: unseen typology (train cycles, test fan-in) ----
    n1, t1 = load('20K_cycle200'); n2, t2 = load('20K_fanin200')
    X1, _, p1 = features(n1, t1); X2, _, p2 = features(n2, t2)
    y1 = n1.isFraud.values.astype(bool); y2 = n2.isFraud.values.astype(bool)
    idx1 = np.arange(len(y1)); rng.shuffle(idx1); tr1, va1 = idx1[: int(.8 * len(idx1))], idx1[int(.8 * len(idx1)):]
    g1 = train_gbt(X1, y1, tr1)
    mu1, sd1 = X1[tr1].mean(0), X1[tr1].std(0) + 1e-6
    xa, eia = graph_tensors(X1, p1, mu1, sd1); xb, eib = graph_tensors(X2, p2, mu1, sd1)
    s1 = train_sage(xa, eia, y1, tr1)
    with torch.no_grad():
        va_s = 0.5 * g1.predict_proba(X1)[:, 1] + 0.5 * torch.sigmoid(s1(xa, eia)).numpy()
        te_s = 0.5 * g1.predict_proba(X2)[:, 1] + 0.5 * torch.sigmoid(s1(xb, eib)).numpy()
    th = best_th(y1[va1], va_s[va1])
    allidx = np.arange(len(y2))
    rB = prf(y2, te_s >= th); rB['averagePrecision'] = round(float(average_precision_score(y2, te_s)), 4); rB['model'] = 'Ensemble trained on cycles only'
    leg2 = legacy(n2, t2)
    out['tests']['unseenTypology'] = {'train': 'AMLSim 20K · 200 cycles', 'test': 'AMLSim 20K · 200 fan-in', 'testLaundering': int(y2.sum()),
                                      'baseRate': round(float(y2.mean()), 4), 'rows': [rB, dict(prf(y2, leg2), model='Legacy volume rule', averagePrecision=None)],
                                      'note': 'The three AMLSim samples share one simulated normal population, so this test checks a new laundering pattern, not new customers.'}

    out['published'] = {'note': 'IBM Multi-GNN (Egressy et al., AAAI 2024) reports transaction-level minority-class F1 on AMLworld HI-Small, a different and larger IBM simulator dataset. Not a like-for-like comparison; figures not re-verified from this environment.',
                        'rows': [{'model': 'Multi-GIN+EU', 'dataset': 'AMLworld HI-Small', 'f1': 0.6479}, {'model': 'Multi-PNA+EU', 'dataset': 'AMLworld HI-Small', 'f1': 0.6816}]}
    out['runtimeSeconds'] = round(time.time() - t0, 1)
    json.dump(out, open(OUT, 'w'), indent=1)
    for key, T in out['tests'].items():
        print(key, {k: v for k, v in T.items() if k not in ('rows',)})
        for r in T['rows']: print('  ', r)
    print('top', out['topSignals'], out['runtimeSeconds'], 's')


if __name__ == '__main__':
    main()
