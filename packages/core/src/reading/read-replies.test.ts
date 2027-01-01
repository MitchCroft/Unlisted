import { KillSteps, NEVER_STOPS, readingWorld, sendingWorld } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { storeMailTest } from '../mailbox/mail-test-result.js';
import type { FoundMail } from '../ports/reply-text-reader.js';
import type { MailProblem } from '../ports/upstream.js';
import { UpstreamError } from '../ports/upstream.js';
import type { Reply, ReplyContent } from '../replies/reply.js';
import { UnclearMail } from './unclear-mail.js';

const { lettersWent, SUBJECT } = readingWorld;
const { MAILBOX_ID, MAIL_SETTINGS, NOW, PASSED, zoe } = sendingWorld;
type World = Awaited<ReturnType<typeof lettersWent>>;

const textOf = ({ content }: Pick<Reply, 'content'>): string =>
  typeof content === 'string' ? content : content.text;
/** What is stored, as `kind: text`. */
const shown = async (world: World): Promise<readonly string[]> =>
  (await world.stored()).map((reply) => `${reply.kind}: ${textOf(reply)}`).sort();
const content = (more: Partial<ReplyContent>): ReplyContent => ({
  ...{ sender: 'Privacy team', subject: 'Re: request', text: 'Text' },
  ...{ isCut: false, hasAttachments: false },
  ...more,
});
const notThere = (because: string): Partial<FoundMail> =>
  ({ outcome: 'not-read', because }) as Partial<FoundMail>;
const DONE = { outcome: 'done' };

/** A receipt and an answer of one company, and a question of another one. */
async function threeReplies(): Promise<World> {
  const world = await lettersWent();
  const [alpha, bravo] = world.refs;
  if (alpha === undefined || bravo === undefined) throw new Error('Two letters went');
  world.receive(alpha, 'received', { content: content({ text: 'We got it.' }) });
  world.receive(bravo, 'unclear', { content: content({ text: 'What is this?' }) });
  world.receive(alpha, 'done', { content: content({ text: 'It is gone.' }) });
  return world;
}
const ALL_THREE = ['done: It is gone.', 'received: We got it.', 'unclear: What is this?'];
const toldOfThree = ({ refs: [alpha, bravo] }: World): readonly string[] => [
  `action_needed unclear ${String(bravo)}`,
  `reply_received requests ${String(alpha)}`,
];

describe('[replies] a look for replies', () => {
  it('stores each reply with its text, and says so once', async () => {
    const world = await threeReplies();
    expect(await world.look()).toEqual(DONE);
    expect(await shown(world)).toEqual(ALL_THREE);
    expect([...world.told].sort()).toEqual(toldOfThree(world));
    expect(await world.looks.find(zoe)).toMatchObject({
      ...{ jobId: 'look-1', gotToEnd: true, whyNot: undefined, newReplies: 3 },
      ...{ unclearMail: 0, hadMore: false },
    });
    expect(world.reader.asked).toHaveLength(1);
    expect(world.gateway.delivered).toHaveLength(2);

    // Nothing came since: nothing new, and no second look for texts.
    expect(await world.look()).toEqual(DONE);
    expect(await shown(world)).toEqual(ALL_THREE);
    expect(world.told).toHaveLength(2);
    expect(world.reader.asked).toHaveLength(1);
    expect(await world.looks.find(zoe)).toMatchObject({ jobId: 'look-2', newReplies: 0 });
  });

  it('that ends at any step leaves nothing out and nothing twice after the next one', async () => {
    const all = new KillSteps();
    await (await threeReplies()).look({ steps: all });
    expect(all.taken.length).toBeGreaterThan(30);
    const before = all.taken.indexOf('before gateway.readReplies');
    const after = all.taken.indexOf('after keeper.addTexts');
    expect([before > 0, after > before]).toEqual([true, true]);

    for (let killAt = 0; killAt < all.taken.length; killAt += 1) {
      const where = `${String(killAt)}: ${all.taken[killAt] ?? ''}`;
      const world = await threeReplies();
      expect(await world.look({ steps: new KillSteps(killAt) }), where).toBeUndefined();
      // Reminders wait from before the mailbox was opened until a look got to its end.
      const look = await world.looks.find(zoe);
      if (killAt > before) expect(look, where).toBeDefined();
      if (killAt > before && killAt <= after) expect(look?.gotToEnd, where).toBe(false);

      await world.restart();
      expect(await world.look(), where).toEqual(DONE);
      expect(await shown(world), where).toEqual(ALL_THREE);
      expect([...world.told].sort(), where).toEqual(toldOfThree(world));
      expect((await world.looks.find(zoe))?.gotToEnd, where).toBe(true);
    }
  });

  it('notes that it has begun before it opens the mailbox', async () => {
    const world = await threeReplies();
    world.gateway.whileRunning = async () => {
      expect(await world.looks.find(zoe)).toMatchObject({ gotToEnd: false, jobId: 'look-1' });
      expect(await world.remindersWait.of(zoe)).toBe(true);
    };
    await world.look();
    expect(await world.remindersWait.of(zoe)).toBe(false);
  });

  it('opens nothing before the set-up is finished, and nothing for somebody who is gone', async () => {
    const world = await threeReplies();
    const reads = () => world.gateway.calls.filter(({ method }) => method === 'readReplies');
    const before = await world.person();
    for (const [person, expected] of [
      [
        { ...before, isSetUp: false },
        { outcome: 'failed', failure: 'no-details' },
      ],
      [undefined, { outcome: 'failed' }],
    ] as const) {
      const people = { find: () => Promise.resolve(person) };
      expect(await world.look({ parts: { people } })).toEqual(expected);
    }
    expect([reads(), world.reader.asked]).toEqual([[], []]);
    expect(await world.looks.find(zoe)).toBeUndefined();
  });

  it.each([
    ['is not tested', undefined],
    [
      'was refused',
      storeMailTest(
        { state: 'failed', about: 'reading', problem: 'wrong-password', refused: 2 },
        NOW,
      ),
    ],
  ])('opens no mailbox that %s', async (_what, lastTest) => {
    const world = await threeReplies();
    await world.mailboxes.replaceMailConnection({ ...mailbox, lastTest });
    expect(await world.look()).toEqual({ outcome: 'failed', failure: 'no-mailbox' });
    expect(world.gateway.calls.some(({ method }) => method === 'readReplies')).toBe(false);
    expect(await world.looks.find(zoe)).toBeUndefined();
  });

  it.each<[MailProblem, string, boolean]>([
    ['wrong-password', 'wrong-password', true],
    ['record-put-back', 'mailbox-stops-reading', false],
    ['disk-full', 'system', false],
    ['server-unreachable', 'mailbox-not-read', false],
    ['busy', 'mailbox-not-read', false],
  ])('that stops with %s says why, and tries nothing again', async (problem, why, isRefused) => {
    const world = await threeReplies();
    world.gateway.mailProblem = problem;
    expect(await world.look()).toMatchObject({ outcome: 'failed', failure: why, stopped: problem });
    expect(world.gateway.calls.filter(({ method }) => method === 'readReplies')).toHaveLength(1);
    expect(world.reader.asked).toEqual([]);
    expect(await world.looks.find(zoe)).toMatchObject({ gotToEnd: false, whyNot: why });
    expect(world.refused()).toBe(isRefused ? 1 : 0);
    expect(await world.remindersWait.of(zoe)).toBe(true);
  });

  it('notes why when the removal tool fails', async () => {
    const world = await threeReplies();
    const gateway = {
      readRecord: () => Promise.reject(new UpstreamError('unreadable-record', 'x')),
      readReplies: world.gateway.readReplies.bind(world.gateway),
    };
    await expect(world.look({ parts: { gateway } })).rejects.toThrow(UpstreamError);
    expect(await world.looks.find(zoe)).toMatchObject({ gotToEnd: false, whyNot: 'folder' });
  });

  it('stores no text with a letter that came back', async () => {
    const world = await lettersWent();
    const [alpha] = world.refs;
    if (alpha === undefined) throw new Error('A letter went');
    world.receive(alpha, 'bounced', { senderAddress: 'mailer-daemon@example.org' });
    await world.look();
    expect(await shown(world)).toEqual(['bounced: not-fetched']);
    expect(world.reader.asked).toEqual([]);
    expect(world.told).toEqual([`action_needed notDelivered ${alpha}`]);
  });
});

const mailbox = {
  ...{ id: MAILBOX_ID, personId: zoe, kind: 'smtp', preset: undefined, settings: MAIL_SETTINGS },
  ...{ lastTest: PASSED, sealedSecret: 'sealed' },
} as const;

describe('[replies] [reply-text] the texts of a look', () => {
  it.each([
    ['pasted', 'not-fetched'],
    ['nothing', 'switched-off'],
  ] as const)('are not asked for when the person has chosen %s', async (choice, why) => {
    const world = await threeReplies();
    await world.replies.chooseReplyTexts(zoe, choice, 0);
    expect(await world.look()).toEqual(DONE);
    expect(world.reader.asked).toEqual([]);
    expect(await shown(world)).toEqual([`done: ${why}`, `received: ${why}`, `unclear: ${why}`]);

    // Going back to the first way gets only what comes from then on.
    await world.replies.chooseReplyTexts(zoe, 'read-by-the-app', 0);
    const [alpha] = world.refs;
    if (alpha === undefined) throw new Error('A letter went');
    const mailId = world.receive(alpha, 'received', { content: content({ text: 'New' }) });
    await world.look();
    expect(world.reader.asked.map(({ mailIds }) => mailIds)).toEqual([[mailId]]);
    expect(await shown(world)).toContain('received: New');
  });

  it.each(['pasted', 'nothing'] as const)(
    'that were still to come are not asked for after the person has chosen %s',
    async (choice) => {
      const world = await threeReplies();
      const { look } = world.reader;
      const stopped = { problem: 'server-unreachable', reason: 'x' } as const;
      world.reader.look = { foldersNotFound: [], stopped };
      await world.look();
      expect((await shown(world)).every((each) => each.endsWith(': not-yet'))).toBe(true);
      world.reader.look = look;
      await world.replies.chooseReplyTexts(zoe, choice, 0);
      await world.look();
      expect(world.reader.asked).toHaveLength(1);
      const why = choice === 'nothing' ? 'switched-off' : 'not-fetched';
      expect((await shown(world)).every((each) => each.endsWith(`: ${why}`))).toBe(true);
    },
  );

  it('are not stored when the person chooses that while they are fetched', async () => {
    const world = await threeReplies();
    const reader = {
      read: async (...given: Parameters<typeof world.reader.read>) => {
        const found = await world.reader.read(...given);
        await world.replies.chooseReplyTexts(zoe, 'nothing', 0);
        return found;
      },
    };
    await world.look({ parts: { reader } });
    expect((await shown(world)).every((each) => each.endsWith(': switched-off'))).toBe(true);
  });

  it('wait while nobody can tell what the person chose, and the replies are there', async () => {
    const world = await threeReplies();
    world.replies.damageChoice(zoe);
    expect(await world.look()).toEqual(DONE);
    expect(world.reader.asked).toEqual([]);
    expect(await shown(world)).toEqual(['done: not-yet', 'received: not-yet', 'unclear: not-yet']);
    expect(world.logger.entries).toContainEqual(
      expect.objectContaining({
        level: 'error',
        fields: expect.objectContaining({ problemCode: 'JOB-08' }) as unknown,
      }),
    );
    await world.replies.chooseReplyTexts(zoe, 'read-by-the-app', 0);
    await world.look();
    expect(await shown(world)).toEqual(ALL_THREE);
  });

  it.each<[string, (world: World) => void]>([
    [
      'the connection is lost',
      ({ reader }) => {
        reader.look = {
          foldersNotFound: [],
          stopped: { problem: 'server-unreachable', reason: 'x' },
        };
      },
    ],
    [
      'the password is refused only now',
      ({ reader }) => {
        reader.look = { foldersNotFound: [], stopped: { problem: 'wrong-password', reason: 'x' } };
      },
    ],
  ])('come with the next look when %s', async (_what, goWrong) => {
    const world = await threeReplies();
    const { look } = world.reader;
    goWrong(world);
    // The look itself has worked: everybody knows who answered, and the same password did work.
    expect(await world.look()).toEqual(DONE);
    expect(world.reader.asked).toHaveLength(1);
    expect(world.refused()).toBe(0);
    expect(await shown(world)).toEqual(['done: not-yet', 'received: not-yet', 'unclear: not-yet']);
    expect(await world.looks.find(zoe)).toMatchObject({ gotToEnd: true, hadMore: true });
    const told = [...world.told];

    world.reader.look = look;
    await world.look();
    expect(await shown(world)).toEqual(ALL_THREE);
    expect(world.told).toEqual(told);
  });

  it('[mail-connection] are not looked for in another mailbox than the one that was read', async () => {
    const world = await threeReplies();
    world.gateway.whileRunning = async () => {
      const settings = { ...MAIL_SETTINGS, username: 'other@example.org' };
      await world.mailboxes.replaceMailConnection({ ...mailbox, settings });
    };
    expect(await world.look()).toEqual(DONE);
    expect(world.reader.asked).toEqual([]);
    expect(await shown(world)).toHaveLength(3);
  });

  it('are asked for three times at most when the mail server gives one of them not', async () => {
    const world = await lettersWent();
    const [alpha, bravo] = world.refs;
    if (alpha === undefined || bravo === undefined) throw new Error('Two letters went');
    world.receive(alpha, 'received', notThere('refused'));
    world.receive(bravo, 'received', { content: content({ text: 'We got it.' }) });
    for (const expected of ['not-yet', 'not-yet', 'not-fetched', 'not-fetched']) {
      await world.look();
      expect(await shown(world)).toEqual([`received: ${expected}`, 'received: We got it.'].sort());
    }
    expect(world.reader.asked).toHaveLength(3);
  });

  it('are left out at once when the mail is gone, or could belong to two replies', async () => {
    const world = await lettersWent();
    const [alpha, bravo] = world.refs;
    if (alpha === undefined || bravo === undefined) throw new Error('Two letters went');
    world.receive(alpha, 'received', notThere('not-found'));
    world.receive(bravo, 'done', { withThisId: 2 });
    await world.look();
    expect(await shown(world)).toEqual(['done: not-fetched', 'received: not-fetched']);
    // The tool reads only one of two mails with the same id, so the person has to look for the other.
    expect(await world.looks.find(zoe)).toMatchObject({ unclearMail: 1 });
    await world.look();
    expect(world.reader.asked).toHaveLength(1);
  });

  it('[abuse-limits] are fetched in turns when there are very many, and none is left out', async () => {
    const world = await lettersWent();
    const [alpha, bravo] = world.refs;
    if (alpha === undefined || bravo === undefined) throw new Error('Two letters went');
    // Mail of companies that names no request comes first.
    const other: FoundMail = {
      ...{ mailId: '', withThisId: 1, outcome: 'not-read', because: 'names-no-request' },
    };
    const many = Array.from({ length: 450 }, (_, index) => `<other-${String(index)}@example.org>`);
    for (const mailId of many) world.reader.mails.set(mailId, [{ ...other, mailId }]);
    const readRecord = async (): ReturnType<typeof world.gateway.readRecord> => {
      const record = await world.gateway.readRecord(zoe);
      return { ...record, mailRead: [...many, ...record.mailRead] };
    };
    const gateway = { readRecord, readReplies: world.gateway.readReplies.bind(world.gateway) };
    world.receive(alpha, 'done', { content: content({ text: 'It is gone.' }) });

    await world.look({ parts: { gateway } });
    expect(world.reader.asked.map(({ mailIds }) => mailIds.length)).toEqual([100, 100, 100]);
    expect(await shown(world)).toEqual(['done: not-yet']);
    expect(await world.looks.find(zoe)).toMatchObject({ gotToEnd: true, hadMore: true });
    await world.look({ parts: { gateway } });
    expect(world.reader.asked.map(({ mailIds }) => mailIds.length).slice(3)).toEqual([100, 51]);
    expect(await shown(world)).toEqual(['done: It is gone.']);
    expect(await world.looks.find(zoe)).toMatchObject({ hadMore: false });
  });

  it('are not begun when the job has little time left, or is not the one of the person any more', async () => {
    const world = await threeReplies();
    world.gateway.whileRunning = () => {
      world.clock.advanceMs(25 * 60_000);
    };
    expect(await world.look()).toEqual(DONE);
    expect(world.reader.asked).toEqual([]);

    world.gateway.whileRunning = undefined;
    let asked = 0;
    const confirm = (): Promise<boolean> => {
      asked += 1;
      // Yes for the look itself: for the job, and for the removal tool.
      return Promise.resolve(asked <= 2);
    };
    expect(await world.look({ hold: { stop: NEVER_STOPS, confirm } })).toEqual(DONE);
    expect([asked, world.reader.asked.length]).toEqual([3, 0]);
    await world.look();
    expect(await shown(world)).toEqual(ALL_THREE);
  });
});

describe('[replies] [isolation-rule-6] mail that belongs to no request', () => {
  it('is counted, and its subject is only in the memory of the app', async () => {
    const world = await lettersWent();
    world.gateway.unconfirmed.push({ subject: SUBJECT }, {});
    const unclearMail = new UnclearMail(world.clock);
    await world.look({ parts: { unclearMail } });
    const look = await world.looks.find(zoe);
    if (look === undefined) throw new Error('There was a look');
    expect(look.unclearMail).toBe(2);
    expect(unclearMail.of(zoe, look.jobId)).toEqual([SUBJECT]);
    const everywhere = [look, world.logger.entries, await world.stored(), world.told];
    expect(JSON.stringify(everywhere)).not.toContain('marker');

    // For a day, or until the next look.
    world.clock.advanceMs(24 * 60 * 60_000 - 1);
    expect(unclearMail.of(zoe, look.jobId)).toEqual([SUBJECT]);
    world.clock.advanceMs(1);
    expect(unclearMail.of(zoe, look.jobId)).toBeUndefined();

    world.gateway.unconfirmed.push({ subject: SUBJECT });
    await world.look({ parts: { unclearMail } });
    world.gateway.mailProblem = 'server-unreachable';
    await world.look({ parts: { unclearMail } });
    const last = await world.looks.find(zoe);
    expect(unclearMail.of(zoe, last?.jobId ?? look.jobId)).toEqual([]);
  });
});
