import { RecordingLogger } from '@unlisted/testing';
import { createJobRepository } from '../jobs/index.js';
import { openDatabase } from '../open-database.js';
import { addJob, claimNow, endJob, jobWith } from './test-support.js';

/**
 * For `switchedOnWhileClaimed`: an app of its own on the database at the given address. It adds one job after
 * the other, starts it and ends it, as fast as it can, until it is killed. A job that it may not start waits.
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
const aMoment = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  for (let number = 0; ; number += 1) {
    const job = jobWith(`job-${String(number)}`);
    await addJob(jobs, job);
    while ((await claimNow(jobs)) === undefined) await aMoment(1);
    if (number === 0) process.send?.('ready');
    await aMoment(number % 3);
    await endJob(jobs, job);
    await aMoment(number % 4);
  }
} catch (error) {
  // The one who watches has to hear it. No test expects this.
  process.send?.(String(error));
}
