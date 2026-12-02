#!/usr/bin/env python3
"""Rapport du banc d'essai : lit results/runs.jsonl, écrit results/RAPPORT_DONNEES.md (tableaux) et results/summary.json."""
from __future__ import annotations

import json
import os
import statistics as st
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
RES = os.path.join(HERE, 'results')
METHODS = 'ABCD'
MNAME = {'A': 'A recuit', 'B': 'B recuit + CP-SAT ordre/horaires', 'C': 'C CP-SAT seul', 'D': 'D CP-SAT + indice recuit'}
LEVEL_NAME = {'std': 'standard', 'fuel': '+ ravitaillement', 'same': '+ ravit. + mêmes itinéraires', 'picnic': '+ ravit. + mêmes itin. + pique-nique'}


def load(path=os.path.join(RES, 'runs.jsonl')):
    runs = {}
    with open(path) as f:
        for line in f:
            r = json.loads(line)
            runs[(r['scenario'], r['method'], r['budget'], r['rep'])] = r      # dernière exécution retenue
    return list(runs.values())


def mean(xs):
    xs = [x for x in xs if x is not None]
    return st.mean(xs) if xs else None


def f0(x, nd=0, suf=''):
    if x is None:
        return '—'
    return f'{x:,.{nd}f}'.replace(',', ' ') + suf


def pct(x, nd=1):
    return '—' if x is None else f'{x:+.{nd}f} %'


def analyse(runs):
    by = defaultdict(dict)                       # (sc, T, rep) -> method -> run
    for r in runs:
        by[r['scenario'], r['budget'], r['rep']][r['method']] = r
    scen = sorted({r['scenario'] for r in runs}, key=lambda s: (s.split('-')[-1] != 'std', s))
    # meilleure borne inférieure globale (C, D) et meilleur planning connu, par scénario
    lb, bks = {}, {}
    for r in runs:
        sc = r['scenario']
        if r['method'] in 'CD' and r.get('bound'):
            lb[sc] = max(lb.get(sc, 0), r['bound'])
        if r['valid'] and r.get('cost') is not None:
            bks[sc] = min(bks.get(sc, 1e18), r['cost'])
    # contrôle de cohérence : aucune solution conforme sous la meilleure borne
    incoherent = [(sc, bks[sc], lb[sc]) for sc in bks if sc in lb and bks[sc] < lb[sc] - 0.05]
    for (sc, T, rep), d in by.items():
        a = d.get('A')
        for m, r in d.items():
            r['gain'] = None
            if a and a['valid'] and r['valid']:
                r['gain'] = 100 * (a['cost'] - r['cost']) / a['cost']
            r['gap_lb'] = 100 * (r['cost'] - lb[sc]) / r['cost'] if r['valid'] and sc in lb else None
            r['gap_bks'] = 100 * (r['cost'] - bks[sc]) / bks[sc] if r['valid'] and sc in bks else None
            r['own_gap'] = 100 * (r['cost'] - r['bound']) / r['cost'] if m in 'CD' and r['valid'] and r.get('bound') else None
    return by, scen, lb, bks, incoherent


def wtl(rs):
    w = t = l = only = lost = 0
    for r in rs:
        if r['gain'] is None:
            continue
        if r['gain'] > 0.005:
            w += 1
        elif r['gain'] < -0.005:
            l += 1
        else:
            t += 1
    return w, t, l


def table_global(runs, filt, title):
    out = [f'### {title}', '',
           '| Budget | Méthode | Conformes | Gain moyen vs A | Gagne / égal / perd vs A | Écart à la meilleure borne | Écart au meilleur connu | Temps réel | 1re solution valide | Solutions valides |',
           '|---|---|---|---|---|---|---|---|---|---|']
    for T in sorted({r['budget'] for r in runs if filt(r)}):
        for m in METHODS:
            rs = [r for r in runs if filt(r) and r['budget'] == T and r['method'] == m]
            if not rs:
                continue
            ok = sum(r['valid'] for r in rs)
            w, t, l = wtl(rs)
            out.append(f"| {T:g} s | {MNAME[m]} | {ok}/{len(rs)} | {pct(mean([r['gain'] for r in rs]), 2)} | {w} / {t} / {l} | "
                       f"{f0(mean([r['gap_lb'] for r in rs]), 1, ' %')} | {f0(mean([r['gap_bks'] for r in rs]), 2, ' %')} | "
                       f"{f0(mean([r['total_time'] for r in rs]), 2, ' s')} | {f0(mean([r.get('t_first_valid') for r in rs]), 2, ' s')} | "
                       f"{f0(mean([r.get('n_valid') for r in rs]), 1)} |")
    out.append('')
    return out


def table_scenario(runs, sc, lb, bks):
    rs0 = [r for r in runs if r['scenario'] == sc]
    r0 = rs0[0]
    out = [f"#### {sc} — {r0['n']} descentes, {r0['G']} groupes, contraintes {LEVEL_NAME[r0['level']]}", '',
           f"Meilleure borne inférieure CP-SAT : {f0(lb.get(sc), 1, ' CHF')} · meilleur planning conforme connu : {f0(bks.get(sc), 1, ' CHF')}"
           + (f" · écart d'optimalité prouvé ≤ {100 * (bks[sc] - lb[sc]) / bks[sc]:.1f} %" if sc in lb and sc in bks else ''), '',
           '| Budget | Méthode | Conf. | Coût CHF moy. [min–max] | Gain vs A | Vol (min) | Attente clients (min) | Attente hélico (min) | Temps réel (s) | 1re sol. valide (s) | Borne CP-SAT | Écart borne | Sol. valides |',
           '|---|---|---|---|---|---|---|---|---|---|---|---|---|']
    for T in sorted({r['budget'] for r in rs0}):
        for m in METHODS:
            rs = [r for r in rs0 if r['budget'] == T and r['method'] == m]
            if not rs:
                continue
            costs = [r['cost'] for r in rs if r['valid']]
            ok = len(costs)
            cs = f"{f0(mean(costs), 1)} [{f0(min(costs), 0)}–{f0(max(costs), 0)}]" if costs else '—'
            bnd = mean([r.get('bound') for r in rs])
            bnote = '' if bnd is None else (' (séq. imposées)' if m == 'B' else '')
            out.append(f"| {T:g} s | {m} | {ok}/{len(rs)} | {cs} | {pct(mean([r['gain'] for r in rs]), 2)} | {f0(mean([r.get('flyMin') for r in rs if r['valid']]), 1)} | "
                       f"{f0(mean([r.get('clientWait') for r in rs if r['valid']]), 1)} | {f0(mean([r.get('heliWait') for r in rs if r['valid']]), 1)} | "
                       f"{f0(mean([r['total_time'] for r in rs]), 2)} | {f0(mean([r.get('t_first_valid') for r in rs]), 2)} | {f0(bnd, 1)}{bnote} | "
                       f"{f0(mean([r['own_gap'] for r in rs]), 1, ' %')} | {f0(mean([r.get('n_valid') for r in rs]), 1)} |")
    out.append('')
    return out


def table_compact(runs, T, lb, bks):
    """Une ligne par scénario au budget T : coûts moyens conformes par méthode, bornes, meilleur connu."""
    out = [f'### Vue compacte par scénario, budget {T:g} s (coût moyen des plannings conformes, CHF ; conformes/3)', '',
           '| Scénario | A recuit | B | C | D | Vol A / D (min) | Attente clients A / D (min) | Meilleure borne | Meilleur connu | Écart prouvé |',
           '|---|---|---|---|---|---|---|---|---|---|']
    for sc in sorted({r['scenario'] for r in runs if r['budget'] == T}, key=lambda s: (s.split('-')[-1] != 'std', s)):
        cell, fly, cw = {}, {}, {}
        for m in METHODS:
            rs = [r for r in runs if r['scenario'] == sc and r['budget'] == T and r['method'] == m]
            ok = [r for r in rs if r['valid']]
            cell[m] = f"{f0(mean([r['cost'] for r in ok]), 1)} ({len(ok)}/{len(rs)})" if rs else '—'
            fly[m] = mean([r.get('flyMin') for r in ok]); cw[m] = mean([r.get('clientWait') for r in ok])
        gap = f"{100 * (bks[sc] - lb[sc]) / bks[sc]:.1f} %" if sc in lb and sc in bks else '—'
        out.append(f"| {sc} | {cell['A']} | {cell['B']} | {cell['C']} | {cell['D']} | {f0(fly['A'], 1)} / {f0(fly['D'], 1)} | "
                   f"{f0(cw['A'], 1)} / {f0(cw['D'], 1)} | {f0(lb.get(sc), 1)} | {f0(bks.get(sc), 1)} | {gap} |")
    out.append('')
    return out


def main():
    runs = load()
    by, scen, lb, bks, incoherent = analyse(runs)
    L = ['# Données du banc d’essai CP-SAT (générées par report.py)', '',
         f'{len(runs)} exécutions, {len(scen)} scénarios. Gains appariés par répétition (même scénario, budget et graine). '
         'Écart à la meilleure borne = (coût − meilleure borne CP-SAT globale du scénario) / coût : majorant de l’écart à l’optimum.', '']
    if incoherent:
        L += ['**Incohérence : planning conforme sous la borne**', ''] + [f'- {x}' for x in incoherent] + ['']
    L += ['## Synthèse', '']
    L += table_compact(runs, 30, lb, bks)
    L += table_global(runs, lambda r: r['level'] == 'std' and r['budget'] <= 30, 'Contraintes standard, toutes tailles')
    for n in (20, 30, 50):
        L += table_global(runs, lambda r, n=n: r['level'] == 'std' and r['n'] == n and r['budget'] <= 30, f'Contraintes standard, {n} descentes')
    for G in (2, 3, 4):
        L += table_global(runs, lambda r, G=G: r['level'] == 'std' and r['G'] == G and r['budget'] <= 30, f'Contraintes standard, {G} groupes')
    for lv in ('fuel', 'same', 'picnic'):
        L += table_global(runs, lambda r, lv=lv: r['level'] == lv and r['budget'] <= 30, f'Contraintes {LEVEL_NAME[lv]}')
    L += table_global(runs, lambda r: r['budget'] == 120, 'Budget 120 s')
    L += table_global(runs, lambda r: r['budget'] == 600, 'Budget 600 s (D seul, 1 répétition : recherche de borne et de meilleur planning)')
    L += ['## Détail par scénario', '']
    for sc in scen:
        L += table_scenario(runs, sc, lb, bks)
    with open(os.path.join(RES, 'RAPPORT_DONNEES.md'), 'w') as f:
        f.write('\n'.join(L) + '\n')
    summ = dict(n_runs=len(runs), lb=lb, bks=bks, incoherent=incoherent)
    with open(os.path.join(RES, 'summary.json'), 'w') as f:
        json.dump(summ, f, indent=1)
    print('\n'.join(L[:60]))


if __name__ == '__main__':
    main()
