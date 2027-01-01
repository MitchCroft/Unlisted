import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { asRequestRef, UpstreamError, type JobHold, type ReadRepliesResult } from '@unlisted/core';
import { HELD, heldUntil, NEVER_STOPS } from '@unlisted/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import { UpstreamMcpError } from '../mcp/index.js';
import { MAILBOX, MARKER_PASSWORD } from './every-method.test-helper.js';
import {
  answers,
  failureOf,
  person,
  says,
  ScriptedUpstream,
  type Answers,
  type EditedState,
} from './scripted-upstream.test-helper.js';

// What the recorded folder has: a letter that went, and one that waits.
const SENT = asRequestRef('req-3c050abf');
const WAITING = asRequestRef('req-c6348835');

const NOTHING_READ = { replies: [], unconfirmed: [], takenAsSent: [], foldersNotFound: [] };

const inbox = (fdb_check_inbox: Answers, more: Readonly<Record<string, Answers>> = {}) =>
  new ScriptedUpstream(onTestFinished, { fdb_check_inbox, ...more });
const read = ({ gateway }: ScriptedUpstream, hold: JobHold = HELD): Promise<ReadRepliesResult> =>
  gateway.readReplies(person, MAILBOX, hold);
const reads = ({ calls }: ScriptedUpstream): unknown[] =>
  calls.filter(([tool]) => tool === 'fdb_check_inbox').map(([, args]) => args);
const problems = ({ logger }: ScriptedUpstream): unknown[] =>
  logger.entries.filter(({ level }) => level !== 'info');

const addLines = ({ requests }: EditedState, ref: string, ...lines: readonly string[]): void => {
  const log = requests[ref]?.['log'] as string[];
  log.push(...lines.map((line) => `2026-12-29  ${line}`));
};
/** What upstream writes when a broker says that it has the letter that still waits. */
const takeAsSent = (state: EditedState): void => {
  Object.assign(state.requests[WAITING] ?? {}, { state: 'sent', sent_at: 1_798_506_900 });
  addLines(state, WAITING, 'Reply: received.', 'Sent. They have until 2027-01-28.');
};
const cutOff = (): never => {
  throw new UpstreamMcpError('timeout', 'Upstream did not finish fdb_check_inbox within 1 ms');
};

describe('[mail-contract] what reading the mailbox gives', () => {
  it('tells replies that were acted on from mail that only the person can judge', async () => {
    const upstream = inbox(
      answers({
        replies: [
          { ref: SENT, kind: 'done' },
          { ref: WAITING, kind: 'wants_id', answer: { to: '', subject: 'S', body: 'A letter' } },
          { ref: SENT, kind: 'refused', answer: { to: 'a@example.org', subject: 'S', body: 'B' } },
          { ref: SENT, kind: 'unconfirmed', subject: '\u200bYour\u202e\u00ad request\u2066\u3164' },
          { ref: SENT, kind: 'stranger' },
          { ref: WAITING, kind: 'unreadable', subject: 'Hello' },
          // Nothing of this one can be seen.
          { ref: SENT, kind: 'stranger', subject: '\u200b\u2060' },
          { ref: SENT, kind: 'delayed' },
        ],
        set_aside_earlier: [
          'A mail came earlier. From: a@example.org. Subject: "An "old" one".',
          'Odd',
        ],
        folders_not_found: ['Archive'],
      }),
    );
    expect(await read(upstream)).toEqual({
      replies: [
        { ref: SENT, kind: 'done' },
        {
          ref: WAITING,
          kind: 'wants_id',
          unsendableAnswer: { subject: 'S', text: 'A letter' },
        },
        { ref: SENT, kind: 'refused' },
      ],
      unconfirmed: [
        { ref: SENT, subject: 'Your request' },
        { ref: SENT },
        { ref: WAITING, subject: 'Hello' },
        { ref: SENT },
        { ref: SENT },
        { subject: 'An "old" one' },
        {},
      ],
      takenAsSent: [],
      foldersNotFound: ['Archive'],
    });
    expect(reads(upstream)).toEqual([{}]);
    expect(upstream.timeouts.get('fdb_check_inbox')).toBe(1_200_000);
    // A folder can have a name that the person chose.
    expect(problems(upstream)).toEqual([
      {
        level: 'warn',
        message: 'Upstream could not read some mail to the end',
        fields: { count: 1 },
      },
      {
        level: 'warn',
        message: 'Some mailboxes in the settings do not exist',
        fields: { count: 1 },
      },
    ]);
  });

  it('takes from the record which letter counts as sent since', async () => {
    const upstream = inbox((_args, { edit }) => {
      edit(takeAsSent);
      return { ok: true, value: { replies: [{ ref: WAITING, kind: 'received' }] } };
    });
    expect(await read(upstream)).toEqual({
      ...NOTHING_READ,
      replies: [{ ref: WAITING, kind: 'received' }],
      takenAsSent: [WAITING],
    });
  });

  it('does not count a letter as sent that waits again for another new address', async () => {
    const upstream = inbox((_args, { edit }) => {
      edit((state) => {
        takeAsSent(state);
        addLines(state, WAITING, 'Reply: moved.');
        Object.assign(state.requests[WAITING] ?? {}, { state: 'draft' });
      });
      const kinds = ['received', 'moved'];
      return { ok: true, value: { replies: kinds.map((kind) => ({ ref: WAITING, kind })) } };
    });
    expect(await read(upstream)).toMatchObject({ takenAsSent: [] });
  });

  it('tells once of a reply that upstream wrote down and then failed on', async () => {
    const upstream = inbox((_args, { edit }) => {
      edit((state) => {
        addLines(state, SENT, 'Reply: wants_id.');
      });
      const unreadable = { ref: SENT, kind: 'unreadable' };
      const other = { ref: WAITING, kind: 'unreadable' };
      return { ok: true, value: { replies: [other, unreadable, unreadable] } };
    });
    expect(await read(upstream)).toEqual({
      ...NOTHING_READ,
      replies: [{ ref: SENT, kind: 'wants_id' }],
      // Two others changed nothing.
      unconfirmed: [{ ref: WAITING }, { ref: SENT }],
    });
    expect(problems(upstream)).toMatchObject([{ fields: { count: 3 } }]);
  });

  it('adds a reply that is in the record and not in the answer', async () => {
    const upstream = inbox((_args, { edit }) => {
      edit((state) => {
        addLines(state, SENT, 'Reply: received.', 'Reply: received.', 'Reply: done.');
      });
      return { ok: true, value: { replies: [{ ref: SENT, kind: 'received' }] } };
    });
    expect(await read(upstream)).toEqual({
      ...NOTHING_READ,
      replies: [
        { ref: SENT, kind: 'received' },
        { ref: SENT, kind: 'received' },
        { ref: SENT, kind: 'done' },
      ],
    });
    expect(problems(upstream)).toEqual([
      {
        level: 'warn',
        message: 'Upstream could not read some mail to the end',
        fields: { count: 2 },
      },
    ]);
  });

  it('does not count a change by the first call of the job as read mail', async () => {
    const upstream = inbox(answers({ replies: [] }), {
      fdb_status: ScriptedUpstream.newList(takeAsSent),
    });
    expect(await read(upstream)).toEqual(NOTHING_READ);
  });

  it('asks before each call whether the job is still its own', async () => {
    for (const yes of [0, 1]) {
      const upstream = inbox(answers({ replies: [] }));
      let asked = 0;
      const hold = {
        stop: NEVER_STOPS,
        confirm: () => {
          asked += 1;
          return Promise.resolve(asked <= yes);
        },
      };
      expect(await read(upstream, hold)).toEqual({ ...NOTHING_READ, stopped: 'interrupted' });
      expect(upstream.calls).toHaveLength(yes);
      expect(reads(upstream)).toEqual([]);
      expect(problems(upstream)).toMatchObject([
        { level: 'warn', message: 'Reading the mailbox stopped' },
      ]);
    }
  });
});

describe('[mail-contract] a read that is cut off after upstream saved', () => {
  it.each([
    ['mailbox-not-read', cutOff],
    ['server-unreachable', says('It failed: [Errno 111] Connection refused')],
    ['mailbox-not-read', answers('not what upstream answers')],
    ['mailbox-not-read', answers({ replies: [{ ref: SENT, kind: 7 }] })],
  ] as const)('still tells what changed, with %s', async (stopped, end) => {
    const upstream = inbox((args, self) => {
      self.edit((state) => {
        takeAsSent(state);
        addLines(state, SENT, 'Reply: wants_id.', 'Marker: moved.');
      });
      return end(args, self);
    });
    const result = await read(upstream);
    expect(result).toMatchObject({
      unconfirmed: [],
      takenAsSent: [WAITING],
      foldersNotFound: [],
      stopped,
    });
    expect(new Set(result.replies)).toEqual(
      new Set([
        { ref: SENT, kind: 'wants_id' },
        { ref: WAITING, kind: 'received' },
      ]),
    );
    expect(reads(upstream)).toHaveLength(1);
    expect(problems(upstream)).toHaveLength(1);
  });

  it('says for how much other mail upstream counts as read, and never named', async () => {
    const readNow = (state: EditedState, ...ids: readonly string[]): void => {
      const all = state as EditedState & { read?: string[] };
      all.read = [...(all.read ?? []), ...ids];
    };
    const upstream = inbox(
      (_args, { edit }) => {
        edit((state) => {
          readNow(state, '<1@example.org>', '<2@example.org>', '<3@example.org>', 'sha256:4');
          takeAsSent(state);
          addLines(state, SENT, 'Reply: wants_id.');
        });
        return cutOff();
      },
      // Not by the read itself.
      {
        fdb_status: ScriptedUpstream.newList((state) => {
          readNow(state, '<0@example.org>');
        }),
      },
    );
    const result = await read(upstream);
    expect(result).toMatchObject({ replies: [{}, {}], stopped: 'mailbox-not-read' });
    expect(result.unconfirmed).toEqual([{}, {}]);

    // With an answer, upstream named each of them that is about a request.
    const answered = inbox((_args, { edit }) => {
      edit((state) => {
        readNow(state, '<1@example.org>', '<2@example.org>');
      });
      return { ok: true, value: { replies: [{ ref: SENT, kind: 'unconfirmed' }] } };
    });
    expect((await read(answered)).unconfirmed).toEqual([{ ref: SENT }]);
  });

  it('gives a result also when no record can be read since', async () => {
    const upstream = inbox((_args, { home }) => {
      writeFileSync(join(home, 'state.json'), '{"marker":');
      // The one from before the check, which the app would put back.
      writeFileSync(`${home}.before-check`, '{"marker":');
      return { ok: true, value: { replies: [{ ref: SENT, kind: 'done' }] } };
    });
    expect(await read(upstream)).toEqual({
      ...NOTHING_READ,
      replies: [{ ref: SENT, kind: 'done' }],
      stopped: 'interrupted',
    });
    expect(problems(upstream)).toMatchObject([{ fields: { failure: 'unreadable-record' } }]);
    expect(upstream.logger.contains('marker')).toBe(false);
  });
});

describe('[failure-contract] a read that fails', () => {
  it.each([
    ['busy', 'Another run of this tool is still working (marker).'],
    [
      'wrong-password',
      `Your mailbox said no ([AUTHENTICATIONFAILED] marker). It wants an app password, and more`,
    ],
    [
      'server-unreachable',
      'Your mailbox said no (socket error: EOF). It wants an app password, and more',
    ],
    ['bad-certificate', 'Could not verify the mail server certificate. marker'],
    ['disk-full', "It failed: [Errno 28] No space left on device: '/marker'"],
    ['mailbox-not-read', 'It failed: marker'],
  ] as const)('ends with %s, and reads nothing again', async (stopped, reason) => {
    const upstream = inbox(says(reason));
    const result = await read(upstream);
    expect(result).toEqual({ ...NOTHING_READ, stopped });
    expect(reads(upstream)).toHaveLength(1);
    expect(problems(upstream)).toMatchObject([
      { level: 'warn', message: 'Reading the mailbox stopped', fields: { failure: stopped } },
    ]);
    expect(upstream.logger.contains('marker')).toBe(false);
  });

  it('is a mailbox that was not read when upstream took too long, and not a lost job', async () => {
    const upstream = inbox(cutOff);
    expect(await read(upstream)).toEqual({ ...NOTHING_READ, stopped: 'mailbox-not-read' });
    expect(problems(upstream)).toMatchObject([
      { message: 'Upstream job failed', fields: { failure: 'timeout' } },
    ]);
  });

  it('is interrupted when the job was told to stop', async () => {
    const controller = new AbortController();
    const upstream = inbox(() => {
      controller.abort();
      throw new UpstreamMcpError('cancelled', 'Upstream was told to stop');
    });
    expect(await read(upstream, heldUntil(controller.signal))).toEqual({
      ...NOTHING_READ,
      stopped: 'interrupted',
    });
  });

  it('throws what goes wrong before the mailbox was opened', async () => {
    const upstream = inbox(answers({ replies: [] }), { fdb_status: says('It failed: marker') });
    const error = await failureOf(read(upstream));
    expect(error).toBeInstanceOf(UpstreamError);
    expect(error).toMatchObject({ problem: 'not-finished' });
    expect(String(error)).not.toContain('marker');
    expect(reads(upstream)).toEqual([]);
  });
});

describe('[isolation-rule-6] secrets and replies', () => {
  it('are in no log entry, and in the result only as the subject of a mail', async () => {
    const quoted = `${MARKER_PASSWORD} marker of a reply`;
    for (const reason of [
      `It failed: ${quoted}`,
      `Your mailbox said no (${quoted}). It wants an app password, and more`,
      `Your mailbox said no ([AUTHENTICATIONFAILED] ${quoted}). It wants an app password, and more`,
    ]) {
      const upstream = inbox(says(reason));
      const result = await read(upstream);
      expect(JSON.stringify(result)).not.toContain('marker');
      expect(problems(upstream)).toHaveLength(1);
      expect(upstream.logger.contains('marker')).toBe(false);
    }
    const upstream = inbox(
      answers({
        replies: [
          { ref: SENT, kind: 'done', next: quoted, broker: quoted },
          { ref: SENT, kind: 'unconfirmed', subject: 'A subject', next: quoted },
        ],
      }),
    );
    expect(JSON.stringify(await read(upstream))).not.toContain('marker');
    expect(upstream.logger.contains('marker')).toBe(false);
  });
});
