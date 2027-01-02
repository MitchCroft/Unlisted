import {
  UnreadableReplyError,
  asAccountId,
  asPersonId,
  asReplyId,
  asRequestRef,
} from '@unlisted/core';
import type {
  AccountId,
  FetchedTexts,
  KeptFor,
  NewReply,
  PersonId,
  Reply,
  ReplyContent,
  ReplyId,
  ReplyRepository,
  SeenMail,
} from '@unlisted/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** What the suite needs from one implementation. */
export interface ReplyRepositoryHarness {
  readonly repository: ReplyRepository;
  removePerson(personId: PersonId): Promise<void>;
  /** Puts a word that means nothing where it says why there is no content. */
  damage(id: ReplyId): Promise<void>;
  /** Puts something where it says how long the person keeps their texts that the app cannot have written. */
  damageKeptFor(personId: PersonId): Promise<void>;
  close(): Promise<void>;
}

const owner = asAccountId('account-owner');
export const ann = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11');
export const ben = asPersonId('7a1f9c42-3e8d-4c06-8b9a-d5e4c3b2a190');
const nobody = asPersonId('b52e7d90-1c4f-4a63-b8e7-90f1a2b3c4d5');

/** What the suite uses. A harness with real foreign keys creates these first. */
export const CONTRACT_PEOPLE: readonly (readonly [PersonId, AccountId])[] = [
  [ann, owner],
  [ben, owner],
];

const DAY_MS = 24 * 60 * 60 * 1000;
export const START = new Date('2026-12-29T01:00:02.345Z');
export const daysLater = (days: number): Date => new Date(START.getTime() + days * DAY_MS);
/** All people of the suite keep their texts for so many days from now on. None of theirs is older. */
export async function keepFor(
  repository: ReplyRepository,
  keptFor: KeptFor,
  now = START,
): Promise<void> {
  for (const [personId] of CONTRACT_PEOPLE) {
    expect(await repository.chooseKeptFor(personId, keptFor, now, 0)).toMatchObject({
      chosen: true,
    });
  }
}

export const content = (more: Partial<ReplyContent> = {}): ReplyContent => ({
  sender: 'Privacy team <privacy@broker.example.org>',
  subject: 'Re: Privacy request',
  text: 'Dear Ann,\n\nwe need a copy of your ID. Größe 😀\n',
  isCut: false,
  hasAttachments: false,
  ...more,
});

/** A reply to the request `ref`. */
export const reply = (id: string, ref = 'alpha', more: Partial<NewReply> = {}): NewReply => ({
  id: asReplyId(id),
  ref: asRequestRef(ref),
  receivedAt: START,
  storedAt: START,
  kind: 'wants_id',
  content: content(),
  ...more,
});

/** A mail with this reply, and an id of its own. */
export const mail = (
  its: NewReply | undefined,
  mailId = `<${its?.id ?? 'other'}@example.org>`,
): SeenMail => ({ mailId, reply: its });

/** What `find` gives for it. */
const stored = (its: NewReply): Reply => ({
  id: its.id,
  ref: its.ref,
  receivedAt: its.receivedAt,
  kind: its.kind,
  readAt: undefined,
  origin: 'mailbox',
  forOwnerOnly: false,
  content: its.content === 'later' ? 'not-yet' : (its.content ?? 'not-fetched'),
});

const id = asReplyId;
const ref = asRequestRef;

/** When the look began that brought a mail. */
const LOOKED = new Date('2026-12-30T01:00:00Z');

/** The behaviour every `ReplyRepository` must have, whether a fake or a real database. */
export function describeReplyRepositoryContract(
  implementation: string,
  create: () => Promise<ReplyRepositoryHarness>,
): void {
  describe(`[contract-tests] ReplyRepository: ${implementation}`, () => {
    let harness: ReplyRepositoryHarness;
    let repository: ReplyRepository;
    beforeEach(async () => {
      harness = await create();
      ({ repository } = harness);
    });
    afterEach(() => harness.close());

    const idsOf = async (personId: PersonId, its?: string): Promise<readonly string[]> => {
      const list = await repository.list(personId, its === undefined ? undefined : ref(its));
      return list.replies.map((each) => each.id);
    };
    const contentOf = async (its: string, personId = ann): Promise<unknown> =>
      (await repository.find(personId, id(its)))?.content;
    /** How many replies lose their text with a look on this day. */
    const lookOn = async (day: number): Promise<number> =>
      (await repository.removeOld(daysLater(day))).replies;

    describe('[reply-text] stored replies', () => {
      it('are given back as they were saved', async () => {
        const plain = reply('r1');
        const odd = reply('r2', 'req-549c0580', {
          kind: 'something new',
          content: content({
            sender: '',
            subject: '',
            text: '',
            isCut: true,
            hasAttachments: true,
          }),
        });
        const without = reply('r3', 'alpha', { content: undefined });
        const mails = [plain, odd, without].map((each) => mail(each));
        expect(await repository.add(ann, mails)).toEqual(['r1', 'r2', 'r3']);
        for (const each of [plain, odd, without]) {
          expect(await repository.find(ann, each.id)).toStrictEqual(stored(each));
        }
      });

      it('are listed by when they came, and else in the order in which they were stored', async () => {
        await repository.add(ann, [
          mail(reply('c', 'alpha', { receivedAt: daysLater(2) })),
          mail(reply('b2', 'bravo')),
        ]);
        await repository.add(ann, [
          mail(reply('b1', 'alpha')),
          mail(reply('b0', 'alpha')),
          mail(reply('a', 'alpha', { receivedAt: daysLater(-1) })),
        ]);
        expect(await idsOf(ann)).toEqual(['a', 'b2', 'b1', 'b0', 'c']);
        expect(await idsOf(ann, 'alpha')).toEqual(['a', 'b1', 'b0', 'c']);
        expect(await idsOf(ann, 'charlie')).toEqual([]);
      });

      it('are listed without their content', async () => {
        await repository.add(ann, [
          mail(reply('r1')),
          mail(reply('r2', 'alpha', { content: undefined })),
        ]);
        const { id: _, ...summary } = { ...stored(reply('r1')), content: 'kept' };
        expect(await repository.list(ann)).toStrictEqual({
          replies: [
            { id: 'r1', ...summary },
            { id: 'r2', ...summary, content: 'not-fetched' },
          ],
          damaged: [],
        });
      });

      it('are stored once for each mail, also when one save has it twice', async () => {
        const again = mail(reply('again'), '<r1@example.org>');
        expect(await repository.add(ann, [mail(reply('r1')), again])).toEqual(['r1']);
        expect(await repository.add(ann, [again, mail(reply('r2'))])).toEqual(['r2']);
        expect(await repository.add(ann, [again])).toEqual([]);
        expect(await idsOf(ann)).toEqual(['r1', 'r2']);
      });

      it('are one when a mail is in two folders, which can give it two dates', async () => {
        const copy = reply('copy', 'alpha', { receivedAt: daysLater(-1) });
        const mails = [mail(reply('r1')), mail(copy, '<r1@example.org>')];
        expect(await repository.add(ann, mails)).toEqual(['r1']);
      });

      it.each<[string, NewReply]>([
        ['sender', reply('r2', 'alpha', { content: content({ sender: 'other@example.org' }) })],
        ['subject', reply('r2', 'alpha', { content: content({ subject: 'Another one' }) })],
        ['text', reply('r2', 'alpha', { content: content({ text: 'Deleted.' }) })],
        ['attachment', reply('r2', 'alpha', { content: content({ hasAttachments: true }) })],
        ['request', reply('r2', 'bravo')],
        ['meaning', reply('r2', 'alpha', { kind: 'done' })],
      ])('are two when two mails have the same id and another %s', async (_what, other) => {
        const [one, two] = [mail(reply('r1')), mail(other, '<r1@example.org>')];
        const nothing = mail(undefined, '<r1@example.org>');
        expect(await repository.add(ann, [nothing, one, two, one, two])).toEqual(['r1', 'r2']);
        expect(await repository.find(ann, id('r2'))).toStrictEqual(stored(other));
        // Nobody asks for a mail with this id any more, so a later save is one that came too late.
        expect(await repository.add(ann, [one, two])).toEqual([]);
      });

      it('are stored each time when they are in no mailbox', async () => {
        const pasted = (its: string): SeenMail => ({ mailId: undefined, reply: reply(its) });
        expect(await repository.add(ann, [pasted('r1'), pasted('r2')])).toEqual(['r1', 'r2']);
        expect(await repository.add(ann, [pasted('r3')])).toEqual(['r3']);
        expect(await idsOf(ann)).toEqual(['r1', 'r2', 'r3']);
      });

      it('are all left out when one of them has an id that is taken', async () => {
        await repository.add(ben, [mail(reply('r1'))]);
        const more = [mail(reply('r2'), '<2@example.org>'), mail(reply('r1'), '<1@example.org>')];
        await expect(repository.add(ann, more)).rejects.toThrow();
        expect(await idsOf(ann)).toEqual([]);
        expect(await repository.notLookedAt(ann, ['<2@example.org>'])).toHaveLength(1);
        expect(await repository.find(ben, id('r1'))).toStrictEqual(stored(reply('r1')));
      });

      it('are many at once', async () => {
        const mails = Array.from({ length: 1_203 }, (_, index) =>
          mail(reply(`r${String(index).padStart(4, '0')}`)),
        );
        const ids = mails.map((each) => each.reply?.id);
        expect(await repository.add(ann, mails)).toEqual(ids);
        expect(await idsOf(ann)).toEqual(ids);
        expect(await repository.add(ann, mails)).toEqual([]);
      });
    });

    describe('[reply-text] mails that were looked at', () => {
      it('are known from then on, also those that are no reply', async () => {
        const mails = ['<1@example.org>', '<2@example.org>', '<3@example.org>', '<4@example.org>'];
        expect(await repository.notLookedAt(ann, mails)).toEqual(mails);
        await repository.add(ann, [
          mail(undefined, '<2@example.org>'),
          mail(reply('r4'), '<4@example.org>'),
        ]);
        expect(await repository.notLookedAt(ann, mails)).toEqual([mails[0], mails[2]]);
        expect(await idsOf(ann)).toEqual(['r4']);
        expect(await repository.notLookedAt(ann, [])).toEqual([]);
      });

      it.each([
        ['is empty', '', ' '],
        ['is very long', '<' + 'a😀'.repeat(50_000), '<' + 'a😀'.repeat(49_999)],
        [
          'has characters that no text has',
          '<\u0000\u0007\ud800@example.org>',
          '<\u0000\u0007\ud801@example.org>',
        ],
      ])('are told apart by their id when it %s', async (_what, mailId, nearlyTheSame) => {
        const others = [`${mailId}.`, nearlyTheSame, mailId.toUpperCase()];
        const different = others.filter((each) => each !== mailId);
        await repository.add(ann, [mail(reply('r1'), mailId)]);
        expect(await repository.notLookedAt(ann, [mailId, ...different])).toEqual(different);
        expect(await repository.add(ann, [mail(reply('r2'), mailId)])).toEqual([]);
      });
    });

    describe('[replies] a reply that is known by its line in the history', () => {
      const line = (place: number, text = '2026-12-29  Reply: wants_id.') => ({ place, text });
      const later = (its: string, place: number, request = 'alpha'): SeenMail => ({
        mailId: undefined,
        reply: reply(its, request, { content: 'later', line: line(place) }),
      });
      const text = (its: string, more: Partial<ReplyContent> = {}) => ({
        ...{ id: id(its), receivedAt: daysLater(-1), storedAt: daysLater(1) },
        content: content(more),
      });
      const fetched = (more: Partial<FetchedTexts>): FetchedTexts => ({
        ...{ texts: [], done: [], tried: [], all: [] },
        ...more,
      });

      it('is stored once, however often its line is brought', async () => {
        expect(await repository.add(ann, [later('r1', 2), later('r2', 3)])).toEqual(['r1', 'r2']);
        expect(await repository.add(ann, [later('r3', 2), later('r4', 3), later('r5', 4)])).toEqual(
          ['r5'],
        );
        // Another request, another line at the same place, and another person.
        const other = reply('r6', 'alpha', { line: line(2, '2026-12-30  Reply: done.') });
        expect(await repository.add(ann, [{ mailId: undefined, reply: other }])).toEqual(['r6']);
        expect(await repository.add(ann, [later('r7', 2, 'bravo')])).toEqual(['r7']);
        expect(await repository.add(ben, [later('r8', 2)])).toEqual(['r8']);
        expect(await repository.listWithoutText(ann)).toEqual([
          { id: 'r1', ref: 'alpha', place: 2 },
          { id: 'r2', ref: 'alpha', place: 3 },
          { id: 'r5', ref: 'alpha', place: 4 },
          { id: 'r7', ref: 'bravo', place: 2 },
        ]);
      });

      it('gets its text later, and never another one after that', async () => {
        await repository.add(ann, [later('r1', 2), later('r2', 3)]);
        expect(await contentOf('r1')).toBe('not-yet');
        const all = ['a', 'b'];
        const first = fetched({ texts: [text('r1')], done: ['a'], all });
        expect(await repository.addTexts(ann, first)).toBe(true);
        expect(await repository.find(ann, id('r1'))).toMatchObject({
          receivedAt: daysLater(-1),
          content: content(),
        });
        expect(await contentOf('r2')).toBe('not-yet');
        expect(await repository.notLookedAt(ann, all)).toEqual(['b']);

        const again = fetched({
          texts: [text('r1', { text: 'Another one' }), text('r2')],
          done: ['b'],
          all,
        });
        await repository.addTexts(ann, again);
        expect(await contentOf('r1')).toEqual(content());
        expect(await contentOf('r2')).toEqual(content());
        expect(await repository.listWithoutText(ann)).toEqual([]);
        // Its time begins with the text.
        await keepFor(repository, 100, daysLater(1));
        expect(await lookOn(100.5)).toBe(0);
      });

      it('keeps with its text that only the owner of the person gets it', async () => {
        await repository.add(ann, [later('r1', 2), later('r2', 3)]);
        const texts = [{ ...text('r1'), forOwnerOnly: true as const }, text('r2')];
        await repository.addTexts(ann, fetched({ texts, done: ['a'], all: ['a'] }));
        const marks = (await repository.list(ann)).replies.map((its) => [its.id, its.forOwnerOnly]);
        expect(marks.sort()).toEqual([
          ['r1', true],
          ['r2', false],
        ]);
        expect(await repository.find(ann, id('r1'))).toMatchObject({
          ...{ forOwnerOnly: true, content: content() },
        });
        // No other one changes it, and it stays when the text goes.
        await repository.addTexts(ann, fetched({ texts: [text('r1')], all: ['a'] }));
        await repository.chooseReplyTexts(ann, 'nothing', 2);
        expect(await repository.find(ann, id('r1'))).toMatchObject({
          ...{ forOwnerOnly: true, content: 'switched-off' },
        });
      });

      it('waits no more once there is no mail left to ask for', async () => {
        await repository.add(ann, [later('r1', 2)]);
        const all = ['a', 'b'];
        for (const left of [
          ['b', 'a'],
          ['b', 'a'],
        ]) {
          await repository.addTexts(ann, fetched({ tried: ['a'], all }));
          // The one that did not work comes last.
          expect(await repository.notLookedAt(ann, all)).toEqual(left);
        }
        await repository.addTexts(ann, fetched({ tried: ['a'], all }));
        expect(await repository.notLookedAt(ann, all)).toEqual(['b']);
        expect(await contentOf('r1')).toBe('not-yet');
        await repository.addTexts(ann, fetched({ done: ['b'], tried: ['b'], all }));
        expect(await contentOf('r1')).toBe('not-fetched');
      });

      it.each([
        ['nothing', 'switched-off'],
        ['pasted', 'not-fetched'],
      ] as const)('gets none when the person has chosen %s since', async (choice, why) => {
        await repository.add(ann, [later('r1', 2)]);
        await repository.chooseReplyTexts(ann, choice, 0);
        const all = ['a', 'b'];
        await repository.addTexts(ann, fetched({ texts: [text('r1')], tried: ['a'], all }));
        expect(await contentOf('r1')).toBe(why);
        // Going back fetches only what comes from then on.
        expect(await repository.notLookedAt(ann, all)).toEqual([]);
        await repository.add(ann, [later('r2', 3)]);
        expect(await contentOf('r2')).toBe(why);
      });

      it('gets none when the removal tool doubted a mail about its request, until no mail is left', async () => {
        const all = ['a', 'b'];
        const doubted = [ref('alpha')];
        await repository.add(ann, [later('r1', 2), later('r2', 2, 'bravo')], {
          ...{ at: LOOKED, toFetch: ['a'], doubted: [] },
        });
        expect(await contentOf('r1')).toBe('not-yet');
        // The one that waited since an earlier look as well.
        await repository.add(ann, [later('r3', 3)], { at: LOOKED, toFetch: ['b'], doubted });
        expect([await contentOf('r1'), await contentOf('r3')]).toEqual([
          'not-fetched',
          'not-fetched',
        ]);
        expect(await contentOf('r2')).toBe('not-yet');
        // And those that later looks bring, also when nobody doubted anything in them.
        await repository.addTexts(ann, fetched({ texts: [text('r3')], done: ['b'], all }));
        await repository.add(ann, [later('r4', 4)], { at: LOOKED, toFetch: [], doubted: [] });
        expect([await contentOf('r3'), await contentOf('r4')]).toEqual([
          'not-fetched',
          'not-fetched',
        ]);
        expect(await repository.listWithoutText(ann)).toEqual([
          { id: 'r2', ref: 'bravo', place: 2 },
        ]);
        // It is about this person only.
        await repository.add(ben, [later('r5', 2)], { at: LOOKED, toFetch: ['a'], doubted: [] });
        expect((await repository.find(ben, id('r5')))?.content).toBe('not-yet');

        await repository.addTexts(ann, fetched({ done: ['a'], all }));
        await repository.add(ann, [later('r6', 5)], { at: LOOKED, toFetch: ['c'], doubted: [] });
        expect(await contentOf('r6')).toBe('not-yet');
      });

      it('[schedule] leaves the doubt with the time of the first look, also once the texts are fetched', async () => {
        const all = ['a'];
        const doubted = [ref('alpha'), ref('alpha')];
        await repository.add(ann, [], { at: LOOKED, toFetch: ['a'], doubted });
        await repository.addTexts(ann, fetched({ done: all, all }));
        const again = new Date('2026-12-31T01:00:00Z');
        const second = [ref('alpha'), ref('bravo')];
        await repository.add(ann, [], { at: again, toFetch: [], doubted: second });
        expect(await repository.listDoubts(ann)).toEqual(
          new Map([
            [ref('alpha'), LOOKED],
            [ref('bravo'), again],
          ]),
        );
        expect(await repository.listDoubts(ben)).toEqual(new Map());
      });

      it('is asked for by the mails of its look, and never by one of which nobody knows more', async () => {
        const all = ['a', 'b', 'c'];
        await repository.add(ann, [], { at: LOOKED, toFetch: ['a'], doubted: [] });
        // What is only remembered is done, unless somebody has said that it is to be fetched.
        await repository.add(ann, [
          ...['a', 'b'].map((mailId) => ({ mailId, reply: undefined })),
          later('r1', 2),
        ]);
        expect(await repository.notLookedAt(ann, all)).toEqual(['a', 'c']);
        await repository.add(ann, [], { at: LOOKED, toFetch: ['b'], doubted: [] });
        expect(await repository.notLookedAt(ann, all)).toEqual(['a', 'c']);
      });

      it('[isolation-rule-1] gets no text of another person', async () => {
        await repository.add(ann, [later('r1', 2)]);
        await repository.addTexts(ben, fetched({ texts: [text('r1')], done: ['a'], all: ['a'] }));
        expect(await contentOf('r1')).toBe('not-yet');
        expect(await repository.notLookedAt(ann, ['a'])).toEqual(['a']);
        expect(await repository.addTexts(nobody, fetched({ done: ['a'], all: ['a'] }))).toBe(false);
      });
    });

    describe('[isolation-rule-1] the replies of one person', () => {
      it('are never read or changed for another one, also not with the right id', async () => {
        const its = reply('r1');
        await repository.add(ann, [mail(its)]);
        for (const other of [ben, nobody]) {
          expect(await repository.find(other, its.id)).toBeUndefined();
          expect(await repository.markRead(other, its.id, START)).toBe(false);
          expect(await repository.list(other)).toEqual({ replies: [], damaged: [] });
          expect(await repository.list(other, its.ref)).toEqual({ replies: [], damaged: [] });
          const mails = ['<r1@example.org>'];
          expect(await repository.notLookedAt(other, mails)).toEqual(mails);
        }
        expect(await repository.chooseReplyTexts(ben, 'nothing', 5)).toMatchObject({
          chosen: true,
        });
        expect(await repository.replyTexts(ann)).toBe('read-by-the-app');
        expect(await repository.find(ann, its.id)).toStrictEqual(stored(its));
      });

      it('are apart when two people have the same mailbox', async () => {
        const mailId = '<shared@example.org>';
        expect(await repository.add(ann, [mail(reply('r1'), mailId)])).toEqual(['r1']);
        expect(await repository.add(ben, [mail(reply('r2'), mailId)])).toEqual(['r2']);
        expect([await idsOf(ann), await idsOf(ben)]).toEqual([['r1'], ['r2']]);
      });

      it.each([
        ...['a wrong id', '', "r1' or '1'='1", 'R1', 'r1 ', '%'],
        ...['\u0000', 'r1\u0000', '\ud800', 'r'.repeat(100_000)],
      ])('are not found with a wrong id (%#)', async (wrong) => {
        await repository.add(ann, [mail(reply('r1'))]);
        expect(await repository.find(ann, id(wrong))).toBeUndefined();
        expect(await repository.markRead(ann, id(wrong), START)).toBe(false);
        expect(await repository.list(ann, ref(wrong))).toEqual({ replies: [], damaged: [] });
        expect(await repository.find(ann, id('r1'))).toStrictEqual(stored(reply('r1')));
      });

      it('go with the person', async () => {
        await repository.add(ann, [mail(reply('r1'))]);
        await repository.add(ben, [mail(reply('r2'))]);
        await harness.removePerson(ann);
        expect(await repository.find(ann, id('r1'))).toBeUndefined();
        expect(await repository.list(ann)).toEqual({ replies: [], damaged: [] });
        expect(await repository.notLookedAt(ann, ['<r1@example.org>'])).toHaveLength(1);
        expect(await repository.find(ben, id('r2'))).toStrictEqual(stored(reply('r2')));
      });

      it('need a person who is there', async () => {
        expect(await repository.add(nobody, [mail(reply('r1'))])).toBeUndefined();
        expect(await repository.replyTexts(nobody)).toBeUndefined();
        expect(await repository.chooseReplyTexts(nobody, 'read-by-the-app', 0)).toBeUndefined();
        expect(await repository.chooseReplyTexts(nobody, 'nothing', 5)).toBeUndefined();
        expect(await repository.find(nobody, id('r1'))).toBeUndefined();
      });
    });

    describe('[reply-text] a reply that somebody has read', () => {
      it('has the time at which they first said so', async () => {
        await repository.add(ann, [mail(reply('r1')), mail(reply('r2'))]);
        expect(await repository.markRead(ann, id('r1'), daysLater(1))).toBe(true);
        expect(await repository.markRead(ann, id('r1'), daysLater(2))).toBe(true);
        expect((await repository.find(ann, id('r1')))?.readAt).toEqual(daysLater(1));
        expect((await repository.list(ann)).replies.map(({ readAt }) => readAt)).toEqual([
          daysLater(1),
          undefined,
        ]);
      });
    });

    describe('[reply-text] the switch', () => {
      it('is on at first', async () => {
        expect(await repository.replyTexts(ann)).toBe('read-by-the-app');
      });

      it('deletes the content that is there when it goes off, and nothing else', async () => {
        const [one, two] = [reply('r1'), reply('r2', 'bravo', { content: undefined })];
        await repository.add(ann, [mail(one), mail(two)]);
        await repository.add(ben, [mail(reply('r3'))]);
        await repository.markRead(ann, one.id, START);
        expect(await repository.chooseReplyTexts(ann, 'nothing', 1)).toEqual({
          ...{ chosen: true, before: 'read-by-the-app', deleted: 1 },
        });
        expect(await repository.replyTexts(ann)).toBe('nothing');
        expect(await repository.find(ann, one.id)).toStrictEqual({
          ...stored(one),
          readAt: START,
          content: 'switched-off',
        });
        expect(await repository.find(ann, two.id)).toStrictEqual(stored(two));
        const { replies } = await repository.list(ann);
        expect(replies.map((each) => each.content)).toEqual(['switched-off', 'not-fetched']);
        expect(await repository.replyTexts(ben)).toBe('read-by-the-app');
        expect(await contentOf('r3', ben)).toEqual(content());
      });

      it('does nothing when more would go than somebody agreed to', async () => {
        await repository.add(ann, [
          mail(reply('r1')),
          mail(reply('r2')),
          mail(reply('r3', 'alpha', { content: undefined })),
        ]);
        expect(await repository.chooseReplyTexts(ann, 'nothing', 1)).toEqual({
          chosen: false,
          replies: 2,
        });
        expect(await repository.replyTexts(ann)).toBe('read-by-the-app');
        expect(await contentOf('r1')).toEqual(content());
      });

      it('keeps no content while it is off, and still stores that a reply came', async () => {
        await repository.chooseReplyTexts(ann, 'nothing', 0);
        expect(await repository.add(ann, [mail(reply('r1'))])).toEqual(['r1']);
        expect(await repository.find(ann, id('r1'))).toStrictEqual({
          ...stored(reply('r1')),
          content: 'switched-off',
        });
        expect(await repository.add(ann, [mail(reply('r1'))])).toEqual([]);
      });

      it('is why there is no content while it is off, also when nobody fetched any', async () => {
        await repository.chooseReplyTexts(ann, 'nothing', 0);
        await repository.add(ann, [mail(reply('r1', 'alpha', { content: undefined }))]);
        expect(await contentOf('r1')).toBe('switched-off');
        await repository.chooseReplyTexts(ann, 'read-by-the-app', 0);
        await repository.add(ann, [mail(reply('r2', 'alpha', { content: undefined }))]);
        expect([await contentOf('r1'), await contentOf('r2')]).toEqual([
          'switched-off',
          'not-fetched',
        ]);
      });

      it('keeps the content of new replies when it is on again, and brings none back', async () => {
        await repository.add(ann, [mail(reply('r1'))]);
        await repository.chooseReplyTexts(ann, 'nothing', 1);
        expect(await repository.chooseReplyTexts(ann, 'read-by-the-app', 0)).toEqual({
          ...{ chosen: true, before: 'nothing', deleted: 0 },
        });
        expect(await repository.replyTexts(ann)).toBe('read-by-the-app');
        await repository.add(ann, [mail(reply('r2')), mail(reply('r1'))]);
        expect([await contentOf('r1'), await contentOf('r2')]).toEqual(['switched-off', content()]);
      });
    });

    describe('[reply-text] the choice that the person pastes what they want to keep', () => {
      it('keeps the content that is there, and takes none from a mail', async () => {
        await repository.add(ann, [mail(reply('r1'))]);
        expect(await repository.chooseReplyTexts(ann, 'pasted', 0)).toEqual({
          ...{ chosen: true, before: 'read-by-the-app', deleted: 0 },
        });
        expect(await repository.replyTexts(ann)).toBe('pasted');
        expect(await repository.replyTexts(ben)).toBe('read-by-the-app');
        expect(await repository.add(ann, [mail(reply('r2'))])).toEqual(['r2']);
        expect([await contentOf('r1'), await contentOf('r2')]).toEqual([content(), 'not-fetched']);
        expect(await repository.chooseReplyTexts(ann, 'nothing', 0)).toEqual({
          ...{ chosen: false, replies: 1 },
        });
        expect(await repository.replyTexts(ann)).toBe('pasted');
      });
    });

    describe('[reply-text] what somebody pasted', () => {
      const words = (text: string): ReplyContent => content({ sender: '', subject: '', text });
      const without = (its: string) => mail(reply(its, 'alpha', { content: undefined }));
      const paste = (its: string, text: string, on = START, personId = ann) =>
        repository.pasteText(personId, id(its), words(text), on);
      /** In place of the words that the page showed. */
      const change = (its: string, before: string, text: string) =>
        repository.pasteText(ann, id(its), words(text), START, before);

      it('is kept with a new reply unless the person wants no text', async () => {
        const pasted = (its: string) =>
          reply(its, 'alpha', { content: words(its), origin: 'pasted' });
        await repository.chooseReplyTexts(ann, 'pasted', 0);
        await repository.add(ann, [{ mailId: undefined, reply: pasted('r1') }]);
        expect(await repository.find(ann, id('r1'))).toMatchObject({
          ...{ origin: 'pasted', content: words('r1') },
        });
        expect((await repository.list(ann)).replies).toMatchObject([{ origin: 'pasted' }]);
        await repository.chooseReplyTexts(ann, 'nothing', 1);
        await repository.add(ann, [{ mailId: undefined, reply: pasted('r2') }]);
        for (const its of ['r1', 'r2']) expect(await contentOf(its)).toBe('switched-off');
      });

      it('stands beside a reply that has no text, and can be written again', async () => {
        await repository.add(ann, [without('r1'), without('r2')]);
        for (const [before, text] of [
          [undefined, 'One'],
          ['One', 'Two'],
        ] as const) {
          const saved = before === undefined ? paste('r1', text) : change('r1', before, text);
          expect(await saved).toBe('saved');
          expect(await repository.find(ann, id('r1'))).toMatchObject({
            ...{ origin: 'pasted', kind: 'wants_id', content: words(text) },
          });
        }
        expect(await repository.find(ann, id('r2'))).toMatchObject({
          ...{ origin: 'mailbox', content: 'not-fetched' },
        });
      });

      it('never takes the place of other words than the page showed', async () => {
        await repository.add(ann, [without('r1')]);
        await paste('r1', 'One');
        expect(await paste('r1', 'Two')).toBe('changed');
        expect(await change('r1', 'Older', 'Two')).toBe('changed');
        expect(await contentOf('r1')).toEqual(words('One'));
        // Its answer got lost, so the same comes once more.
        expect(await paste('r1', 'One')).toBe('saved');
        expect(await change('r1', 'Older', 'One')).toBe('saved');
      });

      it('takes one of two changes at the same moment, and tells the other one', async () => {
        await repository.add(ann, [without('r1'), without('r2')]);
        await paste('r1', 'One');
        for (const both of [
          [change('r1', 'One', 'Two'), change('r1', 'One', 'Three')],
          [paste('r2', 'Two'), paste('r2', 'Three')],
        ]) {
          expect((await Promise.all(both)).sort()).toEqual(['changed', 'saved']);
        }
      });

      it('can be written when the words that the page showed are gone by now', async () => {
        await repository.add(ann, [without('r1')]);
        expect(await change('r1', 'One', 'Two')).toBe('saved');
        expect(await contentOf('r1')).toEqual(words('Two'));
      });

      it('never takes the place of a text from the mailbox, or of "nothing"', async () => {
        await repository.add(ann, [mail(reply('r1')), without('r2')]);
        expect(await paste('r1', 'One')).toBe('has-text');
        expect(await change('r1', content().text, 'One')).toBe('has-text');
        expect(await contentOf('r1')).toEqual(content());
        await repository.chooseReplyTexts(ann, 'nothing', 1);
        for (const [its, still] of [
          ['r1', 'switched-off'],
          ['r2', 'not-fetched'],
        ] as const) {
          expect(await paste(its, 'One')).toBe('switched-off');
          expect(await contentOf(its)).toBe(still);
        }
      });

      it('is not written over by a look that gets the text later', async () => {
        const line = { place: 1, text: 'Reply: wants_id.' };
        const later = reply('r1', 'alpha', { content: 'later', line });
        await repository.add(ann, [{ mailId: undefined, reply: later }]);
        expect(await paste('r1', 'One')).toBe('saved');
        expect(await repository.listWithoutText(ann)).toEqual([]);
        const texts = [{ id: id('r1'), receivedAt: START, storedAt: START, content: content() }];
        await repository.addTexts(ann, { texts, done: [], tried: [], all: [] });
        expect(await contentOf('r1')).toEqual(words('One'));
      });

      it('[retention] goes after its time, from the day on which it was pasted', async () => {
        await keepFor(repository, 100);
        await repository.add(ann, [without('r1')]);
        await paste('r1', 'One', daysLater(50));
        await lookOn(140);
        await lookOn(149);
        expect(await contentOf('r1')).toEqual(words('One'));
        await lookOn(151);
        await lookOn(160);
        expect(await contentOf('r1')).toBe('too-old');
      });

      it('[isolation-rule-1] is only for a reply of this person', async () => {
        await repository.add(ann, [without('r1')]);
        expect(await paste('r1', 'One', START, ben)).toBe('no-such-reply');
        expect(await contentOf('r1')).toBe('not-fetched');
      });
    });

    describe('[retention] content that is too old', () => {
      beforeEach(() => keepFor(repository, 100));

      it('goes after its time, of everybody, and the rest of the reply stays', async () => {
        const [old, young] = [reply('r1'), reply('r3', 'alpha', { storedAt: daysLater(50) })];
        await repository.add(ann, [mail(old), mail(young)]);
        await repository.add(ben, [mail(reply('r2'))]);
        expect(await lookOn(95)).toBe(0);
        expect(await contentOf('r1')).toEqual(content());
        expect(await lookOn(101)).toBe(2);
        expect(await repository.find(ann, old.id)).toStrictEqual({
          ...stored(old),
          content: 'too-old',
        });
        expect(await contentOf('r2', ben)).toBe('too-old');
        expect(await repository.find(ann, young.id)).toStrictEqual(stored(young));
        expect(await lookOn(102)).toBe(0);
        expect(await repository.add(ann, [mail(reply('again'), '<r1@example.org>')])).toEqual([]);
      });

      it('is not deleted by one look alone, however old it is', async () => {
        await repository.add(ann, [mail(reply('r1'))]);
        expect(await lookOn(4_000)).toBe(0);
        expect(await lookOn(4_002)).toBe(0);
        expect(await contentOf('r1')).toEqual(content());
        expect(await lookOn(4_003)).toBe(1);
      });

      it('is safe again when the clock was wrong and is right now', async () => {
        await repository.add(ann, [mail(reply('r1'))]);
        await lookOn(4_000);
        await lookOn(1);
        expect(await lookOn(4_010)).toBe(0);
        expect(await contentOf('r1')).toEqual(content());
      });

      it('goes on time when looks in between have a clock from before it was stored', async () => {
        await repository.add(ann, [mail(reply('r1'))]);
        for (const day of [95, 98, 100]) {
          await lookOn(-20_000);
          expect(await lookOn(day)).toBe(0);
        }
        expect(await lookOn(-20_000)).toBe(0);
        expect(await lookOn(101)).toBe(1);
      });

      it('does not count what was looked at in the future', async () => {
        await repository.add(ann, [mail(reply('r1'))]);
        await lookOn(4_000);
        expect(await lookOn(101)).toBe(0);
        expect(await lookOn(104)).toBe(1);
      });

      it('has its time again when it was stored while the clock was at its first day', async () => {
        const storedAt = new Date('1970-01-01T00:00:07Z');
        await repository.add(ann, [mail(reply('r1', 'alpha', { storedAt })), mail(reply('r2'))]);
        for (const day of [1, 5, 50]) expect(await lookOn(day)).toBe(0);
        expect(await lookOn(98)).toBe(0);
        expect(await lookOn(101)).toBe(1);
        expect(await contentOf('r1')).toEqual(content());
        expect(await lookOn(102)).toBe(1);
      });

      it('has its time again also when content is kept for longer than there are letters', async () => {
        const storedAt = new Date('1970-01-01T00:00:07Z');
        await repository.add(ann, [mail(reply('r1', 'alpha', { storedAt }))]);
        await keepFor(repository, 36_500);
        await lookOn(1);
        await keepFor(repository, 100, daysLater(1));
        await lookOn(95);
        expect(await lookOn(101)).toBe(0);
        expect(await lookOn(102)).toBe(1);
      });

      it('says why the content is not there, also when the switch goes off later', async () => {
        await repository.add(ann, [
          mail(reply('r1')),
          mail(reply('r2', 'alpha', { content: undefined })),
        ]);
        await lookOn(95);
        await lookOn(101);
        expect(await repository.chooseReplyTexts(ann, 'nothing', 0)).toMatchObject({
          chosen: true,
        });
        expect([await contentOf('r1'), await contentOf('r2')]).toEqual(['too-old', 'not-fetched']);
      });
    });

    describe('[retention] the time that each person chooses', () => {
      const choose = (keptFor: KeptFor, day: number, atMost = 0, personId = ann) =>
        repository.chooseKeptFor(personId, keptFor, daysLater(day), atMost);
      /** The first day on which the text is gone, with a look on each of these days. */
      const goesOn = async (its: string, from: number, until: number, personId = ann) => {
        for (let day = from; day <= until; day += 1) {
          await lookOn(day);
          if ((await contentOf(its, personId)) === 'too-old') return day;
        }
        return undefined;
      };

      it('is 12 months at first', async () => {
        expect(await repository.keptFor(ann)).toBe(365);
        expect(await repository.keptFor(nobody)).toBeUndefined();
        await repository.add(ann, [mail(reply('r1'))]);
        expect(await goesOn('r1', 340, 400)).toBe(366);
      });

      it('is their own, and changes nothing for anybody else', async () => {
        await repository.add(ann, [mail(reply('r1'))]);
        await repository.add(ben, [mail(reply('r2'))]);
        expect(await choose(30, 0)).toEqual({ chosen: true, before: 365, old: 0 });
        expect(await repository.keptFor(ann)).toBe(30);
        expect(await repository.keptFor(ben)).toBe(365);
        expect(await goesOn('r1', 1, 60)).toBe(31);
        expect(await contentOf('r2', ben)).toEqual(content());
        expect(await goesOn('r2', 340, 400, ben)).toBe(366);
      });

      it('has no end when somebody wants to keep them, also after 10 years', async () => {
        await repository.add(ann, [mail(reply('r1'))]);
        await repository.add(ben, [mail(reply('r2'))]);
        expect(await choose('until-deleted', 0)).toEqual({ chosen: true, before: 365, old: 0 });
        expect(await repository.keptFor(ann)).toBe('until-deleted');
        for (let day = 1; day <= 3_660; day += 20) await lookOn(day);
        expect(await contentOf('r1')).toEqual(content());
        expect(await contentOf('r2', ben)).toBe('too-old');
        // Only the other choice deletes them.
        expect(await repository.chooseReplyTexts(ann, 'nothing', 1)).toMatchObject({ deleted: 1 });
      });

      it('is not shorter before somebody has agreed to what goes, by its number', async () => {
        const at = (its: string, day: number) =>
          mail(reply(its, 'alpha', { storedAt: daysLater(day) }));
        const without = mail(reply('r0', 'alpha', { content: undefined }));
        await repository.add(ann, [without, at('r1', 0), at('r2', 10), at('r3', 60)]);
        await repository.add(ben, [mail(reply('r4'))]);
        // On day 41, two are older than 30 days. On day 39.9, it was one.
        expect(await choose(30, 39.9)).toEqual({ chosen: false, replies: 1 });
        for (const atMost of [0, 1]) {
          expect(await choose(30, 41, atMost)).toEqual({ chosen: false, replies: 2 });
        }
        expect(await repository.keptFor(ann)).toBe(365);
        for (const day of [41, 45, 50]) expect(await lookOn(day)).toBe(0);

        expect(await choose(30, 61, 2)).toEqual({ chosen: true, before: 365, old: 2 });
        expect(await lookOn(61)).toBe(0);
        expect(await lookOn(63.9)).toBe(0);
        expect(await lookOn(64)).toBe(2);
        expect(await contentOf('r3')).toEqual(content());
        expect(await contentOf('r4', ben)).toEqual(content());
      });

      it('deletes nothing for 3 days, so that a longer one still keeps all', async () => {
        await repository.add(ann, [mail(reply('r1'))]);
        // The look before has noted it already, for the time that was chosen then.
        await lookOn(358);
        expect(await choose(30, 362, 1)).toEqual({ chosen: true, before: 365, old: 1 });
        expect(await lookOn(364.9)).toBe(0);
        expect(await choose('until-deleted', 364.9)).toMatchObject({ chosen: true, before: 30 });
        for (const day of [365, 368, 4_000]) expect(await lookOn(day)).toBe(0);
        expect(await contentOf('r1')).toEqual(content());
      });

      it('saves what is nearly over when it is longer, also from one look with a wrong clock', async () => {
        await repository.add(ann, [mail(reply('r1'))]);
        await lookOn(358);
        expect(await choose(730, 365)).toEqual({ chosen: true, before: 365, old: 0 });
        // Without the note from before, this look alone deletes nothing.
        expect(await lookOn(4_000)).toBe(0);
        expect(await goesOn('r1', 700, 740)).toBe(731);
      });

      it('asks nothing when it is as before, begins no new wait then, and says what is older', async () => {
        await repository.add(ann, [mail(reply('r1'))]);
        await lookOn(363);
        expect(await choose(365, 366)).toEqual({ chosen: true, before: 365, old: 1 });
        expect(await lookOn(366)).toBe(1);
      });

      it('asks again when it is longer, and not long enough for a text that is there', async () => {
        const later = mail(reply('r2', 'alpha', { storedAt: daysLater(160) }));
        await repository.add(ann, [mail(reply('r1')), later]);
        expect(await choose(30, 200, 2)).toMatchObject({ chosen: true, old: 2 });
        for (const atMost of [0, 0.5]) {
          expect(await choose(91, 201, atMost)).toEqual({ chosen: false, replies: 1 });
        }
        expect(await repository.keptFor(ann)).toBe(30);
        expect(await choose(91, 201, 1)).toEqual({ chosen: true, before: 30, old: 1 });
        expect(await lookOn(203.9)).toBe(0);
        expect(await lookOn(204)).toBe(1);
        expect(await contentOf('r1')).toBe('too-old');
        // The other one has its whole time, although somebody agreed to 30 days before.
        expect(await goesOn('r2', 205, 260)).toBe(252);
      });

      it('asks as well when nobody has looked for so long that a longer one is over too', async () => {
        await repository.add(ann, [mail(reply('r1'))]);
        expect(await choose(730, 800)).toEqual({ chosen: false, replies: 1 });
        expect(await repository.keptFor(ann)).toBe(365);
      });

      it('takes out exactly the texts that it names, from any time to any other', async () => {
        const ages = [10, 60, 200, 500, 900];
        const times = [7, 30, 91, 365, 730, 'until-deleted'] as const;
        const olderThan = (keptFor: KeptFor) =>
          keptFor === 'until-deleted' ? 0 : ages.filter((age) => age > keptFor).length;
        const texts = async () =>
          (await repository.list(ann)).replies.filter((each) => each.content === 'kept').length;
        for (const first of times) {
          for (const second of times.filter((each) => each !== first)) {
            const pair = `${String(first)}-${String(second)}`;
            await repository.chooseReplyTexts(ann, 'nothing', Infinity);
            await repository.chooseReplyTexts(ann, 'read-by-the-app', 0);
            await choose('until-deleted', 1_000);
            await repository.add(
              ann,
              ages.map((age) =>
                mail(
                  reply(`${pair}-${String(age)}`, 'alpha', { storedAt: daysLater(1_000 - age) }),
                ),
              ),
            );
            await choose(first, 1_000, Infinity);
            const goes = olderThan(second);
            if (goes > 0) {
              const asks = { chosen: false, replies: goes };
              expect(await choose(second, 1_001, goes - 1), pair).toEqual(asks);
            }
            expect(await choose(second, 1_001, goes), pair).toMatchObject({ old: goes });
            expect(await texts(), pair).toBe(ages.length);
            expect(await lookOn(1_003.9), pair).toBe(0);
            expect(await lookOn(1_004), pair).toBe(goes);
            expect(await lookOn(1_005), pair).toBe(0);
          }
        }
      });

      it('names only what is older, whatever the clock says', async () => {
        const first = mail(reply('r1', 'alpha', { storedAt: new Date('1970-01-01T00:00:07Z') }));
        await repository.add(ann, [first, mail(reply('r2'))]);
        // The time of the first one begins again with the next look.
        expect(await choose(30, 31, 0)).toEqual({ chosen: false, replies: 1 });
        // Its clock is far ahead. The yes is for both, and the right clock takes that back.
        expect(await choose(30, 5_000, 1)).toMatchObject({ chosen: true, old: 1 });
        for (const day of [1, 5, 9]) expect(await lookOn(day)).toBe(0);
        expect(await contentOf('r2')).toEqual(content());
        // Before all of them, nobody can tell how old they are.
        expect(await choose(7, -20_000, 0)).toMatchObject({ chosen: true, old: 0 });
        expect(await lookOn(-20_000)).toBe(0);
        expect([await contentOf('r1'), await contentOf('r2')]).toEqual([content(), content()]);
      });

      it('deletes nothing while nobody can tell what it is, and can be chosen again', async () => {
        await repository.add(ann, [mail(reply('r1'))]);
        await repository.add(ben, [mail(reply('r2'))]);
        await lookOn(360);
        await harness.damageKeptFor(ann);
        const look = await repository.removeOld(daysLater(366));
        expect(look).toEqual({ replies: 1, damaged: [ann] });
        expect(await contentOf('r2', ben)).toBe('too-old');
        for (const day of [400, 500]) {
          expect(await repository.removeOld(daysLater(day))).toEqual({
            ...{ replies: 0, damaged: [ann] },
          });
        }
        const error: unknown = await repository.keptFor(ann).catch((thrown: unknown) => thrown);
        expect(error).toBeInstanceOf(UnreadableReplyError);
        expect(error).toMatchObject({ personId: ann, place: 'person.reply_texts_kept_for' });
        // Any time can be shorter than one that nobody knows, so it asks.
        expect(await choose(365, 500)).toEqual({ chosen: false, replies: 1 });
        expect(await choose(730, 500)).toEqual({ chosen: true, before: undefined, old: 0 });
        expect(await repository.removeOld(daysLater(501))).toEqual({ replies: 0, damaged: [] });
        expect(await contentOf('r1')).toEqual(content());
      });

      it('is for a person who is there', async () => {
        expect(await choose(30, 0, 0, nobody)).toBeUndefined();
      });
    });

    describe('[reply-text] a damaged reply', () => {
      it('is named, and keeps no other from being read', async () => {
        await repository.add(ann, [
          mail(reply('r1')),
          mail(reply('r2', 'bravo')),
          mail(reply('r3')),
        ]);
        await harness.damage(id('r2'));
        const { replies, damaged } = await repository.list(ann);
        expect(replies.map((each) => each.id)).toEqual(['r1', 'r3']);
        expect(damaged).toEqual([{ id: 'r2', ref: 'bravo', place: 'reply.no_content_because' }]);
        expect((await repository.list(ann, ref('alpha'))).damaged).toEqual([]);
        const error: unknown = await repository
          .find(ann, id('r2'))
          .catch((thrown: unknown) => thrown);
        expect(error).toBeInstanceOf(UnreadableReplyError);
        expect(error).toMatchObject({ personId: ann, place: 'reply.no_content_because' });
        expect(await repository.find(ben, id('r2'))).toBeUndefined();
        expect(await repository.find(ann, id('r3'))).toStrictEqual(stored(reply('r3')));
      });

      it('says that somebody has read it, as long as that is known', async () => {
        await repository.add(ann, [mail(reply('r1')), mail(reply('r2'))]);
        await repository.markRead(ann, id('r1'), new Date(0));
        await harness.damage(id('r1'));
        await harness.damage(id('r2'));
        const { damaged } = await repository.list(ann);
        expect(damaged.map((each) => [each.id, each.isRead])).toEqual([
          ['r1', true],
          ['r2', undefined],
        ]);
      });

      it('loses its content like any other', async () => {
        await repository.add(ann, [mail(reply('r1')), mail(reply('r2'))]);
        await harness.damage(id('r1'));
        expect(await repository.chooseReplyTexts(ann, 'nothing', 1)).toEqual({
          chosen: false,
          replies: 2,
        });
        await keepFor(repository, 100);
        await lookOn(95);
        expect(await lookOn(101)).toBe(2);
      });
    });
  });
}
