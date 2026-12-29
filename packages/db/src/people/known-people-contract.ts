import { asPersonId } from '@unlisted/core';
import type { KnownPeople, PersonId } from '@unlisted/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** What the suite needs from one implementation. */
export interface KnownPeopleHarness {
  readonly people: KnownPeople;
  /** Adds a person. For one who is there already it may refuse or do nothing. */
  addPerson(personId: PersonId): Promise<unknown>;
  close(): Promise<void>;
}

const alice = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11');
const bob = asPersonId('7a1f9c42-3e8d-4c06-8b9a-d5e4c3b2a190');

/** The behaviour every `KnownPeople` must have, whether a fake or a real database. */
export function describeKnownPeopleContract(
  implementation: string,
  createHarness: () => Promise<KnownPeopleHarness>,
): void {
  describe(`[isolation-rule-1] KnownPeople contract: ${implementation}`, () => {
    let harness: KnownPeopleHarness | undefined;
    let people: KnownPeople;

    beforeEach(async () => {
      harness = await createHarness();
      people = harness.people;
    });

    afterEach(async () => {
      await harness?.close();
      harness = undefined;
    });

    it('knows nobody at first', async () => {
      expect(await people.folderStatus(alice)).toBe('unknown-person');
      expect(await people.hasAnyFolder()).toBe(false);
    });

    it('has no folder for a new person until one is recorded', async () => {
      await harness?.addPerson(alice);
      expect(await people.folderStatus(alice)).toBe('never-made');
      expect(await people.hasAnyFolder()).toBe(false);
      await people.recordFolder(alice);
      expect(await people.folderStatus(alice)).toBe('made');
      expect(await people.hasAnyFolder()).toBe(true);
    });

    it('takes it as harmless when a folder is recorded again', async () => {
      await harness?.addPerson(alice);
      await people.recordFolder(alice);
      await people.recordFolder(alice);
      expect(await people.folderStatus(alice)).toBe('made');
    });

    it('records a folder for that one person only', async () => {
      await harness?.addPerson(alice);
      await harness?.addPerson(bob);
      await people.recordFolder(bob);
      expect(await people.folderStatus(alice)).toBe('never-made');
      expect(await people.folderStatus(bob)).toBe('made');
    });

    it('records no folder for a person it does not know', async () => {
      await harness?.addPerson(alice);
      await expect(people.recordFolder(bob)).rejects.toThrow('No such person');
      expect(await people.folderStatus(bob)).toBe('unknown-person');
      expect(await people.hasAnyFolder()).toBe(false);
    });

    // Otherwise a person could be given a second folder without anybody noticing.
    it('keeps the record of a folder when the person is added again', async () => {
      await harness?.addPerson(alice);
      await people.recordFolder(alice);
      await harness?.addPerson(alice).catch(() => 'refused');
      expect(await people.folderStatus(alice)).toBe('made');
    });
  });
}
