#!/bin/sh
# Campagne complète, dans l'ordre (résultats partiels exploitables au fur et à mesure) ; reprise automatique.
cd "$(dirname "$0")"
for B in 2 8; do python3 bench.py --plan main --only-budget $B; done
for B in 2 8; do python3 bench.py --plan levels --only-budget $B; done
python3 bench.py --plan main --only-budget 30
python3 bench.py --plan levels --only-budget 30
python3 bench.py --plan long
echo CAMPAGNE TERMINEE
