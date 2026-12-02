# Heliski Planner — version production, un seul hélicoptère

Application web installable (PWA) pour **minimiser le coût de l'hélicoptère** d'une activité d'héliski,
sous contrainte de dénivelé vendu aux clients (forfaits).

Cette branche est la version simplifiée pour l'utilisateur, **avec un seul hélicoptère** : la coordination de plusieurs
hélicos (choix de l'hélico de la tablette, hélicos qui « suivent le plan » ou en saisie manuelle, flottes de 1 à H dans
le solveur) a été retirée. La branche `main` reste le banc d'essai des solveurs
(MILP HiGHS dans le navigateur, NEOS / COPT, onglet *Formulation*).

- **Sélecteur de solveur** (carte *Résolution*, en tête) : pour comparer les moteurs l'un après l'autre dans l'application.
  *Recuit simulé (actuel)*, décrit ci-dessous, et *A2 unifié* (branche `feat/solver-a2-unified` : représentation directe
  de la tournée, ALNS + VND, recalage exact des horaires, archive CVT-MAP-Elites, variantes Pareto + replis sectoriels).
  Le choix est mémorisé et vaut aussi pour la ré-optimisation de l'exploitation ; chaque calcul est étiqueté du nom du
  solveur dans l'onglet *Comparaison*. Chaque solveur vit dans son dossier `js/solvers/<id>/`, derrière le registre
  `js/solvers/index.js` : l'application, l'exploitation et le simulateur n'en connaissent aucun en particulier. Ajouter,
  comparer (`node tools/bench_suite.mjs --solver=<id>`) ou supprimer un solveur : `js/solvers/README.md`.
- **Résolution** (recuit) : l'heuristique (recuit simulé + décodeur événementiel, en parallèle sur plusieurs cœurs),
  avec trois niveaux d'effort : **Rapide (~2 s)**, **Moyen (~4 s)**, **Max (~8 s)**, durées tenues aussi sur une tablette
  lente (le calcul suit l'horloge : un appareil plus lent fait moins d'évaluations, pas plus long). Recherche en phases,
  une chaîne de recuit par cœur (au moins 3 par phase) : la 1re phase explore toutes les descentes du jour ; la suivante
  ne cherche que parmi les descentes des 20 meilleurs plannings trouvés, chaque chaîne partant de l'un d'eux (Max :
  3 phases, la dernière sur les 8 meilleurs). Le calcul peut être arrêté (bouton *Optimiser* pendant le calcul) : la
  meilleure solution déjà trouvée est conservée.
  Le décodeur fait servir par l'hélico, à chaque étape, le groupe le plus intéressant (début du chargement, priorité,
  coût marginal, urgence de l'attente client) ; le recuit choisit les descentes de chaque groupe et ces poids.
- **Variantes** : chaque chaîne garde une archive d'élite (10 plannings faisables de coût ≤ meilleur + tolérance, deux à
  deux différents) ; à la fin, une sélection max-min parmi toutes les archives propose jusqu'à 8 plannings de coût proche
  mais réellement différents — descentes choisies (Jaccard sur les couples groupe × descente) et forme du planning
  (attente au départ du matin, attente au fond, ordre de service, heures de fin ; `planDistance` dans `js/model.js`).
  On les fait défiler dans le panneau *Variantes* de la barre latérale, à côté de la carte et du planning qui suivent
  (◀ ▶, flèches du clavier, liste, ou onglet *Comparaison*) ; *Démarrer la
  journée* part de la variante affichée. Écart de coût toléré (max(3 %, CHF 100)), nombre de variantes et poids
  descentes / planning se règlent dans l'onglet *Paramètres* (carte *Variantes*).
- **Jeu de base : itinéraires HottiMap** : `data/base-dataset.json`, les 450 itinéraires de descente du dépôt
  [HottiMap](https://github.com/sylvaingranges-pixel/hottimap) (Kaçkar, 9 secteurs), base fixe en **40.9530456, 41.0978455**
  (1 201 m). Il est chargé au premier lancement, toujours identique, disponible hors ligne. Plus aucune génération
  automatique de descentes. Dans l'onglet *Itinéraires* : importer un autre jeu JSON, puis **Revenir au jeu de base** d'un
  clic. Le jeu importé est mémorisé dans le navigateur ; le jeu de base n'est jamais modifié.
- **Descentes du jour** : sous-ensemble des descentes réalisables aujourd'hui. Sur la carte, mode *Sélection d'itinéraires*
  (clic, rectangle ou lasso) ; dans l'onglet *Itinéraires*, filtres altitude du sommet / du fond, dénivelé min., difficulté,
  secteur HottiMap.
- **Onglets** : *Planification* (résolution, descentes du jour, groupes, journée : horaires et attente des clients),
  *Itinéraires* (jeu de descentes, filtres, import / export), *Paramètres* (paramètres de base de l'hélicoptère :
  tarifs vol / standby, démarrage moteur, standby max, chargement / déchargement, vitesse, montée, décollage + approche,
  autonomie, durée du plein, arrêts moteur autorisés), *Exploitation*.
- **Ravitaillement (plein)** en cours de journée : un seul paramètre, l'**autonomie** (minutes de vol au plus entre deux
  pleins, retour à la base compris ; 0 = illimitée), avec la durée du plein et moteur coupé (redémarrage payant) ou
  allumé (tarif standby), dans *Paramètres*. L'optimisation ajoute les pleins où elle veut, du moment qu'aucun bloc de vol
  sans plein ne dépasse l'autonomie. Le plein se fait à la base, hélico vide : typiquement en allant rechercher un groupe,
  avant qu'il embarque (vol vers la base, plein, puis vers le point de reprise), ou quand l'hélico passe par la base.
  Le décodeur l'impose avant toute rotation qui sortirait de l'autonomie, et peut l'avancer quand c'est intéressant
  (bonus réglé par le recuit, d'autant plus fort que le réservoir est entamé). Le vérificateur contrôle l'autonomie,
  la base, l'hélico vide et la durée ; carte *Pleins* dans les indicateurs, segment turquoise dans le planning, ligne ⛽
  dans le journal. Le départ du matin se fait plein fait.
- **Arrêt moteur** à chaque dépose / reprise (option, active par défaut) et / ou à la base : l'attente moteur coupé est
  gratuite mais chaque redémarrage coûte le prix d'un démarrage ; l'heuristique ne coupe que si c'est moins cher que le
  standby ou le vol d'attente, et le vérificateur le contrôle.
- **Contraintes** (onglet *Planification*, carte *Contraintes* : toutes les cases à cocher au même endroit) :
  *Une descente = un seul groupe à la fois* (active par défaut), puis les contraintes entre groupes, désactivées par défaut :
  - **Skier les mêmes itinéraires les uns après les autres** : tous les groupes skient la même liste d'itinéraires, dans
    le même ordre ; un groupe à l'objectif plus élevé en skie un ou plusieurs de plus, en fin de liste. Le recuit
    travaille alors sur la liste commune (`sol.common`) ; chaque groupe skie le début de la liste qu'il lui faut pour
    son objectif (`convoySeqs` dans `js/plan.js`). L'ordre de passage des groupes sur chaque itinéraire reste libre.
    Les groupes se suivent de quelques minutes : *Une descente = un seul groupe à la fois* est alors sans effet (grisé) —
    avec un seul hélico, deux déposes au même sommet sont de toute façon séparées d'au moins une rotation (≥ 12 min).
  - **Toujours le même groupe en premier sur un nouvel itinéraire** (avec la précédente), groupe au choix (typiquement
    celui du lead guide) : il skie toute la liste, et le décodeur ne dépose un autre groupe au sommet d'un itinéraire
    qu'une fois ce groupe déposé dessus.
  - **Pique-nique commun** : heure approximative, tolérance ± et durée. Tous les groupes se rejoignent au fond d'un même
    itinéraire (choisi par l'optimisation, `sol.pkRun` ; l'exclusivité des descentes ne s'y applique pas) : chacun y arrive dans la fenêtre heure ± tolérance (dépose
    retardée au besoin), attend les autres, puis le pique-nique dure au moins la durée indiquée une fois le dernier
    arrivé ; l'hélico est libre pendant ce temps (moteur coupé, plein…). Ensuite il reprend les groupes un par un :
    l'attente au fond tolérée après le pique-nique est allongée de l'écart entre la première et la dernière arrivée.
    Segment vert *Pique-nique* dans le planning, carte *Pique-nique* dans les indicateurs.
  - Vérifiées par le vérificateur indépendant ; en exploitation, la suite de la journée les respecte aussi (itinéraires
    déjà ouverts que les groupes en retard doivent encore skier, groupe de tête, groupes déjà arrivés au pique-nique ;
    le pique-nique est considéré fait dès qu'un groupe en est reparti).
  - **À savoir** (ancien jeu de Le Châble, 4 groupes, un seul hélico) : quand les groupes se suivent, l'hélico fait un tour de
    4 rotations (~70 min) pendant qu'un groupe skie ~25 min ; chaque groupe attend donc ~40 min au fond, au-delà de
    l'attente max par défaut (20 min). Avec *mêmes itinéraires* seuls, l'optimisation s'en sort en échelonnant les
    départs du matin (attente à la base, non limitée) : faisable, ~CHF 3 550 au lieu de ~3 400 (~3 850 avec groupe de
    tête). Le pique-nique seul est faisable (~CHF 3 650). Les trois ensemble obligent à regrouper tout le monde : il faut
    relever l'attente max au fond (~60 min), et avec 45 min de pique-nique la journée 9 h – 15 h est trop courte de
    ~15 min (faisable jusqu'à 15 h 30 : ~CHF 3 900). Les contraintes non tenues sont signalées (vérificateur, alertes de
    l'exploitation).
- **Vérification indépendante** de chaque planning (continuité, durées de vol, standby ≤ 5 min, chargement 6 min,
  dénivelé, fenêtre horaire, exclusivité des descentes, pleins, recalcul du coût).
- Carte des descentes (animation de la journée), diagramme de Gantt hélico / groupes, contrôles, groupes, journal des rotations, comparaison.

## Exploitation : la journée en cours (onglet *Exploitation*)

Pour le pilote, sur une tablette en paysage, entièrement tactile, dans l'unique hélicoptère. Déroulement : la veille, le
guide prépare le plan (onglet *Planification*) et l'enregistre ; le lendemain, le pilote charge ce plan enregistré et
l'exécute.

- **Plans enregistrés** : *💾 Enregistrer le plan* (au-dessus de la carte, onglet *Planification*) range le plan affiché,
  sous un nom, dans une liste partagée tenue sur Netlify (Netlify Blobs, fonction `/api/plans` ; un nom déjà pris est
  remplacé). L'écran de départ de l'exploitation les liste, les plus récents en haut ; on sélectionne le plan du jour
  (suppression possible) et on démarre. Démarrer arrête d'abord entièrement toute journée précédente (horloge, calculs
  en arrière-plan, GPS, questions en attente).
- **Modes** : *Vol réel* (heure réelle, GPS de la tablette) ou *Simulation* (horloge accélérée ×1 à ×60, mise en pause
  pendant chaque question au pilote ; l'hélico suit le plan et les mêmes questions sont posées qu'en vol).
- **Arrêts** : embarquer et débarquer ne sont proposés **que l'hélico posé** (GPS : à l'arrêt 20 s, et altitude GPS
  proche de celle du terrain quand elle est connue — point connu ou itinéraire tracé ; simulation : entre deux vols).
  En vol, seule la destination du groupe à bord peut être changée. À chaque arrêt, l'app suggère l'action :
  hélico plein → **Débarquer** le groupe ; vide, là où un groupe est attendu par le plan → **Embarquer** ce groupe
  (en vert ; les autres groupes présents ensuite). « Ne rien faire » est toujours possible.
- **Dépose en montagne** : l'app demande le **lieu de reprise** (fond d'un itinéraire qui part de ce sommet — la
  position de l'hélico fait foi, pas de saut vers un autre sommet ; hors sommet connu : ceux du sommet le plus proche ;
  le prévu en premier, en vert, les itinéraires fermés grisés et inactifs) et, si le guide l'annonce, le **temps de
  descente** (prévu, −10 … +20 min) → heure de reprise au fond. À la base : fin de journée, pause, ou reste à bord.
- **GPS** : décollage (vitesse > 12 m/s) et atterrissage détectés. Au décollage à vide d'un point de reprise sans
  réponse du pilote, le groupe attendu est embarqué d'office (bandeau « Corriger »).
- **Sans saut de l'hélico** : un changement de destination en vol repart de la position de l'hélico au moment de la
  demande (temps de vol recalculé depuis ce point, sans décollage) ; en vol à vide, un passage base demandé ou un nouveau
  plan fait changer de cap là où il est (la suite est planifiée depuis cette position, pas depuis le prochain arrêt).
- **Itinéraire fermé en vol** (vu depuis l'hélico) : si c'est la destination du groupe à bord, le groupe est replanifié
  depuis la position actuelle de l'hélico (sans nouveau chargement) ; chaque itinéraire ouvert est essayé comme nouvelle
  destination avec la suite du plan, la meilleure est **saisie d'office** (le vol repart de la position actuelle) et
  annoncée au pilote (bandeau orange, encadré « Nouvelle destination » sur la carte de l'hélico, ⇄ pour en choisir une
  autre). Jusqu'à la dépose, la ré-optimisation peut encore la changer (seuil de stabilité) ; une destination choisie
  par le pilote reste fixe.
- **Saisie manuelle** (gros boutons sur la carte de l'hélico) : *Embarquer* / *Débarquer* (posé), *Destination*,
  ⛽ *Passer par la base*, et ↶ *Annuler*.
- **Réglages en cours de journée** (toucher un groupe) : retard / avance d'un groupe qui skie (±5 min sur sa carte,
  ±10/15 dans ses actions), itinéraire en cours corrigé, **passage du groupe à la base** dans x min pour y min (repas,
  client à déposer… : le plan le ramène à temps puis le reprend après la pause), **descente suivante imposée** (aussi
  en touchant un itinéraire sur la carte ; une descente déjà skiée dans la journée peut être imposée à nouveau, ↺ en fin
  de liste : sur demande seulement, le plan ne la propose jamais de lui-même), objectif de dénivelé, fin de journée d'un groupe ; **itinéraires ouverts /
  fermés** (mode ✎ sur la carte) ; **passer par la base** (hélico) dans un délai donné pour une durée donnée.
- **Pleins** : les pleins planifiés sont dans le programme (⛽ *Plein à la base*) ; la carte de l'hélico affiche les
  minutes de vol depuis le dernier plein (temps en l'air entre décollages / atterrissages GPS, sinon durées des trajets du
  journal) et l'heure du prochain plein. Simulation : l'hélico fait le plein prévu ; GPS : le plein commence à
  l'atterrissage à la base quand il est prévu avant la prochaine reprise (ou bouton *⛽ Plein maintenant*). Tout arrêt
  base remet le compteur à zéro ; la suite est replanifiée avec l'autonomie restante.
- **Recalcul** : à chaque changement, le reste de la journée est re-décodé immédiatement depuis l'état réel
  (positions, horaires réels de dépose / reprise, dénivelé déjà fait, descentes déjà skiées et en cours), puis ré-optimisé
  en arrière-plan (recuit, ~1 s par cœur) **en partant du plan en cours** ; toutes les contraintes restent
  (objectifs, descentes du jour, une descente par groupe et par jour, exclusivité, attente max, fin de journée, passages base de l'hélico et des groupes, pleins).
  Le passé n'est jamais recalculé. **Stabilité** : chaque modification du plan précédent coûte un seuil (CHF 60 par défaut,
  réglable) ; un nouveau plan n'est adopté que s'il fait gagner davantage. Ré-optimisation aussi toutes les 5 min d'horloge.
- **Affichage** : seule la suite est affichée — carte (descentes à venir par groupe, numérotées ; trajets de l'heure qui
  vient, étapes de reprise numérotées ; positions des groupes et de l'hélico), planning de la suite, programme de l'hélico,
  cartes des groupes (dénivelé fait / prévu, état, suite), **toujours visibles en bandeau sous la carte**. Bouton
  ✈ *Vols à vide* (programme) : affiche aussi les vols à vide (vers la prochaine reprise, vers la base) et les vols
  d'attente, avec leur durée (préférence mémorisée sur la tablette). Bouton 〰 : trace passée de l'hélico (GPS, ou déduite du journal).
- **Coût du jour** (sous la carte de l'hélico) : coût du plan du matin → coût de la solution en cours (réel de la partie
  écoulée + estimation de la suite selon le plan en cours) et l'écart, pour voir ce qu'ont coûté les imprévus et les
  changements. Même modèle de coût que la planification (vol, moteur allumé au sol, démarrages) : rotations réellement
  faites d'après le journal, aux temps de vol du modèle, puis la suite planifiée.
- Une journée en cours enregistrée par une version précédente à plusieurs hélicos n'est pas reprise (format différent).
- La journée (journal des événements, réglages, trace) est mémorisée sur la tablette : elle reprend après une fermeture
  de l'app. Menu ⋯ : journal, export JSON, fin de journée.

## Lancer

Aucune compilation : c'est un site statique, plus deux fonctions Netlify (relais NEOS, plans enregistrés). Seule
dépendance : `@netlify/blobs`, pour la fonction des plans sur Netlify (installée par Netlify au déploiement).

```sh
npm start                        # = node tools/dev_server.mjs 8080 (statique + relais NEOS + plans enregistrés dans .netlify/plans-dev/)
# puis ouvrir http://localhost:8080 et « Installer l'app » (Chrome / Edge / Safari « Sur l'écran d'accueil »)
```

Pour l'installer sur un téléphone, il suffit de publier le dossier sur un hébergement HTTPS statique
(GitHub Pages, Netlify…). L'app fonctionne ensuite hors ligne (service worker, HiGHS inclus).

Tests : `npm test` (Node ≥ 20). Les modules MILP / NEOS (`js/milp.js`, `js/neos.js`, `lib/highs/`) ne sont plus utilisés
par l'interface ni mis en cache par le service worker ; ils restent dans le dépôt pour les tests (contrôle de l'heuristique
contre le MILP) et pour rester alignés avec `main`.

## Le jeu de base (itinéraires HottiMap)

Source : `public/data/runs.geojson` du dépôt HottiMap (import KML + analyse MNT de HottiMap). Réimport, par exemple
après des changements dans HottiMap :

```
git clone https://github.com/sylvaingranges-pixel/hottimap ../hottimap
node tools/import_hottimap.mjs ../hottimap/public/data/runs.geojson      # → data/base-dataset.json
```

Options : `--lat`, `--lon` (base, par défaut 40.9530456, 41.0978455), `--alt` (altitude de la base, 1 201 m : MNT
Terrarium au zoom 12, même source que HottiMap), `--name`, `--out`. Le fichier `runs.geojson` est celui du dépôt : les
modifications faites dans l'application HottiMap (base Netlify, `edited_at`) n'y figurent qu'une fois réexportées.

Pour chaque itinéraire :
- **tracé** : ligne principale (la plus longue, comme l'analyse MNT de HottiMap), orientée du haut vers le bas,
  simplifiée à 15 m, en km locaux (x = est, y = nord, origine = base) ; les variantes secondaires ne sont pas reprises ;
- **sommet / fond / dénivelé** : altitudes de l'analyse MNT de HottiMap (`elevation_top_m`, `elevation_bottom_m`) ;
- **difficulté** : pente max. tenue sur ~40 m (HottiMap) — ≤ 33° facile, ≤ 40° moyen, au-delà difficile
  (233 / 162 / 55 descentes) ;
- **durée de ski** d'un groupe guidé, arrêts compris : dénivelé / (44 − 4 × difficulté) m/min, au moins longueur /
  250 m/min (longs plats), au moins 3 min — à ajuster selon l'expérience du terrain ;
- conservés pour l'affichage et les filtres : secteur, exposition, pentes max. et moyenne, longueur, identifiant HottiMap ;
- ordre : par secteur puis par nom, codes D001 … D450.

Les itinéraires s'étendent jusqu'à ~65 km de la base (médiane ~17 km) : choisir les **descentes du jour** (carte,
filtres, secteurs) limite le calcul aux itinéraires réalistes du jour. Avec les 450 ouvertes et les paramètres par
défaut, l'optimisation trouve un planning faisable (Rapide : ~CHF 2 850, 13 rotations, 1 plein) sur les secteurs
proches de la base.

**Carte** : fond [OpenTopoMap](https://opentopomap.org). Les altitudes entrent dans les temps de vol (montée).

## Paramètres par défaut

Temps de vol = 1 min + max(distance / 180 km/h, montée / 400 m/min).
4 groupes (forfaits 10 000 m / 5 j, 12 000 m / 5 j, 15 000 m / 5 j, 10 000 m / 4 j → 2 000, 2 400, 3 000, 2 500 m/jour),
1 hélicoptère, 20.–/min en vol, 8.–/min en standby, 100.– par démarrage moteur, 6 + 6 min de chargement / déchargement,
standby ≤ 5 min, attente des clients au fond ≤ 20 min, 9 h – 15 h, autonomie 60 min de vol (plein de 8 min, moteur coupé).
L'hélico peut couper le moteur à chaque dépose / reprise (attente gratuite, redémarrage 100.–) : plus de vol d'attente ni de standby long.

| Résultat sur l'ancien jeu de Le Châble (50 descentes générées, aujourd'hui fixture de test `tests/fixtures/lechable-dataset.json` ; Node, même orchestration que le navigateur, 3 workers, moyenne de 10 calculs [min–max]) | Coût hélico |
|---|---|
| Rapide, autonomie 60 min | ~CHF 3 400 [3 378–3 435] (14 rotations, 1 plein, 4 démarrages, retour vers 14 h 15) |
| Moyen, autonomie 60 min | ~CHF 3 400 [3 378–3 435] |
| Max, autonomie 60 min | CHF 3 378 à chaque calcul |
| Sans ravitaillement (autonomie 0) : Rapide | ~CHF 3 250 [3 226–3 305] (14 rotations, 2 démarrages, retour vers 13 h 50) |
| Sans ravitaillement : Moyen | ~CHF 3 245 [3 226–3 274] |
| Sans ravitaillement : Max | CHF 3 226 à chaque calcul |
| Sans ravitaillement ni arrêt moteur à la dépose / reprise, Moyen | ~CHF 3 300 [3 270–3 320] (1 démarrage, ~7 min de standby) |

Sur ce jeu, la journée compte ~85 min de vol : avec une autonomie de 60 min, un plein est nécessaire (~CHF 150–200 :
détour par la base, 8 min de plein, redémarrage).

Constat : le coût étant facturé à la minute de vol, un second hélicoptère n'apportait presque rien au coût (mêmes
paramètres, ancienne version à 2 hélicos : ~CHF 3 320 en Moyen) — il servait surtout à réduire l'attente des clients,
au prix d'une coordination lourde en exploitation.
Les paramètres *Attente client (CHF/min)* et *Attente max au fond (min)* permettent d'arbitrer coût ↔ qualité de service.

## Structure


| Fichier | Rôle |
|---|---|
| `js/terrain.js` | géoréférencement : km locaux ↔ lat/lon (base = origine) |
| `js/data.js` | paramètres par défaut, générateur pseudo-aléatoire |
| `js/model.js` | instance, matrice des temps de vol, décodeur à un hélico (séquences → planning, y compris depuis un état de mi-journée : position GPS, passage base, descente imposée, stabilité), coût |
| `js/plan.js` | planning commun à tous les solveurs : mise en conformité avec les contraintes entre groupes (`shapeSol`), solution initiale |
| `js/variants.js` | sélection des variantes par défaut (max-min) |
| `js/solvers/index.js` | registre des solveurs : seul point d'entrée vers eux pour l'application, l'exploitation et le worker (contrat : `js/solvers/README.md`) |
| `js/solvers/sa/` | recuit simulé (pénalités adaptatives, mouvements qui gardent l'objectif de dénivelé, départ de secours) + descente locale, archive d'élite, orchestration en phases |
| `js/solvers/a2/` | A2 unifié : tournée directe, ALNS + VND, ExactTiming, CVT-MAP-Elites, variantes Pareto + replis sectoriels |
| `js/solver.worker.js`, `js/worker-pool.js` | worker générique (planification / exploitation, solveur choisi) et pool de workers persistants |
| `js/validate.js` | vérificateur indépendant des contraintes |
| `js/ops.js` | exploitation : journal des événements → état réel → instance « reste de la journée », adaptation du plan, déductions GPS, simulation (l'hélico suit le plan) |
| `js/ops-ui.js` | onglet *Exploitation* (tablette du pilote) : horloge, GPS, recalcul en arrière-plan, carte, programme, fenêtres tactiles |
| `js/plans.js`, `netlify/functions/plans.mjs` | plans enregistrés : liste partagée sur Netlify (Netlify Blobs) |
| `data/base-dataset.json` | jeu de base fixe : 450 itinéraires HottiMap, base Kaçkar |
| `tools/import_hottimap.mjs` | import des itinéraires HottiMap (`runs.geojson`) → jeu de base |
| `tests/synthetic.mjs`, `tests/fixtures/lechable-dataset.json` | jeux de test (synthétique, ancien jeu de Le Châble) : tests et bancs d'essai uniquement |
| `js/render.js`, `js/app.js` | carte, Gantt, interface |
| `js/milp.js`, `js/neos.js`, `lib/highs/`, `netlify/functions/neos.mjs` | MILP / NEOS (banc d'essai, branche `main`, ici restreint à 1 hélico, sans ravitaillement) : tests uniquement |
| `lib/leaflet/` | Leaflet 1.9.4 (licence BSD-2) |

Format d'import des descentes (onglet *Itinéraires*) :
`{ origin:{lat,lon}, base:{x,y,alt}, runs:[{code,name,top:{x,y,alt},bottom:{x,y,alt},vert,skiMin,path?}], timeMatrix? }`
(x, y en km depuis la base, x vers l'est, y vers le nord)
— `timeMatrix` (minutes, nœuds dans l'ordre base, sommets, fonds) remplace le calcul par distance si vous avez vos
propres temps de vol.
