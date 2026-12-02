# Solveurs

Chaque solveur est un dossier autonome `js/solvers/<id>/`, inscrit dans le registre `js/solvers/index.js`.
L'application ne connaît que le registre et le contrat ci-dessous : on peut modifier un solveur, le committer, le tester
et le comparer aux autres sans toucher au reste de l'application, puis l'**abandonner comme une branche**.

```
js/solvers/
  index.js      registre : id, nom, description, chargement ; DEFAULT_SOLVER (planification), OPS_SOLVER (exploitation)
  runtime.js    exécution : startSolver (navigateur, workers) et runSolver (Node, tests et bancs) — même contexte
  worker.js     worker générique : exécute work(task) du solveur demandé
  sa/           solveur de référence : recuit simulé + décodeur, en phases sur plusieurs cœurs
```

## Cycle de vie d'un solveur

- **Créer** : copier un dossier (`cp -r js/solvers/sa js/solvers/mon-essai`), changer `meta.id`, ajouter une entrée
  au registre (`id`, `label`, `description`, `load: () => import('./mon-essai/index.js')`). Il apparaît dans le
  sélecteur *Solveur* de l'onglet *Planification* et dans les tests.
- **Tester** : `node --test tests/solvers.test.mjs` (contrat + planning faisable, pour chaque solveur du registre) ;
  comparer : `node tools/bench_solvers.mjs sa,mon-essai fast 5 [base|lechable]` ; dans l'application : le choisir
  dans le sélecteur puis *Optimiser* (le nom du solveur apparaît dans l'onglet *Comparaison*).
- **Adopter** : le rendre `DEFAULT_SOLVER` (et `OPS_SOLVER` s'il doit servir en exploitation).
- **Abandonner** : retirer sa ligne du registre et supprimer son dossier. Un navigateur qui l'avait choisi revient au
  solveur par défaut.

Ne modifier les modules partagés (le problème, pas un solveur) que délibérément, car tous les solveurs en dépendent :
`js/model.js` (instance, temps de vol, décodeur, coût), `js/plan.js` (forme d'une solution, contraintes entre groupes),
`js/validate.js` (vérificateur indépendant), `js/variants.js` (choix des variantes).
L'exploitation (tablette du pilote) n'utilise que `OPS_SOLVER` : un solveur en essai n'y arrive jamais par le sélecteur.

## Contrat

Le module `index.js` d'un solveur exporte :

```js
export const meta = { id: 'mon-essai', label: '…' };

// Thread principal (navigateur) ou processus (Node). Orchestration : découpe le calcul en tâches confiées à ctx.spawn.
export async function run(problem, ctx) → { best, plans, info, partial }

// Dans un worker (ou dans le processus, en Node) : une tâche, données sérialisables en entrée et en sortie.
export function work(task, post) → résultat (ou Promise)
```

**problem** (sérialisable) : `{ dataset, params, groups, available }` — jeu de descentes, paramètres (hélico, journée,
contraintes entre groupes), groupes avec `target` (dénivelé du jour), descentes du jour (`null` = toutes).
Avec `buildInstance(dataset, params, groups, available)` (`js/model.js`) on obtient l'instance (matrice des temps de
vol, dénivelés, temps de ski…).

**ctx** :

| Champ | Rôle |
|---|---|
| `seconds`, `effort` | durée visée (2 / 4 / 8 s) et niveau (`fast`, `medium`, `max`) ; tenir la durée, même sur tablette lente |
| `cores` | nombre de tâches à lancer en même temps (1 en Node) |
| `spawn(task, onProgress)` | exécute `work(task)` dans un worker ; `Promise` du résultat, `null` si le calcul a été arrêté |
| `progress({ frac, bestF })` | avancement (0–1) et meilleur coût connu, pour le bouton *Optimiser* |
| `stopped()` | vrai après un arrêt (bouton) : rendre au plus vite ce qui a déjà été trouvé |
| `archive` | réglages des variantes : `{ tol, tolRel, weights }` (écart de coût toléré, poids de `planDistance`) |
| `seed`, `now()` | graine de base, horloge (ms) |

**Résultat de run** :

- `best : { sol, lifts, f, history? }` — meilleur planning (`null` si rien n'a été trouvé) ;
- `plans : [{ sol, lifts, f }]` — autres plannings candidats pour les variantes (coût proche, différents) ; peut être vide ;
- `info` (texte pour l'onglet *Comparaison*), `partial` (texte si le calcul a été arrêté avant la fin, sinon `''`).

Un planning est décrit deux fois :
- `lifts` : les rotations (`{ group, from, to, start, … }`, comme `decode(inst, sol, true).lifts`). C'est ce que
  l'application affiche, vérifie (`validateSchedule`) et chiffre ; seuls les plannings qui passent le vérificateur
  deviennent des variantes.
- `sol` : la forme que l'exploitation et les plans enregistrés reprennent : `{ seq, prio, lambda, urgency, fuelGain, … }`
  (voir `js/plan.js`) ; `seq[g]` = descentes du groupe g dans l'ordre. Un solveur qui ne produit que des rotations peut
  prendre `seq = seqFromLifts(G, lifts)` (`js/model.js`) et les poids par défaut (`prio` à 0, `lambda` 1, `urgency` 1,
  `fuelGain` 10) : l'exploitation re-décode alors la suite de la journée à partir de ces descentes.
