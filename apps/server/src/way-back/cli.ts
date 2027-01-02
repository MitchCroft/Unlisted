import { goesToContainerLog, ProcessTerminal } from '../infrastructure/terminal.js';
import { ConsoleLogger } from '../infrastructure/console-logger.js';
import { openWayBack, SystemClock } from '../compose.js';
import { loadConfig } from '../config.js';
import { runWayBack } from './command.js';

// Composition root for the command: the only place that touches the environment and the console.
const exitCode = await runWayBack({
  typed: process.argv.slice(2),
  readSettings: () => loadConfig(process.env),
  isInLog: ({ isContainer }) => isContainer && goesToContainerLog(),
  open: (settings) =>
    openWayBack(
      settings,
      // Such as a lost connection. No link goes there.
      new ConsoleLogger('warn', new SystemClock(), (line) => process.stderr.write(`${line}\n`)),
    ),
  terminal: new ProcessTerminal({ input: process.stdin, output: process.stdout }),
});
// Not `process.exitCode`: a connection that does not end would keep the terminal waiting.
process.exit(exitCode);
