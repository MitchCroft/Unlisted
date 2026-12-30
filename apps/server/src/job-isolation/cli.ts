import { findJobLimitsHere } from '../compose.js';
import { readJobIsolation } from '../config.js';
import { runCheckCommand } from './command.js';

// Composition root for the command: the only place that touches the environment and the console.
const { text, canJobsRun } = await runCheckCommand(
  () => readJobIsolation(process.env),
  findJobLimitsHere,
);
console.log(text);
process.exitCode = canJobsRun ? 0 : 1;
