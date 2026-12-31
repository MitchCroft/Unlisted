import { asAccountId } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { ann, ben, seedPeople } from '../jobs/test-support.js';
import { guardedJobs, recordOf, testDatabases } from './test-support.js';

const admin = {
  accountId: asAccountId('0c6d3b1e-5f0a-4b7e-9d53-0000000000ad'),
  role: 'admin',
} as const;
const OLDER = { ...recordOf(['alpha', 'bravo'], undefined, 'draft'), fingerprint: 'older' };
const NEWEST = { ...recordOf(['alpha', 'bravo']), fingerprint: 'newest' };

describe.each(testDatabases())('[isolation-rule-7] jobs and older copies on %s', (_name, open) => {
  it('stop one person until an admin says "use what is there", when none of their jobs is left', async () => {
    const database = await open();
    await seedPeople(database);
    const it = guardedJobs(database, { pollEveryMs: 2 }, (person) => it.readModel.rebuild(person));
    const { add, check, folders, next, repository, stateOf } = it;
    let runner = it.start();
    const run = async (id: string, person = ann): Promise<string | undefined> => {
      await add(id, person);
      await expect.poll(() => stateOf(id, person)).toMatch(/done|failed/);
      return stateOf(id, person);
    };
    try {
      next.push(OLDER, NEWEST);
      expect([await run('1'), await run('2')]).toEqual(['done', 'done']);
      folders.set(ann, OLDER);
      expect([await run('3'), await run('4', ben)]).toEqual(['failed', 'done']);

      // This one was approved before the older copy is accepted. It never runs after that.
      await runner.stop();
      await add('5', ann);
      const shown = OLDER.fingerprint;
      expect(await check.useWhatIsThere(admin, ann, shown)).toEqual({
        ok: false,
        reason: 'jobs-left',
      });
      runner = it.start();
      await expect.poll(() => stateOf('5', ann)).toBe('failed');
      expect(await check.useWhatIsThere(admin, ann, shown)).toEqual({ ok: true });
      expect(await repository.listWaiting(ann)).toEqual(OLDER.waiting);
      expect(await run('6')).toBe('done');
    } finally {
      await runner.stop();
      await database.close();
    }
  });
});
