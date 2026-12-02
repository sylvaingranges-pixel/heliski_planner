// Sonde de mesure pour le recuit (méthode A) : ré-exporte js/model.js à l'identique, sauf decode, enveloppé pour noter
// l'instant du premier planning faisable décodé (temps avant la première solution valide). Aucun calcul n'est changé.
export * from '../../js/model.js';
import { decode as decode0 } from '../../js/model.js';
export function decode(inst, sol, record = false) {
  const d = decode0(inst, sol, record);
  if (d.feasible && globalThis.__firstFeasibleAt == null) globalThis.__firstFeasibleAt = performance.timeOrigin + performance.now();
  return d;
}
