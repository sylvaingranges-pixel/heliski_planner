# Sélection d'itinéraires : la règle des guides, formalisée

Règle appliquée aujourd'hui à la main : **prendre les itinéraires au plus grand dénivelé (« les plus longs »), et enchaîner ceux dont le fond de
l'un est très près du sommet de l'autre** (souvent en remontant une vallée). « Long » s'entend ici toujours en **dénivelé** : le but est de minimiser le coût
hélico pour un dénivelé imposé par groupe. Ce document la met en équations, la compare
à ce que fait déjà le solveur et donne les résultats mesurés quand on l'utilise comme présélection avant le solveur.

Prototype : `tools/preselect.mjs` (non branché sur l'application). Banc : `node tools/bench_preselect.mjs [ms] [rép.] [élarg.]`.

## 1. Données

| Symbole | Signification | Défaut |
|---|---|---|
| $h_r$ | dénivelé de l'itinéraire $r$ | |
| $T_r,\ F_r,\ B$ | sommet, fond de $r$, base | |
| $M_{pr}=\tau(F_p\to T_r)$ | **matrice fond → sommet** : temps de vol chargé pour enchaîner $p$ puis $r$ | |
| $\tau(B\to T_r),\ \tau(F_r\to B)$ | premier vol du matin, dernier vol du soir | |
| $\tau(T_r\to F_r)$ | vol à vide de l'hélico qui va reprendre le groupe au fond de $r$ | |
| $c_{rot}=c_s(\delta_c+\delta_d)$ | coût fixe d'une rotation (chargement + déchargement moteur allumé) | 8 × 12 = **96 CHF** |
| $c_v$ | vol | **20 CHF/min** |
| $Q_g$ | dénivelé du jour du groupe $g$ | 2 000 / 2 400 / 3 000 / 2 500 m |

Toutes ces grandeurs sont déjà calculées par `buildInstance` (`inst.tau`, tous nœuds × tous nœuds).

## 2. Le compromis « grand dénivelé » ↔ « proche » en un seul chiffre : le coût au mètre

Chaque descente $r$ prise après $p$ coûte une rotation : 

$$\kappa(p\to r)=\frac{c_{rot}+c_v\,\big(M_{pr}+\tau(T_r\to F_r)\big)}{h_r}\quad[\text{CHF par m de dénivelé}]$$

- **Le dénivelé** amortit le coût fixe $c_{rot}$ (et le décollage + approche, 1 min par vol) ;
- **la proximité** réduit la partie variable $c_v M_{pr}$.

Pas besoin de poids arbitraire entre les deux : le compromis est fixé par les tarifs. Avec les valeurs par défaut et une
rotation typique de 5 min de vol (≈ 196 CHF), un itinéraire de 1 000 m coûte ≈ 0,20 CHF/m.
**Taux d'échange** : un vol plus long de $\Delta\tau$ est compensé si

$$\frac{\Delta h}{h}\ \ge\ \frac{c_v\,\Delta\tau}{c_{rot}+c_v\,\tau}\qquad\text{soit ici : 1 min de vol en plus ≈ +10 % de dénivelé (≈ +100 m sur 1 000 m).}$$

Le coût fixe (96 CHF) et le vol (≈ 100 CHF) pèsent autant l'un que l'autre : la règle des guides, qui joue sur les deux,
est donc bien fondée. Remplacer deux descentes de 500 m par une de 1 000 m économise une rotation entière (~200 CHF).

## 3. Chaînes par groupe

Pour un groupe d'objectif $Q$, une chaîne $B\to r_1\to\dots\to r_k\to B$ sans répétition coûte

$$C(r_1..r_k)=\sum_{i=1}^{k}\Big[c_{rot}+c_v\big(\tau(F_{r_{i-1}}\to T_{r_i})+\tau(T_{r_i}\to F_{r_i})\big)\Big]+c_{rot}+c_v\,\tau(F_{r_k}\to B),\quad F_{r_0}=B$$

$$\min C \quad\text{s.c.}\quad \sum_i h_{r_i}\ge Q .$$

C'est un petit problème de plus court chemin à ressource (proche de l'*orienteering*). Les chaînes sont courtes
(2 à 4 descentes) : une **recherche en faisceau** suffit (départ depuis tous les itinéraires ouverts, puis les 15
sommets les plus proches du fond courant — `inst.nearTop`, c'est-à-dire la matrice $M$ triée —, faisceau de 4 000,
priorité = coût par mètre). Sur les 450 itinéraires HottiMap : **0,2 à 0,4 s** pour les 4 objectifs.

**Réservoir** : union des $M=15$ meilleures chaînes distinctes de chaque objectif → 29 à 45 itinéraires selon les
itinéraires ouverts. Le solveur fin (recuit + décodeur) travaille ensuite uniquement sur ce réservoir.

Exemple (450 ouverts) : les meilleures chaînes s'appuient toutes sur D176 (1 646 m, secteur Avusor, à 4 km de la base),
p. ex. 2 000 m : D199 → D176 (528 CHF) ; 3 000 m : D233 → D229 → D176 (718 CHF).

## 4. Ce que fait déjà le solveur

| Élément de la règle | Dans le solveur actuel |
|---|---|
| Matrice fond → sommet | **Oui** : `inst.tau` (tous les nœuds) et `inst.nearTop[fond]` = itinéraires triés par temps de vol depuis ce fond. |
| « Grand dénivelé et proche » | **Oui, implicitement** : la solution de départ enchaîne, pour chaque groupe, l'itinéraire de meilleur ratio $h_r/(c_v\tau+c_{rot})$ depuis la position courante — exactement la règle, version gloutonne. Les mouvements du recuit (insérer, remplacer) tirent 75 % du temps parmi les 12 sommets les plus proches du fond précédent. |
| Compromis chiffré | **Oui, en mieux** : le décodeur calcule le coût exact (vols à vide entre groupes, attente au fond, exclusivité, pleins, arrêts moteur), et non une estimation. |
| Sélection préalable | **Non, a priori**. Mais **oui, a posteriori** : la phase 2 (Rapide / Moyen / Max) ne cherche plus que parmi les itinéraires des 20 meilleurs plannings de la phase 1 — c'est une sélection, faite à partir des coûts réels. |

## 5. Résultats mesurés

`tools/bench_preselect.mjs` : orchestration de l'application (phase 1 : 3 chaînes sur 60 % du temps, phase 2 : 3 chaînes
sur les itinéraires des 20 meilleurs), paramètres et groupes par défaut, 6 répétitions, coût hélico en CHF : moyenne [min–max].

| Itinéraires ouverts | Durée | Solveur actuel | Avec présélection par chaînes |
|---|---|---|---|
| 450 | 2 s | 2 840 [2 817–2 862] | 2 845 [2 826–2 860] (38 itin.) |
| 450 | 0,4 s | **2 835** [2 828–2 850] | 2 865 [2 860–2 876] |
| 449 (D176 fermé) | 2 s | 3 242 [3 221–3 278] | **3 223** [3 221–3 226] (45 itin.) |
| 449 (D176 fermé) | 0,4 s | 3 234 [3 224–3 272] | **3 224** [3 213–3 232] |
| secteurs 1, 2, 6 (223) | 2 s | 3 655 [3 649–3 663] | 3 657 [3 653–3 670] (29 itin.) |
| secteurs 1, 2, 6 (223) | 0,4 s | 3 674 [3 653–3 725] | **3 654** [3 649–3 656] |
| secteurs 3, 4, 5 (172) | 2 s | **2 817** [2 745–2 840] | 2 858 [2 826–2 870] (36 itin.) |
| secteurs 3, 4, 5 (172) | 0,4 s | **2 833** [2 828–2 841] | 2 861 [2 848–2 870] |

Réservoir élargi (+ les 6 sommets les plus proches du fond de chaque itinéraire retenu, 45 à 75 itinéraires), 0,4 s :
2 865 / 3 229 / 3 659 / 2 850 — même tableau.

Lecture :
- **Écarts de ±1 %** dans un sens ou dans l'autre. La présélection rend souvent les résultats **plus réguliers** (fourchette
  de 5 à 20 CHF au lieu de 50 à 70 dans trois cas sur huit) mais **coûte jusqu'à 1,5 %** quand elle écarte les itinéraires du meilleur planning.
- Le solveur actuel n'a pas de difficulté à 450 itinéraires : 0,4 s suffit pour être au niveau de 2 s.
- Une grappe « compacte » (moyenne des distances dans la sélection) donne bien pire (3 270–3 430 CHF sur 450 ouverts) :
  elle écarte D176, isolé mais au plus grand dénivelé du jeu (1 646 m), que 3 ou 4 groupes skient dans les meilleurs plannings.

## 6. Pourquoi la sélection seule ne suffit pas : ce que la chaîne ne voit pas

La somme des meilleures chaînes (528 + 550 + 718 + 568 ≈ 2 360 CHF) est ~17 % sous le coût réel (~2 840) : l'écart vient
de l'interaction des groupes autour d'**un seul hélico**, invisible groupe par groupe :
- **vols à vide entre groupes** : après une dépose en $T_r$, l'hélico va chercher un *autre* groupe en $F_q$ ;
  c'est la matrice sommet → fond *entre itinéraires différents* qui compte, pas seulement $M$ ;
- **attente au fond (≤ 20 min)** : avec 4 groupes, l'hélico fait ~4 rotations (~70 min) pendant qu'un groupe skie ;
  une descente à grand dénivelé (D176 : 1 646 m, 51 min de ski) laisse le temps de servir les autres — un avantage du dénivelé que le
  coût au mètre ne compte pas ;
- **exclusivité** (un groupe à la fois sur une descente) et itinéraire partagé : plusieurs groupes sur le même itinéraire à grand
  dénivelé doivent être décalés ;
- **pleins** (autonomie 60 min) : chaque plein ramène à la base, la distance base ↔ secteur pèse ;
- **granularité des objectifs** : 2 400 m = 1 646 + 767 ou 1 038 + 1 520 ; la meilleure combinaison dépend des autres groupes.

C'est pour cela qu'une présélection *a priori* peut écarter le bon itinéraire, et que le solveur actuel la fait plutôt
*a posteriori* (phase 2), sur coûts réels.

## 7. Conclusion et pistes

- La règle des guides est **juste** et se formalise simplement : coût au mètre $\kappa$ (§ 2), chaînes par groupe (§ 3).
  Le solveur l'applique déjà implicitement (matrice fond → sommet, départ glouton, voisinages, phase 2).
- Comme **filtre obligatoire** avant l'optimisation, elle n'améliore pas le coût sur le jeu HottiMap (±1 %) : elle
  rend le calcul plus régulier, parfois un peu moins bon.
- Elle est en revanche utile comme :
  1. **aide à la décision pour le guide** : liste classée des meilleures chaînes par groupe (CHF/1 000 m, temps de vol
     fond → sommet), pour choisir les *descentes du jour* ou comprendre un planning ;
  2. **départ du recuit** : chaînes servant de solutions initiales, sans restreindre la recherche ;
  3. **réservoir pour les calculs très courts** (ré-optimisation en exploitation, ~1 s) ou les jeux beaucoup plus gros,
     où elle réduit la dispersion.
