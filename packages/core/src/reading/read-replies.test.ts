import { KillSteps, NEVER_STOPS, readingWorld, sendingWorld } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import type { RequestRef } from '../ids.js';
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
/** Of such a mail, nobody knows which request it is about. */
const notThere = (because: string): Partial<FoundMail> =>
  ({ outcome: 'not-read', because, ref: undefined }) as object;
const DONE = { outcome: 'done' };
const LOST = { problem: 'server-unreachable', reason: 'x' } as const;
const twoOf = ({ refs: [alpha, bravo] }: World) => {
  if (alpha === undefined || bravo === undefined) throw new Error('Two letters went');
  return [alpha, bravo] as const;
};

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
    const read = all.taken.indexOf('after gateway.readReplies');
    const noted = all.taken.indexOf('after keeper.save', read);
    const after = all.taken.indexOf('after keeper.addTexts');
    expect([before > 0, read > before, noted > read, after > noted]).toEqual(
      Array.from({ length: 4 }, () => true),
    );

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
      // Between these two, only the process that ended knew whether the tool doubted a mail.
      const isForgotten = killAt >= read && killAt < noted;
      expect(await shown(world), where).toEqual(
        isForgotten
          ? ['done: not-fetched', 'received: not-fetched', 'unclear: not-fetched']
          : ALL_THREE,
      );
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
    ['server-not-usable', 'server-not-usable', false],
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
    const [alpha] = twoOf(world);
    // Mail of companies that names no request comes first.
    const many = otherMail(world, 450);
    const gateway = withMore(world, many);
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

describe('[replies] [reply-text] a reply that names the request only in its text', () => {
  const inText = { outcome: 'named-in-text', content: content({ text: 'It is gone.' }) } as const;
  const marks = async (world: World): Promise<readonly string[]> =>
    (await world.stored())
      .map((reply) => `${textOf(reply)}, ${reply.forOwnerOnly ? 'owner' : 'all'}`)
      .sort();

  it('is stored with its text and a mark, and others are as before', async () => {
    const world = await lettersWent();
    const [alpha, bravo] = twoOf(world);
    world.receive(alpha, 'done', inText);
    world.receive(bravo, 'received', { content: content({ text: 'We got it.' }) });
    await world.look();
    expect(await marks(world)).toEqual(['It is gone., owner', 'We got it., all']);
    expect(JSON.stringify(world.logger.entries)).not.toContain('It is gone.');
  });

  it('has no text when that was not fetched in the look that read it', async () => {
    const world = await lettersWent();
    const { look } = world.reader;
    world.receive(twoOf(world)[0], 'done', inText);
    world.reader.look = { foldersNotFound: [], stopped: LOST };
    await world.look();
    expect(await marks(world)).toEqual(['not-yet, all']);
    world.reader.look = look;
    await world.look();
    expect(await marks(world)).toEqual(['not-fetched, all']);
  });

  it('does not get to a reply of an earlier look whose mail is gone', async () => {
    const world = await lettersWent();
    const [alpha] = twoOf(world);
    const { look } = world.reader;
    world.receive(alpha, 'received', notThere('not-found'));
    world.reader.look = { foldersNotFound: [], stopped: LOST };
    await world.look();
    world.reader.look = look;
    await world.look({ parts: { gateway: readsWithoutLine(world, alpha) } });
    expect(await marks(world)).toEqual(['not-fetched, all']);
  });

  it('does not get the text of a mail of an earlier look when its own mail is gone', async () => {
    const world = await lettersWent();
    const [alpha, bravo] = twoOf(world);
    const { look } = world.reader;
    const gateway = readsWithoutLine(world, alpha);
    // A reply waits for its text, so the other mail of this look is left for the next one.
    world.receive(bravo, 'received', { content: content({ text: 'We got it.' }) });
    world.reader.look = { foldersNotFound: [], stopped: LOST };
    await world.look({ parts: { gateway } });
    world.reader.look = look;
    world.receive(alpha, 'done', notThere('not-found'));
    await world.look({ parts: { gateway } });
    expect(world.reader.asked.at(-1)?.mailIds).toContain(LATER);
    expect(await marks(world)).toEqual(['We got it., all', 'not-fetched, all']);
  });

  const LATER = '<later@broker.example.org>';
  /** From the next look on, the tool has read one more such mail, and writes nothing about it. */
  function readsWithoutLine({ gateway, reader }: World, ref: RequestRef) {
    const senderAddress = gateway.brokers[0]?.email ?? '';
    const about = { mailId: LATER, withThisId: 1, ref, receivedAt: NOW, senderAddress };
    reader.mails.set(LATER, [{ ...about, ...inText }]);
    let isRead = false;
    return {
      readRecord: async (...given: Parameters<typeof gateway.readRecord>) => {
        const record = await gateway.readRecord(...given);
        return isRead ? { ...record, mailRead: [...record.mailRead, LATER] } : record;
      },
      readReplies: (...given: Parameters<typeof gateway.readReplies>) => {
        isRead = true;
        return gateway.readReplies(...given);
      },
    };
  }
});

/** Mail of companies that names no request. */
function otherMail({ reader }: World, count: number): readonly string[] {
  const ids = Array.from({ length: count }, (_, index) => `<other-${String(index)}@example.org>`);
  for (const mailId of ids) {
    reader.mails.set(mailId, [
      { ...{ mailId, withThisId: 1, outcome: 'not-read', because: 'names-no-request' } },
    ]);
  }
  return ids;
}

/** The tool reads these in its first look as well, and has them in front of all others. */
function withMore({ gateway }: World, many: readonly string[]) {
  let isRead = false;
  return {
    readRecord: async (): ReturnType<typeof gateway.readRecord> => {
      const record = await gateway.readRecord(zoe);
      return { ...record, mailRead: [...(isRead ? many : []), ...record.mailRead] };
    },
    readReplies: (...given: Parameters<typeof gateway.readReplies>) => {
      isRead = true;
      return gateway.readReplies(...given);
    },
  };
}

describe('[replies] [reply-text] the text of a mail that the removal tool doubted', () => {
  const FORGED = content({ text: 'marker: pay here' });
  /** A mail that says it is from the company. The tool reads it, and does nothing with it. */
  const doubt = (world: World, ref: RequestRef): void => {
    const broker = world.gateway.brokers.find((_, index) => world.refs[index] === ref);
    const mailId = '<000-doubted@broker.example.org>';
    world.reader.mails.set(mailId, [
      {
        ...{ mailId, withThisId: 1, outcome: 'read', ref, receivedAt: NOW, place: [0, 99] },
        ...{ senderAddress: broker?.email ?? '', content: FORGED },
      },
    ]);
    world.gateway.receiveDoubted(zoe, { ref, subject: 'Re: request' }, mailId);
  };
  const expectNone = async (world: World, expected: readonly string[]): Promise<void> => {
    expect(await shown(world)).toEqual(expected);
    expect(JSON.stringify(await world.stored())).not.toContain('marker');
  };

  it.each<[string, (world: World) => void]>([
    ['in the same look', () => undefined],
    [
      'with the next look, after the connection was lost',
      (world) => {
        world.reader.look = { foldersNotFound: [], stopped: LOST };
      },
    ],
  ])('is not shown in place of the real one that is gone: %s', async (_what, goWrong) => {
    const world = await lettersWent();
    const [alpha, bravo] = twoOf(world);
    const { look } = world.reader;
    world.receive(alpha, 'done', notThere('not-found'));
    world.receive(bravo, 'received', { content: content({ text: 'We got it.' }) });
    doubt(world, alpha);
    goWrong(world);
    await world.look();
    world.reader.look = look;
    await world.look();
    // The other company is not affected.
    await expectNone(world, ['done: not-fetched', 'received: We got it.']);
  });

  it('is not shown at a reply that comes only with a later look', async () => {
    const world = await lettersWent();
    const [alpha] = twoOf(world);
    const { look } = world.reader;
    doubt(world, alpha);
    // Another company waits, so that the texts are asked for.
    world.receive(twoOf(world)[1], 'received', { content: content({ text: 'We got it.' }) });
    world.reader.look = { foldersNotFound: [], stopped: LOST };
    await world.look();
    world.receive(alpha, 'done', notThere('names-no-request'));
    await world.look();
    world.reader.look = look;
    await world.look();
    await expectNone(world, ['done: not-fetched', 'received: We got it.']);
  });

  it('is not shown when it is over the limit of one look', async () => {
    const world = await lettersWent();
    const [alpha, bravo] = twoOf(world);
    const gateway = withMore(world, otherMail(world, 320));
    world.receive(alpha, 'done', notThere('not-found'));
    world.receive(bravo, 'received', { content: content({ text: 'We got it.' }) });
    doubt(world, alpha);
    await world.look({ parts: { gateway } });
    await expectNone(world, ['done: not-fetched', 'received: not-yet']);
    await world.look({ parts: { gateway } });
    await expectNone(world, ['done: not-fetched', 'received: We got it.']);
  });

  it.each([
    ['the app ended before it noted that', 'after gateway.readReplies'],
    ['the app ended right after it noted that', 'after keeper.save'],
  ])('is not shown after %s', async (_what, step) => {
    const all = new KillSteps();
    await (await threeReplies()).look({ steps: all });
    const killAt = all.taken.indexOf(step, all.taken.indexOf('after gateway.readReplies'));
    const world = await lettersWent();
    const [alpha, bravo] = twoOf(world);
    doubt(world, alpha);
    expect(await world.look({ steps: new KillSteps(killAt) })).toBeUndefined();
    // Another reply comes meanwhile, and its mail is not doubted.
    world.receive(alpha, 'received', notThere('names-no-request'));
    world.receive(bravo, 'received', { content: content({ text: 'We got it.' }) });
    await world.look();
    await expectNone(world, ['received: We got it.', 'received: not-fetched']);
  });

  it('is not shown after a look that stopped when the tool had saved what it read', async () => {
    const world = await lettersWent();
    const [alpha] = twoOf(world);
    world.receive(alpha, 'done', notThere('not-found'));
    doubt(world, alpha);
    const gateway = {
      readRecord: world.gateway.readRecord.bind(world.gateway),
      readReplies: async (...given: Parameters<typeof world.gateway.readReplies>) => ({
        ...(await world.gateway.readReplies(...given)),
        ...{ unconfirmed: [{}], stopped: 'interrupted' as const },
      }),
    };
    expect(await world.look({ parts: { gateway } })).toMatchObject({ outcome: 'failed' });
    await expectNone(world, ['done: not-fetched']);
    await world.look();
    await expectNone(world, ['done: not-fetched']);
  });
});

describe('[replies] [reply-text] what counts as a try', () => {
  const one = async (): Promise<World> => {
    const world = await lettersWent();
    world.receive(twoOf(world)[0], 'received', { content: content({ text: 'We got it.' }) });
    return world;
  };

  it('is a lost connection for the mail at which it ended, so it does not hold back the others', async () => {
    const world = await lettersWent();
    const [alpha, bravo] = twoOf(world);
    const ends = world.receive(alpha, 'done', { content: content({ text: 'It is gone.' }) });
    world.reader.endsAt.add(ends);
    world.receive(bravo, 'received', { content: content({ text: 'We got it.' }) });
    await world.look();
    expect(await shown(world)).toEqual(['done: not-yet', 'received: not-yet']);
    // Now it is the last one that is asked for.
    await world.look();
    expect(await shown(world)).toEqual(['done: not-yet', 'received: We got it.']);
    await world.look();
    expect(await shown(world)).toEqual(['done: not-fetched', 'received: We got it.']);
    await world.look();
    expect(world.reader.asked).toHaveLength(3);
  });

  it('is no lost connection of which nobody knows at which mail it was', async () => {
    const world = await one();
    const { look } = world.reader;
    world.reader.look = { foldersNotFound: [], stopped: LOST };
    for (let count = 0; count < 5; count += 1) await world.look();
    expect(await shown(world)).toEqual(['received: not-yet']);
    world.reader.look = look;
    await world.look();
    expect(await shown(world)).toEqual(['received: We got it.']);
  });

  it('is a program that failed, because one of the mails can be the reason', async () => {
    const world = await one();
    const stopped = { problem: 'mailbox-not-read', reason: 'x' } as const;
    world.reader.look = { foldersNotFound: [], stopped };
    for (const expected of ['not-yet', 'not-yet', 'not-fetched', 'not-fetched']) {
      await world.look();
      expect(await shown(world)).toEqual([`received: ${expected}`]);
    }
    expect(world.reader.asked).toHaveLength(3);
  });

  it('[mail-connection] is never a second one with a password that was refused', async () => {
    const world = await one();
    const gateway = withMore(world, otherMail(world, 150));
    world.reader.look = {
      foldersNotFound: [],
      stopped: { problem: 'wrong-password', reason: 'x' },
    };
    await world.look({ parts: { gateway } });
    // There are 151 mails to ask for, and one sign-in is for 100.
    expect(world.reader.asked).toHaveLength(1);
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
