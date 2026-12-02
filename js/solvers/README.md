# Solveurs

Chaque solveur vit dans son dossier (`sa/`, `a2/`, …) et n'est connu du reste de l'application **que** par le registre
`index.js`. Le cœur — modèle (`model.js`), vérificateur (`validate.js`), planning commun (`plan.js`), variantes
(`variants.js`), exploitation et simulateur (`ops.js`, `ops-ui.js`), interface (`app.js`), worker (`solver.worker.js`) —
n'importe jamais un fichier d'un dossier de solveur.

Dépendances autorisées : un solveur importe le cœur (`../../model.js`, `../../plan.js`, `../../validate.js`, …), jamais un
autre solveur.

## Ajouter un solveur

1. Créer `js/solvers/<id>/index.js` (contrat ci-dessous) et ses fichiers.
2. Dans `js/solvers/index.js` : `import x from './<id>/index.js'` et l'ajouter à `SOLVERS`.
3. Lister ses fichiers dans `sw.js` (`ASSETS`, pour le hors ligne ; le test `tests/a2.test.mjs` le vérifie).

Il apparaît alors dans le sélecteur de l'onglet *Planification*, sert à la ré-optimisation de l'exploitation quand il est
choisi, et se compare aux autres au banc : `node tools/bench_suite.mjs --solver=<id>`.

## Supprimer un solveur

Supprimer son dossier, sa ligne dans `js/solvers/index.js` et ses fichiers dans `sw.js` (et ses tests éventuels).
Les plannings qu'il avait produits (enregistrés, ou journée en cours) restent utilisables : ils retombent sur le
décodeur commun. Si c'était le solveur par défaut, changer `DEFAULT_SOLVER`.

## Contrat (`export default { … }`)

| Champ | Obligatoire | Rôle |
|---|---|---|
| `id`, `label`, `short`, `tip` | oui | identifiant, nom dans le sélecteur, préfixe dans la *Comparaison*, aide « ? » |
| `plan(inst, opts, onProgress)` | oui | **worker** : un calcul sur l'instance `inst` (`buildInstance`). Renvoie `{ sol, f, cost, feasible, lifts, history?, evals?, archive? }` ; `archive` : autres plannings `{ sol, f, lifts }` pour les variantes. `onProgress({ frac, bestF, bestSol?, evals? })` facultatif (`bestSol` : conservé si l'on arrête le calcul). |
| `run(ctx)` | oui | **thread principal** : organise le calcul (une ou plusieurs vagues de jobs). `ctx.run(opts)` lance `plan` sur un worker libre et renvoie une promesse du résultat (`opts.available` : descentes autorisées pour ce job). `ctx` : `nW` (workers), `effort` (`fast`/`medium`/`max`), `seconds`, `deadline`, `now()`, `results` (jobs finis), `variants` / `variantWeights` (réglages des variantes). Le calcul se termine quand la promesse de `run` est résolue. |
| `ops(inst, opts)` | non | **worker**, exploitation : suite de la journée (`inst.start`), `opts.init` = plan en cours, `opts.timeMs`. Renvoie `{ sol, f, cost, change, feasible }`. Par défaut : `plan(inst, opts)`. |
| `selectVariants(inst, pool, vo)` | non | variantes parmi les plannings faisables : `{ list, alternatives? }`. Par défaut : max-min classique (`variants.js`). |
| `plans: { evaluate, copy, adapt, strip }` | non | si les plannings du solveur portent des champs privés (A2 : `sol.tour`). Le registre marque chaque planning de `sol.solver = id` et n'appelle ces fonctions que pour les siens : `evaluate(inst, sol, record)` (comme `decode`), `copy(sol, out)` (copie sérialisable), `adapt(sol, inst, out)` (exploitation : suite de la journée), `strip(sol)` (planning modifié hors du solveur). |

Un planning (`sol`) contient au minimum ce que lit le décodeur commun (`decode`, `js/model.js`) : `seq[g]` (descentes de
chaque groupe), `prio`, `lambda`, `urgency`, `fuelGain`, et selon les contraintes `common`, `pkRun`, `pkPos`, `pkGain`
(voir `js/plan.js`, `shapeSol`). Les rotations (`lifts`) peuvent porter `waitKind` (façon d'attendre imposée) :
`buildSchedule` la suit quand elle est permise, et le vérificateur contrôle le résultat.
