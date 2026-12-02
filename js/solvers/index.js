// Registre des solveurs. Le reste de l'application (planification, exploitation, simulateur, vérificateur) ne connaît
// aucun solveur en particulier : il passe uniquement par ce fichier. Contrat d'un solveur : js/solvers/README.md.
//
// Ajouter un solveur : créer js/solvers/<id>/index.js (+ ses fichiers), l'importer ci-dessous et l'ajouter à SOLVERS,
// et lister ses fichiers dans sw.js (hors ligne). Le supprimer : l'inverse — rien d'autre à toucher.
import { decode, buildInstance } from '../model.js';
import { selectVariants } from '../variants.js';
import sa from './sa/index.js';
import a2 from './a2/index.js';

export const SOLVERS = [sa, a2];
export const DEFAULT_SOLVER = 'sa';

const KEY = 'heliski-planner-solver';
const byId = (id) => SOLVERS.find(s => s.id === id);

/** Solveur d'identifiant id (solveur par défaut si inconnu, par ex. supprimé depuis). */
export const solverInfo = (id) => byId(id) ?? byId(DEFAULT_SOLVER) ?? SOLVERS[0];

/** Solveur choisi (mémorisé dans le navigateur, partagé entre Planification et Exploitation). */
export function getSolverId() {
  try { const id = localStorage.getItem(KEY); if (byId(id)) return id; } catch { /* stockage indisponible */ }
  return solverInfo(DEFAULT_SOLVER).id;
}
export function setSolverId(id) {
  if (!byId(id)) return;
  try { localStorage.setItem(KEY, id); } catch { /* stockage indisponible */ }
}

// ------------------------------------------------------------------ côté worker
/** Planification d'une journée entière (dans un worker) : { sol, f, cost, feasible, lifts, history, evals, archive }. */
export function solvePlan(id, inst, opts, onProgress) {
  const s = solverInfo(id), res = s.plan(inst, opts, onProgress);
  tag(res, s.id);
  return res;
}
/** Ré-optimisation de la suite d'une journée en cours (inst.start) : { sol, f, cost, change, feasible, evals }. */
export function solveOps(id, inst, opts) {
  const s = solverInfo(id), res = s.ops ? s.ops(inst, opts) : s.plan(inst, opts, null);
  tag(res, s.id);
  return res;
}
/** Chaque planning porte l'identifiant du solveur qui l'a produit (sol.solver) : ses champs privés éventuels en dépendent. */
function tag(res, id) {
  if (res.sol) res.sol.solver = id;
  for (const e of res.archive ?? []) if (e.sol) e.sol.solver = id;
}

/**
 * Calcul complet sans worker (Node : bancs d'essai, tests) : même orchestration que l'application (solver.run), les jobs
 * s'exécutant l'un après l'autre (nW = 1, comme sur une tablette). seedOffset : autre tirage aléatoire.
 * Renvoie le meilleur résultat et tous les résultats.
 */
export async function solveInline(id, inst, { effort = 'fast', seconds = 2, seedOffset = 0, vopts = { tolPct: 3, tolChf: 100, count: 8, mix: 50 } } = {}) {
  const s = solverInfo(id), now = () => performance.now(), t0 = now(), results = [];
  const ctx = {
    nW: 1, effort, seconds, deadline: t0 + 0.95 * 1000 * seconds, now, results,
    variants: vopts, variantWeights: variantWeights(vopts),
    run: async ({ available = null, ...opts }) => {
      const ji = available ? buildInstance(inst.dataset, inst.params, inst.groups, available) : inst, t = now();
      const m = solvePlan(s.id, ji, { ...opts, seed: (opts.seed ?? 1) + 100003 * seedOffset }, null);
      m.wallMs = now() - t;
      results.push(m);
      return m;
    },
  };
  await s.run(ctx);
  const best = results.reduce((a, b) => (b.f < a.f - 1e-9 ? b : a));
  return { best, results, elapsedMs: now() - t0 };
}

// ------------------------------------------------------------------ plannings (application, exploitation)
// Un solveur peut ajouter des champs privés à ses plannings (A2 : sol.tour, l'ordre exact des rotations). Le cœur ne les
// lit jamais directement ; il passe par ces fonctions, qui retombent sur le décodeur commun si le solveur n'existe plus.
const hooks = (sol) => (sol?.solver ? byId(sol.solver)?.plans : null);

/** Évaluation d'un planning (rotations, coût, faisabilité), comme decode(). */
export function evaluatePlan(inst, sol, record = false) {
  const h = hooks(sol);
  return h?.evaluate ? h.evaluate(inst, sol, record) : decode(inst, sol, record);
}
/** Copie (sérialisable) des champs privés d'un planning, dans out. */
export function copyPlanExtras(sol, out) {
  if (!sol?.solver) return out;
  out.solver = sol.solver;
  hooks(sol)?.copy?.(sol, out);
  return out;
}
/** Exploitation : champs privés adaptés à la suite de la journée (out : planning déjà adapté par le cœur). */
export function adaptPlanExtras(sol, inst, out) {
  if (!sol?.solver) return out;
  out.solver = sol.solver;
  hooks(sol)?.adapt?.(sol, inst, out);
  return out;
}
/** Planning modifié hors du solveur (descentes fermées, paramètres changés) : champs privés retirés, en place. */
export function stripPlan(sol) {
  hooks(sol)?.strip?.(sol);
  delete sol.solver;
  return sol;
}

// ------------------------------------------------------------------ variantes
/**
 * Variantes parmi les plannings faisables d'un calcul (pool : { sol, lifts, sch, checks, cost, prof }) :
 * { list, alternatives? }. Sélection propre au solveur, sinon max-min classique (js/variants.js).
 * vo : réglages { tolPct, tolChf, count, mix } (onglet Paramètres).
 */
export function selectPlanVariants(id, inst, pool, vo) {
  const classic = () => selectVariants(pool, { tol: vo.tolChf, tolRel: vo.tolPct / 100, count: vo.count, weights: variantWeights(vo), minDist: VARIANT_MIN_DIST });
  const s = solverInfo(id);
  const res = s.selectVariants ? s.selectVariants(inst, pool, vo, classic) : null;
  return res?.list?.length ? res : { list: classic(), alternatives: [] };
}
export const VARIANT_MIN_DIST = 0.02;         // en dessous : plannings quasi identiques, pas proposés comme variantes
/** Poids de la distance entre plannings : descentes (mix %) / forme du planning. */
export const variantWeights = (vo) => ({ runs: vo.mix / 100, shape: 1 - vo.mix / 100 });
