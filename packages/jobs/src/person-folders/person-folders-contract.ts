import { isAbsolute } from 'node:path';
import {
  asPersonId,
  PersonFolderError,
  type PersonFolderProblem,
  type PersonFolders,
  type PersonId,
} from '@unlisted/core';
import { FakeKnownPeople } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** What the suite needs from one implementation: the folders, what is in them, and ways to lose them. */
export interface PersonFoldersHarness {
  readonly folders: PersonFolders;
  /** The disk with everybody's folders is no longer mounted. What it was mounted on stays. */
  unmount(): Promise<void>;
  mount(): Promise<void>;
  /** One person's folder is gone, for example because a restore left it out. */
  lose(personId: PersonId): Promise<void>;
  /** Puts a record of letters into a person's folder, as a job does. */
  writeLetters(personId: PersonId, letters: string): Promise<void>;
  readLetters(personId: PersonId): Promise<string | undefined>;
  close(): Promise<void>;
}

export const alice = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11');
export const bob = asPersonId('7a1f9c42-3e8d-4c06-8b9a-d5e4c3b2a190');
export const carol = asPersonId('5b2e7d90-1c4f-4a63-b8e7-90f1a2b3c4d5');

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
        await refusal(folders.create(carol), 'unknown-person');
        await refusal(folders.open(carol), 'unknown-person');
        people.add(carol);
        await refusal(folders.open(carol), 'never-made');
      });

      it.each(NOT_AN_ID)('refuses %s in place of an id', async (_what, value) => {
        await folders.create(alice);
        const id = asPersonId(value);
        people.add(id);
        await refusal(folders.create(id), 'unknown-person');
        await refusal(folders.open(id), 'unknown-person');
      });

      it('never makes a folder by opening it', async () => {
        await refusal(folders.open(alice), 'never-made');
        await people.recordFolder(alice);
        await refusal(folders.open(alice), 'missing');
        await refusal(folders.open(alice), 'missing');
      });

      it('never makes a second folder for a person', async () => {
        await folders.create(alice);
        await refusal(folders.create(alice), 'already-made');
        await expect(folders.open(alice)).resolves.toContain(alice);
      });

      it('does not bring back a folder that is gone, whatever is called', async () => {
        await folders.create(alice);
        await folders.create(bob);
        await harness.lose(alice);
        const error = await refusal(folders.open(alice), 'missing');
        expect(error.affects).toBe('this-person');
        await refusal(folders.create(alice), 'already-made');
        await folders.setUp();
        await refusal(folders.open(alice), 'missing');
        await expect(folders.open(bob)).resolves.toContain(bob);
      });

      it('makes one folder when several callers ask at once', async () => {
        const attempts = await Promise.allSettled([
          folders.create(alice),
          folders.create(alice),
          folders.create(alice),
        ]);
        const refused = attempts.filter((attempt) => attempt.status === 'rejected');
        expect(refused.length).toBeLessThan(attempts.length);
        for (const { reason } of refused) expect(reason).toMatchObject({ problem: 'already-made' });
        await expect(folders.open(alice)).resolves.toContain(alice);
      });

      it('goes on after a crash between making a folder and recording it', async () => {
        const crash = new Error('The app stopped here');
        vi.spyOn(people, 'recordFolder').mockRejectedValueOnce(crash);
        await expect(folders.create(alice)).rejects.toBe(crash);
        // Nothing can be sent from a folder that is not recorded, or it could be made a second time.
        await refusal(folders.open(alice), 'never-made');
        await folders.create(alice);
        await expect(folders.open(alice)).resolves.toContain(alice);
        await refusal(folders.create(alice), 'already-made');
      });

      it('keeps the letters in a folder that the database no longer knows about', async () => {
        // The record does not last, as when an older database is restored later.
        vi.spyOn(people, 'recordFolder').mockResolvedValueOnce();
        await folders.create(alice);
        await harness.writeLetters(alice, 'sent to broker.example.org');
        await refusal(folders.open(alice), 'never-made');
        await folders.create(alice);
        await expect(folders.open(alice)).resolves.toContain(alice);
        expect(await harness.readLetters(alice)).toBe('sent to broker.example.org');
      });

      it('goes on when the folder was recorded but the answer was lost', async () => {
        const recordFolder = people.recordFolder.bind(people);
        const lost = new Error('The connection was lost');
        vi.spyOn(people, 'recordFolder').mockImplementationOnce(async (personId) => {
          await recordFolder(personId);
          throw lost;
        });
        await expect(folders.create(alice)).rejects.toBe(lost);
        await refusal(folders.create(alice), 'already-made');
        await expect(folders.open(alice)).resolves.toContain(alice);
      });

      it('opens a folder again without the database, and only one that it has opened', async () => {
        await folders.create(alice);
        await folders.create(bob);
        const path = await folders.open(alice);
        const away = new Error('The database does not answer');
        const folderStatus = vi.spyOn(people, 'folderStatus').mockRejectedValue(away);
        expect(await folders.open(alice, { again: true })).toBe(path);
        expect(folderStatus).not.toHaveBeenCalled();
        await expect(folders.open(bob, { again: true })).rejects.toBe(away);
        await expect(folders.open(alice)).rejects.toBe(away);
        expect(await folders.open(alice, { again: true })).toBe(path);
      });

      it('looks at the disk as before when it opens a folder again', async () => {
        await folders.create(alice);
        await folders.open(alice);
        await harness.unmount();
        await refusal(folders.open(alice, { again: true }), 'no-data');
        await harness.mount();
        await harness.lose(alice);
        await refusal(folders.open(alice, { again: true }), 'missing');
      });

      it('asks again once the database has not known a person any more', async () => {
        await folders.create(alice);
        await folders.open(alice);
        vi.spyOn(people, 'folderStatus').mockResolvedValue('unknown-person');
        await expect(folders.open(alice, { again: true })).resolves.toContain(alice);
        await refusal(folders.open(alice), 'unknown-person');
        await refusal(folders.open(alice, { again: true }), 'unknown-person');
      });

      it('refuses everything while the disk is not mounted, and makes nothing on it', async () => {
        await folders.create(alice);
        await harness.unmount();
        const error = await refusal(folders.open(alice), 'no-data');
        expect(error.affects).toBe('everybody');
        await refusal(folders.create(bob), 'no-data');
        await refusal(folders.setUp(), 'no-data');
        await refusal(folders.open(alice), 'no-data');
        await harness.mount();
        await expect(folders.open(alice)).resolves.toContain(alice);
        await refusal(folders.open(bob), 'never-made');
      });
    });

    it('looks whether the folder of all of them is there, and makes nothing', async () => {
      await refusal(folders.check(), 'no-data');
      await refusal(folders.check(), 'no-data');
      await folders.setUp();
      await expect(folders.check()).resolves.toBeUndefined();
      await harness.unmount();
      await refusal(folders.check(), 'no-data');
      await harness.mount();
      await expect(folders.check()).resolves.toBeUndefined();
    });

    it('keeps the folders when it is set up again', async () => {
      await folders.setUp();
      await folders.setUp();
      people.add(alice);
      await folders.create(alice);
      await folders.setUp();
      await expect(folders.open(alice)).resolves.toContain(alice);
    });

    it('is not set up again once anybody has had a folder', async () => {
      people.add(alice, bob);
      await people.recordFolder(bob);
      await refusal(folders.setUp(), 'no-data');
      await refusal(folders.create(alice), 'no-data');
      await refusal(folders.open(bob), 'no-data');
    });

    it('is set up when a person was saved before anybody had a folder', async () => {
      people.add(alice);
      await refusal(folders.create(alice), 'no-data');
      await folders.setUp();
      await folders.create(alice);
      await expect(folders.open(alice)).resolves.toContain(alice);
    });

    it('cannot tell a new installation from one without its disk, and still gives no second folder', async () => {
      // The first start was without the disk, so the folder "people" is on the mount point below it.
      await harness.unmount();
      await folders.setUp();
      await harness.mount();
      people.add(alice, bob);
      await refusal(folders.create(alice), 'no-data');
      await folders.setUp();
      await folders.create(alice);
      await harness.unmount();
      await refusal(folders.open(alice), 'missing');
      await refusal(folders.create(alice), 'already-made');
      await harness.mount();
      await expect(folders.open(alice)).resolves.toContain(alice);
    });
  });
}
