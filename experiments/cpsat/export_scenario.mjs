// Export d'un scénario pour le modèle CP-SAT (JSON sur la sortie standard). Usage : node export_scenario.mjs <scénario>
import { exportForCpsat } from './scenarios.mjs';
process.stdout.write(JSON.stringify(exportForCpsat(process.argv[2])) + '\n');
