// Solveur « recuit simulé » (moteur actuel) : adaptateur vers le registre (js/solvers/index.js).
import { decode } from '../../model.js';
import { solveSA } from './solver.js';

// Recherche en phases, une chaîne de recuit par cœur dans chaque phase (un seul refroidissement par chaîne). La 1re explore
// toutes les descentes du jour ; la suivante ne cherche que parmi les descentes des meilleurs plannings trouvés, chaque
// chaîne partant de l'un d'eux : la combinaison est trouvée de façon bien plus régulière. Rien de faisable après une
// phase : la suivante cherche partout. frac : part de la durée totale. Avec plus de temps (Max), une 3e phase resserrée
// sur les 8 meilleurs paie.
const TWO_PHASES = [{ frac: 0.6 }, { frac: 0.4, poolTop: 20 }];
const THREE_PHASES = [{ frac: 0.5 }, { frac: 0.3, poolTop: 20 }, { frac: 0.2, poolTop: 8 }];
// Au moins 3 chaînes par phase, enchaînées sur le même cœur s'il y en a moins : avec une seule chaîne, la phase suivante
// s'enfermerait dans la région de ce seul planning.
const MIN_CHAINS = 3;
const ARCHIVE = { size: 10, minDist: 0.05 };      // archive d'élite de chaque chaîne (variantes)

export default {
  id: 'sa',
  label: 'Recuit simulé (actuel)',
  short: 'Recuit',
  tip: 'Moteur en production : recuit simulé + décodeur événementiel, en phases (exploration puis resserrage sur les meilleurs plannings), une chaîne par cœur. Variantes : archive d’élite, sélection max-min.',

  /** Orchestration (thread principal) : phases de chaînes, durée totale tenue même sur un appareil lent. */
  async run(ctx) {
    const phases = ctx.effort === 'max' ? THREE_PHASES : TWO_PHASES;
    const nC = Math.max(ctx.nW, MIN_CHAINS), perWorker = Math.ceil(nC / ctx.nW);
    const vo = ctx.variants;
    const archive = { ...ARCHIVE, tol: vo.tolChf, tolRel: vo.tolPct / 100, weights: ctx.variantWeights };
    let overhead = 60;                               // ms par chaîne au-delà de timeMs (message, descente locale) : mesuré
    for (let ph = 0; ph < phases.length; ph++) {
      // Durée de la phase : sa part du temps qui reste (une phase qui a débordé raccourcit les suivantes), moins, par chaîne,
      // la marge mesurée sur les chaînes déjà finies.
      const P = phases[ph], left = phases.slice(ph).reduce((a, x) => a + x.frac, 0);
      const phaseMs = Math.max(0, ctx.deadline - ctx.now()) * P.frac / left;
      const timeMs = Math.max(150, phaseMs / perWorker - overhead);
      // Plannings faisables distincts déjà trouvés (meilleures solutions et archives des chaînes), du moins cher au plus cher.
      const seen = new Set(), elite = ctx.results.flatMap(m => [...(m.feasible ? [{ sol: m.sol, f: m.f }] : []), ...(m.archive ?? [])])
        .sort((a, b) => a.f - b.f).filter(e => { const key = JSON.stringify(e.sol.seq); return !seen.has(key) && seen.add(key); });
      const pool = ph > 0 && elite.length ? [...new Set(elite.slice(0, P.poolTop).flatMap(e => e.sol.seq.flat()))] : null;
      await Promise.all(Array.from({ length: nC }, (_, i) => {
        const k = ph * nC + i;
        return ctx.run({ timeMs, restarts: 1, seed: 1 + 1000 * k, archive,
          ...(pool ? { init: elite[Math.min(i, elite.length - 1)].sol, available: pool } : {}) })
          .then(m => { overhead = Math.min(1500, Math.max(overhead, m.wallMs - timeMs)); });
      }));
    }
  },

  /** Une chaîne (worker). */
  plan(inst, opts, onProgress) {
    const res = solveSA(inst, { ...opts, onProgress });
    const d = decode(inst, res.sol, true);
    return { sol: res.sol, f: res.f, cost: d.cost, feasible: d.feasible, history: res.history, elapsedMs: res.elapsedMs,
      evals: res.evals, lifts: d.lifts, archive: res.archive ?? [] };
  },

  /** Exploitation (worker) : deux redémarrages, départ du plan en cours (opts.init). */
  ops(inst, opts) {
    const res = solveSA(inst, { restarts: 2, ...opts });
    const d = decode(inst, res.sol);
    return { sol: res.sol, f: d.f, cost: d.cost, change: d.change, feasible: d.feasible, evals: res.evals };
  },
  // Variantes : sélection max-min classique (par défaut). Plannings : rien de privé, le décodeur commun suffit.
};
