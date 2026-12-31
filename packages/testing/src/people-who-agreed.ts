import { asAccountId, type NewConsent, type PersonId } from '@unlisted/core';
import { FakePersonRepository } from './fake-person-repository.js';

const owner = asAccountId('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
const at = new Date('2026-12-29T12:00:00Z');

export const A_CONSENT: NewConsent = {
  givenBy: owner,
  givenAt: at,
  givenFor: 'self',
  wording: 'Synthetic text',
};

/** People with a consent that counts, for what sends nothing without one. */
export function peopleWhoAgreed(...ids: readonly PersonId[]): FakePersonRepository {
  const people = new FakePersonRepository();
  for (const [number, id] of ids.entries()) {
    // It is there at once: nothing in memory waits.
    void people.add({
      id,
      owner,
      displayName: 'Zoë',
      startingSet: 'people-search',
      workContacts: false,
      reviewMode: 'every_batch',
      // The same details a second time would be the same person, who is not added again.
      profile: {
        name: 'Zoë Example',
        email: `zoe-${String(number)}@example.org`,
        place: 'australia',
      },
      consent: A_CONSENT,
    });
  }
  return people;
}

export const takeBack = (people: FakePersonRepository, id: PersonId): Promise<boolean> =>
  people.takeBackConsent(id, { by: owner, at });
