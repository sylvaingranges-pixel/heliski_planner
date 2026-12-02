// Registre des solveurs. Un solveur = un dossier js/solvers/<id>/ dont index.js respecte le contrat de
// js/solvers/README.md. Ajouter un solveur : une ligne ici. L'abandonner : retirer sa ligne et supprimer son dossier.
// L'interface (sélecteur de l'onglet Planification) ne connaît que ce registre ; elle ne charge le module qu'au calcul.

export const SOLVERS = [
  {
    id: 'sa',
    label: 'Recuit simulé (référence)',
    description: 'Recuit simulé sur les descentes de chaque groupe + décodeur événementiel, en phases sur plusieurs cœurs.',
    load: () => import('./sa/index.js'),
  },
];

/** Solveur proposé par défaut dans l'onglet Planification. */
export const DEFAULT_SOLVER = 'sa';
/** Solveur de l'exploitation (tablette du pilote, ré-optimisation en cours de journée) : toujours celui de référence. */
export const OPS_SOLVER = 'sa';

export const solverInfo = (id) => SOLVERS.find(s => s.id === id) ?? null;

/** Module du solveur id (contrat : meta, run, work). */
export async function loadSolver(id) {
  const s = solverInfo(id);
  if (!s) throw new Error(`Solveur inconnu : ${id}`);
  return s.load();
}
