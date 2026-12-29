import { asPersonId } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { FakeKnownPeople } from './fake-person-folders.js';

const alice = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11');
const bob = asPersonId('7a1f9c42-3e8d-4c06-8b9a-d5e4c3b2a190');

// #167 brings the real ones, and with them one contract suite for all.
describe('[isolation-rule-1] FakeKnownPeople', () => {
  it('records no folder for a person it does not know', async () => {
    const people = new FakeKnownPeople().add(alice);
    await expect(people.recordFolder(bob)).rejects.toThrow('No such person');
    expect(await people.folderStatus(bob)).toBe('unknown-person');
    expect(await people.hasAnyFolder()).toBe(false);
  });

  // Otherwise a test could give a person a second folder without noticing.
  it('keeps the record of a folder when the person is added again', async () => {
    const people = new FakeKnownPeople().add(alice);
    await people.recordFolder(alice);
    people.add(alice, bob);
    expect(await people.folderStatus(alice)).toBe('made');
    expect(await people.folderStatus(bob)).toBe('never-made');
  });
});
