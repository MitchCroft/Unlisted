import {
  FakeClock,
  FakeReplyRepository,
  FakeRequestRepository,
  RecordingLogger,
  SequentialIdGenerator,
  nothingInDoubt,
  noJobsKnown,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { asPersonId, asRequestRef } from '../ids.js';
import { RequestReadModel } from '../requests/read-model.js';
import { record, sent } from '../requests/test-support.js';
import { ReplyKeeper, type ReadMail, type ReadReply } from './reply-keeper.js';
import { asReplyId, type ReplyContent } from './reply.js';

const ann = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000001');
const START = new Date('2026-12-29T00:00:00Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const daysLater = (days: number): Date => new Date(START.getTime() + days * DAY_MS);
/** Stands for anything personal. */
const MARKER = 'marker-of-something-personal';

const content = (more: Partial<ReplyContent> = {}): ReplyContent => ({
  sender: 'privacy@broker.example.org',
  subject: 'Re: Privacy request',
  text: 'We need a copy of your ID.',
  isCut: false,
  hasAttachments: false,
  ...more,
});

const read = (more: Partial<ReadReply> = {}): ReadReply => ({
  ref: asRequestRef('alpha'),
  kind: 'wants_id',
  receivedAt: START,
  letterSentAt: undefined,
  content: content(),
  ...more,
});

const mail = (mailId: string | undefined, more?: Partial<ReadReply>): ReadMail => ({
  mailId,
  reply: read(more),
});

function world() {
  const repository = new FakeReplyRepository();
  const [clock, logger] = [new FakeClock(START), new RecordingLogger()];
  const keeper = new ReplyKeeper({
    repository,
    clock,
    ids: new SequentialIdGenerator(),
    logger,
  });
  return {
    repository,
    clock,
    logger,
    keeper,
    /** What is stored of the first reply. */
    first: async () => repository.find(ann, asReplyId('id-1')),
  };
}

describe('[reply-text] what a look into the mailbox stores', () => {
  it('is each reply once, with an id of its own', async () => {
    const { keeper, first } = world();
    const [one, two] = [mail('<1@example.org>'), mail('<2@example.org>')];
    expect(await keeper.save(ann, [one, two])).toHaveLength(2);
    expect(await keeper.save(ann, [two, one])).toEqual([]);
    expect(await first()).toEqual({
      id: 'id-1',
      ref: 'alpha',
      kind: 'wants_id',
      receivedAt: START,
      readAt: undefined,
      origin: 'mailbox',
      forOwnerOnly: false,
      content: content(),
    });
    expect(await keeper.notLookedAt(ann, ['<1@example.org>', '<3@example.org>'])).toEqual([
      '<3@example.org>',
    ]);
  });

  it('is nothing for somebody who is not there any more', async () => {
    const { keeper, repository } = world();
    repository.deletePerson(ann);
    expect(await keeper.save(ann, [mail('<1@example.org>')])).toBeUndefined();
    expect(await keeper.readsTexts(ann)).toBe(false);
  });

  it('is also a reply whose text could not be fetched, and one that comes without an id', async () => {
    const { keeper, repository } = world();
    const mails = [mail('<1@example.org>', { content: undefined }), mail(undefined), mail('')];
    expect(await keeper.save(ann, mails)).toHaveLength(3);
    // Two mails without an id are not the same one. To show one twice is better than to lose one.
    expect(await keeper.save(ann, [mail('')])).toHaveLength(1);
    const { replies } = await repository.list(ann);
    expect(replies.map((each) => each.content)).toEqual(['not-fetched', 'kept', 'kept', 'kept']);
  });

  it('has no text, sender or subject while the switch is off, and the request still changes', async () => {
    const { keeper, repository, first, clock, logger } = world();
    const requests = new FakeRequestRepository();
    let now = record([sent('alpha')]);
    const model = new RequestReadModel({
      jobs: noJobsKnown,
      sendings: nothingInDoubt,
      gateway: { readRecord: () => Promise.resolve(now) },
      repository: requests,
      clock,
      logger,
    });
    await model.rebuild(ann);
    await repository.chooseReplyTexts(ann, 'nothing', 0);
    expect(await keeper.readsTexts(ann)).toBe(false);

    now = record([sent('alpha', { state: 'refused' })]);
    await model.rebuild(ann);
    const words = content({ sender: MARKER, subject: MARKER, text: MARKER });
    expect(await keeper.save(ann, [mail('<1@example.org>', { content: words })])).toEqual(['id-1']);
    expect(await first()).toMatchObject({ kind: 'wants_id', content: 'switched-off' });
    expect(JSON.stringify([await first(), await repository.list(ann)])).not.toContain(MARKER);
    expect((await requests.list(ann)).requests).toMatchObject([{ state: 'refused' }]);
  });
});

describe('[reply-text] a reply whose text nobody fetched, because the switch is off', () => {
  it('says that the switch is why', async () => {
    const { keeper, repository, first } = world();
    await repository.chooseReplyTexts(ann, 'nothing', 0);
    await keeper.save(ann, [mail('<1@example.org>', { content: undefined })]);
    expect((await first())?.content).toBe('switched-off');
  });
});

describe('[untrusted-content] a mail that is odd', () => {
  it('is cut where it is very long, and says so', async () => {
    const { keeper, first } = world();
    const long = {
      sender: 'a'.repeat(5_000),
      subject: 'b'.repeat(5_000),
      text: 'c'.repeat(200_000),
    };
    await keeper.save(ann, [mail('<1@example.org>', { content: content(long) })]);
    expect((await first())?.content).toEqual({
      ...content(),
      sender: 'a'.repeat(1_000),
      subject: 'b'.repeat(1_000),
      text: 'c'.repeat(100_000),
      isCut: true,
    });
  });

  it('is not cut in the middle of a character, and not at its full length', async () => {
    const { keeper, repository } = world();
    const [full, over] = ['a'.repeat(99_998) + '😀', 'a'.repeat(99_999) + '😀'];
    await keeper.save(ann, [
      mail('<1@example.org>', { content: content({ text: full }) }),
      mail('<2@example.org>', { content: content({ text: over }) }),
    ]);
    expect((await repository.find(ann, asReplyId('id-1')))?.content).toEqual(
      content({ text: full }),
    );
    expect((await repository.find(ann, asReplyId('id-2')))?.content).toEqual(
      content({ text: 'a'.repeat(99_999), isCut: true }),
    );
  });

  it('stays cut when the reader has cut it', async () => {
    const { keeper, first } = world();
    await keeper.save(ann, [mail('<1@example.org>', { content: content({ isCut: true }) })]);
    expect((await first())?.content).toEqual(content({ isCut: true }));
  });

  it('has a mark where a character cannot be stored', async () => {
    const { keeper, first } = world();
    const odd = '\u0000 \ud800 \udc00 \u0007 \u202e \r\n 😀';
    const words = { sender: odd, subject: odd, text: odd };
    await keeper.save(ann, [mail('<1@example.org>', { kind: 'a\u0000', content: content(words) })]);
    const clean = '\ufffd \ufffd \ufffd \u0007 \u202e \r\n 😀';
    expect(await first()).toMatchObject({
      kind: 'a\ufffd',
      content: { sender: clean, subject: clean, text: clean },
    });
  });

  it.each([
    ['names no date', undefined, 0],
    ['names something that is no date', new Date(NaN), 0],
    ['comes from the future', daysLater(1), 0],
    ['is older than the letter that it answers', daysLater(-12), 0],
    ['is older than there are letters', new Date('1970-01-01T00:00:00Z'), 0],
    ['is older than a database can say', new Date(-8.64e15), 0],
    ['came the day before the letter by the clock of the company', daysLater(-10.5), -10.5],
    ['came before the look', daysLater(-1), -1],
  ])('came when the app looked if it %s', async (_what, receivedAt, day) => {
    const { keeper, first } = world();
    const letterSentAt = daysLater(-10);
    await keeper.save(ann, [mail('<1@example.org>', { receivedAt, letterSentAt })]);
    expect((await first())?.receivedAt).toEqual(daysLater(day));
  });

  it('cannot be older than the first letters when nobody knows when its letter went', async () => {
    const { keeper, first } = world();
    await keeper.save(ann, [
      mail('<1@example.org>', { receivedAt: new Date('1970-01-01T00:00:00Z') }),
    ]);
    expect((await first())?.receivedAt).toEqual(START);
  });
});

describe('[retention] replies that are too old', () => {
  it('have 12 months from the first look with the right clock, if it was at 1970 before', async () => {
    const { keeper, clock, first } = world();
    const wrongBy = START.getTime();
    clock.advanceMs(-wrongBy);
    await keeper.save(ann, [mail('<1@example.org>')]);
    clock.advanceMs(wrongBy);
    for (let day = 0; day <= 365; day += 1) {
      await keeper.removeOld();
      clock.advanceMs(DAY_MS);
    }
    expect((await first())?.content).toEqual(content());
    await keeper.removeOld();
    expect((await first())?.content).toBe('too-old');
  });

  it('lose their text at the first look after 12 months', async () => {
    const { keeper, clock, first, logger } = world();
    await keeper.save(ann, [mail('<1@example.org>')]);
    for (let day = 1; day <= 365; day += 1) {
      clock.advanceMs(DAY_MS);
      await keeper.save(ann, []);
    }
    expect((await first())?.content).toEqual(content());
    expect(logger.entries).toEqual([]);
    clock.advanceMs(1);
    await keeper.save(ann, []);
    expect((await first())?.content).toBe('too-old');
    expect(logger.entries).toEqual([
      {
        level: 'info',
        message: expect.stringContaining('too old') as string,
        fields: { replies: 1 },
      },
    ]);
  });

  it('lose it at the start too, when nobody looks for replies any more', async () => {
    const { keeper, clock, first, repository } = world();
    await repository.chooseKeptFor(ann, 30, START, 0);
    await keeper.save(ann, [mail('<1@example.org>')]);
    clock.advanceMs(31 * DAY_MS);
    await keeper.removeOld();
    expect((await first())?.content).toEqual(content());
    clock.advanceMs(3 * DAY_MS);
    await keeper.removeOld();
    expect((await first())?.content).toBe('too-old');
  });

  it('lose it on time when the clock is at 1970 at each start, until it is set', async () => {
    const { keeper, clock, first } = world();
    await keeper.save(ann, [mail('<1@example.org>')]);
    let day = 0;
    while ((await first())?.content !== 'too-old' && day < 800) {
      day += 1;
      clock.advanceMs(DAY_MS);
      const wrongBy = clock.now().getTime();
      clock.advanceMs(-wrongBy);
      await keeper.removeOld();
      clock.advanceMs(wrongBy);
      await keeper.save(ann, []);
    }
    expect(day).toBe(366);
  });

  it('keep it when the clock is wrong once', async () => {
    const { keeper, clock, first } = world();
    await keeper.save(ann, [mail('<1@example.org>')]);
    clock.advanceMs(4_000 * DAY_MS);
    await keeper.removeOld();
    clock.advanceMs(-3_999 * DAY_MS);
    await keeper.removeOld();
    expect((await first())?.content).toEqual(content());
  });

  it('do not keep new ones from being stored when they cannot be removed, and the log says so', async () => {
    const { keeper, repository, logger, first } = world();
    const remove = repository.removeOld.bind(repository);
    repository.removeOld = () => Promise.reject(new Error(MARKER));
    expect(await keeper.save(ann, [mail('<1@example.org>')])).toEqual(['id-1']);
    await keeper.removeOld();
    expect((await first())?.content).toEqual(content());
    expect(logger.entries).toMatchObject([
      { level: 'error', fields: { problemCode: 'APP-01', error: 'Error' } },
    ]);
    expect(logger.contains(MARKER)).toBe(false);

    repository.removeOld = remove;
    await keeper.removeOld();
    repository.removeOld = () => Promise.reject(new Error(MARKER));
    await keeper.removeOld();
    expect(logger.entries).toHaveLength(2);
  });

  it('keep it for as long as each person wants', async () => {
    const { keeper, clock, repository, logger } = world();
    const [ben, cleo] = [asPersonId('ben'), asPersonId('cleo')];
    for (const person of [ann, ben, cleo]) {
      await keeper.save(person, [mail(`<${person}@example.org>`)]);
    }
    await repository.chooseKeptFor(ben, 30, START, 0);
    await repository.chooseKeptFor(cleo, 'until-deleted', START, 0);
    const went: [number, string][] = [];
    for (let day = 1; day <= 3_660; day += 1) {
      clock.advanceMs(DAY_MS);
      await keeper.removeOld();
      for (const person of [ann, ben, cleo]) {
        const [its] = (await repository.list(person)).replies;
        if (its?.content === 'too-old' && !went.some(([, who]) => who === person)) {
          went.push([day, person]);
        }
      }
    }
    expect(went).toEqual([
      [31, ben],
      [366, ann],
    ]);
    expect(logger.entries.every(({ level }) => level === 'info')).toBe(true);
  });

  it('[failure-contract] keep it when nobody can tell for how long, and the log says so once', async () => {
    const { keeper, clock, repository, logger, first } = world();
    await keeper.save(ann, [mail('<1@example.org>', { content: content({ text: MARKER }) })]);
    repository.damageKeptFor(ann);
    for (const days of [360, 10, 4_000]) {
      clock.advanceMs(days * DAY_MS);
      await keeper.removeOld();
    }
    expect((await first())?.content).toMatchObject({ text: MARKER });
    const entry = {
      level: 'error',
      message: expect.stringContaining('None of them is deleted') as string,
      fields: {
        ...{ personId: ann, problemCode: 'JOB-11', error: 'UnreadableReplyError' },
        ...{ code: 'UNREADABLE_VALUE', column: 'person.reply_texts_kept_for' },
      },
    };
    expect(logger.entries).toEqual([entry]);

    // It says so again when it is damaged once more.
    await repository.chooseKeptFor(ann, 'until-deleted', clock.now(), 0);
    await keeper.removeOld();
    repository.damageKeptFor(ann);
    await keeper.removeOld();
    expect(logger.entries).toEqual([entry, entry]);
  });
});
