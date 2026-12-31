import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DamagedStateError } from './errors.js';
import { readListedBrokers, type ListedBroker } from './listed-brokers.js';

describe('[read-state-defensively] what the broker list of a person says', () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'unlisted-brokers-'));
  });
  afterEach(() => {
    rmSync(home, { recursive: true });
  });

  const read = (state: unknown): Promise<ReadonlyMap<string, ListedBroker>> => {
    writeFileSync(join(home, 'state.json'), JSON.stringify(state));
    return readListedBrokers(home);
  };

  it('is who is left out, who sells work contact details, and both names of each', async () => {
    const brokers = {
      a: { name: 'Alpha' },
      b: { name: 'Bravo', alias: 'Bravissimo', business: true },
      c: { name: 'Charlie', business: false },
    };
    const none = { isLeftOut: false, sellsWorkContacts: false };
    expect(Object.fromEntries(await read({ brokers, skip: ['b', 'not-on-the-list'] }))).toEqual({
      a: { ...none, names: ['Alpha', ''] },
      b: { names: ['Bravo', 'Bravissimo'], isLeftOut: true, sellsWorkContacts: true },
      c: { ...none, names: ['Charlie', ''] },
    });
    // Upstream has no list of them before somebody is left out.
    expect((await read({ brokers })).get('b')).toMatchObject({ isLeftOut: false });
  });

  it.each([
    ['no brokers', {}],
    ['odd brokers', { brokers: ['marker'] }],
    ['an odd broker', { brokers: { a: 'marker' } }],
    ['a broker without a name', { brokers: { a: { email: 'marker' } } }],
    ['an odd other name', { brokers: { a: { name: 'A', alias: ['marker'] } } }],
    ['an odd mark', { brokers: { a: { name: 'A', business: 'marker' } } }],
    ['an odd list of those left out', { brokers: {}, skip: 'marker' }],
  ])('is refused with %s, without quoting the record', async (_, state) => {
    const error: unknown = await read(state).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(DamagedStateError);
    expect(String(error)).not.toContain('marker');
  });

  it('is refused without a record', async () => {
    await expect(readListedBrokers(home)).rejects.toBeInstanceOf(DamagedStateError);
  });
});
