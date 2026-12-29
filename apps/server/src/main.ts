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

async function main(): Promise<void> {
  const server = await startServer(loadConfig(process.env), {
    clock: new SystemClock(),
    logger,
    ids: new RandomUuidGenerator(),
    upstream: new SubprocessUpstreamGateway(),
    appVersion: packageJson.version,
    openDatabase,
  });
  stopOnSignal(server);
}

/** The first signal stops the server cleanly. A second one ends the process at once. */
function stopOnSignal(server: RunningServer): void {
  const signals = ['SIGTERM', 'SIGINT'] as const;
  const stop = (): void => {
    for (const signal of signals) process.off(signal, stop);
    server.stop().then(
      () => {
        logger.info('Unlisted server stopped');
      },
      () => {
        logger.error('Unlisted server did not stop cleanly');
        process.exitCode = 1;
      },
    );
  };
  for (const signal of signals) process.on(signal, stop);
}

main().catch((error: unknown) => {
  // The message only: a printed error also shows its cause and the paths in its stack.
  const reason = error instanceof Error ? error.message : 'unknown reason';
  logger.error('Unlisted server did not start', { reason });
  // Not exitCode: after some refused logins the Postgres driver leaves its connection open, and the
  // process would stay until the server gives up on it.
  process.exit(1);
});
