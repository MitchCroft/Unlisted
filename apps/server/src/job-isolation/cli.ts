import { findJobLimitsHere } from '../compose.js';
import { readJobIsolation } from '../config.js';
import { runCheckCommand } from './command.js';

// Composition root for the command: the only place that touches the environment and the console.
const { text, canJobsRun } = await runCheckCommand(
  () => readJobIsolation(process.env),
  findJobLimitsHere,
);
console.log(text);
// Not `process.exitCode`: a check that gave up can leave a program behind, and Node would wait for it.
process.exit(canJobsRun ? 0 : 1);
