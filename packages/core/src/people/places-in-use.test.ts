import { FakePersonRepository, RecordingLogger } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { asAccountId, asPersonId, type PersonId } from '../ids.js';
import type { PersonProfile } from '../ports/upstream.js';
import { PlacesInUse } from './places-in-use.js';
import { ZOE } from './test-support.js';

const zoe = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000001');
const ben = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000002');
const cleo = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000003');
const owner = asAccountId('account-owner');

const IN_TEXAS: PersonProfile = {
  ...{ name: 'Zoë Example', email: 'zoe@example.org' },
  ...{ region: 'Texas', country: 'United States', place: 'us_other' },
};
const BEN_THERE = { ...IN_TEXAS, name: 'Ben Example' };
const placeInUse = ({ place, region }: PersonProfile): string =>
  place === 'us_other' && region === 'Texas' ? 'texas' : place;

async function world(people: Readonly<Record<PersonId, PersonProfile>>) {
  const repository = new FakePersonRepository();
  const logger = new RecordingLogger();
  for (const [id, profile] of Object.entries(people)) {
    await repository.add({
      ...{ id: asPersonId(id), owner, displayName: 'Mum', profile },
      ...{ startingSet: 'all', workContacts: true, reviewMode: 'every_batch' },
      consent: {
        ...{ givenBy: owner, givenAt: new Date('2026-12-01T00:00:00Z') },
        ...{ givenFor: 'self', wording: 'Yes' },
      },
    });
  }
  const service = new PlacesInUse(repository, placeInUse, logger);
  return { repository, logger, follow: () => service.follow() };
}

describe('[profile] a start with a removal tool that has a new place for somebody', () => {
  it('follows it, also for somebody without a folder, and asks nobody to agree again', async () => {
    const { repository, logger, follow } = await world({ [zoe]: IN_TEXAS, [ben]: BEN_THERE });
    await repository.recordFolder(zoe);
    const before = await repository.find(zoe);
    expect(before?.consent).toBeDefined();
    await follow();
    expect(await repository.find(zoe)).toEqual({
      ...before,
      profile: { ...IN_TEXAS, place: 'texas' },
    });
    expect((await repository.find(ben))?.profile?.place).toBe('texas');
    expect(logger.entries).toMatchObject([{ level: 'info', fields: { people: 2 } }]);
    await follow();
    expect(logger.entries).toHaveLength(1);
  });

  it('leaves everybody else as they are, and says nothing', async () => {
    const people = { [zoe]: ZOE, [ben]: { ...IN_TEXAS, region: 'Ohio' } };
    const { repository, logger, follow } = await world(people);
    const before = [await repository.find(zoe), await repository.find(ben)];
    await follow();
    expect([await repository.find(zoe), await repository.find(ben)]).toEqual(before);
    expect(logger.entries).toEqual([]);
  });

  it('goes on with the others when one cannot be read, and names no detail of them', async () => {
    const { repository, logger, follow } = await world({
      ...{ [zoe]: IN_TEXAS, [ben]: BEN_THERE, [cleo]: { ...IN_TEXAS, name: 'Cleo' } },
    });
    repository.makeUnreadable(ben);
    await follow();
    expect((await repository.find(cleo))?.profile?.place).toBe('texas');
    expect(logger.entries).toMatchObject([
      { level: 'warn', fields: { personId: ben, error: 'UnreadablePersonError' } },
      { level: 'info', fields: { people: 2 } },
    ]);
    expect(JSON.stringify(logger.entries)).not.toMatch(/Zoë|example\.org|Texas/);
  });
});
