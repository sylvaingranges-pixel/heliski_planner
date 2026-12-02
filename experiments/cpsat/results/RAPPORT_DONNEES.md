# Données du banc d’essai CP-SAT (générées par report.py)

127 exécutions, 15 scénarios. Gains appariés par répétition (même scénario, budget et graine). Écart à la meilleure borne = (coût − meilleure borne CP-SAT globale du scénario) / coût : majorant de l’écart à l’optimum.

## Synthèse

### Contraintes standard, toutes tailles

| Budget | Méthode | Conformes | Gain moyen vs A | Gagne / égal / perd vs A | Écart à la meilleure borne | Écart au meilleur connu | Temps réel | 1re solution valide | Solutions valides |
|---|---|---|---|---|---|---|---|---|---|
| 2 s | A recuit | 32/32 | +0.00 % | 0 / 32 / 0 | 17.9 % | 0.09 % | 2.04 s | 0.20 s | 38.0 |
| 2 s | B recuit + CP-SAT ordre/horaires | 32/32 | -0.06 % | 4 / 22 / 6 | 17.9 % | 0.15 % | 1.93 s | 0.20 s | 41.8 |
| 2 s | C CP-SAT seul | 12/32 | -45.08 % | 0 / 0 / 12 | 40.8 % | 45.08 % | 2.04 s | 0.92 s | 1.4 |
| 2 s | D CP-SAT + indice recuit | 31/31 | -0.17 % | 1 / 21 / 9 | 18.4 % | 0.26 % | 2.06 s | 0.21 s | 44.3 |

### Contraintes standard, 20 descentes

| Budget | Méthode | Conformes | Gain moyen vs A | Gagne / égal / perd vs A | Écart à la meilleure borne | Écart au meilleur connu | Temps réel | 1re solution valide | Solutions valides |
|---|---|---|---|---|---|---|---|---|---|
| 2 s | A recuit | 12/12 | +0.00 % | 0 / 12 / 0 | 11.3 % | 0.00 % | 2.05 s | 0.18 s | 35.5 |
| 2 s | B recuit + CP-SAT ordre/horaires | 12/12 | -0.01 % | 0 / 10 / 2 | 11.3 % | 0.01 % | 1.96 s | 0.19 s | 38.8 |
| 2 s | C CP-SAT seul | 5/12 | -26.66 % | 0 / 0 / 5 | 30.9 % | 26.66 % | 2.03 s | 0.71 s | 2.3 |
| 2 s | D CP-SAT + indice recuit | 11/11 | -0.23 % | 0 / 9 / 2 | 11.6 % | 0.23 % | 2.02 s | 0.19 s | 44.5 |

### Contraintes standard, 30 descentes

| Budget | Méthode | Conformes | Gain moyen vs A | Gagne / égal / perd vs A | Écart à la meilleure borne | Écart au meilleur connu | Temps réel | 1re solution valide | Solutions valides |
|---|---|---|---|---|---|---|---|---|---|
| 2 s | A recuit | 10/10 | +0.00 % | 0 / 10 / 0 | 22.4 % | 0.05 % | 2.05 s | 0.19 s | 36.2 |
| 2 s | B recuit + CP-SAT ordre/horaires | 10/10 | +0.01 % | 2 / 7 / 1 | 22.4 % | 0.04 % | 1.88 s | 0.19 s | 40.2 |
| 2 s | C CP-SAT seul | 5/10 | -56.16 % | 0 / 0 / 5 | 45.1 % | 56.16 % | 2.03 s | 1.15 s | 1.4 |
| 2 s | D CP-SAT + indice recuit | 10/10 | -0.24 % | 0 / 7 / 3 | 22.6 % | 0.30 % | 2.02 s | 0.21 s | 39.3 |

### Contraintes standard, 50 descentes

| Budget | Méthode | Conformes | Gain moyen vs A | Gagne / égal / perd vs A | Écart à la meilleure borne | Écart au meilleur connu | Temps réel | 1re solution valide | Solutions valides |
|---|---|---|---|---|---|---|---|---|---|
| 2 s | A recuit | 10/10 | +0.00 % | 0 / 10 / 0 | 26.5 % | 0.22 % | 2.03 s | 0.23 s | 42.8 |
| 2 s | B recuit + CP-SAT ordre/horaires | 10/10 | -0.20 % | 2 / 5 / 3 | 26.7 % | 0.42 % | 1.95 s | 0.21 s | 47.0 |
| 2 s | C CP-SAT seul | 2/10 | -63.42 % | 0 / 0 / 2 | 54.7 % | 63.42 % | 2.05 s | 0.89 s | 0.3 |
| 2 s | D CP-SAT + indice recuit | 10/10 | -0.04 % | 1 / 5 / 4 | 26.7 % | 0.25 % | 2.16 s | 0.22 s | 48.9 |

### Contraintes standard, 2 groupes

| Budget | Méthode | Conformes | Gain moyen vs A | Gagne / égal / perd vs A | Écart à la meilleure borne | Écart au meilleur connu | Temps réel | 1re solution valide | Solutions valides |
|---|---|---|---|---|---|---|---|---|---|
| 2 s | A recuit | 7/7 | +0.00 % | 0 / 7 / 0 | 18.7 % | 0.00 % | 2.04 s | 0.19 s | 13.1 |
| 2 s | B recuit + CP-SAT ordre/horaires | 7/7 | +0.00 % | 0 / 7 / 0 | 18.7 % | 0.00 % | 1.84 s | 0.19 s | 16.1 |
| 2 s | C CP-SAT seul | 7/7 | -38.05 % | 0 / 0 / 7 | 38.6 % | 38.05 % | 2.02 s | 0.45 s | 5.0 |
| 2 s | D CP-SAT + indice recuit | 7/7 | +0.00 % | 0 / 7 / 0 | 18.7 % | 0.00 % | 2.01 s | 0.18 s | 20.6 |

### Contraintes standard, 3 groupes

| Budget | Méthode | Conformes | Gain moyen vs A | Gagne / égal / perd vs A | Écart à la meilleure borne | Écart au meilleur connu | Temps réel | 1re solution valide | Solutions valides |
|---|---|---|---|---|---|---|---|---|---|
| 2 s | A recuit | 9/9 | +0.00 % | 0 / 9 / 0 | 18.0 % | 0.00 % | 2.04 s | 0.20 s | 37.8 |
| 2 s | B recuit + CP-SAT ordre/horaires | 9/9 | -0.12 % | 0 / 7 / 2 | 18.1 % | 0.12 % | 1.89 s | 0.19 s | 43.8 |
| 2 s | C CP-SAT seul | 5/9 | -54.93 % | 0 / 0 / 5 | 43.8 % | 54.93 % | 2.02 s | 1.58 s | 1.1 |
| 2 s | D CP-SAT + indice recuit | 8/8 | -0.37 % | 0 / 5 / 3 | 19.3 % | 0.37 % | 2.03 s | 0.21 s | 44.6 |

### Contraintes standard, 4 groupes

| Budget | Méthode | Conformes | Gain moyen vs A | Gagne / égal / perd vs A | Écart à la meilleure borne | Écart au meilleur connu | Temps réel | 1re solution valide | Solutions valides |
|---|---|---|---|---|---|---|---|---|---|
| 2 s | A recuit | 16/16 | +0.00 % | 0 / 16 / 0 | 17.2 % | 0.17 % | 2.05 s | 0.20 s | 49.0 |
| 2 s | B recuit + CP-SAT ordre/horaires | 16/16 | -0.05 % | 4 / 8 / 4 | 17.2 % | 0.22 % | 2.00 s | 0.20 s | 51.9 |
| 2 s | C CP-SAT seul | 0/16 | — | 0 / 0 / 0 | — | — | 2.05 s | — | 0.0 |
| 2 s | D CP-SAT + indice recuit | 16/16 | -0.15 % | 1 / 9 / 6 | 17.5 % | 0.32 % | 2.11 s | 0.21 s | 54.4 |

### Contraintes + ravitaillement

| Budget | Méthode | Conformes | Gain moyen vs A | Gagne / égal / perd vs A | Écart à la meilleure borne | Écart au meilleur connu | Temps réel | 1re solution valide | Solutions valides |
|---|---|---|---|---|---|---|---|---|---|

### Contraintes + ravit. + mêmes itinéraires

| Budget | Méthode | Conformes | Gain moyen vs A | Gagne / égal / perd vs A | Écart à la meilleure borne | Écart au meilleur connu | Temps réel | 1re solution valide | Solutions valides |
|---|---|---|---|---|---|---|---|---|---|

### Contraintes + ravit. + mêmes itin. + pique-nique

| Budget | Méthode | Conformes | Gain moyen vs A | Gagne / égal / perd vs A | Écart à la meilleure borne | Écart au meilleur connu | Temps réel | 1re solution valide | Solutions valides |
|---|---|---|---|---|---|---|---|---|---|

### Budget 120 s

| Budget | Méthode | Conformes | Gain moyen vs A | Gagne / égal / perd vs A | Écart à la meilleure borne | Écart au meilleur connu | Temps réel | 1re solution valide | Solutions valides |
|---|---|---|---|---|---|---|---|---|---|

## Détail par scénario

#### avusor-n20-g4-std — 20 descentes, 4 groupes, contraintes standard

Meilleure borne inférieure CP-SAT : 3 126.0 CHF · meilleur planning conforme connu : 3 437.6 CHF · écart d'optimalité prouvé ≤ 9.1 %

| Budget | Méthode | Conf. | Coût CHF moy. [min–max] | Gain vs A | Vol (min) | Attente clients (min) | Attente hélico (min) | Temps réel (s) | 1re sol. valide (s) | Borne CP-SAT | Écart borne | Sol. valides |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2 s | A | 2/2 | 3 438.4 [3 438–3 439] | +0.00 % | 83.6 | 32.7 | 16.3 | 2.03 | 0.19 | — | — | 52.5 |
| 2 s | B | 2/2 | 3 439.2 [3 439–3 439] | -0.02 % | 83.8 | 32.1 | 15.9 | 2.00 | 0.18 | 3 170.0 (séq. imposées) | — | 53.5 |
| 2 s | C | 0/2 | — | — | — | — | — | 2.09 | — | 3 003.8 | — | 0.0 |
| 2 s | D | 2/2 | 3 460.4 [3 439–3 482] | -0.64 % | 85.3 | 33.9 | 15.2 | 2.02 | 0.22 | 2 967.4 | 14.2 % | 58.0 |

#### avusor-n30-g4-std — 30 descentes, 4 groupes, contraintes standard

Meilleure borne inférieure CP-SAT : 2 201.6 CHF · meilleur planning conforme connu : 3 263.6 CHF · écart d'optimalité prouvé ≤ 32.5 %

| Budget | Méthode | Conf. | Coût CHF moy. [min–max] | Gain vs A | Vol (min) | Attente clients (min) | Attente hélico (min) | Temps réel (s) | 1re sol. valide (s) | Borne CP-SAT | Écart borne | Sol. valides |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2 s | A | 2/2 | 3 272.0 [3 272–3 272] | +0.00 % | 82.4 | 50.9 | 10.5 | 2.02 | 0.21 | — | — | 49.0 |
| 2 s | B | 2/2 | 3 265.8 [3 264–3 268] | +0.19 % | 79.0 | 95.3 | 30.4 | 2.00 | 0.21 | 2 935.0 (séq. imposées) | — | 57.5 |
| 2 s | C | 0/2 | — | — | — | — | — | 2.04 | — | 2 201.6 | — | 0.0 |
| 2 s | D | 2/2 | 3 297.6 [3 292–3 303] | -0.78 % | 80.8 | 97.9 | 32.1 | 2.04 | 0.21 | — | — | 47.5 |

#### avusor-n50-g4-std — 50 descentes, 4 groupes, contraintes standard

Meilleure borne inférieure CP-SAT : — · meilleur planning conforme connu : 3 092.0 CHF

| Budget | Méthode | Conf. | Coût CHF moy. [min–max] | Gain vs A | Vol (min) | Attente clients (min) | Attente hélico (min) | Temps réel (s) | 1re sol. valide (s) | Borne CP-SAT | Écart borne | Sol. valides |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2 s | A | 2/2 | 3 124.0 [3 118–3 130] | +0.00 % | 74.2 | 122.9 | 29.4 | 2.01 | 0.20 | — | — | 50.5 |
| 2 s | B | 2/2 | 3 139.6 [3 106–3 173] | -0.50 % | 74.0 | 111.8 | 32.8 | 2.00 | 0.19 | 2 879.0 (séq. imposées) | — | 58.0 |
| 2 s | C | 0/2 | — | — | — | — | — | 2.06 | — | — | — | 0.0 |
| 2 s | D | 2/2 | 3 108.0 [3 092–3 124] | +0.51 % | 74.9 | 108.7 | 17.3 | 2.39 | 0.23 | — | — | 49.0 |

#### base-n20-g2-std — 20 descentes, 2 groupes, contraintes standard

Meilleure borne inférieure CP-SAT : 1 178.0 CHF · meilleur planning conforme connu : 1 417.2 CHF · écart d'optimalité prouvé ≤ 16.9 %

| Budget | Méthode | Conf. | Coût CHF moy. [min–max] | Gain vs A | Vol (min) | Attente clients (min) | Attente hélico (min) | Temps réel (s) | 1re sol. valide (s) | Borne CP-SAT | Écart borne | Sol. valides |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2 s | A | 3/3 | 1 417.2 [1 417–1 417] | +0.00 % | 28.5 | 15.6 | 36.3 | 2.04 | 0.18 | — | — | 13.0 |
| 2 s | B | 3/3 | 1 417.2 [1 417–1 417] | +0.00 % | 28.5 | 15.6 | 36.3 | 1.98 | 0.19 | 1 406.0 (séq. imposées) | — | 14.0 |
| 2 s | C | 3/3 | 1 563.6 [1 500–1 603] | -10.33 % | 31.7 | 38.1 | 55.4 | 2.01 | 0.19 | 1 177.7 | 24.6 % | 7.7 |
| 2 s | D | 3/3 | 1 417.2 [1 417–1 417] | +0.00 % | 28.5 | 15.6 | 36.3 | 2.01 | 0.18 | 1 153.3 | 18.6 % | 20.0 |

#### base-n20-g3-std — 20 descentes, 3 groupes, contraintes standard

Meilleure borne inférieure CP-SAT : 1 894.0 CHF · meilleur planning conforme connu : 2 106.8 CHF · écart d'optimalité prouvé ≤ 10.1 %

| Budget | Méthode | Conf. | Coût CHF moy. [min–max] | Gain vs A | Vol (min) | Attente clients (min) | Attente hélico (min) | Temps réel (s) | 1re sol. valide (s) | Borne CP-SAT | Écart borne | Sol. valides |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2 s | A | 3/3 | 2 106.8 [2 107–2 107] | +0.00 % | 50.9 | 35.5 | 3.6 | 2.03 | 0.18 | — | — | 37.3 |
| 2 s | B | 3/3 | 2 106.8 [2 107–2 107] | +0.00 % | 50.9 | 35.5 | 3.6 | 1.87 | 0.19 | 2 095.9 (séq. imposées) | — | 43.7 |
| 2 s | C | 2/3 | 3 184.6 [2 964–3 405] | -51.16 % | 61.3 | 21.2 | 111.8 | 2.01 | 1.48 | 1 894.0 | 40.2 % | 1.7 |
| 2 s | D | 2/2 | 2 120.0 [2 107–2 133] | -0.63 % | 51.7 | 32.9 | 3.2 | 2.01 | 0.19 | 1 819.8 | 14.2 % | 45.5 |

#### base-n20-g4-std — 20 descentes, 4 groupes, contraintes standard

Meilleure borne inférieure CP-SAT : 2 453.2 CHF · meilleur planning conforme connu : 2 728.0 CHF · écart d'optimalité prouvé ≤ 10.1 %

| Budget | Méthode | Conf. | Coût CHF moy. [min–max] | Gain vs A | Vol (min) | Attente clients (min) | Attente hélico (min) | Temps réel (s) | 1re sol. valide (s) | Borne CP-SAT | Écart borne | Sol. valides |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2 s | A | 2/2 | 2 728.0 [2 728–2 728] | +0.00 % | 64.0 | 70.3 | 41.1 | 2.07 | 0.18 | — | — | 31.0 |
| 2 s | B | 2/2 | 2 728.0 [2 728–2 728] | +0.00 % | 64.0 | 72.6 | 33.5 | 2.00 | 0.21 | 2 526.0 (séq. imposées) | — | 37.0 |
| 2 s | C | 0/2 | — | — | — | — | — | 2.02 | — | 2 451.2 | — | 0.0 |
| 2 s | D | 2/2 | 2 728.0 [2 728–2 728] | +0.00 % | 64.0 | 69.2 | 41.1 | 2.02 | 0.19 | 2 411.2 | 11.6 % | 56.5 |

#### base-n30-g2-std — 30 descentes, 2 groupes, contraintes standard

Meilleure borne inférieure CP-SAT : 1 174.0 CHF · meilleur planning conforme connu : 1 371.2 CHF · écart d'optimalité prouvé ≤ 14.4 %

| Budget | Méthode | Conf. | Coût CHF moy. [min–max] | Gain vs A | Vol (min) | Attente clients (min) | Attente hélico (min) | Temps réel (s) | 1re sol. valide (s) | Borne CP-SAT | Écart borne | Sol. valides |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2 s | A | 2/2 | 1 371.2 [1 371–1 371] | +0.00 % | 28.8 | 14.6 | 33.7 | 2.05 | 0.18 | — | — | 10.5 |
| 2 s | B | 2/2 | 1 371.2 [1 371–1 371] | +0.00 % | 28.8 | 14.6 | 33.7 | 1.74 | 0.17 | 1 371.2 (séq. imposées) | — | 11.5 |
| 2 s | C | 2/2 | 2 115.0 [1 832–2 398] | -54.24 % | 37.3 | 24.8 | 97.6 | 2.01 | 0.40 | 1 174.0 | 43.5 % | 4.5 |
| 2 s | D | 2/2 | 1 371.2 [1 371–1 371] | +0.00 % | 28.8 | 14.6 | 33.7 | 2.01 | 0.16 | 1 103.4 | 19.5 % | 12.5 |

#### base-n30-g3-std — 30 descentes, 3 groupes, contraintes standard

Meilleure borne inférieure CP-SAT : 1 546.0 CHF · meilleur planning conforme connu : 2 106.8 CHF · écart d'optimalité prouvé ≤ 26.6 %

| Budget | Méthode | Conf. | Coût CHF moy. [min–max] | Gain vs A | Vol (min) | Attente clients (min) | Attente hélico (min) | Temps réel (s) | 1re sol. valide (s) | Borne CP-SAT | Écart borne | Sol. valides |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2 s | A | 2/2 | 2 106.8 [2 107–2 107] | +0.00 % | 50.9 | 35.5 | 3.6 | 2.04 | 0.17 | — | — | 46.0 |
| 2 s | B | 2/2 | 2 106.8 [2 107–2 107] | +0.00 % | 50.9 | 35.5 | 3.6 | 1.90 | 0.16 | 2 106.8 (séq. imposées) | — | 45.0 |
| 2 s | C | 1/2 | 3 814.4 [3 814–3 814] | -81.05 % | 85.2 | 51.1 | 91.9 | 2.02 | 1.74 | 1 545.4 | 59.5 % | 0.5 |
| 2 s | D | 2/2 | 2 116.0 [2 107–2 125] | -0.44 % | 51.2 | 32.3 | 4.0 | 2.02 | 0.28 | 1 494.0 | 29.1 % | 44.0 |

#### base-n30-g4-std — 30 descentes, 4 groupes, contraintes standard

Meilleure borne inférieure CP-SAT : 2 013.2 CHF · meilleur planning conforme connu : 2 728.0 CHF · écart d'optimalité prouvé ≤ 26.2 %

| Budget | Méthode | Conf. | Coût CHF moy. [min–max] | Gain vs A | Vol (min) | Attente clients (min) | Attente hélico (min) | Temps réel (s) | 1re sol. valide (s) | Borne CP-SAT | Écart borne | Sol. valides |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2 s | A | 2/2 | 2 728.0 [2 728–2 728] | +0.00 % | 64.0 | 68.0 | 48.7 | 2.05 | 0.19 | — | — | 46.0 |
| 2 s | B | 2/2 | 2 728.0 [2 728–2 728] | +0.00 % | 64.0 | 70.3 | 41.1 | 2.00 | 0.23 | 2 531.0 (séq. imposées) | — | 54.0 |
| 2 s | C | 0/2 | — | — | — | — | — | 2.04 | — | 2 013.2 | — | 0.0 |
| 2 s | D | 2/2 | 2 728.0 [2 728–2 728] | +0.00 % | 64.0 | 70.3 | 41.1 | 2.03 | 0.23 | — | — | 53.5 |

#### base-n50-g2-std — 50 descentes, 2 groupes, contraintes standard

Meilleure borne inférieure CP-SAT : 1 016.0 CHF · meilleur planning conforme connu : 1 371.2 CHF · écart d'optimalité prouvé ≤ 25.9 %

| Budget | Méthode | Conf. | Coût CHF moy. [min–max] | Gain vs A | Vol (min) | Attente clients (min) | Attente hélico (min) | Temps réel (s) | 1re sol. valide (s) | Borne CP-SAT | Écart borne | Sol. valides |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2 s | A | 2/2 | 1 371.2 [1 371–1 371] | +0.00 % | 28.8 | 14.6 | 33.7 | 2.02 | 0.22 | — | — | 16.0 |
| 2 s | B | 2/2 | 1 371.2 [1 371–1 371] | +0.00 % | 28.8 | 14.6 | 33.7 | 1.73 | 0.21 | 1 371.2 (séq. imposées) | — | 24.0 |
| 2 s | C | 2/2 | 2 240.8 [2 241–2 241] | -63.42 % | 55.4 | 23.7 | 26.1 | 2.04 | 0.89 | 1 016.0 | 54.7 % | 1.5 |
| 2 s | D | 2/2 | 1 371.2 [1 371–1 371] | +0.00 % | 28.8 | 14.6 | 33.7 | 2.02 | 0.20 | — | — | 29.5 |

#### base-n50-g3-std — 50 descentes, 3 groupes, contraintes standard

Meilleure borne inférieure CP-SAT : 1 536.0 CHF · meilleur planning conforme connu : 2 106.8 CHF · écart d'optimalité prouvé ≤ 27.1 %

| Budget | Méthode | Conf. | Coût CHF moy. [min–max] | Gain vs A | Vol (min) | Attente clients (min) | Attente hélico (min) | Temps réel (s) | 1re sol. valide (s) | Borne CP-SAT | Écart borne | Sol. valides |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2 s | A | 2/2 | 2 106.8 [2 107–2 107] | +0.00 % | 50.9 | 35.5 | 3.6 | 2.01 | 0.28 | — | — | 38.5 |
| 2 s | B | 2/2 | 2 116.2 [2 107–2 126] | -0.45 % | 51.0 | 41.1 | 4.4 | 2.00 | 0.20 | 2 035.4 (séq. imposées) | — | 53.5 |
| 2 s | C | 0/2 | — | — | — | — | — | 2.05 | — | 1 536.0 | — | 0.0 |
| 2 s | D | 2/2 | 2 116.0 [2 107–2 125] | -0.44 % | 51.2 | 32.3 | 4.0 | 2.05 | 0.20 | — | — | 50.0 |

#### base-n50-g4-std — 50 descentes, 4 groupes, contraintes standard

Meilleure borne inférieure CP-SAT : — · meilleur planning conforme connu : 2 728.0 CHF

| Budget | Méthode | Conf. | Coût CHF moy. [min–max] | Gain vs A | Vol (min) | Attente clients (min) | Attente hélico (min) | Temps réel (s) | 1re sol. valide (s) | Borne CP-SAT | Écart borne | Sol. valides |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2 s | A | 2/2 | 2 728.0 [2 728–2 728] | +0.00 % | 64.0 | 69.1 | 41.1 | 2.10 | 0.24 | — | — | 55.0 |
| 2 s | B | 2/2 | 2 728.0 [2 728–2 728] | +0.00 % | 64.0 | 78.3 | 33.5 | 2.00 | 0.20 | 2 522.0 (séq. imposées) | — | 48.5 |
| 2 s | C | 0/2 | — | — | — | — | — | 2.03 | — | — | — | 0.0 |
| 2 s | D | 2/2 | 2 729.0 [2 728–2 730] | -0.04 % | 64.0 | 75.9 | 33.5 | 2.18 | 0.22 | — | — | 58.5 |

#### yaylalar-n20-g4-std — 20 descentes, 4 groupes, contraintes standard

Meilleure borne inférieure CP-SAT : 3 424.8 CHF · meilleur planning conforme connu : 3 727.2 CHF · écart d'optimalité prouvé ≤ 8.1 %

| Budget | Méthode | Conf. | Coût CHF moy. [min–max] | Gain vs A | Vol (min) | Attente clients (min) | Attente hélico (min) | Temps réel (s) | 1re sol. valide (s) | Borne CP-SAT | Écart borne | Sol. valides |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2 s | A | 2/2 | 3 727.2 [3 727–3 727] | +0.00 % | 97.4 | 37.8 | 5.9 | 2.06 | 0.20 | — | — | 54.0 |
| 2 s | B | 2/2 | 3 727.6 [3 727–3 728] | -0.01 % | 97.3 | 37.5 | 6.2 | 2.00 | 0.17 | 3 543.0 (séq. imposées) | — | 56.0 |
| 2 s | C | 0/2 | — | — | — | — | — | 2.02 | — | 3 423.4 | — | 0.0 |
| 2 s | D | 2/2 | 3 727.2 [3 727–3 727] | +0.00 % | 97.3 | 38.2 | 6.1 | 2.02 | 0.17 | 3 317.2 | 11.0 % | 55.0 |

#### yaylalar-n30-g3-std — 30 descentes, 3 groupes, contraintes standard

Meilleure borne inférieure CP-SAT : 2 305.2 CHF · meilleur planning conforme connu : 2 620.0 CHF · écart d'optimalité prouvé ≤ 12.0 %

| Budget | Méthode | Conf. | Coût CHF moy. [min–max] | Gain vs A | Vol (min) | Attente clients (min) | Attente hélico (min) | Temps réel (s) | 1re sol. valide (s) | Borne CP-SAT | Écart borne | Sol. valides |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2 s | A | 2/2 | 2 620.0 [2 620–2 620] | +0.00 % | 73.2 | 99.0 | 0.0 | 2.07 | 0.19 | — | — | 29.5 |
| 2 s | B | 2/2 | 2 623.0 [2 620–2 626] | -0.11 % | 73.3 | 99.8 | 0.0 | 1.77 | 0.20 | 2 623.0 (séq. imposées) | — | 33.0 |
| 2 s | C | 2/2 | 3 815.6 [3 816–3 816] | -45.63 % | 96.5 | 52.7 | 53.3 | 2.02 | 1.60 | 2 057.8 | 46.1 % | 2.0 |
| 2 s | D | 2/2 | 2 620.0 [2 620–2 620] | +0.00 % | 73.2 | 99.0 | 0.0 | 2.03 | 0.18 | 2 257.4 | 13.8 % | 39.0 |

#### yaylalar-n50-g4-std — 50 descentes, 4 groupes, contraintes standard

Meilleure borne inférieure CP-SAT : — · meilleur planning conforme connu : 3 419.6 CHF

| Budget | Méthode | Conf. | Coût CHF moy. [min–max] | Gain vs A | Vol (min) | Attente clients (min) | Attente hélico (min) | Temps réel (s) | 1re sol. valide (s) | Borne CP-SAT | Écart borne | Sol. valides |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2 s | A | 2/2 | 3 421.8 [3 420–3 424] | +0.00 % | 86.6 | 27.8 | 18.6 | 2.03 | 0.19 | — | — | 54.0 |
| 2 s | B | 2/2 | 3 423.4 [3 423–3 424] | -0.05 % | 86.6 | 29.2 | 18.8 | 2.00 | 0.22 | 3 138.0 (séq. imposées) | — | 51.0 |
| 2 s | C | 0/2 | — | — | — | — | — | 2.11 | — | — | — | 0.0 |
| 2 s | D | 2/2 | 3 429.2 [3 424–3 434] | -0.22 % | 86.6 | 28.2 | 19.7 | 2.15 | 0.23 | — | — | 57.5 |

