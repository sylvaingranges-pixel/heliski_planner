// Solveur de référence « sa » : contrat commun (voir ../README.md).
//  - run(problem, ctx) : orchestration, dans le thread principal — recherche en phases, chaînes de recuit en parallèle ;
//  - work(task, post) : une chaîne de recuit, dans un worker (ou dans le processus, en Node).
import { buildInstance, decode } from '../../model.js';
import { buildOpsInstance } from '../../ops.js';
import { solveSA } from './sa.js';

// Recherche en phases, une chaîne de recuit par cœur dans chaque phase (un seul refroidissement par chaîne). La 1re explore
// toutes les descentes du jour ; chaque suivante ne cherche que parmi les descentes des poolTop meilleurs plannings
// faisables (distincts) déjà trouvés, chaque chaîne partant de l'un d'eux : l'espace est bien plus petit, la meilleure
// combinaison est trouvée de façon bien plus régulière. Rien de faisable après une phase : la suivante cherche partout.
// frac : part de la durée totale. Avec plus de temps (Max), une 3e phase resserrée sur les 8 meilleurs paie.
const TWO_PHASES = [{ frac: 0.6 }, { frac: 0.4, poolTop: 20 }];
const THREE_PHASES = [{ frac: 0.5 }, { frac: 0.3, poolTop: 20 }, { frac: 0.2, poolTop: 8 }];
const PHASES = { fast: TWO_PHASES, medium: TWO_PHASES, max: THREE_PHASES };
// Au moins 3 chaînes par phase, enchaînées sur le même cœur s'il y en a moins : avec une seule chaîne, la phase suivante
// s'enfermerait dans la région de ce seul planning.
const MIN_CHAINS = 3;
const ARCHIVE = { size: 10, minDist: 0.05 };      // archive d'élite de chaque chaîne de recuit (eliteArchive, ./sa.js)

export const meta = { id: 'sa', label: 'Recuit simulé (référence)' };

/**
 * Orchestration. Le calcul suit l'horloge : durée totale ≈ ctx.seconds quel que soit l'appareil (un appareil plus lent
 * fait moins d'évaluations). Arrêt (ctx.stopped) : on rend les chaînes déjà terminées.
 */
export async function run(problem, ctx) {
  const phases = PHASES[ctx.effort] ?? TWO_PHASES;
  const nW = Math.max(1, ctx.cores), nC = Math.max(nW, MIN_CHAINS), nJobs = phases.length * nC, seed0 = ctx.seed ?? 1;
  const archive = { ...ARCHIVE, ...ctx.archive };
  const prog = new Array(nJobs).fill(0), done = [];
  let bestSeen = Infinity;
  let overhead = 60;                               // ms par chaîne au-delà de timeMs (démarrage du worker, descente locale) : mesuré
  const t0 = ctx.now(), deadline = t0 + 0.95 * 1000 * ctx.seconds;
  const report = () => ctx.progress({ frac: prog.reduce((a, b) => a + b, 0) / nJobs, bestF: bestSeen });

  for (let phase = 0; phase < phases.length && !ctx.stopped(); phase++) {
    // Durée de la phase : sa part du temps qui reste jusqu'à l'échéance (une phase qui a débordé raccourcit les suivantes),
    // moins, par chaîne, la marge mesurée sur les chaînes déjà finies : la durée totale est tenue même sur un appareil lent.
    const P = phases[phase], perWorker = Math.ceil(nC / nW);
    const left = phases.slice(phase).reduce((a, x) => a + x.frac, 0), phaseMs = Math.max(0, deadline - ctx.now()) * P.frac / left;
    const timeMs = Math.max(150, phaseMs / perWorker - overhead);
    // Plannings faisables distincts déjà trouvés (meilleures solutions et archives des chaînes), du moins cher au plus cher.
    const seen = new Set(), elite = done.flatMap(m => [...(m.feasible ? [{ sol: m.sol, f: m.f }] : []), ...(m.archive ?? [])])
      .sort((a, b) => a.f - b.f).filter(e => { const key = JSON.stringify(e.sol.seq); return !seen.has(key) && seen.add(key); });
    const pool = phase > 0 && elite.length ? [...new Set(elite.slice(0, P.poolTop).flatMap(e => e.sol.seq.flat()))] : null;
    const jobs = Array.from({ length: nC }, (_, i) => ({ init: pool ? elite[Math.min(i, elite.length - 1)].sol : null }));
    let next = 0;
    const lane = async () => {                     // un cœur : enchaîne les chaînes de la phase
      while (next < nC && !ctx.stopped()) {
        const j = next++, k = phase * nC + j, tLaunch = ctx.now();
        const task = {
          problem: pool ? { ...problem, available: pool } : problem,
          opts: { timeMs, restarts: 1, seed: seed0 + 1000 * k, archive, ...(jobs[j].init ? { init: jobs[j].init } : {}) },
        };
        const m = await ctx.spawn(task, (info) => { prog[k] = info.frac; bestSeen = Math.min(bestSeen, info.bestF); report(); });
        if (!m) return;                            // arrêté
        done.push(m); prog[k] = 1; bestSeen = Math.min(bestSeen, m.f); report();
        overhead = Math.min(1500, Math.max(overhead, ctx.now() - tLaunch - timeMs));
      }
    };
    await Promise.all(Array.from({ length: Math.min(nW, nC) }, lane));
  }

  if (!done.length) return { plans: [], best: null, info: 'aucune chaîne terminée', partial: true };
  const best = done.reduce((a, b) => (b.f < a.f - 1e-9 ? b : a));
  const evals = done.reduce((a, b) => a + b.evals, 0);
  return {
    // Candidats des variantes : meilleure solution et archive d'élite de chaque chaîne.
    plans: done.flatMap(m => [{ sol: m.sol, f: m.f, lifts: m.lifts }, ...(m.archive ?? [])]),
    best: { sol: best.sol, f: best.f, lifts: best.lifts, history: best.history },
    info: `${done.length} chaînes, ${evals.toLocaleString('fr-CH')} évaluations`,
    partial: done.length < nJobs ? `${done.length} / ${nJobs} chaînes` : '',
  };
}

/**
 * Une chaîne de recuit. task = { problem: { dataset, params, groups, available }, opts } (opts de solveSA, sans
 * onProgress) ; ou, en exploitation, { ops, opts } : on ne planifie que la suite de la journée, à partir de l'état réel.
 */
export function work(task, post) {
  if (task.ops) {
    const inst = buildOpsInstance(task.ops);
    const res = solveSA(inst, task.opts);
    const d = decode(inst, res.sol);
    return { sol: res.sol, f: d.f, cost: d.cost, change: d.change, evals: res.evals };
  }
  const { dataset, params, groups, available } = task.problem;
  const inst = buildInstance(dataset, params, groups, available);
  let last = 0;
  const res = solveSA(inst, {
    ...task.opts,
    onProgress: (info) => { const t = Date.now(); if (t - last > 80) { last = t; post?.(info); } },
  });
  const d = decode(inst, res.sol, true);
  return { sol: res.sol, f: res.f, feasible: d.feasible, history: res.history, elapsedMs: res.elapsedMs, evals: res.evals,
    lifts: d.lifts, archive: res.archive ?? [] };
}
