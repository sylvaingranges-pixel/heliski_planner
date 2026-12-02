#!/usr/bin/env python3
"""Banc d'essai A / B / C / D (recuit simulé actuel vs CP-SAT), chaque planning validé par le vérificateur JS.

A : recuit simulé de l'application (orchestration de js/app.js, sa_run.mjs), budget T.
B : recuit (ALPHA_B x T), puis CP-SAT avec les descentes et leur ordre par groupe imposés (ordre de service de l'hélico,
    horaires, pleins libres), indice = planning du recuit ; temps restant jusqu'à T (construction du modèle comprise).
C : CP-SAT seul, sélection libre parmi les descentes ouvertes, budget T (construction du modèle comprise).
D : recuit (ALPHA_D x T), puis le modèle de C avec le planning du recuit en indice (AddHint), temps restant jusqu'à T.
Méthodes hybrides : le planning rendu est le meilleur planning validé des deux étapes.

Usage : python3 bench.py --plan main [--only-budget 2] ...   (reprise automatique : les configurations faites sont sautées)
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from cpsat_model import build, extract, hint_values, add_hint, cp_model  # noqa: E402

RES_DIR = os.path.join(HERE, 'results')
INST_DIR = os.path.join(RES_DIR, 'instances')
RAW_DIR = os.path.join(RES_DIR, 'raw')
RUNS = os.path.join(RES_DIR, 'runs.jsonl')
ALPHA_B, ALPHA_D = 0.8, 0.5
CP_WORKERS = 4
CP_PROBING = 0                       # probing du presolve désactivé : jusqu'à 9 s sur 50 descentes, sans gain mesuré à 30 s
SEEDS = [1, 100001, 200001]          # graine de base du recuit par répétition (l'application utilise 1)


def export(sc):
    path = os.path.join(INST_DIR, sc + '.json')
    if not os.path.exists(path):
        os.makedirs(INST_DIR, exist_ok=True)
        out = subprocess.run(['node', os.path.join(HERE, 'export_scenario.mjs'), sc], check=True, capture_output=True, text=True).stdout
        with open(path, 'w') as f:
            f.write(out)
    with open(path) as f:
        return json.load(f)


def run_sa(sc, budget, seed):
    with tempfile.NamedTemporaryFile(suffix='.json', delete=False, dir=RAW_DIR) as tf:
        out = tf.name
    try:
        subprocess.run(['node', os.path.join(HERE, 'sa_run.mjs'), sc, str(budget), str(seed), out], check=True, capture_output=True, text=True)
        with open(out) as f:
            return json.load(f)
    finally:
        os.unlink(out)


def validate(sc, lifts_list):
    if not lifts_list:
        return []
    with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False, dir=RAW_DIR) as tf:
        json.dump({'scenario': sc, 'solutions': [{'lifts': l} for l in lifts_list]}, tf)
        path = tf.name
    try:
        out = subprocess.run(['node', os.path.join(HERE, 'validate_lifts.mjs'), path], check=True, capture_output=True, text=True).stdout
        return json.loads(out)
    finally:
        os.unlink(path)


class Recorder(cp_model.CpSolverSolutionCallback):
    def __init__(self, b, t0):
        super().__init__()
        self.b, self.t0, self.sols = b, t0, []

    def on_solution_callback(self):
        self.sols.append(dict(t=time.perf_counter() - self.t0, obj=self.ObjectiveValue() / 10, lifts=extract(self.b, self.Value)))


def solve_cp(data, t0, budget, seed, fixed_seq=None, fixed_pk=None, hint=None, n_refuel=3):
    """Construit et résout le modèle ; tout le temps (construction comprise) compte dans le budget depuis t0."""
    b = build(data, fixed_seq=fixed_seq, fixed_pk=fixed_pk, n_refuel=n_refuel)
    hint_ok = None
    if hint is not None:
        try:
            add_hint(b, hint_values(b, hint['lifts'], hint.get('pkRun')))
            hint_ok = True
        except (ValueError, KeyError) as ex:
            hint_ok = f'indice refusé : {ex}'
    left = budget - (time.perf_counter() - t0)
    res = dict(build_s=b.build_s, stats=b.stats, hint_ok=hint_ok, status='NO_TIME', bound=None, sols=[], cp_time=0.0, conflicts=0)
    if left <= 0.02:
        return res
    s = cp_model.CpSolver()
    s.parameters.num_workers = CP_WORKERS
    s.parameters.max_time_in_seconds = left
    s.parameters.random_seed = seed
    s.parameters.cp_model_probing_level = CP_PROBING
    rec = Recorder(b, t0)
    ts = time.perf_counter()
    st = s.Solve(b.model, rec)
    res.update(status=s.StatusName(st), cp_time=time.perf_counter() - ts, sols=rec.sols, conflicts=s.NumConflicts())
    bd = s.BestObjectiveBound() / 10 if st in (cp_model.OPTIMAL, cp_model.FEASIBLE, cp_model.UNKNOWN) else None
    res['bound'] = bd if bd and bd > 0 else None          # 0 : recherche jamais commencée (presolve non terminé)
    return res


def local_seq(data, sol):
    idx = {r['idx']: k for k, r in enumerate(data['runs'])}
    return [[idx[r] for r in q] for q in sol['seq']]


def sa_summary(sa):
    b = sa['best']
    return dict(cost=b['cost'] if b['valid'] else None, valid=b['valid'], lifts=b['lifts'], pkRun=b['sol'].get('pkRun'), seq=b['sol']['seq'],
                refuels=b['refuels'])


def metrics_of(ev):
    keys = ['cost', 'flyMin', 'flyLoaded', 'flyEmpty', 'loiter', 'standby', 'parkedDay', 'heliWait', 'clientWait', 'baseWait', 'rotations', 'refuels', 'starts', 'heliBack']
    return {k: ev[k] for k in keys}


def run_config(sc, method, budget, rep):
    data = export(sc)
    seed = SEEDS[rep]
    rec = dict(scenario=sc, geo=data['geo'], n=data['n'], G=data['G'], level=data['level'], method=method, budget=budget, rep=rep, seed=seed)
    t0 = time.perf_counter()
    if method == 'A':
        sa = run_sa(sc, budget, seed)
        total = time.perf_counter() - t0
        b = sa['best']
        rec.update(total_time=total, sa_time=sa['elapsed'], valid=b['valid'], n_valid=sa['nValid'], n_valid_sa=sa['nValid'], n_valid_cp=0,
                   t_first_valid=(sa['startup'] + sa['tFirstValid']) if sa['tFirstValid'] is not None else None,
                   evals=sa['evals'], chains=sa['chains'], bound=None, status='SA', failed=b['failed'][:3])
        if b['valid']:
            rec.update(metrics_of(b))
        rec['seq'] = b['sol']['seq']
        raw = dict(best_lifts=b['lifts'], sol=b['sol'])
    else:
        sa = None
        hint = None
        fixed_seq = fixed_pk = None
        n_refuel = 3
        if method in ('B', 'D'):
            sa = run_sa(sc, round((ALPHA_B if method == 'B' else ALPHA_D) * budget, 3), seed)
            sas = sa_summary(sa)
            hint = dict(lifts=sas['lifts'], pkRun=sas['pkRun'])     # même non conforme : CP-SAT tente de le réparer
            n_refuel = max(3, sas['refuels'])
            if method == 'B':
                fixed_seq = local_seq(data, sa['best']['sol'])
                if sas['pkRun'] is not None and data['params'].get('picnic'):
                    fixed_pk = next(k for k, r in enumerate(data['runs']) if r['idx'] == sas['pkRun'])
        sa_wall = time.perf_counter() - t0
        try:
            cp = solve_cp(data, t0, budget, rep, fixed_seq=fixed_seq, fixed_pk=fixed_pk, hint=hint, n_refuel=n_refuel)
        except Exception as ex:      # modèle impossible à construire (ex. séquence infaisable) : rien de CP-SAT
            cp = dict(build_s=None, stats={}, hint_ok=f'erreur : {ex}', status='ERROR', bound=None, sols=[], cp_time=0.0, conflicts=0)
        total = time.perf_counter() - t0
        evs = validate(sc, [s['lifts'] for s in cp['sols']])
        cp_valid = [(s, ev) for s, ev in zip(cp['sols'], evs) if ev['valid']]
        cp_best = min(cp_valid, key=lambda x: x[1]['cost']) if cp_valid else None
        mism = [cp_best[0]['obj'] - cp_best[1]['cost']] if cp_best else []   # objectif CP-SAT - coût recalculé (≥ 0)
        cands = []
        if cp_best:
            cands.append(('cp', cp_best[1], cp_best[0]['lifts']))
        if sa and sa['best']['valid']:
            cands.append(('sa', sa['best'], sa['best']['lifts']))
        best = min(cands, key=lambda x: x[1]['cost']) if cands else None
        firsts = []
        if sa and sa['tFirstValid'] is not None:
            firsts.append(sa['startup'] + sa['tFirstValid'])
        if cp_valid:
            firsts.append(cp_valid[0][0]['t'])
        n_sa = sa['nValid'] if sa else 0
        rec.update(total_time=total, sa_time=(sa['elapsed'] if sa else 0.0), sa_wall=(sa_wall if sa else 0.0),
                   sa_cost=(sa['best']['cost'] if sa and sa['best']['valid'] else None),
                   cp_build=cp['build_s'], cp_time=cp['cp_time'], status=cp['status'], hint_ok=cp['hint_ok'], conflicts=cp['conflicts'],
                   bound=cp['bound'], bound_kind=('séquences imposées' if method == 'B' else 'globale'), model=cp['stats'],
                   n_cp_solutions=len(cp['sols']), n_valid_cp=len(cp_valid), n_valid_sa=n_sa, n_valid=len(cp_valid) + n_sa,
                   cp_invalid=[ev['failed'][:2] for ev in evs if not ev['valid']][:3],
                   cp_cost=(cp_best[1]['cost'] if cp_best else None), cp_obj_mismatch=(mism[0] if mism else None), cp_obj=(cp_best[0]['obj'] if cp_best else None),
                   t_first_valid=(min(firsts) if firsts else None), t_first_valid_cp=(cp_valid[0][0]['t'] if cp_valid else None),
                   valid=best is not None, source=(best[0] if best else None),
                   improved_over_sa=(bool(sa and sa['best']['valid'] and cp_best and cp_best[1]['cost'] < sa['best']['cost'] - 0.01)))
        if best:
            rec.update(metrics_of(best[1]))
        raw = dict(best_lifts=(best[2] if best else None), cp_trace=[(s['t'], s['obj']) for s in cp['sols']])
    rec['when'] = time.strftime('%Y-%m-%d %H:%M:%S')
    with open(os.path.join(RAW_DIR, f'{sc}_{method}_{budget}_{rep}.json'), 'w') as f:
        json.dump(raw, f)
    return rec


# ------------------------------------------------------------------ plans d'expérience
def plan(name):
    out = []
    geos = ['base', 'avusor', 'yaylalar']
    if name == 'main':        # contraintes standard (sans ravitaillement)
        scs = [f'base-n{n}-g{G}-std' for n in (20, 30, 50) for G in (2, 3, 4)]
        scs += [f'avusor-n{n}-g4-std' for n in (20, 30, 50)] + ['yaylalar-n20-g4-std', 'yaylalar-n50-g4-std', 'yaylalar-n30-g3-std']
        out += [(sc, T) for T in (2, 8, 30) for sc in scs]
    elif name == 'levels':    # contraintes ajoutées progressivement : + ravitaillement, + mêmes itinéraires, + pique-nique
        out += [(f'{s}-{lv}', T) for T in (2, 8, 30) for lv in ('fuel', 'same', 'picnic') for s in ('base-n20-g3', 'avusor-n30-g3', 'base-n20-g4')]
    elif name == 'long':      # budget 120 s
        out += [(sc, 120) for sc in ('base-n20-g4-std', 'base-n50-g4-std', 'avusor-n30-g3-picnic')]
    elif name == 'deep':      # estimation de l'optimum (borne) sur les petites instances : 600 s, une répétition, méthode D
        out += [(sc, 600) for sc in ('base-n20-g2-std', 'base-n20-g3-std', 'base-n20-g4-std')]
    elif name == 'pilot':
        out += [(sc, T) for sc in ('base-n20-g2-std', 'base-n30-g4-picnic') for T in (2, 8)]
    return out


def done_keys():
    keys = set()
    if os.path.exists(RUNS):
        with open(RUNS) as f:
            for line in f:
                r = json.loads(line)
                keys.add((r['scenario'], r['method'], r['budget'], r['rep']))
    return keys


def main():
    global RUNS
    ap = argparse.ArgumentParser()
    ap.add_argument('--plan', default='main')
    ap.add_argument('--methods', default='ABCD')
    ap.add_argument('--reps', type=int, default=3)
    ap.add_argument('--only-budget', type=float, default=None)
    ap.add_argument('--out', default=os.path.join(RES_DIR, 'runs.jsonl'))
    args = ap.parse_args()
    RUNS = args.out
    os.makedirs(RAW_DIR, exist_ok=True)
    done = done_keys()
    todo = [(sc, T) for sc, T in plan(args.plan) if args.only_budget is None or T == args.only_budget]
    for rep in range(args.reps):
        for sc, T in todo:
            for m in args.methods:
                if (sc, m, T, rep) in done:
                    continue
                r = run_config(sc, m, T, rep)
                with open(RUNS, 'a') as f:
                    f.write(json.dumps(r) + '\n')
                print(f"{r['when']} {sc:24s} {m} T={T:<4} rep={rep} cost={r.get('cost')} valid={r['valid']} "
                      f"time={r['total_time']:.1f}s bound={r.get('bound')} status={r.get('status')}", flush=True)


if __name__ == '__main__':
    main()
