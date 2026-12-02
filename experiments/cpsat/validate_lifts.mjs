// Vérification indépendante (js/validate.js) et coût recalculé (js/model.js) de plannings produits hors de l'application.
// Entrée (fichier JSON) : { scenario, solutions: [{ lifts }] } ; sortie : un résultat par solution.
import { readFileSync } from 'node:fs';
import { scenarioInstance } from './scenarios.mjs';
import { evaluateLifts } from './metrics.mjs';
const input = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const { inst } = scenarioInstance(input.scenario);
process.stdout.write(JSON.stringify(input.solutions.map(s => evaluateLifts(inst, s.lifts))) + '\n');
