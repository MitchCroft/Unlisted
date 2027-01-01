import { asAccountId } from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import { openSqlite } from '../sqlite.js';
import { createAccountRepository, createServiceAccountRepository } from './index.js';
import { firstPassword, passwordChange } from './test-support.js';

/**
 * For `password-two-processes.test.ts`: with each hash that it is sent, Ann replaces the password that has it,
 * on the database at the given path. It sends back whether that counted.
 *
 * With the id of an account as well, that one gets its first password with each name that it is sent.
 */
const [path = '', account] = process.argv.slice(2);
const clock = { now: () => new Date() };
const database = await openSqlite({
  path,
  clock,
  appVersion: '0.0.0-test',
  logger: new RecordingLogger(),
});
const accounts = createAccountRepository(database, clock);
const service = createServiceAccountRepository(database, clock);
const change = (hash: string): Promise<unknown> =>
  account === undefined
    ? accounts.changePassword(passwordChange(hash, `${hash}-there`))
    : service.addFirstPassword(firstPassword(asAccountId(account), 'person-7', `${hash}-there`));
process.on('message', (hash: string) => {
  void change(hash).then(
    (answer) => process.send?.(answer),
    // The one who waits for an answer has to get one. No test expects this.
    (error: unknown) => process.send?.(String(error)),
  );
});
process.send?.('ready');
