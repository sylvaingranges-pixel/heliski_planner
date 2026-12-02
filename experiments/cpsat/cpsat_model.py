"""Modèle CP-SAT exact du planning d'héliski à un hélicoptère (banc d'essai, hors application).

Graphe des opérations (comme js/milp.js), une seule tournée de l'hélico (AddCircuit, nœud 0 = dépôt base) :
  S_g  chargement du groupe g à la base (matin)        E_g  déchargement de g à la base (fin de journée)
  D_gr déchargement de g au sommet de r                 P_gr chargement de g au fond de r      (nœuds optionnels, v_gr)
  F_k  plein à la base, hélico vide (optionnel, moteur coupé : un redémarrage)
Arcs chargés P -> D du même groupe (rotation), arcs à vide D -> P / D -> F -> P (vol de mise en place).
Temps en dixièmes de minute (la matrice des temps de vol est arrondie au dixième : tout est entier, exact),
coût en dixièmes de CHF (tarif CHF/min = coût par dixième de minute en dixièmes de CHF).

Coût (= buildSchedule de js/model.js) : vol (chargé, à vide, d'attente) x tarif vol + (chargement + déchargement +
standby) x tarif standby + démarrages (1er départ, chaque coupure : attente moteur coupé au point de reprise, plein).
Attente avant un chargement : standby <= max, au-delà vol d'attente, ou coupure moteur (redémarrage) : le moins cher,
comme waitPlan. Le plein (moteur coupé) rend l'attente qui suit gratuite (hélico posé à la base).

Contraintes : dénivelé, une descente au plus une fois par groupe, fenêtre de la journée, attente client au fond <= max,
exclusivité des descentes (NoOverlap), autonomie (vol cumulé depuis le dernier plein, retour base compris),
mêmes itinéraires (positions dans une liste commune), pique-nique commun.
"""
from __future__ import annotations

import math
import time
from dataclasses import dataclass, field

from ortools.sat.python import cp_model


@dataclass
class Node:
    id: int
    kind: str          # 'S', 'E', 'D', 'P', 'F'
    g: int = -1
    r: int = -1        # descente (indice local 0..n-1)
    loc: int = 0       # nœud géographique local : 0 base, 1+r sommet, 1+n+r fond

    @property
    def pick(self):
        return self.kind in ('S', 'P')


@dataclass
class Built:
    model: cp_model.CpModel
    nodes: list
    data: dict
    v: dict = field(default_factory=dict)           # (g, r) -> bool
    t: dict = field(default_factory=dict)           # node id -> int var
    pf: list = field(default_factory=list)          # présence des pleins
    arcs: list = field(default_factory=list)        # (i, j, lit)
    w: dict = field(default_factory=dict)           # pique-nique : r -> bool
    pk: dict = field(default_factory=dict)
    all_vars: list = field(default_factory=list)
    hintable: dict = field(default_factory=dict)    # nom -> var
    t_lb: dict = field(default_factory=dict)
    const: int = 0
    build_s: float = 0.0
    stats: dict = field(default_factory=dict)


def build(data: dict, fixed_seq: list | None = None, fixed_pk: int | None = None, n_refuel: int = 3) -> Built:
    """data : export de scenarios.mjs (exportForCpsat). fixed_seq : séquences de descentes (indices locaux) imposées
    par groupe (méthode B) ; fixed_pk : itinéraire du pique-nique imposé (indice local)."""
    t_build = time.perf_counter()
    p = data['params']
    n, G = data['n'], data['G']
    tau = data['tau10']
    vert = [r['vert'] for r in data['runs']]
    ski = [round(10 * r['ski']) for r in data['runs']]
    targets = [g['target'] for g in data['groups']]
    assert p.get('clientWaitPenalty', 0) == 0, 'pénalité d’attente client non modélisée'
    assert p.get('allowFieldShutdown', True) and not p.get('allowBaseShutdown', False), 'arrêts moteur : réglage par défaut seulement'
    assert p.get('refuelEngineOff', True) is not False, 'plein moteur allumé non modélisé'
    assert not p.get('leadFirst', False), 'groupe de tête non modélisé'
    L, U = round(10 * p['loadMin']), round(10 * p['unloadMin'])
    SB, DS, DE = round(10 * p['maxStandby']), round(10 * p['dayStart']), round(10 * p['dayEnd'])
    W = round(10 * p['maxClientWait']) if p['maxClientWait'] > 0 else None
    fly, sbr, restart = p['flyRate'], p['standbyRate'], round(10 * p.get('heliStartCost', 0))
    auto = round(10 * p['autonomyMin']) if p.get('autonomyMin', 0) > 0 else None
    RF = round(10 * p.get('refuelMin', 0))
    same = bool(p.get('sameRuns'))
    excl = bool(p.get('exclusiveRuns')) and not same
    pic = None
    if p.get('picnic'):
        pic = dict(T=round(10 * p.get('picnicTime', 720)), tol=round(10 * max(0, p.get('picnicTol', 30))), dur=round(10 * max(0, p.get('picnicMin', 45))))
    B = 0
    top = lambda r: 1 + r
    bot = lambda r: 1 + n + r
    cand = [list(fixed_seq[g]) if fixed_seq is not None else list(range(n)) for g in range(G)]

    m = cp_model.CpModel()
    b = Built(model=m, nodes=[], data=data)
    nodes = b.nodes
    nodes.append(Node(0, 'DEPOT'))
    S, E, D, P, F = {}, {}, {}, {}, []

    def add(**kw):
        nd = Node(len(nodes), **kw)
        nodes.append(nd)
        return nd.id
    for g in range(G):
        S[g] = add(kind='S', g=g, loc=B)
        E[g] = add(kind='E', g=g, loc=B)
        for r in cand[g]:
            D[g, r] = add(kind='D', g=g, r=r, loc=top(r))
            P[g, r] = add(kind='P', g=g, r=r, loc=bot(r))
    if auto:
        for k in range(n_refuel):
            F.append(add(kind='F', loc=B))

    # ---- fenêtres de temps [e, l] (valides : servent au domaine des variables et à l'élagage des arcs)
    e, l = {}, {}
    for g in range(G):
        e[S[g]], l[E[g]] = DS, DE - U
        lS, eE = -10**9, 10**9
        for r in cand[g]:
            e[D[g, r]] = DS + L + tau[B][top(r)]
            e[P[g, r]] = e[D[g, r]] + U + ski[r]
            l[P[g, r]] = DE - U - tau[bot(r)][B] - L
            l[D[g, r]] = l[P[g, r]] - ski[r] - U
            lS = max(lS, l[D[g, r]] - tau[B][top(r)] - L)
            eE = min(eE, e[P[g, r]] + L + tau[bot(r)][B])
        l[S[g]], e[E[g]] = lS, eE
    for k in F:
        e[k], l[k] = DS, DE
    svc = lambda i: L if nodes[i].pick else U
    tt = lambda i, j: tau[nodes[i].loc][nodes[j].loc]

    t = b.t
    b.t_lb = {}
    for nd in nodes[1:]:
        t[nd.id] = m.NewIntVar(e[nd.id], max(e[nd.id], l[nd.id]), f't{nd.id}')
        b.t_lb[nd.id] = e[nd.id]
    v = b.v
    for (g, r) in D:
        v[g, r] = m.NewBoolVar(f'v{g}_{r}')
        if fixed_seq is not None:
            m.Add(v[g, r] == 1)
    pf = b.pf
    for k in range(len(F)):
        pf.append(m.NewBoolVar(f'pf{k}'))

    # ---- arcs
    arcs = b.arcs
    cost_terms = []
    def arc(i, j, c):
        lit = m.NewBoolVar(f'x{i}_{j}')
        arcs.append((i, j, lit))
        if c:
            cost_terms.append((c, lit))
        return lit
    loaded, empty, to_f, from_f = [], [], [], []
    for g in range(G):
        arc(0, S[g], 0)
        arc(E[g], 0, 0)
        picks = [S[g]] + [P[g, r] for r in cand[g]]
        drops = [D[g, r] for r in cand[g]] + [E[g]]
        for i in picks:
            for j in drops:
                a, c = nodes[i], nodes[j]
                if a.kind == 'P' and c.kind == 'D' and a.r == c.r:
                    continue
                if a.kind == 'S' and c.kind == 'E':
                    continue
                if fixed_seq is not None:
                    q = cand[g]
                    ka = -1 if a.kind == 'S' else q.index(a.r)
                    kb = len(q) if c.kind == 'E' else q.index(c.r)
                    if kb != ka + 1:
                        continue
                if e[i] + L + tt(i, j) > l[j]:
                    continue
                loaded.append((i, j, arc(i, j, fly * tt(i, j))))
    drop_like = [nd.id for nd in nodes if nd.kind in ('D', 'E')]
    pick_like = [nd.id for nd in nodes if nd.kind in ('S', 'P')]
    for i in drop_like:
        a = nodes[i]
        for j in pick_like:
            c = nodes[j]
            if a.g == c.g and (c.kind == 'S' or a.kind == 'E' or (a.kind == 'D' and c.r != a.r)):
                continue
            if e[i] + U + tt(i, j) > l[j]:
                continue
            empty.append((i, j, arc(i, j, fly * tt(i, j))))
        for k in F:
            if e[i] + U + tt(i, k) <= l[k]:
                to_f.append((i, k, arc(i, k, fly * tt(i, k))))
    for k in F:
        for j in pick_like:
            if e[k] + RF + tt(k, j) <= l[j]:
                from_f.append((k, j, arc(k, j, fly * tt(k, j))))
    circuit = [(i, j, lit) for (i, j, lit) in arcs]
    for (g, r), lit in v.items():
        circuit.append((D[g, r], D[g, r], lit.Not()))
        circuit.append((P[g, r], P[g, r], lit.Not()))
    for k, lit in zip(F, pf):
        circuit.append((k, k, lit.Not()))
    m.AddCircuit(circuit)

    # ---- temps : rotation (pas d'attente en vol chargé), arrivée de l'hélico, attente avant chargement
    for (i, j, lit) in loaded:
        m.Add(t[j] == t[i] + L + tt(i, j)).OnlyEnforceIf(lit)
    arr, sb, lo, z, free = {}, {}, {}, {}, {}
    into = {j: [] for j in pick_like}
    for (i, j, lit) in empty + from_f:
        into[j].append((i, lit))
    for (i, k, lit) in to_f:
        m.Add(t[k] == t[i] + U + tt(i, k)).OnlyEnforceIf(lit)
    first = {}
    for (i, j, lit) in arcs:
        if i == 0:
            first[j] = lit
    for j in pick_like:
        arr[j] = m.NewIntVar(DS, DE, f'arr{j}')
        sb[j] = m.NewIntVar(0, SB, f'sb{j}')
        lo[j] = m.NewIntVar(0, DE - DS, f'lo{j}')
        z[j] = m.NewBoolVar(f'z{j}')
        fr = [lit for (i, lit) in into[j] if nodes[i].kind == 'F'] + ([first[j]] if j in first else [])
        free[j] = m.NewBoolVar(f'free{j}')
        m.Add(free[j] == sum(fr)) if fr else m.Add(free[j] == 0)
        for (i, lit) in into[j]:
            d = (RF if nodes[i].kind == 'F' else U) + tt(i, j)
            m.Add(arr[j] == t[i] + d).OnlyEnforceIf(lit)
        if j in first:
            m.Add(arr[j] == t[j]).OnlyEnforceIf(first[j])
        m.Add(t[j] >= arr[j])
        m.Add(t[j] == arr[j] + sb[j] + lo[j]).OnlyEnforceIf([z[j].Not(), free[j].Not()])
        m.AddBoolOr([z[j].Not(), free[j].Not()])
        m.Add(sb[j] == 0).OnlyEnforceIf(z[j])
        m.Add(lo[j] == 0).OnlyEnforceIf(z[j])
        m.Add(sb[j] == 0).OnlyEnforceIf(free[j])
        m.Add(lo[j] == 0).OnlyEnforceIf(free[j])
        cost_terms += [(sbr, sb[j]), (fly, lo[j]), (restart, z[j])]
    b.hintable.update({f'arr{j}': arr[j] for j in arr})
    b.hintable.update({f'sb{j}': sb[j] for j in sb})
    b.hintable.update({f'lo{j}': lo[j] for j in lo})
    b.hintable.update({f'z{j}': z[j] for j in z})
    b.hintable.update({f'free{j}': free[j] for j in free})

    # ---- pleins : présence ordonnée (symétries), un redémarrage chacun, autonomie
    for k in range(len(F)):
        cost_terms.append((restart, pf[k]))
        if k:
            m.AddImplication(pf[k], pf[k - 1])
            m.Add(t[F[k]] >= t[F[k - 1]] + RF).OnlyEnforceIf(pf[k])
    fuel = {}
    if auto:
        for nd in nodes[1:]:
            fuel[nd.id] = m.NewIntVar(0, auto, f'f{nd.id}')      # vol depuis le dernier plein (F : à l'arrivée à la base)
        farr = {}
        for (i, j, lit) in loaded:
            m.Add(fuel[j] == fuel[i] + tt(i, j)).OnlyEnforceIf(lit)
        for (i, k, lit) in to_f:
            m.Add(fuel[k] == fuel[i] + tt(i, k)).OnlyEnforceIf(lit)
        for j in pick_like:
            farr[j] = m.NewIntVar(0, auto, f'fa{j}')
            for (i, lit) in into[j]:
                base = 0 if nodes[i].kind == 'F' else None
                if base is None:
                    m.Add(farr[j] == fuel[i] + tt(i, j)).OnlyEnforceIf(lit)
                else:
                    m.Add(farr[j] == tt(i, j)).OnlyEnforceIf(lit)
            if j in first:
                m.Add(farr[j] == 0).OnlyEnforceIf(first[j])
            m.Add(fuel[j] == farr[j] + lo[j])
        b.hintable.update({f'fa{j}': farr[j] for j in farr})
    b.hintable.update({f'f{i}': fuel[i] for i in fuel})

    # ---- groupes : ski, attente au fond, dénivelé
    w = b.w
    if pic:
        runs_all = sorted(set(r for g in range(G) for r in cand[g]))
        common = [r for r in runs_all if all(r in cand[g] for g in range(G))]
        for r in common:
            w[r] = m.NewBoolVar(f'w{r}')
            if fixed_pk is not None:
                m.Add(w[r] == (1 if r == fixed_pk else 0))
            for g in range(G):
                m.AddImplication(w[r], v[g, r])
        m.AddExactlyOne(list(w.values()))
    vmax = max(vert)
    for g in range(G):
        m.Add(sum(vert[r] * v[g, r] for r in cand[g]) >= targets[g])
        m.Add(sum(v[g, r] for r in cand[g]) >= math.ceil(targets[g] / vmax - 1e-9))
        for r in cand[g]:
            i, j = D[g, r], P[g, r]
            m.Add(t[j] >= t[i] + U + ski[r]).OnlyEnforceIf(v[g, r])
            if W is not None:
                enf = [v[g, r]] + ([w[r].Not()] if r in w else [])
                m.Add(t[j] <= t[i] + U + ski[r] + W).OnlyEnforceIf(enf)
        # Redondant (propagation) : le groupe part de la base avant chacune de ses descentes et y rentre après.
        for r in cand[g]:
            m.Add(t[D[g, r]] >= t[S[g]] + L + tau[B][top(r)]).OnlyEnforceIf(v[g, r])
            m.Add(t[E[g]] >= t[P[g, r]] + L + tau[bot(r)][B]).OnlyEnforceIf(v[g, r])
        cyc_g = L + U + 10 + 10 * min(data['runs'][r]['ski'] for r in cand[g])
        m.Add(sum(v[g, r] for r in cand[g]) <= max(1, (DE - DS - (L + U + 10)) // cyc_g))
    n_lifts = sum(v.values()) + G
    cost_terms_lin = sum(c * x for (c, x) in cost_terms) + (L + U) * sbr * n_lifts
    b.const = restart                                          # 1er démarrage du jour

    # ---- exclusivité des descentes : une descente = un seul groupe à la fois (dépose au sommet -> fin du ski)
    if excl:
        by_run = {}
        for (g, r) in v:
            pres = v[g, r]
            if r in w:
                pres = m.NewBoolVar(f'pres{g}_{r}')
                m.AddBoolAnd([v[g, r], w[r].Not()]).OnlyEnforceIf(pres)
                m.AddBoolOr([v[g, r].Not(), w[r]]).OnlyEnforceIf(pres.Not())
                b.hintable[f'pres{g}_{r}'] = pres
            by_run.setdefault(r, []).append(m.NewOptionalFixedSizeIntervalVar(t[D[g, r]], U + ski[r], pres, f'iv{g}_{r}'))
        for r, ivs in by_run.items():
            if len(ivs) > 1:
                m.AddNoOverlap(ivs)

    # ---- mêmes itinéraires : chaque groupe skie le début d'une liste commune, dans l'ordre
    if same:
        runs_all = sorted(set(r for g in range(G) for r in cand[g]))
        cyc = L + U + 10 + 10 * min(r['ski'] for r in data['runs'])
        K = min(len(runs_all), max(1, (DE - DS - (L + U + 10)) // cyc))
        cpos = {(k, r): m.NewBoolVar(f'c{k}_{r}') for k in range(1, K + 1) for r in runs_all}
        for k in range(1, K + 1):
            m.AddAtMostOne([cpos[k, r] for r in runs_all])
            if k > 1:
                m.Add(sum(cpos[k, r] for r in runs_all) <= sum(cpos[k - 1, r] for r in runs_all))
        pos = {}
        for r in runs_all:
            m.AddAtMostOne([cpos[k, r] for k in range(1, K + 1)])
            pos[r] = m.NewIntVar(0, K, f'pos{r}')
            m.Add(pos[r] == sum(k * cpos[k, r] for k in range(1, K + 1)))
        for (g, r), lit in v.items():
            m.Add(sum(cpos[k, r] for k in range(1, K + 1)) >= 1).OnlyEnforceIf(lit)
        for (i, j, lit) in loaded:
            a, c = nodes[i], nodes[j]
            if c.kind != 'D':
                continue
            if a.kind == 'S':
                m.AddImplication(lit, cpos[1, c.r])
            else:
                m.Add(pos[c.r] == pos[a.r] + 1).OnlyEnforceIf(lit)
        b.hintable.update({f'c{k}_{r}': x for (k, r), x in cpos.items()})
        b.hintable.update({f'pos{r}': x for r, x in pos.items()})
        b.stats['K'] = K

    # ---- pique-nique commun : tous au fond de la même descente, dernier arrivé dans la fenêtre, durée tenue
    if pic:
        a = [m.NewIntVar(max(DS, pic['T'] - pic['tol']), DE, f'pa{g}') for g in range(G)]
        for g in range(G):
            for r, wl in w.items():
                m.Add(a[g] == t[D[g, r]] + U + ski[r]).OnlyEnforceIf(wl)
        last = m.NewIntVar(DS, pic['T'] + pic['tol'], 'plast')
        firstA = m.NewIntVar(DS, DE, 'pfirst')
        m.AddMaxEquality(last, a)
        m.AddMinEquality(firstA, a)
        end = m.NewIntVar(DS, DE, 'pend')
        m.Add(end >= last + pic['dur'])
        for g in range(G):
            for r, wl in w.items():
                m.Add(t[P[g, r]] >= end).OnlyEnforceIf(wl)
                if W is not None:
                    m.Add(t[P[g, r]] - end <= W + last - firstA).OnlyEnforceIf(wl)
        b.pk = dict(a=a, last=last, first=firstA, end=end)
        b.hintable.update({f'pa{g}': a[g] for g in range(G)})
        b.hintable.update({'plast': last, 'pfirst': firstA, 'pend': end})

    m.Minimize(cost_terms_lin + b.const)
    b.hintable.update({f't{i}': x for i, x in t.items()})
    b.hintable.update({f'v{g}_{r}': x for (g, r), x in v.items()})
    b.hintable.update({f'pf{k}': x for k, x in enumerate(pf)})
    b.hintable.update({f'x{i}_{j}': lit for (i, j, lit) in arcs})
    b.hintable.update({f'w{r}': x for r, x in w.items()})
    b.S, b.E, b.D, b.P, b.F = S, E, D, P, F
    b.params10 = dict(L=L, U=U, SB=SB, DS=DS, DE=DE, W=W, fly=fly, sbr=sbr, restart=restart, auto=auto, RF=RF, pic=pic, same=same)
    b.stats.update(nodes=len(nodes), arcs=len(arcs), loaded=len(loaded), empty=len(empty), refuel_arcs=len(to_f) + len(from_f),
                   bools=sum(1 for _ in m.Proto().variables), constraints=len(m.Proto().constraints))
    b.build_s = time.perf_counter() - t_build
    return b


# ------------------------------------------------------------------ solution -> rotations (format js/model.js)
def extract(b: Built, value) -> list:
    """value(var) -> valeur. Rotations {group, from, to, start, ...} en nœuds globaux de l'application."""
    d, glob, nodes, p = b.data, b.data['globalNode'], b.nodes, b.params10
    present = []
    for nd in nodes[1:]:
        if nd.kind in ('D', 'P') and not value(b.v[nd.g, nd.r]):
            continue
        if nd.kind == 'F' and not value(b.pf[b.F.index(nd.id)]):
            continue
        present.append((value(b.t[nd.id]), nd.id))
    present.sort()
    pk = None
    if b.pk:
        pr = next(r for r, x in b.w.items() if value(x))
        pk = dict(r=pr, a=[value(x) for x in b.pk['a']], end=value(b.pk['end']), spread=value(b.pk['last']) - value(b.pk['first']))
    lifts, k = [], 0
    while k < len(present):
        tm, i = present[k]
        nd = nodes[i]
        if nd.kind == 'F':
            lifts.append(dict(group=-1, **{'from': 0}, to=0, start=tm / 10, end=(tm + p['RF']) / 10, run=-1, refuel=True, engineOff=True))
            k += 1
            continue
        assert nd.pick, f'nœud {nd} inattendu'
        tm2, j = present[k + 1]
        dj = nodes[j]
        assert dj.g == nd.g and not dj.pick, 'chargement non suivi du déchargement du même groupe'
        lift = dict(group=nd.g, **{'from': glob[nd.loc]}, to=glob[dj.loc], start=tm / 10,
                    run=(d['runs'][dj.r]['idx'] if dj.kind == 'D' else -1))
        if pk and nd.kind == 'P' and nd.r == pk['r']:
            lift['picnic'] = dict(t0=pk['a'][nd.g] / 10, t1=pk['end'] / 10, spread=pk['spread'] / 10)
        lifts.append(lift)
        k += 2
    return lifts


# ------------------------------------------------------------------ rotations (recuit) -> valeurs de toutes les variables
def hint_values(b: Built, lifts: list, pk_run_global: int | None) -> dict:
    """Solution complète du modèle à partir des rotations d'un planning (recuit), pour AddHint (méthodes B, D)."""
    d, nodes, p = b.data, b.nodes, b.params10
    tau, n = d['tau10'], d['n']
    loc_of = {gn: k for k, gn in enumerate(d['globalNode'])}
    run_of_idx = {r['idx']: k for k, r in enumerate(d['runs'])}
    L, U, SB, RF = p['L'], p['U'], p['SB'], p['RF']
    val = {}
    seq = []                     # (node id, time)
    nF = 0
    for lf in sorted(lifts, key=lambda x: x['start']):
        st = round(lf['start'] * 10)
        if lf.get('refuel'):
            if nF >= len(b.F):
                raise ValueError('trop de pleins pour le modèle')
            seq.append((b.F[nF], st)); nF += 1
            continue
        if lf.get('stop') or lf.get('visit') or lf.get('carry'):
            raise ValueError('rotation non modélisée')
        g, fr, to = lf['group'], loc_of[lf['from']], loc_of[lf['to']]
        pick = b.S[g] if fr == 0 else b.P[g, fr - 1 - n]
        drop = b.E[g] if to == 0 else b.D[g, to - 1]
        seq.append((pick, st))
        seq.append((drop, st + L + tau[fr][to]))
    for nd in nodes[1:]:
        if nd.kind in ('D', 'P'):
            val[f'v{nd.g}_{nd.r}'] = 0
    for k in range(len(b.F)):
        val[f'pf{k}'] = 1 if k < nF else 0
    for (i, j, _) in b.arcs:
        val[f'x{i}_{j}'] = 0
    times = {}
    for (i, tm) in seq:
        times[i] = tm
        nd = nodes[i]
        if nd.kind in ('D', 'P'):
            val[f'v{nd.g}_{nd.r}'] = 1
    order = [0] + [i for (i, _) in seq] + [0]
    for a, c in zip(order, order[1:]):
        key = f'x{a}_{c}'
        if key not in val:
            raise ValueError(f'arc absent du modèle : {nodes[a]} -> {nodes[c]}')
        val[key] = 1
    # temps (absents : borne inf. du domaine), attente, autonomie
    for i, var in b.t.items():
        val[f't{i}'] = times.get(i, b.t_lb[i])
    restart, fly, sbr = p['restart'], p['fly'], p['sbr']
    fuel = 0
    prev = 0
    for i in order[1:-1]:
        nd = nodes[i]
        pv = nodes[prev]
        if nd.pick:
            if prev == 0:
                ar, free = times[i], True
                fuel = 0
            elif pv.kind == 'F':
                ar, free = times[prev] + RF + tau[0][nd.loc], True
                fuel = tau[0][nd.loc]
            else:
                ar, free = times[prev] + U + tau[pv.loc][nd.loc], False
                fuel += tau[pv.loc][nd.loc]
            gap = times[i] - ar
            if gap < 0:
                raise ValueError('chargement avant l’arrivée de l’hélico')
            sb = lo = zz = 0
            if not free and gap > 0:
                on = sbr * min(gap, SB) + fly * max(0, gap - SB)
                if restart >= on:
                    sb, lo = min(gap, SB), max(0, gap - SB)
                else:
                    zz = 1
            val.update({f'arr{i}': ar, f'sb{i}': sb, f'lo{i}': lo, f'z{i}': zz, f'free{i}': int(free), f'fa{i}': fuel})
            fuel += lo
            val[f'f{i}'] = fuel
        elif nd.kind == 'F':
            fuel += tau[pv.loc][0]
            val[f'f{i}'] = fuel
        else:
            fuel += tau[pv.loc][nd.loc]
            val[f'f{i}'] = fuel
        prev = i
    for j in [nd.id for nd in nodes if nd.pick]:
        if f'arr{j}' not in val:
            val.update({f'arr{j}': b.t_lb[j], f'sb{j}': 0, f'lo{j}': 0, f'z{j}': 0, f'free{j}': 0, f'fa{j}': 0})
    for i in b.t:
        val.setdefault(f'f{i}', 0)
    # mêmes itinéraires : liste commune = la plus longue des séquences
    if p['same']:
        seqs = {}
        for (i, _) in seq:
            nd = nodes[i]
            if nd.kind == 'D':
                seqs.setdefault(nd.g, []).append(nd.r)
        ref = max(seqs.values(), key=len) if seqs else []
        for name in b.hintable:
            if name.startswith('c'):
                val[name] = 0
        for k, r in enumerate(ref, start=1):
            val[f'c{k}_{r}'] = 1
        for name in b.hintable:
            if name.startswith('pos'):
                r = int(name[3:])
                val[name] = ref.index(r) + 1 if r in ref else 0
    # pique-nique
    if b.pk:
        pr = run_of_idx[pk_run_global]
        for r in b.w:
            val[f'w{r}'] = int(r == pr)
        a = [times[b.D[g, pr]] + U + round(10 * d['runs'][pr]['ski']) for g in range(d['G'])]
        for g in range(d['G']):
            val[f'pa{g}'] = a[g]
        val['plast'], val['pfirst'] = max(a), min(a)
        nxt = [times[b.P[g, pr]] for g in range(d['G'])]
        val['pend'] = max(a) + p['pic']['dur']
        if min(nxt) < val['pend']:
            raise ValueError('reprise avant la fin du pique-nique')
    for name in b.hintable:
        if name.startswith('pres'):
            g, r = map(int, name[4:].split('_'))
            val[name] = int(val[f'v{g}_{r}'] == 1 and not val.get(f'w{r}', 0))
    return val


def add_hint(b: Built, val: dict):
    missing = [nm for nm in b.hintable if nm not in val]
    if missing:
        raise ValueError(f'indice incomplet : {missing[:5]}')
    for nm, var in b.hintable.items():
        b.model.AddHint(var, val[nm])


def hint_cost(b: Built, val: dict) -> float:
    """Valeur de l'objectif (dixièmes de CHF) pour une affectation complète, pour contrôle."""
    obj = b.model.Proto().objective
    tot = obj.offset
    by_index = {}
    for nm, var in b.hintable.items():
        by_index[var.Index()] = val[nm]
    for vi, c in zip(obj.vars, obj.coeffs):
        x = by_index[vi] if vi >= 0 else 1 - by_index[-vi - 1]
        tot += c * x
    return tot
