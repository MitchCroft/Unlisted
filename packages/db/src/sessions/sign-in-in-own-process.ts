import { FakeTimers, RecordingLogger } from '@unlisted/testing';
import { ann, entry, session } from '../accounts/test-support.js';
import { openSqlite } from '../sqlite.js';
import { createSessionRepository } from './index.js';

/**
 * For `two-processes.test.ts`: signs Ann in again and again, on the database at the given path, as soon as
 * it is told to. Then it says how often that worked.
 */
const [path = '', times = ''] = process.argv.slice(2);
const clock = { now: () => new Date() };
const database = await openSqlite({
  path,
  clock,
  timers: new FakeTimers(),
  appVersion: '0.0.0-test',
  logger: new RecordingLogger(),
});
const sessions = createSessionRepository(database, clock);
process.once('message', () => {
  void (async () => {
    let added = 0;
    for (let count = 0; count < Number(times); count += 1) {
      if (await sessions.add(session(`there-${String(count)}`, ann), entry())) added += 1;
    }
    await database.close();
    process.send?.(added);
    process.disconnect();
  })();
});
process.send?.('ready');
