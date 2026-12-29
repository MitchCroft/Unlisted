import { SubprocessUpstreamGateway } from '@unlisted/upstream-adapter';
import type { Logger } from '@unlisted/core';
import { openDatabase } from '@unlisted/db';
import packageJson from '../package.json' with { type: 'json' };
import { RandomUuidGenerator, SystemClock } from './compose.js';
import { loadConfig } from './config.js';
import { startServer, type RunningServer } from './start-server.js';

/** Writes JSON lines to the console. Fields are passed through as given; callers must never log secrets. */
class ConsoleLogger implements Logger {
  debug(message: string, fields?: Readonly<Record<string, unknown>>): void {
    this.write('debug', message, fields);
  }
  info(message: string, fields?: Readonly<Record<string, unknown>>): void {
    this.write('info', message, fields);
  }
  warn(message: string, fields?: Readonly<Record<string, unknown>>): void {
    this.write('warn', message, fields);
  }
  error(message: string, fields?: Readonly<Record<string, unknown>>): void {
    this.write('error', message, fields);
  }
  private write(level: string, message: string, fields?: Readonly<Record<string, unknown>>): void {
    console.log(JSON.stringify({ level, message, ...fields }));
  }
}

const logger = new ConsoleLogger();

let server: RunningServer | undefined;
let stopping = false;

async function main(): Promise<void> {
  // Set explicitly, because the first process in a container ignores signals that have no handler.
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  server = await startServer(loadConfig(process.env), {
    clock: new SystemClock(),
    logger,
    ids: new RandomUuidGenerator(),
    upstream: new SubprocessUpstreamGateway(),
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
  // The message only: a printed error also shows its cause and the paths in its stack.
  const reason = error instanceof Error ? error.message : 'unknown reason';
  logger.error('Unlisted server did not start', { reason });
  // Not exitCode: after some refused logins the Postgres driver leaves its connection open, and the
  // process would stay until the server gives up on it.
  process.exit(1);
});
