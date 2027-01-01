import {
  FakeAuditRepository,
  FakePersonFolders,
  FakePersonRepository,
  FakeClock,
  FakeUpstreamGateway,
  NEVER_STOPS,
  RecordingLogger,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { AccessService } from '../access/authorise.js';
import { asAccountId, asRequestRef } from '../ids.js';
import type { JobArguments } from '../jobs/job-arguments.js';
import type { KeptBack } from '../requests/kept-back.js';
import { chosenCompanies, whatToPrepare } from './chosen-companies.js';
import { FEWEST_COMPANIES } from './more-companies.js';
import { People, type PersonResult } from './people.js';
import type { Person } from './person.js';
import { PLACES, SequentialUuids, ZOE } from './test-support.js';

const KEPT_BACK: KeptBack = {
  requests: new Map([[asRequestRef('req-0000000b'), { reason: 'left-out', since: undefined }]]),
  damaged: [],
};
const owner = {
  accountId: asAccountId('acc00000-0000-4000-8000-000000000001'),
  role: 'user',
} as const;

function personOf(result: PersonResult): Person {
  if (!result.ok) throw new Error(`Refused: ${result.reason}`);
  return result.person;
}

describe('[job-cycle] whatToPrepare', () => {
  it('takes the companies from the person when the job runs, and only the limits from the job', async () => {
    const repository = new FakePersonRepository();
    const folders = new FakePersonFolders(repository);
    await folders.setUp();
    const people = new People({
      repository,
      access: new AccessService(repository),
      folders,
      audit: new FakeAuditRepository(new FakeClock()),
      places: PLACES,
      clock: new FakeClock(),
      ids: new SequentialUuids(),
      logger: new RecordingLogger(),
    });
    const { id, profileVersion } = personOf(await people.add(owner, { profile: ZOE }));
    const gateway = new FakeUpstreamGateway();
    gateway.brokers = [
      ...['a', 'b'].map((key) => ({
        key,
        name: `People ${key}`,
        email: `${key}@example.org`,
        peopleSearch: true,
      })),
      { key: 'c', name: 'Other', email: 'c@example.org' },
      { key: 'd', name: 'Seller', email: 'd@example.org', workContacts: true },
    ];
    await gateway.setProfile(id, ZOE, NEVER_STOPS);

    await people.changeSettings(owner, id, {
      startingSet: 'all',
      workContacts: true,
      moreCompaniesConfirmed: {
        settings: ['startingSet', 'workContacts'],
        companies: 700,
        basedOn: profileVersion,
        countedFrom: FEWEST_COMPANIES,
      },
    });
    const whenQueued = personOf(await people.find(owner, id));
    expect(chosenCompanies(whenQueued)).toEqual({ brokers: 'all', workContacts: true });
    const doubtful = asRequestRef('req-0000000a');
    const queued: JobArguments = { atMostLetters: 1, atMostForms: 0 };
    await people.changeSettings(owner, id, { startingSet: 'people-search' });

    const what = whatToPrepare(
      personOf(await people.find(owner, id)),
      queued,
      [doubtful],
      false,
      KEPT_BACK,
    );
    expect(what).toEqual({
      brokers: 'people-search',
      workContacts: true,
      mayHaveGone: [doubtful],
      letters: 1,
      forms: 0,
      keptBack: KEPT_BACK,
    });
    expect(
      whatToPrepare(personOf(await people.find(owner, id)), {}, [], true, KEPT_BACK),
    ).toMatchObject({
      withoutReminders: true,
    });
    await gateway.prepare(id, what, NEVER_STOPS);
    expect((await gateway.readRecord(id)).requests.map(({ brokerKey }) => brokerKey)).toEqual([
      'a',
    ]);
    // Without a limit, still nobody else.
    await gateway.prepare(
      id,
      whatToPrepare(personOf(await people.find(owner, id)), {}, [], false, KEPT_BACK),
      NEVER_STOPS,
    );
    expect((await gateway.readRecord(id)).requests).toHaveLength(2);
  });
});
