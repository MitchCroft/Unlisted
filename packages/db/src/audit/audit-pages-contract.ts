import {
  asAccountId,
  asAuditEntryId,
  asPersonId,
  type AuditEntryId,
  type AuditPage,
  type AuditRepository,
  type WhoseTrail,
} from '@unlisted/core';
import type { FakeClock } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ann,
  ben,
  entry,
  idOf,
  login,
  owner,
  type AuditRepositoryHarness,
} from './audit-repository-contract.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const stranger = asAccountId('5b2d8c10-64fe-4a9b-b0c7-1e2f3a4b5c6d');
const admin = asAccountId('c4a1e7d2-0b3f-4e58-9a6d-7f8e9d0c1b2a');

const refusedTo = (account: string, times = 3) => ({
  ...login,
  accountId: undefined,
  action: 'login-refused-to-account',
  details: { account, why: 'wrong-password', times, minutes: 60 },
});
const refusedToNobody = (times = 1) => ({
  ...login,
  accountId: undefined,
  action: 'login-refused',
  details: { why: 'unknown-address', times, minutes: 1 },
});

const idsOf = ({ lines }: AuditPage): readonly (AuditEntryId | undefined)[] =>
  lines.map((line) => (line.kind === 'entry' ? line.entry.id : line.damage.id));

/** Every page from the newest on. `between` runs after each of them. */
export async function readAll(
  repository: AuditRepository,
  whose: WhoseTrail,
  limit: number,
  between: (page: number) => Promise<void> = () => Promise.resolve(),
): Promise<readonly AuditPage[]> {
  const pages: AuditPage[] = [];
  let after: AuditEntryId | undefined;
  do {
    const page = await repository.page(whose, limit, after);
    if (page === undefined) throw new Error('The page that came next is not there');
    pages.push(page);
    await between(pages.length);
    after = page.next;
  } while (after !== undefined);
  return pages;
}

/** How every `AuditRepository` gives pages, whether a fake or a real database. */
export function describeAuditPagesContract(
  implementation: string,
  create: () => Promise<AuditRepositoryHarness>,
): void {
  describe(`[contract-tests] pages of AuditRepository: ${implementation}`, () => {
    let harness: AuditRepositoryHarness;
    let repository: AuditRepository;
    let clock: FakeClock;
    beforeEach(async () => {
      harness = await create();
      ({ repository, clock } = harness);
    });
    afterEach(() => harness.close());

    const first = async (whose: WhoseTrail, limit = 50): Promise<AuditPage> => {
      const page = await repository.page(whose, limit);
      if (page === undefined) throw new Error('The first page is not there');
      return page;
    };

    describe('[audit-trail] pages', () => {
      it.each([
        ['a person', { person: ann }, {}],
        ['an account', { account: owner }, login],
      ])(
        'of %s have each of 1,000 entries once, newest first, also while others are written',
        { timeout: 60_000 },
        async (_whose, whose, more) => {
          for (let each = 0; each < 1_000; each += 1) {
            // 400 of one moment in the middle, and groups of 7 around them.
            if ((each < 300 || each >= 700) && each % 7 === 0) clock.advanceMs(1);
            await repository.add(entry(`one-${String(each)}`, more));
            if (each % 10 !== 0) continue;
            await repository.add(entry(`of-ben-${String(each)}`, { personId: ben }));
            await repository.add(
              entry(`of-stranger-${String(each)}`, { ...login, accountId: stranger }),
            );
          }
          const pages = await readAll(repository, whose, 50, async (page) => {
            // Of the same moment as the newest ones, and later ones.
            if (page > 3) clock.advanceMs(1);
            await repository.add(entry(`new-${String(page)}`, more));
          });

          const ids = pages.flatMap(idsOf);
          expect(pages.map(({ lines }) => lines.length)).toEqual(Array(20).fill(50));
          const all = [...Array(1_000).keys()].map((each) => idOf(`one-${String(each)}`));
          expect(ids.toSorted()).toEqual(all.toSorted());
          const times = pages.flatMap(({ lines }) =>
            lines.map((line) => (line.kind === 'entry' ? line.entry.occurredAt.getTime() : 0)),
          );
          expect(times).toEqual(times.toSorted((a, b) => b - a));
          // The new ones are there at the next look.
          const again = (await readAll(repository, whose, 50)).flatMap(idsOf);
          expect(again).toHaveLength(1_020);
          expect(again.filter((id) => id !== undefined && ids.includes(id))).toEqual(ids);
        },
      );

      it('hold whole entries, in the order of the list', async () => {
        for (const name of ['a', 'b', 'c', 'd', 'e']) await repository.add(entry(name));
        const { entries } = await repository.list(ann);
        const pages = await readAll(repository, { person: ann }, 2);
        expect(pages.map(({ lines }) => lines.length)).toEqual([2, 2, 1]);
        expect(pages.flatMap(({ lines }) => lines)).toEqual(
          entries.map((each) => ({ kind: 'entry', entry: each })),
        );
      });

      it('end without another one, also when the last one is full', async () => {
        expect(await first({ person: ann })).toEqual({ lines: [], next: undefined });
        for (const name of ['a', 'b']) await repository.add(entry(name));
        expect(await first({ person: ann }, 2)).toMatchObject({ next: undefined });
        expect((await first({ person: ann }, 1)).next).toBeDefined();
      });

      it('have a damaged entry in its place, also as the last of a page, and all others', async () => {
        for (let each = 0; each < 7; each += 1) {
          await repository.add(entry(`one-${String(each)}`));
          clock.advanceMs(1);
        }
        const expected = [6, 5, 4, 3, 2, 1, 0].map((each) => idOf(`one-${String(each)}`));
        for (const each of [4, 1]) await harness.damage(idOf(`one-${String(each)}`));
        for (const limit of [1, 2, 3]) {
          const lines = (await readAll(repository, { person: ann }, limit)).flatMap(
            (page) => page.lines,
          );
          expect(idsOf({ lines, next: undefined })).toEqual(expected);
          expect(lines.map(({ kind }) => kind === 'damaged')).toEqual(
            [6, 5, 4, 3, 2, 1, 0].map((each) => each === 4 || each === 1),
          );
          expect(lines[2]).toEqual({
            kind: 'damaged',
            damage: { id: idOf('one-4'), place: 'audit_event.details' },
            occurredAt: new Date(clock.now().getTime() - 3),
          });
        }
      });
    });

    describe('[isolation-rule-2] pages', () => {
      it('of a person have nothing about another one, or about nobody', async () => {
        await repository.add(entry('of-ann'));
        await repository.add(entry('of-ben', { personId: ben }));
        await repository.add(entry('login', login));
        await repository.add(entry('refused', refusedTo(owner)));
        expect(idsOf(await first({ person: ann }))).toEqual([idOf('of-ann')]);
        expect(idsOf(await first({ person: ben }))).toEqual([idOf('of-ben')]);
        expect(idsOf(await first({ person: asPersonId(idOf('nobody')) }))).toEqual([]);
      });

      it('of an account have what it did and what was done to it, and nothing of another', async () => {
        const mine = ['login', 'refused', 'by-an-admin', 'by-the-service'];
        await repository.add(entry('login', login));
        await repository.add(entry('refused', refusedTo(owner)));
        const disabled = { ...login, action: 'account-disabled', details: { account: owner } };
        await repository.add(entry('by-an-admin', { ...disabled, accountId: admin }));
        await repository.add(
          entry('by-the-service', {
            ...disabled,
            accountId: undefined,
            action: 'admin-right-given',
          }),
        );
        await repository.add(entry('of-stranger', { ...login, accountId: stranger }));
        await repository.add(entry('to-stranger', refusedTo(stranger)));
        await repository.add(entry('to-nobody', refusedToNobody()));
        await repository.add(entry('about-ann'));
        await repository.add(
          entry('shared', {
            accountId: stranger,
            action: 'sharing-granted',
            details: { account: owner },
          }),
        );
        expect([...idsOf(await first({ account: owner }))].sort()).toEqual(mine.map(idOf).sort());
        expect([...idsOf(await first({ account: stranger }))].sort()).toEqual(
          [idOf('of-stranger'), idOf('to-stranger')].sort(),
        );
        expect(idsOf(await first({ account: admin }))).toEqual([idOf('by-an-admin')]);
        expect(idsOf(await first({ account: asAccountId(idOf('nobody')) }))).toEqual([]);
      });

      it('are not there after an entry that is not one of theirs', async () => {
        for (const name of ['a', 'b', 'c']) {
          await repository.add(entry(`ann-${name}`));
          await repository.add(entry(`ben-${name}`, { personId: ben }));
          await repository.add(entry(`own-${name}`, login));
          await repository.add(entry(`strange-${name}`, { ...login, accountId: stranger }));
          await repository.add(entry(`refused-${name}`, refusedToNobody()));
          clock.advanceMs(1);
        }
        const madeUp = ['', 'nothing', `${idOf('ann-c')} `, `' or 1=1 --`, 'x'.repeat(10_000)];
        for (const [whose, its] of [
          [{ person: ann }, 'ann-c'],
          [{ person: ben }, 'ben-c'],
          [{ account: owner }, 'own-c'],
          [{ account: stranger }, 'strange-c'],
        ] as const) {
          expect(
            idsOf((await repository.page(whose, 50, idOf(its))) ?? { lines: [], next: undefined }),
          ).toHaveLength(2);
          const theirs = ['ann-c', 'ben-c', 'own-c', 'strange-c', 'refused-c', 'nobody']
            .filter((name) => name !== its)
            .map(idOf);
          for (const after of [...theirs, ...madeUp.map(asAuditEntryId)]) {
            expect(await repository.page(whose, 50, after)).toBeUndefined();
          }
        }
      });

      it('are not there after an entry that a limit has removed', async () => {
        for (let day = 0; day < 20; day += 1) {
          await repository.add(entry(`day-${String(day)}`));
          clock.advanceMs(DAY_MS);
        }
        const page = await repository.page({ person: ann }, 15);
        expect(page?.next).toBe(idOf('day-5'));
        expect(await repository.removeOlderThan(7)).toBeGreaterThan(5);
        expect(await repository.page({ person: ann }, 15, page?.next)).toBeUndefined();
      });
    });

    describe('[audit-trail] the count of refused sign-ins', () => {
      it('adds up how often it was, for known and for unknown names', async () => {
        expect(await repository.countRefusedSignIns()).toEqual({ times: 0, damaged: 0 });
        await repository.add(entry('long-ago', refusedTo(owner, 5)));
        clock.advanceMs(8 * DAY_MS);
        const since = clock.now();
        await repository.add(entry('one', refusedTo(stranger, 20)));
        await repository.add(entry('two', refusedToNobody(300)));
        await repository.add(entry('login', login));
        await repository.add(entry('approved'));
        expect(await repository.countRefusedSignIns()).toEqual({ times: 325, damaged: 0 });
        expect(await repository.countRefusedSignIns(since)).toEqual({ times: 320, damaged: 0 });
      });

      it('says how many it cannot read, and counts the others', async () => {
        await repository.add(entry('one', refusedTo(owner, 5)));
        await repository.add(entry('two', refusedToNobody(7)));
        await repository.add(entry('login', login));
        await harness.damage(idOf('one'));
        await harness.damage(idOf('login'));
        expect(await repository.countRefusedSignIns()).toEqual({ times: 7, damaged: 1 });
      });
    });
  });
}
