"""Contrôle du modèle : le planning du recuit, traduit en valeurs de toutes les variables, doit être admissible pour le
modèle complet (C/D) et pour le modèle à séquences imposées (B), avec le même coût. Usage : python3 check_hint.py <scénario> [budget]"""
import json, sys
from bench import export, run_sa, local_seq
from cpsat_model import build, hint_values, hint_cost, cp_model
sc = sys.argv[1]; T = float(sys.argv[2]) if len(sys.argv) > 2 else 4
data = export(sc); sa = run_sa(sc, T, 1); best = sa['best']
print(sc, 'recuit : coût', best['cost'], 'valide', best['valid'], 'pleins', best['refuels'], 'pkRun', best['sol'].get('pkRun'))
for label, kw in [('C/D', {}), ('B', {'fixed_seq': local_seq(data, best['sol'])})]:
    if label == 'B' and data['params'].get('picnic'):
        kw['fixed_pk'] = next(k for k, r in enumerate(data['runs']) if r['idx'] == best['sol']['pkRun'])
    b = build(data, n_refuel=max(3, best['refuels']), **kw)
    val = hint_values(b, best['lifts'], best['sol'].get('pkRun'))
    for nm, var in b.hintable.items():
        b.model.Add(var == val[nm])
    s = cp_model.CpSolver(); s.parameters.num_workers = 4; s.parameters.max_time_in_seconds = 30
    st = s.Solve(b.model)
    print(f'  {label}: objectif de l’indice {hint_cost(b, val) / 10:.1f}, toutes variables fixées -> {s.StatusName(st)}',
          s.ObjectiveValue() / 10 if st in (cp_model.OPTIMAL, cp_model.FEASIBLE) else '')
