import { readFileSync } from 'node:fs';
import { runInstallCommand } from './command.js';
import { UPSTREAM_LOCK } from './upstream-lock.js';

// Composition root for the command: the only place that touches the arguments, files and console.
try {
  console.log(
    runInstallCommand(process.argv.slice(2), {
      lock: UPSTREAM_LOCK,
      readFile: (path) => readFileSync(path),
    }),
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
