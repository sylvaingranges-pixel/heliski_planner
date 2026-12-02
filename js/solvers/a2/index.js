// Solveur « A2 unifié » (branche feat/solver-a2-unified) : adaptateur vers le registre (js/solvers/index.js).
// Représentation directe de la tournée (sol.tour, champ privé de ses plannings), ALNS + VND, recalage exact des horaires
// (ExactTiming), archive CVT-MAP-Elites ; variantes Pareto par niche + replis sectoriels.
import { BASE, decode } from '../../model.js';
import { solveUnified } from './alns.js';
import { evalTour } from './direct.js';
import { selectDiverseVariants } from './diversity.js';

export default {
  id: 'a2',
  label: 'A2 unifié (branche feat)',
  short: 'A2',
  tip: 'Branche feat/solver-a2-unified : représentation directe de la tournée, ALNS + VND, recalage exact des horaires (ExactTiming), archive CVT-MAP-Elites. Une seule phase, workers spécialisés (coût pur, Pareto, secteur). Variantes : Pareto par niche + replis sectoriels.',

  /** Orchestration (thread principal) : un worker par cœur, chacun avec un rôle (le premier en coût pur), toute la durée. */
  async run(ctx) {
    const nW = ctx.nW;
    const roles = nW === 1 ? ['bks'] : nW === 2 ? ['bks', 'pareto'] : nW === 3 ? ['bks', 'pareto', 'sector'] : ['bks', 'pareto', 'sector', 'bks'];
    const timeMs = Math.round(ctx.seconds * 1000 * 0.96);
    await Promise.all(roles.map((role, k) => ctx.run({ timeMs, seed: 1 + 1009 * k, role, nW, archive: true })));
  },

  plan(inst, opts, onProgress) {
    const res = solveUnified(inst, { ...opts, onProgress });
    return { sol: res.sol, f: res.f, cost: res.cost, feasible: res.feasible, history: res.history, elapsedMs: res.elapsedMs,
      evals: res.evals, lifts: res.lifts, archive: res.archive ?? [] };
  },

  ops(inst, opts) {
    const res = solveUnified(inst, { ...opts, ops: true });
    return { sol: res.sol, f: res.f, cost: res.cost, change: res.change, feasible: res.feasible, evals: res.evals };
  },

  selectVariants(inst, pool, vo) {
    const sel = selectDiverseVariants(inst, pool, {
      tol: vo.tolChf, tolRel: vo.tolPct / 100, count: vo.count, mix: vo.mix / 100,
      minDist: 0.05, altTolRel: 0.35, altCount: 4,
    });
    return { list: sel.list, alternatives: sel.alternatives ?? [] };
  },

  /** Plannings A2 : la tournée sol.tour (ordre exact des rotations) en plus des séquences. */
  plans: {
    /** Tournée si elle fait mieux que le décodeur commun (un retard ne bloque jamais l'hélico : repli sur decode). */
    evaluate(inst, sol, record) {
      const d = decode(inst, sol, record);
      if (!sol.tour) return d;
      const dt = evalTour(inst, sol.tour, record, { pkRun: sol.pkRun ?? -1, seq: sol.seq });
      return dt.f < d.f - 1e-6 ? dt : d;
    },
    copy(sol, out) {
      if (!sol.tour) return;
      const t = sol.tour;
      out.tour = {
        g: Array.from(t.g), r: Array.from(t.r), ref: Array.from(t.ref),
        ...(t.tag ? { tag: Array.from(t.tag) } : {}),
        ...(t.shift ? { shift: Array.from(t.shift) } : {}),
        ...(t.waitKind ? { waitKind: t.waitKind.slice() } : {}),
      };
    },
    /**
     * Suite de la journée : la tournée sans les étapes déjà faites / fermées, gardée seulement sans choc structurel
     * (groupe à bord, passage base, descente imposée, visite) et si elle couvre toutes les descentes restantes.
     */
    adapt(sol, inst, out) {
      const st = inst.start, G = inst.groups.length;
      const hasShock = (st.heli.carry ?? -1) >= 0 || !!st.heli.stop || st.groups.some(g => g.next >= 0 || !!g.visit);
      if (!sol.tour || hasShock || inst.params.sameRuns) return;
      const allowed = out.seq.map(q => new Set(q));
      const seen = Array.from({ length: G }, () => new Set());
      const gOut = [], rOut = [], refOut = [], tagOut = [];
      for (let m = 0; m < sol.tour.g.length; m++) {
        const g = sol.tour.g[m], r = sol.tour.r[m];
        if (g < 0 || g >= G) continue;
        const sg = st.groups[g];
        if (sg.done || sg.noMore) continue;
        if (r >= 0) {
          if (!allowed[g].has(r) || seen[g].has(r)) continue;
          seen[g].add(r);
        } else if (out.seq[g].length === 0 && sg.loc === BASE) continue;
        gOut.push(g); rOut.push(r); refOut.push(sol.tour.ref?.[m] ? 1 : 0); tagOut.push(0);
      }
      for (let g = 0; g < G; g++) if (seen[g].size !== out.seq[g].length) return;
      if (gOut.length > 0) out.tour = { g: gOut, r: rOut, ref: refOut, tag: tagOut };
    },
    strip(sol) { delete sol.tour; },
  },
};
