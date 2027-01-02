import { asAuditEntryId } from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import { randomUUID } from 'node:crypto';
import { createAccountRepository } from '../accounts/index.js';
import { ann } from '../accounts/test-support.js';
import { openSqlite } from '../sqlite.js';
import { APP } from '../test-support.js';
import { createLinkRepository, linkRepositoryWith } from './index.js';
import { TEST_CHANGES } from './test-change.js';
import { passwordLinksOn, usesOnce } from './test-support.js';

/**
 * For `link-two-processes.test.ts`: with each hash that it is sent, it uses the link that has it, on the
 * database at the given path, and gives Ben the name "there". It sends back what came of it. When it
 * is sent `disables` instead, it disables the admin who makes the links. With `token ` and a token, it uses that
 * link for a new password.
 */
const [path = ''] = process.argv.slice(2);
const clock = { now: () => new Date() };
const database = await openSqlite({
  path,
  clock,
  appVersion: '0.0.0-test',
  logger: new RecordingLogger(),
});
const links = linkRepositoryWith(database, clock, TEST_CHANGES);
const accounts = createAccountRepository(database, clock);
const passwordLinks = passwordLinksOn(createLinkRepository(database, clock), APP.clock);
const THEIRS = 'a long password from there';
async function answerTo(message: string): Promise<unknown> {
  const [word, token] = message.split(' ');
  if (word === 'token' && token !== undefined) return passwordLinks.use(token, THEIRS);
  if (message !== 'disables') return usesOnce(links, message, 'there');
  const ways = { password: true, service: undefined };
  return accounts.disable(ann, ways, {
    ...{ id: asAuditEntryId(randomUUID()), personId: undefined, accountId: undefined },
    action: 'account-disabled',
    details: { account: ann },
  });
}
process.on('message', (message: string) => {
  void answerTo(message).then(
    (answer) => process.send?.(answer),
    // The one who waits for an answer has to get one. No test expects this.
    (error: unknown) => process.send?.(String(error)),
  );
});
process.send?.('ready');
