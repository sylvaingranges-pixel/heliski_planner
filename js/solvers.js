// Registre des solveurs : le sélecteur de la barre latérale (onglet Planification) choisit celui qui calcule le planning
// et la ré-optimisation de l'exploitation, pour comparer les moteurs l'un après l'autre dans l'application.
//
// Ajouter un solveur :
//   1. une entrée ici (id, libellés, mode de lancement `run` et sélection des variantes `variants`) ;
//   2. dans js/solver.worker.js, une fonction de planification et une d'exploitation dans PLAN / OPS, sous le même id ;
//   3. si `run` est un nouveau mode, son orchestration dans solveHeuristic (js/app.js).
// Le choix est mémorisé dans le navigateur (partagé entre Planification et Exploitation).

export const SOLVERS = [
  {
    id: 'sa',
    label: 'Recuit simulé (actuel)',
    short: 'Recuit',
    tip: 'Moteur en production : recuit simulé + décodeur événementiel, en phases (exploration puis resserrage sur les meilleurs plannings), une chaîne par cœur. Variantes : archive d’élite, sélection max-min.',
    run: 'phases',
    variants: 'classic',
  },
  {
    id: 'a2',
    label: 'A2 unifié (branche feat)',
    short: 'A2',
    tip: 'Branche feat/solver-a2-unified : représentation directe de la tournée, ALNS + VND, recalage exact des horaires (ExactTiming), archive CVT-MAP-Elites. Une seule phase, workers spécialisés (coût pur, Pareto, secteur). Variantes : Pareto par niche + replis sectoriels.',
    run: 'roles',
    variants: 'diverse',
  },
];

export const DEFAULT_SOLVER = 'sa';
const KEY = 'heliski-planner-solver';

export const solverInfo = (id) => SOLVERS.find(s => s.id === id) ?? SOLVERS.find(s => s.id === DEFAULT_SOLVER);

export function getSolverId() {
  try { const id = localStorage.getItem(KEY); if (SOLVERS.some(s => s.id === id)) return id; } catch { /* stockage indisponible */ }
  return DEFAULT_SOLVER;
}

export function setSolverId(id) {
  if (!SOLVERS.some(s => s.id === id)) return;
  try { localStorage.setItem(KEY, id); } catch { /* stockage indisponible */ }
}
