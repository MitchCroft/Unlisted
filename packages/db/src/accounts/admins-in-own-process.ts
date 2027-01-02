import { RecordingLogger } from '@unlisted/testing';
import { openDatabase } from '../open-database.js';
import { takeAdminAway, type TakeAway } from './admins-test-support.js';
import { createAccountRepository } from './index.js';

/**
 * For `twoProcesses`: an app of its own on the database at the given address. It does each change that it is
 * sent, and sends back what came of it.
 */
const [url = ''] = process.argv.slice(2);
const clock = { now: () => new Date() };
const database = await openDatabase({
  url,
  clock,
  // Nothing waits for a database that is there already.
  timers: { now: () => performance.now(), after: () => () => undefined },
  appVersion: '0.0.0-test',
  logger: new RecordingLogger(),
});
const accounts = createAccountRepository(database, clock);
process.on('message', (change: TakeAway) => {
  void takeAdminAway(accounts, change).then(
    (answer) => process.send?.(answer),
    // The one who waits for an answer has to get one. No test expects this.
    (error: unknown) => process.send?.(String(error)),
  );
});
process.send?.('ready');
