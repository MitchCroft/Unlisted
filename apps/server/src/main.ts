import { stubUpstreamGateway } from '@unlisted/upstream-adapter';
import { ProblemError, describeError, problemCodeOf } from '@unlisted/core';
import { openDatabase } from '@unlisted/db';
import packageJson from '../package.json' with { type: 'json' };
import { RandomUuidGenerator, SystemClock } from './compose.js';
import { loadConfig } from './config.js';
import { ConsoleLogger } from './infrastructure/console-logger.js';
import { startServer, type RunningServer } from './start-server.js';

/** Replaced once the settings are read. Until then, problems with the settings are logged at `info`. */
let logger = new ConsoleLogger('info');

let server: RunningServer | undefined;
let stopping = false;

async function main(): Promise<void> {
  // Set explicitly, because the first process in a container ignores signals that have no handler.
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  const config = loadConfig(process.env);
  logger = new ConsoleLogger(config.logLevel);
  server = await startServer(config, {
    clock: new SystemClock(),
    logger,
    ids: new RandomUuidGenerator(),
    upstream: stubUpstreamGateway(),
    appVersion: packageJson.version,
    openDatabase,
  });
}

/**
 * The first signal stops the server cleanly. A second one, or one during the start, ends the process
 * at once. That is safe for the data: both databases undo a change that was not finished.
 *
 * The exception is a start on SQLite. Opening and migrating it block the process, so a signal has no
 * effect until that is over, which takes up to 5 minutes if another start holds the file.
 */
function stop(_signal: string, signalNumber: number): void {
  if (server === undefined || stopping) process.exit(128 + signalNumber);
  stopping = true;
  server.stop().then(
    () => {
      logger.info('Unlisted server stopped');
      process.exit(0);
    },
    () => {
      logger.error('Unlisted server did not stop cleanly');
      process.exit(1);
    },
  );
}

main().catch((error: unknown) => {
  // Any other message could be of a library, and hold an address, a path or a stored value.
  const why =
    error instanceof ProblemError
      ? { ...error.origin, reason: error.message }
      : describeError(error);
  logger.error('Unlisted server did not start', { ...why, problemCode: problemCodeOf(error) });
  // Not exitCode: after some refused logins the Postgres driver leaves its connection open, and the
  // process would stay until the server gives up on it.
  process.exit(1);
});
