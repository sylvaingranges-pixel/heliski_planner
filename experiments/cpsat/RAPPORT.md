# Banc d'essai CP-SAT contre le recuit simulé : rapport d'analyse

Branche expérimentale `ccr-f95bde85-ml4iek`, dossier `experiments/cpsat/`. L'application (`js/`, `index.html`, `data/`,
`tests/`) n'est pas modifiée : le banc importe `js/model.js`, `js/solver.js`, `js/validate.js` et `js/data.js` tels quels.
Après la campagne, `npm test` passe (51 tests sur 51), et aucun fichier hors de `experiments/` n'a changé sur la branche.
Tableaux complets : [`results/RAPPORT_DONNEES.md`](results/RAPPORT_DONNEES.md). Données brutes : `results/runs.jsonl`
(une ligne par exécution).

## 1. Conclusion

- **Le recuit actuel est déjà au niveau du meilleur planning trouvé, toutes méthodes confondues.** Avec les contraintes
  standard, il est en moyenne à **0,23 %** du meilleur planning conforme connu à 2 s, **0,17 %** à 8 s et **0,14 %** à 30 s.
  À 30 s, il rend exactement le meilleur planning connu dans 56 exécutions sur 69 (81 %, tous niveaux confondus).
- **CP-SAT seul (C) n'est pas utilisable comme remplaçant.**
  - Il ne rend un planning conforme que dans 38 % (2 s), 47 % (8 s) et 53 % (30 s) des cas standard.
  - Avec 4 groupes, il n'en rend aucun à 2 s et 5 sur 24 à 30 s.
  - Quand il en trouve, ce planning coûte en moyenne **25 à 49 % de plus** que celui du recuit.
  - Seule exception : avec 2 groupes et 20 descentes, il a trouvé une fois en 30 s le meilleur planning connu.
- **Les hybrides B et D n'améliorent le recuit que marginalement.**
  - À 30 s, gain moyen **+0,02 %** (B) et **+0,05 %** (D), soit environ 1 à 2 CHF par journée de 1 400 à 3 700 CHF.
  - Ils gagnent dans 3 à 6 répétitions sur 69. Le gain maximal est de 20,8 CHF (0,64 %, B) ou 18,8 CHF (1,33 %, D).
  - À 2 s, D est perdant (−0,39 %) : le recuit n'y dispose que de la moitié du budget.
  - À 120 s, aucun gain sur 9 paires.
- **CP-SAT ne prouve pas l'optimalité.**
  - Les meilleures bornes inférieures restent à **7 à 18 %** sous le meilleur planning connu, même à 120 s. À 600 s, elles
    ne bougent plus du tout avec 3 et 4 groupes ; seul le cas à 2 groupes descend à 4,1 % (§ 3.6).
  - L'écart prouvé ne dit donc presque rien de la qualité réelle du recuit. La convergence de toutes les méthodes vers
    les mêmes coûts suggère plutôt que le recuit est proche de l'optimum.
- **Les plannings du recuit sont optimaux pour leurs propres séquences.** B prouve l'optimalité de l'ordre de service et
  des horaires, à descentes et ordre par groupe fixés, dans 119 exécutions. Dans 106 d'entre elles, le coût prouvé
  optimal est exactement celui du recuit.
- **Seul résultat qualitatif : la faisabilité du cas le plus contraint.** Avec 4 groupes, ravitaillement, mêmes
  itinéraires et pique-nique (`base-n20-g4-picnic`) :
  - Le recuit ne trouve **aucun** planning conforme en 9 exécutions, quel que soit le budget.
  - CP-SAT en trouve dans 3 exécutions hybrides sur 18 à 8 s et 30 s : B à 3 096 CHF (2 fois sur 3 à 8 s) et D à
    3 010 CHF (1 fois sur 3 à 30 s). Les deux plannings sont acceptés par le vérificateur indépendant.
- **Recommandation : ne pas intégrer CP-SAT dans l'application en l'état** (§ 5). Le gain de coût ne justifie pas
  l'ajout d'un moteur Python / OR-Tools à une PWA qui calcule hors ligne dans le navigateur. Le seul usage défendable est
  une piste ciblée : une réparation de faisabilité quand le recuit ne trouve aucun planning conforme. Il vaut mieux
  l'évaluer d'abord en améliorant le recuit lui-même.

## 2. Protocole

### 2.1 Environnement

| Élément | Valeur |
|---|---|
| Machine | conteneur Linux, 4 vCPU |
| Recuit | Node 22, 3 workers comme dans l'application (`min(4, cœurs − 1)`) |
| CP-SAT | OR-Tools 9.15 (Python 3.13), 4 workers, `cp_model_probing_level = 0` |
| Données | `data/base-dataset.json` (vrais itinéraires HottiMap), `DEFAULT_PARAMS`, `DEFAULT_GROUPS` |
| Temps de vol | matrice `tau` de `buildInstance`, exacte au dixième de minute (le modèle CP-SAT travaille en dixièmes de minute et de CHF) |

Le probing du presolve CP-SAT est désactivé. Il coûtait jusqu'à 9 s sur 50 descentes, sans aucun gain de qualité
mesuré à 30 s lors du réglage. Avec un budget de 2 ou 8 s, il aurait laissé CP-SAT sans temps de recherche.

### 2.2 Scénarios (24)

Un seul hélicoptère, 2 à 4 groupes (`DEFAULT_GROUPS`), et les n itinéraires dont le sommet est le plus proche d'un
centre fixe. Ces sélections sont reproductibles.

| Sélection | Centre | Contraintes standard |
|---|---|---|
| `base` | la base | n ∈ {20, 30, 50} × G ∈ {2, 3, 4} |
| `avusor` | centroïde du secteur « 3. Avusor / Kavron » | n ∈ {20, 30, 50}, 4 groupes |
| `yaylalar` | centroïde du secteur « 1. South / Yaylalar » | n20-g4, n30-g3, n50-g4 |

Les contraintes sont ajoutées progressivement, de façon cumulative, sur `base-n20-g3`, `avusor-n30-g3` et `base-n20-g4` :

| Niveau | Contraintes |
|---|---|
| `std` | contraintes standard, autonomie non limitée |
| `fuel` | + ravitaillement : autonomie 60 min, plein moteur coupé à la base |
| `same` | + mêmes itinéraires pour tous les groupes |
| `picnic` | + pique-nique commun (12 h ± 30 min, 45 min) |

### 2.3 Méthodes

| | Méthode | Détail |
|---|---|---|
| A | Recuit actuel | `js/solver.js` non modifié, orchestré comme `solveHeuristic` de `js/app.js` : phases (2 si T < 8 s, 3 sinon), une chaîne par worker, archives d'élite, échéance à 95 % du budget ; planning retenu = le moins cher des plannings validés (`variantPool`). Seule instrumentation : une copie générée de `solver.js` dont seuls les chemins d'import changent (vérifiée octet par octet à chaque lancement), pour dater le premier planning faisable. |
| B | Recuit + CP-SAT ordre / horaires | Recuit pendant 0,8 T, puis CP-SAT pendant le temps restant. Les descentes, leur ordre dans chaque groupe et la descente du pique-nique sont imposés par le recuit ; l'ordre de service de l'hélicoptère, les pleins et tous les horaires sont libres. Le planning du recuit sert d'indice. |
| C | CP-SAT seul | Sélection libre des descentes parmi les itinéraires ouverts, sans solution initiale. |
| D | CP-SAT + indice du recuit | Recuit pendant 0,5 T, puis le modèle de C avec le planning du recuit en `AddHint` (affectation complète), pendant le temps restant. |

- **Budget des hybrides** : le temps du recuit et la construction du modèle comptent dans le budget total T.
- **Résultat d'un hybride** : le meilleur planning conforme entre celui du recuit et ceux de CP-SAT.

**Modèle CP-SAT** (`cpsat_model.py`) :
- Un graphe d'opérations parcouru par un seul `AddCircuit` : début / fin de journée de chaque groupe, prise en charge au
  fond de chaque descente (optionnelle), pleins optionnels (3 au plus).
- Les horaires et les attentes suivent la même règle de coût que `buildSchedule` : standby ≤ 5 min, vol stationnaire
  ou arrêt avec redémarrage.
- Exclusivité des descentes par `NoOverlap`, autonomie, mêmes itinéraires et pique-nique.
- Le script `check_hint.py` vérifie que le planning du recuit, imposé variable par variable, est accepté par le modèle
  avec exactement le même coût.

### 2.4 Budgets, répétitions, validation

- **Budgets** : 2, 8 et 30 s pour tous les scénarios. 120 s sur 3 scénarios représentatifs (`base-n20-g4-std`,
  `base-n50-g4-std`, `avusor-n30-g3-picnic`). 600 s pour D seul (1 répétition) sur `base-n20-g{2,3,4}-std`, afin de
  serrer les bornes.
- **Répétitions** : 3 par configuration, avec la graine du recuit 1, 100001 ou 200001, et la graine CP-SAT 0, 1 ou 2.
- **Volume** : 900 exécutions de 2 à 120 s, plus 3 de 600 s, soit environ 6 h 30 de calcul.
- **Mesures** : les méthodes tournent l'une après l'autre, jamais en parallèle. Les 42 exécutions à 2 s qui ont
  coïncidé avec un autre processus lourd (tests de l'application lancés par erreur) ont été supprimées puis relancées.
- **Validation** : chaque planning final, ainsi que chaque solution intermédiaire de CP-SAT, est reconstruit par
  `buildSchedule` (le coût est recalculé avec le modèle actuel), puis contrôlé par `validateSchedule`, le vérificateur
  indépendant de l'application.
- **Règle de comptage** : un planning refusé par le vérificateur ne compte jamais, ni comme solution ni comme gain.

### 2.5 Indicateurs

| Indicateur | Définition |
|---|---|
| Coût total | coût recalculé par `buildSchedule`, en CHF |
| Gain vs A | (coût A − coût X) / coût A, apparié par répétition (même scénario, budget et graine) ; défini seulement si les deux plannings sont conformes |
| Vol | minutes de vol de l'hélicoptère (chargé + à vide) |
| Attente clients | minutes d'attente des groupes au fond, sommées sur les groupes |
| Attente hélico | standby + stationnaire + parking dans la journée |
| Temps réel | temps total mesuré, recuit et construction du modèle compris |
| 1re solution valide | instant du premier planning faisable du recuit, ou de la première solution CP-SAT acceptée par le vérificateur |
| Borne CP-SAT | `best_objective_bound` ; pour C et D, elle est valable pour le problème avec 3 pleins au plus (le niveau `std` n'a pas de plein) ; pour B, elle ne vaut que pour les séquences imposées |
| Écart à l'optimum | (coût − meilleure borne C/D du scénario) / coût : un **majorant** de l'écart réel |
| Solutions valides | recuit : nombre de plannings distincts validés dans le réservoir final ; CP-SAT : nombre de solutions améliorantes acceptées par le vérificateur ; hybrides : la somme des deux |

Contrôle de cohérence : aucun planning conforme n'est jamais passé sous une borne CP-SAT. Le modèle ne sous-estime
jamais le coût : son objectif est toujours égal ou supérieur au coût recalculé.

## 3. Résultats

### 3.1 Conformité des plannings

| Budget | A | B | C | D |
|---|---|---|---|---|
| 2 s, standard (45) | 45 | 45 | 17 | 45 |
| 8 s, standard (45) | 45 | 45 | 21 | 45 |
| 30 s, standard (45) | 45 | 45 | 24 | 45 |
| 2 / 8 / 30 s, niveaux `fuel`+`same`+`picnic` (27 par budget) | 24 / 24 / 24 | 24 / 26 / 24 | 3 / 7 / 13 | 24 / 24 / 25 |
| 120 s (9) | 9 | 9 | 4 | 9 |

**Recuit (A).** Il rend toujours un planning conforme, sauf sur `base-n20-g4-picnic`. Son premier planning faisable
arrive en **0,16 à 0,19 s**.

**CP-SAT seul (C).**
- Avec 4 groupes, il ne trouve presque jamais de solution : 0 sur 24 à 2 s, 3 sur 24 à 8 s, 5 sur 24 à 30 s.
- Sur 50 descentes, il trouve 3 à 4 solutions sur 15 au plus.
- Sa première solution valide arrive en 1 à 11 s en moyenne, et en 64 s à 120 s sur les cas difficiles.

Sur 1 013 solutions intermédiaires de CP-SAT seul, 1 007 passent le vérificateur. Les 6 refusées (`base-n20-g4-same`,
30 s) dépassent l'autonomie de 60 min à l'arrondi près. La cause probable est que `buildSchedule` ré-optimise le type
d'attente (stationnaire plutôt que parking), ce qui ajoute du vol que le modèle n'avait pas prévu. Elles n'ont pas été
comptées.

### 3.2 Qualité des plannings

Contraintes standard, 45 scénarios × répétitions par budget (détail par taille et par nombre de groupes dans
`RAPPORT_DONNEES.md`) :

| Budget | Méthode | Gain moyen vs A | Gagne / égal / perd | Écart au meilleur connu |
|---|---|---|---|---|
| 2 s | B | −0,02 % | 8 / 29 / 8 | 0,25 % |
| 2 s | C | −48,9 % | 0 / 0 / 17 | 49,2 % |
| 2 s | D | −0,39 % | 1 / 24 / 20 | 0,62 % |
| 8 s | B | +0,02 % | 4 / 39 / 2 | 0,15 % |
| 8 s | C | −32,2 % | 0 / 0 / 21 | 32,6 % |
| 8 s | D | +0,02 % | 4 / 39 / 2 | 0,15 % |
| 30 s | B | +0,02 % | 3 / 41 / 1 | 0,13 % |
| 30 s | C | −25,4 % | 1 / 1 / 22 | 25,6 % |
| 30 s | D | +0,05 % | 4 / 40 / 1 | 0,09 % |

Le recuit lui-même est à 0,23 % (2 s), 0,17 % (8 s) et 0,14 % (30 s) du meilleur planning connu.

En CHF, tous niveaux confondus (69 paires conformes par budget) :

| Budget | B : somme des gains, gain max | D : somme des gains, gain max |
|---|---|---|
| 2 s | −5,6 CHF ; 14,4 CHF (0,56 %) | −530,8 CHF ; 4,8 CHF (0,14 %) |
| 8 s | +69,6 CHF ; 20,8 CHF (0,64 %) | +9,2 CHF ; 8,0 CHF (0,26 %) |
| 30 s | +65,6 CHF ; 15,2 CHF (0,49 %) | +35,2 CHF ; 18,8 CHF (1,33 %) |
| 120 s (9 paires) | 0 | 0 |

**Où les hybrides gagnent-ils ?**
- **Le cas où le recuit est piégé** : `base-n20-g2-std`. Le recuit rend 1 417,2 CHF dans 9 exécutions sur 9, quel que
  soit le budget, alors qu'il existe un planning à 1 398,4 CHF (−1,3 %). C l'a trouvé à 30 s ; D descend à 1 406,9 CHF
  en moyenne à 30 s. C'est le seul optimum local net du recuit observé.
- **Les instances plus ouvertes (Avusor, 30–50 descentes, 4 groupes)** : B ré-ordonne le service de l'hélicoptère et
  gagne 5 à 21 CHF. Le recuit rattrape une partie de cet écart avec plus de temps : 3 088 → 3 073 CHF de 8 à 30 s sur
  `avusor-n50-g4`.
- **`same` (mêmes itinéraires)** : c'est le niveau où B apporte le plus, avec +0,12 à +0,19 % en moyenne (3 gains sur 9
  à 8 et 30 s, jusqu'à 14 CHF sur `avusor-n30-g3-same`).

**Vol et attentes.** Quand les coûts sont égaux, les plannings sont presque toujours identiques : mêmes minutes de vol,
mêmes attentes. Les gains de B et D viennent d'un ré-ordonnancement du service qui réduit le vol à vide ou les
redémarrages. Ils peuvent augmenter un peu l'attente des clients, puisque le coût ne la pénalise pas
(`clientWaitPenalty = 0`) : 15,6 → 18,3 min sur `base-n20-g2-std`.

**Saturation.** Plusieurs scénarios ont exactement le même optimum apparent pour 20, 30 et 50 descentes :
`base-g3` = 2 106,8 CHF, `base-g4` = 2 728 CHF. Les descentes proches de la base suffisent, et toutes les méthodes y
convergent.

### 3.3 Temps de calcul

- **Temps réel** : A, C et D consomment leur budget (A s'arrête à 95 % par construction). B s'arrête souvent avant
  (23 à 27 s sur 30 s) parce qu'il prouve l'optimalité pour les séquences imposées : statut OPTIMAL dans 24, 38, 48 et
  9 exécutions sur 72, 72, 72 et 9 aux budgets de 2, 8, 30 et 120 s.
- **Première solution valide** :

  | Méthode | Délai |
  |---|---|
  | A, B, D | 0,16 à 0,19 s (premier planning du recuit) |
  | C | en moyenne 0,4 s avec 2 groupes ; 2,8 s avec 3 groupes (jusqu'à 20 s) ; 8 s avec 4 groupes (jusqu'à 24 s, quand il y arrive) ; environ 10 s avec ravitaillement ou pique-nique |

- **Construction du modèle** : jusqu'à 1 s selon la taille, comptée dans le budget.
- **Cas `n50` à 2 s** : D n'a pas de temps CP-SAT (9 exécutions `NO_TIME`), car le recuit consomme la moitié du budget et
  la construction le reste.

### 3.4 Bornes inférieures et écart à l'optimum

| Contraintes | Écart prouvé (meilleure borne → meilleur connu) |
|---|---|
| standard | 7,1 à 14,8 % (4,1 % pour `base-n20-g2-std` après 600 s) |
| ravitaillement, mêmes itinéraires | 10 à 15 % |
| pique-nique | 15,5 à 17,7 % |

- **L'écart reste stable avec le budget** : la borne progresse peu de 8 à 120 s (exemple : `base-n50-g4-std`, 2 440 CHF
  à 120 s pour un meilleur connu de 2 728 CHF).
- **C'est une faiblesse de la relaxation, pas un défaut du recuit.**
  - Le coût est dominé par les temps de vol à vide et les redémarrages ; ils dépendent de l'ordre de service, que la
    relaxation linéaire du circuit borne mal.
  - B prouve que, pour ses séquences, le recuit a déjà l'ordonnancement optimal (106 cas sur 119 OPTIMAL).
  - Ni C, ni D, ni 120 s de calcul ne trouvent mieux que le recuit, sauf de 0 à 1,3 %.
- **On ne peut donc pas conclure à l'optimalité**, mais rien n'indique un écart réel de plus de 1 à 2 %.

### 3.5 Contraintes ajoutées progressivement

| Niveau | Recuit (A) | CP-SAT seul (C) | Hybrides |
|---|---|---|---|
| `fuel` | toujours conforme | 0 sur 9 à 2 s, 2 sur 9 à 30 s | B égal à A (sauf un gain à 2 s) ; D égal ou perd jusqu'à 0,3 % (moitié du temps de recuit) |
| `same` | — | 3 à 7 sur 9 | B gagne +0,12 à +0,19 % ; D égal ou mieux (+0,12 % à 30 s) |
| `picnic`, 3 groupes | conforme | 0 à 4 sur 6 | tous égaux à A |
| `picnic`, 4 groupes | **jamais** conforme : attente au fond de 23 à 32 min > 20 min, ou pique-nique trop tard (13 h 03 > 12 h 30) | — | **B à 8 s** : 2 plannings conformes à 3 096 CHF, OPTIMAL pour les séquences du recuit (c'est le ré-ordonnancement du service qui rend la journée faisable). **D à 30 s** : 1 planning conforme à 3 010 CHF (attente clients 213 min au total, chaque attente dans les tolérances du vérificateur) |

Ce dernier cas est le seul où CP-SAT change le résultat pour l'utilisateur : l'application affiche aujourd'hui un
planning non conforme alors qu'un planning conforme existe. Le README signale une infaisabilité semblable sur l'instance
de référence. Ce résultat montre qu'elle peut venir du recuit et non du problème, et qu'il faut la revérifier.

### 3.6 Budgets longs

**120 s**, 3 scénarios × 3 répétitions :
- A, B et D donnent exactement les mêmes coûts : 2 728, 2 728 et 2 824 CHF.
- B prouve l'optimalité pour ses séquences dans tous les cas.
- C ne rend que 4 plannings conformes sur 9, à 8,6 % de plus en moyenne.

**600 s**, D seul, 1 répétition (300 s de recuit, puis environ 300 s de CP-SAT) :

| Scénario | Recuit seul (300 s) | Après CP-SAT | Borne à 30 s → 600 s | Écart prouvé |
|---|---|---|---|---|
| `base-n20-g2-std` | 1 417,2 | **1 398,4** (−1,3 %) | 1 244 → 1 340 | 4,1 % |
| `base-n20-g3-std` | 2 106,8 | 2 106,8 | 1 894 → 1 894 | 10,1 % |
| `base-n20-g4-std` | 2 728,0 | 2 728,0 | 2 454 → 2 454 | 10,0 % |

- **Le piège du recuit est confirmé** : même avec 300 s, il reste à 1 417,2 CHF sur `base-n20-g2-std`. CP-SAT retrouve
  le planning à 1 398,4 CHF déjà obtenu une fois par C en 30 s.
- **Avec 3 et 4 groupes, les bornes n'ont pas bougé d'un franc entre 30 et 600 s** : la relaxation plafonne. Aucun
  meilleur planning n'est trouvé ; le planning du recuit reste le meilleur connu.
- **Optimalité** : sur ces instances de 20 descentes, CP-SAT ne prouve donc l'optimalité de rien. Il faudrait d'autres
  formulations (coupes, décomposition) pour savoir si les 10 % restants sont réels ; les résultats de toutes les
  méthodes suggèrent que non.

## 4. Analyse

1. **Pourquoi CP-SAT seul échoue.**
   - Le problème mêle trois niveaux : sélection des descentes, ordre par groupe, ordre de service de l'hélicoptère.
   - Les horaires sont fortement couplés : l'attente au fond est limitée à 20 min, avec dénivelé cible, fenêtre de 9 h à
     15 h et exclusivité des descentes.
   - Un circuit sur environ 2 n + 2 G nœuds avec des fenêtres de temps serrées est mal servi par la propagation et la
     relaxation linéaire. CP-SAT passe l'essentiel du temps à chercher une première solution faisable, qu'il ne trouve
     pas avec 4 groupes en 30 s.
   - Le recuit, lui, part d'un décodage glouton qui est faisable par construction.
2. **Pourquoi l'indice du recuit (D) apporte peu.** CP-SAT reprend bien la solution indiquée : `hint_ok` vaut 225 sur
   225. Mais sa recherche locale (LNS) autour de cette solution n'améliore que rarement un planning déjà très bon, et
   chaque seconde donnée à CP-SAT est retirée au recuit. Avec un budget court, cet arbitrage est perdant.
3. **Pourquoi B est le plus utile des hybrides.** Le sous-problème à séquences fixées est petit. CP-SAT le résout
   souvent à l'optimum en moins d'une seconde, et c'est exactement la partie (ordonnancement du service) où le décodage
   glouton du recuit peut se tromper. Le recuit est cependant déjà optimal sur ce sous-problème dans 89 % des cas
   prouvés.
4. **Robustesse.** Le recuit est très stable : les trois répétitions donnent le même coût dans 15 scénarios sur 23 à
   2 s, et dans 20 à 21 sur 23 à 8 et 30 s. CP-SAT est plus variable selon la graine, surtout C.

## 5. Recommandation sur l'intégration

**Ne pas intégrer CP-SAT dans l'application maintenant.**

1. **Le gain est trop faible.** +0,02 à +0,05 % en moyenne et au plus environ 20 CHF par journée, avec un recuit qui
   donne déjà le meilleur planning connu dans 81 % des exécutions à 30 s (62 % à 2 s).
2. **Le coût technique est disproportionné.**
   - L'application est une PWA qui fonctionne hors ligne : le recuit tourne dans des Web Workers du navigateur.
   - CP-SAT n'a pas de version navigateur officielle. Il faudrait un service Python côté serveur ; les fonctions
     serverless de l'hébergement actuel sont limitées en durée et en ressources pour un calcul de 8 à 30 s sur
     4 threads.
   - Cela implique une dépendance réseau (perte du hors-ligne), un coût d'hébergement et une double maintenance du
     modèle : chaque évolution de `buildSchedule` ou de `validateSchedule` devrait être reportée dans le modèle CP-SAT.
   - Le banc lui-même l'illustre : il a fallu reproduire la règle d'attente, et 6 solutions sur 1 013 restent refusées
     par le vérificateur.
3. **Le précédent MILP.** L'expérience HiGHS (MILP), conservée uniquement pour les tests, avait déjà conduit à garder le
   recuit.

**Pistes à plus forte valeur, par ordre de priorité :**

1. **Faisabilité du cas le plus contraint.** Avec B, CP-SAT rend la journée conforme **avec les descentes et l'ordre
   par groupe choisis par le recuit**. Le défaut est donc dans le décodage glouton (ordre de service de l'hélicoptère,
   horaires, placement des pleins autour du pique-nique), pas dans la recherche des descentes. Il faut analyser les
   plannings conformes copiés dans `results/picnic_g4/` (`base-n20-g4-picnic_B_8_1.json` et `..._D_30_1.json`, champ `best_lifts`), puis ajouter au décodeur
   ou au recuit une règle ou un mouvement équivalent. C'est implémentable en JavaScript, sans dépendance.
2. **Un post-optimiseur d'ordonnancement en JavaScript** (équivalent de B) pour les petits cas à séquences fixées : il
   capterait l'essentiel des gains de B, jusqu'à 0,6 %. À n'envisager que si la piste 1 montre que le décodage glouton
   est en cause.
3. **Si une intégration CP-SAT est malgré tout souhaitée** : uniquement en option côté serveur, en mode B, déclenchée
   quand le recuit ne trouve aucun planning conforme (budget de 8 à 30 s). C'est le seul scénario mesuré où CP-SAT change
   le résultat pour l'utilisateur.

## 6. Limites

- **Un seul hélicoptère** et des sélections de 20 à 50 descentes. Les grandes instances (toute la carte, plusieurs
  hélicoptères) n'ont pas été testées ; CP-SAT y serait a priori encore moins compétitif.
- **Paramètres hors modèle CP-SAT** : `clientWaitPenalty`, arrêt à la base, plein moteur allumé et « groupe de tête »
  ne sont pas modélisés, mais aucun n'est actif dans les scénarios testés (`DEFAULT_PARAMS`).
- **Bornes** : les bornes C/D supposent au plus 3 pleins et ne sont valables que pour le modèle CP-SAT. Les bornes de B
  ne valent que pour les séquences imposées et n'entrent pas dans l'écart à l'optimum.
- **Partage du budget** : la répartition entre recuit et CP-SAT est fixe (0,8 / 0,2 pour B, 0,5 / 0,5 pour D). D'autres
  répartitions n'ont pas été explorées ; les résultats à 120 s suggèrent que cela ne changerait pas la conclusion.
- **Matériel** : 4 vCPU partagés. Recuit (3 workers) et CP-SAT (4 workers) n'utilisent pas tout à fait la même
  puissance.

## 7. Reproduire

```sh
cd experiments/cpsat
pip install ortools            # 9.15
./run_all.sh                   # 2, 8, 30, 120 s ; reprise automatique (clés déjà présentes dans results/runs.jsonl)
python3 bench.py --plan deep --methods D --reps 1   # 600 s
python3 report.py              # results/RAPPORT_DONNEES.md, results/summary.json
python3 check_hint.py          # le planning du recuit est accepté par le modèle avec le même coût
```

| Fichier | Rôle |
|---|---|
| `scenarios.mjs` | scénarios et export pour CP-SAT |
| `sa_run.mjs`, `sa_worker.mjs`, `sa_probe_model.mjs` | méthode A |
| `cpsat_model.py` | modèle CP-SAT |
| `bench.py` | orchestration de B, C et D |
| `metrics.mjs`, `validate_lifts.mjs` | validation par le vérificateur de l'application |
