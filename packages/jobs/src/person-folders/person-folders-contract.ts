import { isAbsolute } from 'node:path';
import {
  asPersonId,
  PersonFolderError,
  type PersonFolderProblem,
  type PersonFolders,
  type PersonId,
} from '@unlisted/core';
import { FakeKnownPeople } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** What the suite needs from one implementation: the folders, and ways to lose them. */
export interface PersonFoldersHarness {
  readonly folders: PersonFolders;
  /** The disk with everybody's folders is no longer mounted. */
  unmount(): Promise<void>;
  mount(): Promise<void>;
  /** One person's folder is gone, for example because a restore left it out. */
  lose(personId: PersonId): Promise<void>;
  close(): Promise<void>;
}

export const alice = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11');
export const bob = asPersonId('7a1f9c42-3e8d-4c06-8b9a-d5e4c3b2a190');

/** The database is said to know every one of these, so only their form keeps them out. */
export const NOT_AN_ID: readonly (readonly [string, string])[] = [
  ['nothing', ''],
  ['a step up', '../x'],
  ['a step up to a real id', `../people/${alice}`],
  ['an absolute path', '/etc'],
  ['the folder itself', '.'],
  ['a folder inside a person', `${alice}/outbox`],
  ['an id in capitals', alice.toUpperCase()],
  ['an id with one capital', alice.replace('c', 'C')],
  ['an id in braces', `{${alice}}`],
  ['an id without hyphens', alice.replaceAll('-', '')],
  ['an id and a line break', `${alice}\n`],
  ['an id and a null byte', `${alice}\0`],
  ['an id with a full-width digit', alice.replace('0', '\uff10')],
  ['an id with a hyphen of another kind', alice.replace('-', '\u2010')],
  ['an id that is too long', `${alice}0`],
];

/** Gives the error, so that a test can look at more than its problem. */
export async function refusal(
  attempt: Promise<unknown>,
  problem: PersonFolderProblem,
): Promise<PersonFolderError> {
  const error = await attempt.then(
    () => 'it was not refused',
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(PersonFolderError);
  expect(error).toMatchObject({ problem });
  return error as PersonFolderError;
}

/** The behaviour every `PersonFolders` must have, whether a fake or a real disk. */
export function describePersonFoldersContract(
  implementation: string,
  createHarness: (people: FakeKnownPeople) => Promise<PersonFoldersHarness>,
): void {
  describe(`[isolation-rule-1] PersonFolders contract: ${implementation}`, () => {
    let harness: PersonFoldersHarness;
    let folders: PersonFolders;
    let people: FakeKnownPeople;

    beforeEach(async () => {
      people = new FakeKnownPeople();
      harness = await createHarness(people);
      folders = harness.folders;
    });

    afterEach(async () => {
      await harness.close();
    });

    describe('in an installation with two people', () => {
      beforeEach(async () => {
        await folders.setUp();
        people.add(alice, bob);
      });

      it('gives each person a folder of their own, and always the same one', async () => {
        await folders.create(alice);
        await folders.create(bob);
        const path = await folders.open(alice);
        expect(isAbsolute(path)).toBe(true);
        expect(path.endsWith(`/people/${alice}`)).toBe(true);
        expect(await folders.open(alice)).toBe(path);
        expect(await folders.open(bob)).toBe(path.replace(alice, bob));
      });

      it('gives nobody a folder whom the database does not know', async () => {
        const carol = asPersonId('5b2e7d90-1c4f-4a63-b8e7-90f1a2b3c4d5');
        await refusal(folders.create(carol), 'unknown-person');
        await refusal(folders.open(carol), 'unknown-person');
        people.add(carol);
        await refusal(folders.open(carol), 'missing');
      });

      it.each(NOT_AN_ID)('refuses %s in place of an id', async (_what, value) => {
        await folders.create(alice);
        const id = asPersonId(value);
        people.add(id);
        await refusal(folders.create(id), 'unknown-person');
        await refusal(folders.open(id), 'unknown-person');
      });

      it('never makes a folder by opening it', async () => {
        await refusal(folders.open(alice), 'missing');
        await refusal(folders.open(alice), 'missing');
      });

      it('does not bring back a folder that is gone', async () => {
        await folders.create(alice);
        await folders.create(bob);
        await harness.lose(alice);
        await folders.setUp();
        await refusal(folders.open(alice), 'missing');
        await refusal(folders.open(alice), 'missing');
        await expect(folders.open(bob)).resolves.toContain(bob);
      });

      it('refuses to make a second folder for a person', async () => {
        await folders.create(alice);
        await refusal(folders.create(alice), 'already-there');
        await expect(folders.open(alice)).resolves.toContain(alice);
      });

      it('makes one folder when two callers ask at once', async () => {
        const attempts = await Promise.allSettled([
          folders.create(alice),
          folders.create(alice),
          folders.create(bob),
        ]);
        const [first, second, other] = attempts.map(({ status }) => status);
        expect([first, second].sort()).toEqual(['fulfilled', 'rejected']);
        expect(other).toBe('fulfilled');
        const refused = attempts.find((attempt) => attempt.status === 'rejected');
        expect(refused?.reason).toMatchObject({ problem: 'already-there' });
        await expect(folders.open(alice)).resolves.toContain(alice);
      });

      it('refuses everything while the disk is not mounted, and makes nothing on it', async () => {
        await folders.create(alice);
        await harness.unmount();
        await refusal(folders.open(alice), 'no-data');
        await refusal(folders.create(bob), 'no-data');
        await refusal(folders.setUp(), 'no-data');
        await refusal(folders.open(alice), 'no-data');
        await harness.mount();
        await expect(folders.open(alice)).resolves.toContain(alice);
        await refusal(folders.open(bob), 'missing');
      });
    });

    it('keeps the folders when it is set up again', async () => {
      await folders.setUp();
      await folders.setUp();
      people.add(alice);
      await folders.create(alice);
      await folders.setUp();
      await expect(folders.open(alice)).resolves.toContain(alice);
    });

    it('is not set up once the database knows somebody', async () => {
      people.add(alice);
      await refusal(folders.setUp(), 'no-data');
      await refusal(folders.create(alice), 'no-data');
      await refusal(folders.open(alice), 'no-data');
    });
  });
}
