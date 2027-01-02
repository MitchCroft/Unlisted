import { fork } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import type { AccountChanged, AccountId, AccountRepository } from '@unlisted/core';
import { expect } from 'vitest';
import type { AppDatabase } from '../open-database.js';
import { createSessionRepository } from '../sessions/index.js';
import { createAccountRepository } from './index.js';
import { PASSWORD_ONLY, ann, ben, entry, local, session } from './test-support.js';

/** For the tests of two admins who take something from each other at the same moment. */

/** What one of them does to one of them. */
export interface TakeAway {
  readonly what: 'disable' | 'demote';
  readonly by: AccountId;
  readonly whom: AccountId;
}

export const takeAdminAway = (
  accounts: AccountRepository,
  { what, by, whom }: TakeAway,
): Promise<AccountChanged> => {
  const action = what === 'disable' ? 'account-disabled' : 'admin-right-taken';
  const its = entry(undefined, { accountId: by, action, details: { account: whom } });
  return what === 'disable'
    ? accounts.disable(whom, PASSWORD_ONLY, its)
    : accounts.setRole(whom, 'user', PASSWORD_ONLY, its);
};

const WHAT = ['disable', 'demote'] as const;
/** Each of the two does one of the two things, to the other one or to themselves. */
export const PAIRS: readonly (readonly [TakeAway, TakeAway])[] = WHAT.flatMap((here) =>
  WHAT.flatMap((there) => [
    [
      { what: here, by: ann, whom: ben },
      { what: there, by: ben, whom: ann },
    ] as const,
    [
      { what: here, by: ann, whom: ann },
      { what: there, by: ben, whom: ben },
    ] as const,
  ]),
);

/** The two are admins who are signed in, and nobody else is one. */
export async function twoAdmins(database: AppDatabase): Promise<void> {
  const { db, schema } = database as Extract<AppDatabase, { dialect: 'sqlite' }>;
  const sessions = createSessionRepository(database, { now: () => new Date() });
  await db.update(schema.account).set({ role: 'admin', status: 'active' });
  await db.delete(schema.session);
  for (const id of [ann, ben]) await sessions.add(session(`session-of-${id}`, id), entry());
}

/** One of the two got through, and the other one can still sign in and manage the app. */
export async function oneIsLeft(
  database: AppDatabase,
  [here, there]: readonly [TakeAway, TakeAway],
  answers: readonly [unknown, unknown],
): Promise<void> {
  const accounts = createAccountRepository(database, { now: () => new Date() });
  const sessions = createSessionRepository(database, { now: () => new Date() });
  const late = here.by === here.whom ? 'last-admin' : 'not-allowed';
  expect([...answers].sort()).toEqual(['changed', late].sort());
  const [first, left] = answers[0] === 'changed' ? [here, there.whom] : [there, here.whom];
  expect(await accounts.find(left)).toMatchObject({ role: 'admin', status: 'active' });
  expect(await sessions.find(`session-of-${left}`)).toMatchObject({ role: 'admin' });
  const now = await sessions.find(`session-of-${first.whom}`);
  // Only the right is gone, or all of it.
  expect(now?.role).toBe(first.what === 'disable' ? undefined : 'user');
}

const ROUNDS = 6;

/** Each pair some times over, with one of the two in a process of its own. */
export async function twoProcesses(database: AppDatabase, url: string): Promise<void> {
  const accounts = createAccountRepository(database, { now: () => new Date() });
  for (const id of [ann, ben]) await accounts.addLocal(local(id, { role: 'admin' }), entry());
  const child = fork(fileURLToPath(new URL('./admins-in-own-process.ts', import.meta.url)), [url], {
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  try {
    expect(await once(child, 'message')).toEqual(['ready', undefined]);
    for (let round = 0; round < ROUNDS; round += 1) {
      for (const [at, pair] of PAIRS.entries()) {
        await twoAdmins(database);
        const answered = once(child, 'message');
        child.send(pair[1]);
        // A little later each time, so that each of the two is the first one now and then.
        const until = performance.now() + ((round * PAIRS.length + at) % 12) / 4;
        while (performance.now() < until) await new Promise((resolve) => setImmediate(resolve));
        const here = await takeAdminAway(accounts, pair[0]);
        const [there] = (await answered) as [unknown];
        await oneIsLeft(database, pair, [here, there]);
      }
    }
  } finally {
    child.kill();
  }
}
