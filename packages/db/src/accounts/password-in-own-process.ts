import { RecordingLogger } from '@unlisted/testing';
import { openSqlite } from '../sqlite.js';
import { createAccountRepository } from './index.js';
import { passwordChange } from './test-support.js';

/**
 * For `password-two-processes.test.ts`: with each hash that it is sent, Ann replaces the password that has it,
 * on the database at the given path. It sends back whether that counted.
 */
const [path = ''] = process.argv.slice(2);
const clock = { now: () => new Date() };
const database = await openSqlite({
  path,
  clock,
  appVersion: '0.0.0-test',
  logger: new RecordingLogger(),
});
const accounts = createAccountRepository(database, clock);
process.on('message', (hash: string) => {
  void accounts.changePassword(passwordChange(hash, `${hash}-there`)).then(
    (isChanged) => process.send?.(isChanged),
    // The one who waits for an answer has to get one. No test expects this.
    (error: unknown) => process.send?.(String(error)),
  );
});
process.send?.('ready');
