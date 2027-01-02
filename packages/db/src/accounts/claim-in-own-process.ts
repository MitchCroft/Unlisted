import { RecordingLogger } from '@unlisted/testing';
import { createJobRepository } from '../jobs/index.js';
import { openDatabase } from '../open-database.js';
import { claimAll } from './waiting-jobs-test-support.js';

/**
 * For `claimedWhileSwitchedOff`: an app of its own on the database at the given address. For each mark that it
 * is sent, it takes up all jobs that can start, and sends back which ones.
 */
const [url = ''] = process.argv.slice(2);
const database = await openDatabase({
  url,
  clock: { now: () => new Date() },
  // Nothing waits for a database that is there already.
  timers: { now: () => performance.now(), after: () => () => undefined },
  appVersion: '0.0.0-test',
  logger: new RecordingLogger(),
});
const jobs = createJobRepository(database);
process.on('message', (mark: string) => {
  void claimAll(jobs, mark).then(
    (claimed) => process.send?.(claimed),
    // The one who waits for an answer has to get one. No test expects this.
    (error: unknown) => process.send?.([String(error)]),
  );
});
process.send?.('ready');
