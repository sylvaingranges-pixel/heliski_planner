// Variantes : sélection, parmi les plannings trouvés par un solveur, de plannings de coût proche mais réellement
// différents. Indépendant du solveur (ne travaille que sur les profils des plannings, voir planDistance).
import { planDistance, PLAN_DIST_WEIGHTS } from './model.js';

/**
 * Variantes : sélection gloutonne max-min parmi des plannings { cost, prof } (prof : planProfile).
 * La moins chère d'abord, puis à chaque étape le candidat dont la distance minimale aux plannings déjà retenus est la
 * plus grande, parmi ceux de coût ≤ meilleur + max(tol, tolRel × meilleur). Arrêt à `count` plannings, ou quand
 * les candidats restants sont tous à moins de minDist (quasi identiques). Résultat trié par coût.
 */
export function selectVariants(cands, { tol = 100, tolRel = 0.03, count = 8, weights = PLAN_DIST_WEIGHTS, minDist = 0 } = {}) {
  if (!cands.length) return [];
  const sorted = [...cands].sort((a, b) => a.cost - b.cost), best = sorted[0].cost;
  const lim = best + Math.max(tol, tolRel * best);
  const cand = sorted.filter(c => c.cost <= lim + 1e-9);
  const chosen = [cand[0]], minD = cand.map(c => planDistance(c.prof, cand[0].prof, weights));
  minD[0] = -1;
  while (chosen.length < count) {
    let k = -1;
    for (let i = 0; i < cand.length; i++) if (minD[i] >= 0 && (k < 0 || minD[i] > minD[k] + 1e-12)) k = i;
    if (k < 0 || minD[k] < minDist || minD[k] <= 1e-9) break;
    chosen.push(cand[k]); minD[k] = -1;
    for (let i = 0; i < cand.length; i++) if (minD[i] >= 0) minD[i] = Math.min(minD[i], planDistance(cand[i].prof, cand[k].prof, weights));
  }
  return chosen.sort((a, b) => a.cost - b.cost);
}
