import { RecordingLogger } from '@unlisted/testing';
import { openSqlite } from '../sqlite.js';
import { processOn } from './asking-test-support.js';

/**
 * For `ask-two-processes.test.ts`: uses each session that it is sent, on the database at the given path, and
 * sends back what came of it.
 */
const [path = ''] = process.argv.slice(2);
const database = await openSqlite({
  path,
  clock: { now: () => new Date() },
  appVersion: '0.0.0-test',
  logger: new RecordingLogger(),
});
const { use } = processOn(database);
process.on('message', ([name, groups]: [string, string[]]) => {
  void use(name, groups).then(
    (used) => process.send?.(used),
    // The one who waits for an answer has to get one. No test expects this.
    (error: unknown) => process.send?.({ role: String(error), asked: [], problems: [] }),
  );
});
process.send?.('ready');
