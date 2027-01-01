import { FakeServiceAuthProvider, RecordingLogger, SERVICE } from '@unlisted/testing';
import { openSqlite } from '../sqlite.js';
import { createServiceAccountRepository } from './index.js';
import { serviceAccountsOn } from './test-support.js';

/**
 * For `service-two-processes.test.ts`: with each name that it is sent, an admin with this name comes from the
 * service, on the database at the given path. It sends back what the app answers.
 */
const [path = ''] = process.argv.slice(2);
const clock = { now: () => new Date() };
const database = await openSqlite({
  path,
  clock,
  appVersion: '0.0.0-test',
  logger: new RecordingLogger(),
});
const accounts = serviceAccountsOn(
  createServiceAccountRepository(database, clock),
  { adminGroup: 'unlisted-admins' },
  { password: true, service: SERVICE },
);
const { person } = new FakeServiceAuthProvider();
process.on('message', (name: string) => {
  void accounts
    .accountFor({
      ...person,
      subject: name,
      email: `${name}@example.org`,
      groups: ['unlisted-admins'],
    })
    .then(
      (answer) => process.send?.(answer),
      // The one who waits for an answer has to get one. No test expects this.
      (error: unknown) => process.send?.({ ok: false, reason: String(error) }),
    );
});
process.send?.('ready');
