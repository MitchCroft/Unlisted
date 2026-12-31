import { createHash } from 'node:crypto';
import { inspect } from 'node:util';
import {
  AuditEntryError,
  asAccountId,
  asAuditEntryId,
  asPersonId,
  type AuditEntry,
  type AuditEntryId,
  type AuditRepository,
  type NewAuditEntry,
} from '@unlisted/core';
import type { FakeClock } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** What the suite needs from one implementation. Its trail is empty. */
export interface AuditRepositoryHarness {
  readonly repository: AuditRepository;
  /** The one that the repository uses. It begins at `START`. */
  readonly clock: FakeClock;
  /** Makes the details of an entry unreadable, as a disk or another program could. */
  damage(id: AuditEntryId): Promise<void>;
  close(): Promise<void>;
}

export const START = new Date('2026-12-29T01:00:02.345Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const YEARS = 4_000 * DAY_MS;

export const owner = asAccountId('9f3f0c5e-7a51-4a0f-8a37-0d6b1c2e3f40');
export const ann = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11');
export const ben = asPersonId('7a1f9c42-3e8d-4c06-8b9a-d5e4c3b2a190');

/** The id of the entry with this name, in the form that the app's own ids have. Always the same one. */
export function idOf(name: string): AuditEntryId {
  const hex = createHash('sha256').update(name).digest('hex');
  const parts = [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
  ];
  return asAuditEntryId([...parts, hex.slice(20, 32)].join('-'));
}

/** As code without types, or with a wrong cast, could give it too. */
type Given = Readonly<Partial<Record<keyof NewAuditEntry, unknown>>>;

export const entry = (name: string, more: Given = {}): NewAuditEntry =>
  ({
    id: idOf(name),
    personId: ann,
    accountId: owner,
    action: 'batch-approved',
    details: { letters: 3 },
    ...more,
  }) as NewAuditEntry;
/** One that nobody is named in, such as a login with a name that no account has. */
export const login = { personId: undefined, action: 'login', details: {} } as const;

/** The behaviour every `AuditRepository` must have, whether a fake or a real database. */
export function describeAuditRepositoryContract(
  implementation: string,
  create: () => Promise<AuditRepositoryHarness>,
): void {
  describe(`[contract-tests] AuditRepository: ${implementation}`, () => {
    let harness: AuditRepositoryHarness;
    let repository: AuditRepository;
    let clock: FakeClock;
    beforeEach(async () => {
      harness = await create();
      ({ repository, clock } = harness);
    });
    afterEach(() => harness.close());

    const idsOf = async (personId = ann): Promise<readonly string[]> =>
      (await repository.list(personId)).entries.map(({ id }) => id);

    /** An entry on each of these days from now on, named after its day. The clock stays at the last. */
    async function writeOn(days: Iterable<number>, name = 'day'): Promise<void> {
      const start = clock.now().getTime();
      for (const day of days) {
        clock.advanceMs(start + day * DAY_MS - clock.now().getTime());
        await repository.add(entry(`${name}-${String(day)}`));
      }
    }

    describe('[audit-trail] entries', () => {
      it('are given back as they were written, with the time of the clock', async () => {
        const plain = entry('one');
        const full = entry('two', {
          action: 'more-companies-agreed',
          details: { startingSet: 'people-search', workContacts: true, companies: 0 },
        });
        const skipped = entry('three', {
          action: 'letter-skipped',
          details: { request: 'req-549c0580' },
        });
        const shared = entry('four', { action: 'sharing-granted', details: { account: owner } });
        const unknown = entry('five', { ...login, personId: ann, accountId: undefined });
        const expected: AuditEntry[] = [];
        for (const each of [plain, full, skipped, shared, unknown]) {
          expected.unshift({ ...each, occurredAt: clock.now() });
          await repository.add(each);
          clock.advanceMs(1);
        }
        expect(await repository.list(ann)).toStrictEqual({ entries: expected, damaged: [] });
      });

      it('are only those about the person', async () => {
        await repository.add(entry('one'));
        await repository.add(entry('two', { personId: ben }));
        await repository.add(entry('three', login));
        expect(await idsOf()).toEqual([idOf('one')]);
        expect(await idsOf(ben)).toEqual([idOf('two')]);
        expect(await idsOf(asPersonId(idOf('nobody')))).toEqual([]);
      });

      it('of the same moment always come in the same order', async () => {
        for (const id of ['b', 'd', 'a', 'c']) await repository.add(entry(id));
        const ids = await idsOf();
        expect(ids.toSorted()).toEqual(['a', 'b', 'c', 'd'].map(idOf).toSorted());
        await repository.add(entry('other', { personId: ben }));
        expect(await idsOf()).toEqual(ids);
      });

      it('do not change with what they were made from, or with what was read', async () => {
        const details: Record<string, number> = { letters: 3 };
        await repository.add(entry('one', { details }));
        details['letters'] = 4;
        const [read] = (await repository.list(ann)).entries;
        Object.assign(read?.details ?? {}, { letters: 5 });
        read?.occurredAt.setTime(0);
        expect((await repository.list(ann)).entries).toEqual([
          { ...entry('one'), occurredAt: START },
        ]);
      });

      it('are never written twice, and the first one stays', async () => {
        await repository.add(entry('one'));
        const others = [
          {},
          { personId: ben },
          { personId: undefined },
          { ...login, personId: ben },
        ];
        for (const other of others) {
          const refused = repository.add(entry('one', other));
          await expect(refused).rejects.not.toBeInstanceOf(AuditEntryError);
        }
        expect((await repository.list(ann)).entries).toEqual([
          { ...entry('one'), occurredAt: START },
        ]);
        expect(await idsOf(ben)).toEqual([]);
      });

      it.each([
        ['the action', { action: 'Marker Name' }],
        ['a detail', { details: { reason: 'Marker Name' } }],
        ['the name of a detail', { details: { letters: 3, 'Marker Name': true } }],
        ...['id', 'personId', 'accountId'].flatMap((id): [string, Given][] => [
          [`${id} (a mail address)`, { [id]: 'Marker@example.org' }],
          [`${id} (a name)`, { [id]: 'Marker Name' }],
          [`${id} (a long text)`, { [id]: 'Marker'.repeat(200_000) }],
        ]),
      ])('are refused with a text in %s', async (_where, more) => {
        const error: unknown = await repository.add(entry('one', more)).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(AuditEntryError);
        expect(inspect(error, { depth: Infinity, showHidden: true })).not.toContain('Marker');
        expect(await repository.list(ann)).toEqual({ entries: [], damaged: [] });
      });

      it('hold only what was checked, also when the details turn into a text by themselves', async () => {
        const details = Object.create({ toJSON: () => 'Marker Name' }) as Record<string, number>;
        details['letters'] = 3;
        await repository.add(entry('one', { details }));
        expect(await repository.list(ann)).toEqual({
          entries: [{ ...entry('one'), occurredAt: START }],
          damaged: [],
        });
      });

      it('are all there when one is damaged, which is named', async () => {
        await writeOn([0, 1, 2]);
        await harness.damage(idOf('day-1'));
        const { entries, damaged } = await repository.list(ann);
        expect(entries.map(({ id }) => id)).toEqual([idOf('day-2'), idOf('day-0')]);
        expect(damaged).toEqual([{ id: idOf('day-1'), place: 'audit_event.details' }]);
      });
    });

    describe('[audit-trail] removing old entries', () => {
      /** One on each of 41 days. The two that say how late it is are then those of day 37 and 34. */
      const every = [...Array(41).keys()];

      it('removes what is older, whomever it is about, and nothing else', async () => {
        await repository.add(entry('about-ben', { personId: ben }));
        await repository.add(entry('about-nobody', login));
        await writeOn(every);
        expect(await repository.removeOlderThan(30)).toBe(6);
        expect(await idsOf()).toEqual(
          every
            .slice(4)
            .toReversed()
            .map((day) => idOf(`day-${String(day)}`)),
        );
        expect(await idsOf(ben)).toEqual([]);
        expect(await repository.removeOlderThan(30)).toBe(0);
        expect(await repository.removeOlderThan(7)).toBe(23);
        expect(await idsOf()).toHaveLength(14);
      });

      it('removes damaged ones too', async () => {
        await writeOn(every);
        await harness.damage(idOf('day-0'));
        await harness.damage(idOf('day-40'));
        expect(await repository.removeOlderThan(30)).toBe(4);
        expect((await repository.list(ann)).damaged.map(({ id }) => id)).toEqual([idOf('day-40')]);
      });

      it.each([0, 1, 6, -1, -36_500, 7.5, 36_501, Number.NaN, Infinity, -Infinity])(
        'refuses %d days and removes nothing',
        async (days) => {
          await writeOn(every);
          await expect(repository.removeOlderThan(days)).rejects.toThrow(RangeError);
          expect(await idsOf()).toHaveLength(every.length);
        },
      );

      it('removes nothing as long as the trail does not say how late it is', async () => {
        expect(await repository.removeOlderThan(7)).toBe(0);
        await writeOn([0, 1, 2]);
        clock.advanceMs(YEARS);
        expect(await repository.removeOlderThan(7)).toBe(0);
        expect(await idsOf()).toHaveLength(3);
      });

      it('removes nothing newer while the clock is years ahead, also when that is written', async () => {
        await writeOn(every);
        clock.advanceMs(YEARS);
        expect(await repository.removeOlderThan(100)).toBe(0);
        await writeOn([0, 1, 2], 'wrong');
        expect(await repository.removeOlderThan(100)).toBe(0);
        clock.advanceMs(-YEARS);
        expect(await repository.removeOlderThan(100)).toBe(0);
        // Another time, much later.
        clock.advanceMs(2 * YEARS);
        await writeOn([0], 'again');
        expect(await repository.removeOlderThan(100)).toBe(0);
        expect(await idsOf()).toHaveLength(every.length + 4);
      });

      it('leaves an entry with a time from before there was the app', async () => {
        clock.advanceMs(-START.getTime());
        await repository.add(entry('without-a-clock'));
        expect(await repository.removeOlderThan(7)).toBe(0);
        clock.advanceMs(START.getTime());
        await writeOn(every);
        expect(await repository.removeOlderThan(7)).toBe(27);
        expect((await idsOf()).at(-1)).toBe(idOf('without-a-clock'));
      });
    });
  });
}
