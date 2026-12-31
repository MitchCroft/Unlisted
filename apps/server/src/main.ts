import { fileURLToPath } from 'node:url';
import { NodeTimers } from '@unlisted/jobs';
import packageJson from '../package.json' with { type: 'json' };
import {
  findJobLimitsHere,
  jobAdaptersFor,
  openRepositories,
  RandomUuidGenerator,
  SystemClock,
} from './compose.js';
import { loadConfig } from './config.js';
import { checkDataIsKept, readMounts } from './data-folder/check-data-is-kept.js';
import { ConsoleLogger } from './infrastructure/console-logger.js';
import { placesInCode } from './infrastructure/places-in-code.js';
import { setupCodeWriter } from './infrastructure/setup-code-writer.js';
import { StandardOutput } from './infrastructure/standard-output.js';
import { startServer, type RunningServer } from './start-server.js';
import { readWebApp } from './web/read-web-app.js';
import { whatWentWrong } from './what-went-wrong.js';

/** Where `npm run build -w @unlisted/web` puts the web app. */
const WEB_APP = fileURLToPath(new URL('../../web/dist', import.meta.url));

const clock = new SystemClock();
const output = new StandardOutput();
/** For what the operator has to see, whatever LOG_LEVEL says. */
const alwaysLogger = new ConsoleLogger('info', clock, output.write);
/** Replaced once the settings are read. Until then, problems with the settings are logged at `info`. */
let logger = alwaysLogger;

let server: RunningServer | undefined;
let stopping = false;

// An error that nothing caught, and a promise that failed without anybody looking. Without these, Node
// prints the error with everything that it holds.
process.on('uncaughtException', crash);
process.on('unhandledRejection', crash);

async function main(): Promise<void> {
  // Set explicitly, because the first process in a container ignores signals that have no handler.
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  const config = loadConfig(process.env);
  logger = new ConsoleLogger(config.logLevel, clock, output.write);
  // Before anything makes a new, empty database.
  await checkDataIsKept(config, readMounts);
  server = await startServer(config, {
    clock,
    timers: new NodeTimers(),
    logger,
    alwaysLogger,
    ids: new RandomUuidGenerator(),
    appVersion: packageJson.version,
    openDatabase: openRepositories,
    findJobLimits: findJobLimitsHere,
    ...jobAdaptersFor(config),
    showSetupCode: setupCodeWriter(clock, output.write),
    webApp: await readWebApp(WEB_APP, logger),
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
      end(0, () => {
        logger.info('Unlisted server stopped');
      });
    },
    (error: unknown) => {
      end(1, () => {
        logger.error('Unlisted server did not stop cleanly', whatWentWrong(error));
      });
    },
  );
}

/**
 * For an error that nothing caught. Nobody knows what was left half done, so the process ends as it would
 * without this, and closes nothing: both databases undo a change that was not finished.
 */
function crash(error: unknown): void {
  end(1, () => {
    const places = placesInCode(error);
    logger.error('Unlisted server crashed, because nothing caught an error', {
      ...whatWentWrong(error),
      ...(places.length === 0 ? {} : { places }),
    });
  });
}

/** Writes the last entry and ends the process, also when the entry fails. */
function end(exitCode: number, writeLastEntry: () => void): void {
  try {
    output.finish();
    writeLastEntry();
  } catch {
    // There is nowhere left to say so, and the exit code still does.
  }
  // Not `process.exitCode`, which would only wait for the end. After a crash the server still listens, and
  // after a stop that took too long something is still open. Nothing may go on after the last entry.
  process.exit(exitCode);
}

main().catch((error: unknown) => {
  end(1, () => {
    logger.error('Unlisted server did not start', whatWentWrong(error));
  });
});
