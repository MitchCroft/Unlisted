import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  asRequestRef,
  OutsideGuardedJobError,
  PersonFolderError,
  RecordReplacedError,
  RunRecords,
  type JobHold,
  type LetterId,
  type PersonId,
  type RecordSeen,
  type SendResult,
} from '@unlisted/core';
import { EVERY_BROKER, HELD, NEVER_STOPS } from '@unlisted/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import { UpstreamMcpError } from '../mcp/index.js';
import { EVERY_JOB, MAILBOX } from './every-method.test-helper.js';
import { PersonJob } from './job.js';
import {
  answers,
  failureOf,
  person,
  says,
  ScriptedUpstream,
  type Answers,
} from './scripted-upstream.test-helper.js';
import { recordOf, sending, writeFirstLetters } from './send-scripted.test-helper.js';

/** A first letter that waits in the recorded folder. */
const WAITING = asRequestRef('req-c6348835');

// Upstream is not called on another record than the one that its last call left (isolation rule 7). These
// are about what sending and reading then say. Whether the person's next job starts is in `RecordCheck`.

/** As in the app, and `afterCall` happens right after each look at what a call left. */
class Runs extends RunRecords {
  afterCall: (call: number) => void = () => undefined;
  private calls = 0;

  override ended(personId: PersonId, left: RecordSeen): void {
    super.ended(personId, left);
    this.calls += 1;
    this.afterCall(this.calls);
  }
}

interface Zoe {
  readonly scripted: ScriptedUpstream;
  readonly runs: Runs;
  /** The folder gets the copy from before the job. */
  readonly putOlderCopy: () => void;
  readonly letters: readonly LetterId[];
  readonly problems: () => unknown[];
}

/** Three follow-ups wait, and this many first letters. The job may begin. */
async function zoeWith(count: number, tools: Readonly<Record<string, Answers>> = {}): Promise<Zoe> {
  const runs = new Runs();
  const scripted = new ScriptedUpstream(
    onTestFinished,
    { fdb_status: answers({ by_state: {} }), fdb_send: sending(), ...tools },
    runs,
  );
  writeFirstLetters(scripted, count);
  const file = join(scripted.home, 'state.json');
  const older = readFileSync(file, 'utf8');
  const { fingerprint, waiting } = await recordOf(scripted);
  // The last job changed something, so the copy is an older one also for the first call.
  scripted.edit((state) => Object.assign(state, { lists: 'newer' }));
  expect((await recordOf(scripted)).fingerprint).not.toBe(fingerprint);
  runs.begin(person, (await recordOf(scripted)).fingerprint);
  return {
    scripted,
    runs,
    putOlderCopy: () => {
      writeFileSync(file, older);
    },
    letters: waiting.map(({ ref, followUp }) => ({
      ref,
      ...(followUp === undefined ? {} : { followUp }),
    })),
    problems: () => scripted.logger.entries.filter(({ level }) => level !== 'info'),
  };
}

/** `doThis` happens while the job waits for the answer to this question. */
const during = (question: number, doThis: () => void): JobHold => {
  let asked = 0;
  return {
    stop: NEVER_STOPS,
    confirm: () => {
      asked += 1;
      if (asked === question) doThis();
      return Promise.resolve(true);
    },
  };
};

const callsOf = ({ calls }: ScriptedUpstream, tool: string): number =>
  calls.filter(([name]) => name === tool).length;

async function send({ scripted }: Zoe, hold: JobHold = HELD): Promise<SendResult> {
  const { waiting: approved } = await recordOf(scripted);
  return scripted.gateway.sendQueued(
    person,
    MAILBOX,
    { approved, acceptFirstLetterWarning: true, chosen: EVERY_BROKER },
    hold,
  );
}

const NOT_CALLED = {
  level: 'warn',
  message: 'Sending mail stopped',
  fields: {
    failure: 'error',
    error: 'RecordReplacedError',
    reason:
      "Upstream was not called: the record in the person's folder is another one than the app expects there",
  },
};

describe('[isolation-rule-7] sending, when another copy of the folder is put there', () => {
  it.each([
    ['before the first call', 1],
    ['before the mail server is asked', 2],
    ['before the first letter', 3],
  ])('%s, sends nothing and gives the reason', async (_when, question) => {
    const zoe = await zoeWith(25);
    const error = await failureOf(send(zoe, during(question, zoe.putOlderCopy)));
    // The gateway throws only when no letter was tried.
    expect(error).toBeInstanceOf(RecordReplacedError);
    expect(callsOf(zoe.scripted, 'fdb_send')).toBe(0);
  });

  it.each([
    [3, 4],
    [4, 14],
    [5, 24],
  ])('before call %i, says what went until then and that nothing else did', async (call, went) => {
    const zoe = await zoeWith(25);
    // One question more than calls: the first `fdb_send` has one before the mail server is asked too.
    const result = await send(zoe, during(call + 1, zoe.putOlderCopy));
    expect(result).toEqual({
      sent: zoe.letters.slice(0, went),
      bounced: [],
      doubtfulBounces: [],
      refused: [],
      heldForConsent: 0,
      stopped: 'interrupted',
      mayHaveGone: 'none',
    });
    expect(callsOf(zoe.scripted, 'fdb_send')).toBe(call - 2);
    expect(zoe.problems()).toEqual([NOT_CALLED]);
  });

  it.each([2, 3, 4])(
    'right after call %i, says what went until then and that nothing else did',
    async (call) => {
      const zoe = await zoeWith(25);
      zoe.runs.afterCall = (made) => {
        if (made === call) zoe.putOlderCopy();
      };
      const result = await send(zoe);
      expect(result).toMatchObject({ stopped: 'interrupted', mayHaveGone: 'none' });
      expect(result.sent).toEqual(zoe.letters.slice(0, [0, 0, 4, 14, 24][call]));
      expect(callsOf(zoe.scripted, 'fdb_send')).toBe(call - 1);
      expect(zoe.problems()).toEqual([NOT_CALLED]);
    },
  );

  it('right after the last call, says that all went', async () => {
    const zoe = await zoeWith(1);
    zoe.runs.afterCall = (made) => {
      if (made === 2) zoe.putOlderCopy();
    };
    const result = await send(zoe);
    expect(result).toMatchObject({ sent: zoe.letters, mayHaveGone: 'none' });
    expect(result).not.toHaveProperty('stopped');
    expect(zoe.problems()).toEqual([]);
  });

  it.each(['fails', 'is cut off'])(
    'right after a call that %s, says which letter may have gone, and what went before it',
    async (how) => {
      let letters = 0;
      const zoe = await zoeWith(25, {
        fdb_send: sending(() => {
          letters += 1;
          if (letters !== 9) return 'taken';
          if (how === 'fails') return { ok: false, reason: 'It failed: Server not connected' };
          throw new UpstreamMcpError('timeout', 'Upstream did not finish fdb_send within 1 ms');
        }),
      });
      zoe.runs.afterCall = (made) => {
        if (made === 3) zoe.putOlderCopy();
      };
      expect(await send(zoe)).toMatchObject({
        sent: zoe.letters.slice(0, 8),
        stopped: how === 'fails' ? 'server-unreachable' : 'interrupted',
        mayHaveGone: 'one',
        stoppedAt: zoe.letters[8],
      });
    },
  );
});

describe('[isolation-rule-7] a decision about one letter, when another copy is put there', () => {
  it('is refused for that, and not as if upstream had changed the letter', async () => {
    const zoe = await zoeWith(1);
    const { scripted, runs } = zoe;
    scripted.edit(({ requests }) => Object.assign(requests[WAITING] ?? {}, { subject: 'newer' }));
    const { fingerprint, waiting } = await recordOf(scripted);
    runs.begin(person, fingerprint);
    runs.afterCall = zoe.putOlderCopy;
    const letter = waiting.find(({ subject }) => subject === 'newer');
    if (letter === undefined) throw new Error('Expected the letter');
    const error = await failureOf(scripted.gateway.setAside(person, letter, NEVER_STOPS));
    expect(error).toBeInstanceOf(RecordReplacedError);
    expect(scripted.calls.map(([tool]) => tool)).toEqual(['fdb_status']);
  });
});

describe('[isolation-rule-7] the record that the last call left', () => {
  it('is the one of the last run, and there is none before a call has ended', async () => {
    const { parts, edit } = new ScriptedUpstream(onTestFinished);
    const job = await PersonJob.start(person, parts, NEVER_STOPS);
    expect(() => job.leftRecord()).toThrow('No call of upstream has ended yet');
    const seen = new Set<unknown>();
    for (const subject of ['one', 'two', 'three']) {
      edit(({ requests }) => Object.assign(requests[WAITING] ?? {}, { subject }));
      await job.run((upstream) => upstream.callTool('fdb_status'));
      edit(({ requests }) => Object.assign(requests[WAITING] ?? {}, { subject: 'later' }));
      seen.add(job.leftRecord().waiting.find(({ ref }) => ref === WAITING)?.subject);
    }
    expect([...seen]).toEqual(['one', 'two', 'three']);
  });
});

describe('[isolation-rule-7] a call outside a job that RecordCheck guards', () => {
  const methods = EVERY_JOB.filter(([method]) =>
    ['prepare', 'readReplies', 'sendQueued'].includes(method),
  );
  it.each(methods)('is not made by %s, and the error says what is wrong', async (_method, call) => {
    const scripted = new ScriptedUpstream(onTestFinished, {}, new RunRecords());
    expect(await failureOf(call(scripted.gateway, person))).toBeInstanceOf(OutsideGuardedJobError);
    expect(scripted.calls).toEqual([]);
  });
});

describe('[isolation-rule-7] sending, when something else keeps a call from being made', () => {
  it.each([
    [
      'the record is gone',
      ({ scripted }: Zoe) => {
        scripted.removeRecord();
      },
      { error: 'RecordReplacedError' },
    ],
    [
      'the record is damaged',
      ({ scripted }: Zoe) => {
        writeFileSync(join(scripted.home, 'state.json'), '{');
      },
      { failure: 'unreadable-record' },
    ],
    [
      'the folder is gone',
      ({ scripted }: Zoe) => {
        scripted.folderProblem = new PersonFolderError('missing', 'It is gone', 'this-person');
      },
      { failure: 'missing', reason: 'It is gone' },
    ],
    [
      'the folder has mail settings of its own',
      ({ scripted }: Zoe) => {
        writeFileSync(join(scripted.home, 'mail.json'), '{}');
      },
      { failure: 'other-mail-settings' },
    ],
  ])('says between two batches that nothing went since: %s', async (_what, happens, fields) => {
    const zoe = await zoeWith(25);
    const result = await send(
      zoe,
      during(5, () => {
        happens(zoe);
      }),
    );
    expect(result).toMatchObject({ stopped: 'interrupted', mayHaveGone: 'none' });
    expect(result).not.toHaveProperty('stoppedAt');
    expect(result.sent).toEqual(zoe.letters.slice(0, 14));
    expect(callsOf(zoe.scripted, 'fdb_send')).toBe(2);
    expect(zoe.problems()).toMatchObject([{ fields }]);
  });
});

describe('[isolation-rule-7] reading the mailbox, when another copy of the folder is put there', () => {
  const SENT = asRequestRef('req-3c050abf');
  const NOTHING_READ = { replies: [], unconfirmed: [], takenAsSent: [], foldersNotFound: [] };
  const inbox = (end: Answers): Record<string, Answers> => ({
    fdb_check_inbox: (args, self) => {
      self.edit(({ requests }) => {
        (requests[SENT]?.['log'] as string[]).push('2026-12-29  Reply: wants_id.');
      });
      return end(args, self);
    },
  });
  const read = ({ scripted }: Zoe, hold: JobHold = HELD): Promise<unknown> =>
    scripted.gateway.readReplies(person, MAILBOX, hold);

  it.each([
    ['before the first call', 1],
    ['before the mailbox is opened', 2],
  ])('%s, does not open it and gives the reason', async (_when, question) => {
    const zoe = await zoeWith(1, inbox(answers({ replies: [] })));
    // The gateway throws only when the mailbox was not opened.
    expect(await failureOf(read(zoe, during(question, zoe.putOlderCopy)))).toBeInstanceOf(
      RecordReplacedError,
    );
    expect(callsOf(zoe.scripted, 'fdb_check_inbox')).toBe(0);
  });

  it.each([
    ['', answers({ replies: [{ ref: SENT, kind: 'wants_id' }] }), {}],
    ['that failed', says('It failed: marker'), { stopped: 'mailbox-not-read' }],
    [
      'that was cut off',
      (): never => {
        throw new UpstreamMcpError('timeout', 'Upstream did not finish within 1 ms');
      },
      { stopped: 'mailbox-not-read' },
    ],
  ] as const)('right after the call %s, tells what was read', async (_how, end, more) => {
    const zoe = await zoeWith(1, inbox(end));
    zoe.runs.afterCall = (made) => {
      if (made === 2) zoe.putOlderCopy();
    };
    expect(await read(zoe)).toEqual({
      ...NOTHING_READ,
      replies: [{ ref: SENT, kind: 'wants_id' }],
      ...more,
    });
  });
});
