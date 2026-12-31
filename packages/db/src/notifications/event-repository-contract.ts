import {
  EventError,
  asAccountId,
  asEventId,
  asJobId,
  asPersonId,
  asRequestRef,
  newEvent,
  type AccountId,
  type EventId,
  type EventKind,
  type EventPayload,
  type EventRepository,
  type MessagePage,
  type MessagePlace,
  type NewEvent,
  type PersonId,
  type RequestRef,
} from '@unlisted/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** What the suite needs from one implementation. */
export interface EventRepositoryHarness {
  readonly repository: EventRepository;
  share(personId: PersonId, accountId: AccountId, right: 'view' | 'manage'): Promise<void>;
  makeAdmin(accountId: AccountId): Promise<void>;
  disable(accountId: AccountId): Promise<void>;
  removePerson(personId: PersonId): Promise<void>;
  /** Makes the payload of an event one that the app cannot have written. */
  damage(id: EventId): Promise<void>;
  close(): Promise<void>;
}

export const [alma, bert, cora] = ['account-alma', 'account-bert', 'account-cora'].map(
  asAccountId,
) as [AccountId, AccountId, AccountId];
export const ann = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11');
export const ben = asPersonId('7a1f9c42-3e8d-4c06-8b9a-d5e4c3b2a190');
const nobody = asPersonId('b52e7d90-1c4f-4a63-b8e7-90f1a2b3c4d5');

/** What the suite uses. A harness with real foreign keys creates these first. */
export const CONTRACT_ACCOUNTS = [alma, bert, cora];
export const CONTRACT_PEOPLE: readonly (readonly [PersonId, AccountId])[] = [
  [ann, alma],
  [ben, alma],
];

export const START = new Date('2026-12-31T08:12:00.123Z');
export const minutesLater = (minutes: number): Date => new Date(START.getTime() + minutes * 60_000);
export const id = asEventId;
/** Where the message `event(name, minutes)` stood when it was read. */
export const at = (name: string, minutes = 0): MessagePlace => ({
  id: id(name),
  occurredAt: minutesLater(minutes),
});
export const ref = (number: number): RequestRef =>
  asRequestRef(`req-${String(number).padStart(8, '0')}`);

/** An event about Ann that happened so many minutes after the start, about these requests. */
export const event = (
  name: string,
  minutes = 0,
  more: Partial<Omit<NewEvent, 'jobId'>> & { readonly job?: string } = {},
): NewEvent => {
  const { job, ...rest } = more;
  const its = newEvent('reply_received', ann, minutesLater(minutes), { requests: [ref(1)] });
  return { ...its, id: id(name), jobId: job === undefined ? undefined : asJobId(job), ...rest };
};

const ALL = { onlyUnread: false, after: undefined, atMost: 50 } as const;
const idsOf = (page: MessagePage | undefined): readonly string[] | undefined =>
  page?.messages.map((message) => message.id);

/** The behaviour that every `EventRepository` must have, whether a fake or a real database. */
export function describeEventRepositoryContract(
  implementation: string,
  create: () => Promise<EventRepositoryHarness>,
): void {
  describe(`[contract-tests] EventRepository: ${implementation}`, () => {
    let harness: EventRepositoryHarness;
    let repository: EventRepository;
    beforeEach(async () => {
      harness = await create();
      ({ repository } = harness);
    });
    afterEach(() => harness.close());

    const unreadOf = async (accountId: AccountId, people = [ann, ben]) =>
      idsOf(await repository.list(accountId, people, { ...ALL, onlyUnread: true }));

    describe('[notify-routing] accounts near a person', () => {
      it('are the owner and everybody with a share, with what the access check asks for', async () => {
        await harness.share(ann, bert, 'view');
        await harness.share(ann, cora, 'manage');
        const near = await repository.accountsNear(ann);
        expect(near).toEqual([
          { accountId: alma, role: 'user' },
          { accountId: bert, role: 'user' },
          { accountId: cora, role: 'user' },
        ]);
        expect(await repository.accountsNear(ben)).toEqual(near.slice(0, 1));
        expect(await repository.accountsNear(nobody)).toEqual([]);
      });
    });

    describe('[job-cycle] what a job brought', () => {
      it('is there by the job, only of this person, this kind and these jobs', async () => {
        const letters = { firstLetters: [ref(1), ref(2)], answers: [ref(3)] };
        const ready = (name: string, job: string, personId = ann): NewEvent => ({
          ...newEvent('letters_ready', personId, START, letters),
          id: id(name),
          jobId: asJobId(job),
        });
        await repository.add(ready('e1', 'job-1'), [alma]);
        // Also when nobody was told.
        await repository.add(ready('e2', 'job-2'), []);
        await repository.add(ready('e3', 'job-3'), [alma]);
        await repository.add(ready('e4', 'job-4', ben), [alma]);
        await repository.add(event('e5', 0, { job: 'job-5' }), [alma]);
        const jobs = ['job-1', 'job-2', 'job-4', 'job-5', 'job-6'].map(asJobId);
        expect([...(await repository.broughtBy(ann, 'letters_ready', jobs))]).toEqual([
          ['job-1', letters],
          ['job-2', letters],
        ]);
        expect(await repository.broughtBy(ann, 'letters_ready', [])).toEqual(new Map());
        await harness.damage(id('e1'));
        const left = await repository.broughtBy(ann, 'letters_ready', jobs);
        expect([...left.keys()]).toEqual(['job-2']);
      });
    });

    describe('[isolation-rule-7] work that is on hold', () => {
      const hold = (name: string, minutes: number, job: string, personId = ann): NewEvent => ({
        ...newEvent('work_on_hold', personId, minutesLater(minutes)),
        id: id(name),
        jobId: asJobId(job),
      });

      it('is told to every admin whose account is active', async () => {
        expect(await repository.admins()).toEqual([]);
        await harness.makeAdmin(cora);
        await harness.makeAdmin(bert);
        expect(await repository.admins()).toEqual([
          { accountId: bert, role: 'admin' },
          { accountId: cora, role: 'admin' },
        ]);
        await harness.disable(bert);
        expect(await repository.admins()).toEqual([{ accountId: cora, role: 'admin' }]);
      });

      it('has a beginning until it is over, for each person and each time', async () => {
        expect(await repository.holdOf(ann)).toBeUndefined();
        await repository.add(hold('h1', 1, 'job-1'), [cora]);
        await repository.add(hold('h2', 2, 'job-2', ben), [cora]);
        expect(await repository.holdOf(ann)).toEqual({ since: minutesLater(1) });
        await repository.mark(cora, id('h1'), START);
        await repository.endHold(ann);
        expect(await repository.holdOf(ann)).toBeUndefined();
        expect(await repository.holdOf(ben)).toEqual({ since: minutesLater(2) });
        expect(await repository.find(cora, id('h1'))).toMatchObject({
          payload: { over: true },
          isRead: true,
        });
        // Also after the clock was put back.
        await repository.add(hold('h3', 0, 'job-3'), [cora]);
        expect(await repository.holdOf(ann)).toEqual({ since: START });
        await harness.damage(id('h3'));
        expect(await repository.holdOf(ann)).toBeUndefined();
      });

      it('is known to nobody when no account has the message', async () => {
        await repository.add(hold('h1', 1, 'job-1'), []);
        expect(await repository.holdOf(ann)).toBeUndefined();
      });

      it('is in the list only for whoever asks as an admin, whomever it is about', async () => {
        await repository.add(event('e1'), [alma]);
        await repository.add(hold('h1', 1, 'job-1'), [alma]);
        const asAdmin = { ...ALL, forAdmins: true };
        expect(idsOf(await repository.list(alma, [ann, ben], ALL))).toEqual(['e1']);
        expect(idsOf(await repository.list(alma, [], asAdmin))).toEqual(['h1']);
        const page = await repository.list(alma, [ann], asAdmin);
        expect(idsOf(page)).toEqual(['h1', 'e1']);
        expect(page?.unread).toBe(2);
        const [ofHold, ofOther] = [id('h1'), id('e1')];
        expect(await repository.aboutOf(alma, ofHold)).toEqual({
          personId: ann,
          isForAdmins: true,
        });
        expect(await repository.aboutOf(alma, ofOther)).toMatchObject({ isForAdmins: false });

        expect(await repository.markAll(alma, [ann], at('h1', 1), START)).toBe(false);
        expect(await repository.markAll(alma, [], at('h1', 1), START, true)).toBe(true);
        const unread = await repository.list(alma, [ann], { ...asAdmin, onlyUnread: true });
        expect(idsOf(unread)).toEqual(['e1']);
      });
    });

    describe('[notify-inbox] messages', () => {
      it('are given back as they were saved, unread, to the accounts that were told', async () => {
        const payloads: Partial<Record<EventKind, EventPayload>> = {
          letters_ready: { firstLetters: [ref(1), ref(2)], reminders: [ref(3)] },
          action_needed: { identity: [ref(1)], unclear: [ref(2)] },
          job_failed: {},
        };
        for (const [kind, payload] of Object.entries(payloads) as [EventKind, EventPayload][]) {
          const its = { ...newEvent('job_failed', ann, START), kind, payload };
          const added = await repository.add({ ...its, id: id(kind), jobId: undefined }, [alma]);
          expect(added).toEqual({ id: kind, isNew: true });
          const message = { id: kind, personId: ann, kind, payload, occurredAt: START };
          expect(await repository.find(alma, id(kind))).toEqual({ ...message, isRead: false });
        }
        const page = await repository.list(alma, [ann], ALL);
        expect(page?.unread).toBe(3);
        expect(page?.damaged).toEqual([]);
        expect(idsOf(page)).toEqual(['letters_ready', 'job_failed', 'action_needed']);
        expect(idsOf(await repository.list(bert, [ann], ALL))).toEqual([]);
        expect(await repository.find(bert, id('job_failed'))).toBeUndefined();
      });

      it('are only about the people who were asked for', async () => {
        await repository.add(event('e1'), [alma]);
        await repository.add(event('e2', 1, { personId: ben }), [alma]);
        expect([...(await repository.peopleOf(alma))].sort()).toEqual([ann, ben]);
        expect(await repository.peopleOf(bert)).toEqual([]);
        expect(idsOf(await repository.list(alma, [ann, ben], ALL))).toEqual(['e2', 'e1']);
        const page = await repository.list(alma, [ann], ALL);
        expect(idsOf(page)).toEqual(['e1']);
        expect(page?.unread).toBe(1);
        expect(await repository.list(alma, [], ALL)).toMatchObject({ messages: [], unread: 0 });
        expect(await repository.aboutOf(alma, id('e2'))).toMatchObject({ personId: ben });
        expect(await repository.aboutOf(bert, id('e2'))).toBeUndefined();
      });

      it('come in pages, newest first, and those of one moment always in the same order', async () => {
        for (const [index, name] of ['e1', 'e2', 'e3', 'e4', 'e5'].entries()) {
          await repository.add(event(name, index < 3 ? 0 : 1), [alma]);
        }
        const pages: unknown[] = [];
        let after: MessagePage['after'];
        do {
          const page = await repository.list(alma, [ann], { ...ALL, after, atMost: 2 });
          pages.push(idsOf(page));
          after = page?.after;
        } while (after !== undefined);
        expect(pages).toEqual([['e5', 'e4'], ['e3', 'e2'], ['e1']]);
        const second = await repository.list(alma, [ann], {
          ...ALL,
          after: at('e4', 1),
          atMost: 2,
        });
        expect(second).toMatchObject({ newest: at('e3'), after: at('e2') });
        const exact = await repository.list(alma, [ann], { ...ALL, atMost: 5 });
        expect(exact?.after).toBeUndefined();
      });

      it('have no page after one that is not theirs', async () => {
        await repository.add(event('e1'), [alma]);
        await repository.add(event('e2', 0, { personId: ben }), [alma]);
        for (const [accountId, after] of [
          [alma, 'never-was'],
          [alma, 'e2'],
          [bert, 'e1'],
          [alma, 'e1\0'],
        ] as const) {
          const page = await repository.list(accountId, [ann], { ...ALL, after: at(after) });
          expect(page).toBeUndefined();
        }
      });

      it('go with the person', async () => {
        await repository.add(event('e1'), [alma]);
        await repository.add(event('e2', 0, { personId: ben }), [alma]);
        await harness.removePerson(ann);
        expect(await repository.peopleOf(alma)).toEqual([ben]);
        expect(await repository.find(alma, id('e1'))).toBeUndefined();
        expect(await repository.add(event('e3'), [alma])).toBeUndefined();
      });

      it('are saved for the accounts that are there, and an event also for none', async () => {
        const gone = asAccountId('account-gone');
        expect(await repository.add(event('e1'), [gone, bert])).toEqual({ id: 'e1', isNew: true });
        expect(await repository.find(gone, id('e1'))).toBeUndefined();
        expect(await repository.find(bert, id('e1'))).toBeDefined();
        expect(await repository.add(event('e2'), [])).toEqual({ id: 'e2', isNew: true });
      });

      it('are not given an id that is taken', async () => {
        await repository.add(event('e1'), [alma]);
        await expect(repository.add(event('e1', 5), [bert])).rejects.toThrow();
        expect(await repository.find(bert, id('e1'))).toBeUndefined();
      });
    });

    describe('[notify-dedup] events of one job', () => {
      const requests = async (accountId = alma) =>
        (await repository.find(accountId, id('e1')))?.payload;

      it('are one message for each person and kind', async () => {
        await repository.add(event('e1', 0, { job: 'job-1' }), [alma]);
        const again = event('e2', 1, { job: 'job-1', payload: { requests: [ref(2), ref(1)] } });
        expect(await repository.add(again, [alma, bert])).toEqual({ id: 'e1', isNew: false });
        expect(await requests()).toEqual({ requests: [ref(1), ref(2)] });
        expect(await requests(bert)).toEqual({ requests: [ref(1), ref(2)] });
        const others = [
          event('e3', 0, { job: 'job-2' }),
          event('e4', 0, { job: 'job-1', personId: ben }),
          event('e5', 0, { job: 'job-1', kind: 'request_overdue' }),
          event('e6'),
          event('e7'),
        ];
        for (const other of others) {
          expect(await repository.add(other, [alma])).toEqual({ id: other.id, isNew: true });
        }
      });

      it('make it unread and new only when there is more in it', async () => {
        const first = event('e1', 0, { job: 'job-1' });
        await repository.add(first, [alma, bert]);
        for (const accountId of [alma, bert]) await repository.mark(accountId, id('e1'), START);
        await repository.add({ ...first, id: id('e2'), occurredAt: minutesLater(9) }, [alma]);
        expect(await repository.find(alma, id('e1'))).toMatchObject({
          occurredAt: START,
          isRead: true,
        });
        const more = { id: id('e3'), payload: { requests: [ref(2)] } };
        await repository.add({ ...first, ...more, occurredAt: minutesLater(9) }, [alma]);
        const its = { occurredAt: minutesLater(9), payload: { requests: [ref(1), ref(2)] } };
        expect(await repository.find(alma, id('e1'))).toMatchObject({ ...its, isRead: false });
        // Bert is not told any more, but the message from before is his.
        expect(await repository.find(bert, id('e1'))).toMatchObject({ ...its, isRead: true });
      });

      it('do not move what was on the screen before something was added', async () => {
        const first = event('e2', 1, { job: 'job-1' });
        await repository.add(event('e1'), [alma]);
        await repository.add(first, [alma]);
        await repository.add(event('e3', 2), [alma]);
        const more = { id: id('e4'), payload: { requests: [ref(2)] } };
        await repository.add({ ...first, ...more, occurredAt: minutesLater(3) }, [alma]);
        const next = await repository.list(alma, [ann], { ...ALL, after: at('e2', 1) });
        expect(idsOf(next)).toEqual(['e1']);
        expect(await repository.markAll(alma, [ann], at('e2', 1), START)).toBe(true);
        expect(await unreadOf(alma)).toEqual(['e2', 'e3']);
      });
    });

    describe('[notify-inbox] read and unread', () => {
      beforeEach(async () => {
        await repository.add(event('e1'), [alma, bert]);
        await repository.add(event('e2', 1), [alma, bert]);
        await repository.add(event('e3', 2, { personId: ben }), [alma]);
        await repository.add(event('e4', 3), [alma]);
      });

      it('are kept for each account and message', async () => {
        expect(await repository.mark(alma, id('e2'), START)).toBe(true);
        expect(await repository.mark(alma, id('e2'), minutesLater(5))).toBe(true);
        expect(await unreadOf(alma)).toEqual(['e4', 'e3', 'e1']);
        expect(await unreadOf(bert)).toEqual(['e2', 'e1']);
        expect((await repository.list(alma, [ann, ben], ALL))?.unread).toBe(3);
        expect(await repository.mark(alma, id('e2'), undefined)).toBe(true);
        expect(await unreadOf(alma)).toEqual(['e4', 'e3', 'e2', 'e1']);
        for (const none of ['e3', 'never-was', 'e1\0']) {
          expect(await repository.mark(bert, id(none), START)).toBe(false);
        }
      });

      it('change for one message and all older ones about these people', async () => {
        expect(await repository.markAll(alma, [ann], at('e2', 1), START)).toBe(true);
        expect(await unreadOf(alma)).toEqual(['e4', 'e3']);
        expect(await repository.markAll(alma, [ann, ben], at('e4', 3), START)).toBe(true);
        expect(await unreadOf(alma)).toEqual([]);
        expect(await unreadOf(bert)).toEqual(['e2', 'e1']);
        expect(await repository.markAll(alma, [ann], at('e2', 1), undefined)).toBe(true);
        expect(await unreadOf(alma)).toEqual(['e2', 'e1']);
        // The one about Ben is older than the last one.
        expect(await repository.mark(alma, id('e3'), undefined)).toBe(true);
        expect(await repository.markAll(alma, [ann], at('e4', 3), START)).toBe(true);
        expect(await unreadOf(alma)).toEqual(['e3']);
      });

      it('do not change by a message that is not theirs', async () => {
        for (const [accountId, people, upTo] of [
          [alma, [ann], 'e3'],
          [alma, [], 'e1'],
          [bert, [ann, ben], 'e4'],
          [alma, [ann, ben], 'never-was'],
          [alma, [ann, ben], 'e1\0'],
        ] as const) {
          expect(await repository.markAll(accountId, people, at(upTo, 9), START)).toBe(false);
        }
        expect(await unreadOf(alma)).toEqual(['e4', 'e3', 'e2', 'e1']);
        expect(await unreadOf(bert)).toEqual(['e2', 'e1']);
      });
    });

    describe('[data-model] a damaged event', () => {
      it('hides no other one, and can still be put away', async () => {
        for (const [index, name] of ['e1', 'e2', 'e3'].entries()) {
          await repository.add(event(name, index), [alma]);
        }
        await harness.damage(id('e2'));
        const place = 'event.payload';
        const page = await repository.list(alma, [ann], { ...ALL, atMost: 2 });
        expect(idsOf(page)).toEqual(['e3']);
        expect(page).toMatchObject({
          damaged: [{ id: 'e2', place }],
          unread: 3,
          newest: at('e3', 2),
          after: at('e2', 1),
        });
        const rest = await repository.list(alma, [ann], { ...ALL, after: at('e2', 1) });
        expect(idsOf(rest)).toEqual(['e1']);
        await expect(repository.find(alma, id('e2'))).rejects.toMatchObject({
          code: 'UNREADABLE_VALUE',
          place,
        });
        expect(await repository.find(bert, id('e2'))).toBeUndefined();
        expect(await repository.markAll(alma, [ann], at('e3', 2), START)).toBe(true);
        expect(await unreadOf(alma)).toEqual([]);
      });
    });

    describe('[notify-privacy] an event with something personal in it', () => {
      it('is refused, and nothing of it is saved', async () => {
        const text = 'Dear Ann, we have your address.';
        const payload = { requests: [ref(1)], text } as EventPayload;
        const added = repository.add(event('e1', 0, { payload }), [alma]);
        await expect(added).rejects.toBeInstanceOf(EventError);
        expect(await repository.find(alma, id('e1'))).toBeUndefined();
      });
    });
  });
}
