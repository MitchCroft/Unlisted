import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  asRequestRef,
  PersonFolderError,
  RecordReplacedError,
  type JobHold,
  type ReadRepliesResult,
} from '@unlisted/core';
import { HELD, NEVER_STOPS, RecordingRuns } from '@unlisted/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import { UpstreamMcpError } from '../mcp/index.js';
import { LARGEST_RECORD } from '../state/state-file.js';
import { EVERY_JOB, MAILBOX } from './every-method.test-helper.js';
import {
  answers,
  failureOf,
  person,
  says,
  ScriptedUpstream,
  type Answers,
} from './scripted-upstream.test-helper.js';
import { recordOf } from './send-scripted.test-helper.js';

const NOTHING_READ = { replies: [], unconfirmed: [], takenAsSent: [], foldersNotFound: [] };
const PUT_BACK = { ...NOTHING_READ, stopped: 'record-put-back' };
const SENT = asRequestRef('req-3c050abf');

const recordFile = ({ home }: Pick<ScriptedUpstream, 'home'>): string => join(home, 'state.json');
const replacedFile = ({ home }: Pick<ScriptedUpstream, 'home'>): string => join(home, 'state.bak');
const bytesOf = (scripted: ScriptedUpstream): string => readFileSync(recordFile(scripted), 'utf8');
/** Beside the person's folder, where no job can reach it. */
const copyOf = ({ home }: ScriptedUpstream): string => `${home}.before-check`;
const unfinishedCopyOf = (scripted: ScriptedUpstream): string => `${copyOf(scripted)}.new`;

/** With each save, upstream first keeps the record that it is about to replace. */
const saveBegins = (scripted: ScriptedUpstream): void => {
  copyFileSync(recordFile(scripted), replacedFile(scripted));
};
const cutShort = (scripted: ScriptedUpstream): void => {
  writeFileSync(recordFile(scripted), bytesOf(scripted).slice(0, -20));
};
/** What a check can leave that nobody can use, and why the app says that it cannot. */
const UNUSABLE: readonly (readonly [
  what: string,
  leave: (scripted: ScriptedUpstream) => void,
  reason: string,
])[] = [
  ['is cut short', cutShort, 'not valid JSON'],
  [
    'is empty, as after a power cut',
    (scripted) => {
      writeFileSync(recordFile(scripted), '');
    },
    'not valid JSON',
  ],
  [
    'is too large',
    (scripted) => {
      scripted.edit((state) => {
        Object.assign(state, { read: ['m'.repeat(LARGEST_RECORD)] });
      });
    },
    'it is too large',
  ],
  [
    'has lost its requests',
    (scripted) => {
      scripted.edit((state) => {
        delete (state as Partial<typeof state>).requests;
      });
    },
    'a part that upstream always writes is not in it',
  ],
  [
    'is gone, and only the copy of an earlier save is there',
    (scripted) => {
      scripted.removeRecord();
    },
    'it is gone, and only the copy of an earlier save is there',
  ],
  [
    'is a link',
    (scripted) => {
      renameSync(recordFile(scripted), join(scripted.home, 'marker'));
      symlinkSync('marker', recordFile(scripted));
    },
    'it is a link',
  ],
];

const DONE = answers({ replies: [{ ref: SENT, kind: 'done' }] });

/** The mailbox check saves once, does this to the record with it, and then answers. */
const checkThat = (
  leave: (scripted: ScriptedUpstream) => void,
  end: Answers = DONE,
  more: Readonly<Record<string, Answers>> = {},
  runs = new RecordingRuns(),
): ScriptedUpstream =>
  new ScriptedUpstream(
    onTestFinished,
    {
      fdb_check_inbox: (args, scripted) => {
        saveBegins(scripted);
        leave(scripted);
        return end(args, scripted);
      },
      ...more,
    },
    runs,
  );

const read = ({ gateway }: ScriptedUpstream, hold: JobHold = HELD): Promise<ReadRepliesResult> =>
  gateway.readReplies(person, MAILBOX, hold);
const problems = ({ logger }: ScriptedUpstream): unknown[] =>
  logger.entries.filter(({ level }) => level !== 'info');
const putBackEntry = (reason: string): unknown => ({
  level: 'warn',
  message: expect.stringContaining('The one from before the check is back') as unknown,
  fields: {
    personId: person,
    problemCode: 'RECORD-01',
    reason: expect.stringContaining(reason) as unknown,
  },
});
/** What is beside the folders of people. */
const beside = ({ peopleDirectory }: ScriptedUpstream): string[] =>
  readdirSync(peopleDirectory).filter((name) => name !== person);

describe('[failure-contract] a mailbox check that leaves a record that cannot be used', () => {
  it.each(UNUSABLE)(
    'gives the person the record from before when it %s',
    async (_, leave, reason) => {
      const runs = new RecordingRuns();
      const scripted = checkThat(leave, DONE, {}, runs);
      const before = bytesOf(scripted);
      const { fingerprint } = await recordOf(scripted);

      expect(await read(scripted)).toEqual(PUT_BACK);
      expect(bytesOf(scripted)).toBe(before);
      const { mode, nlink } = statSync(recordFile(scripted));
      expect([mode & 0o777, nlink]).toEqual([0o600, 1]);
      expect(beside(scripted)).toEqual([]);
      // Otherwise the person's next job would not start (isolation rule 7).
      expect(runs.events.at(-1)).toEqual({ ended: person, fingerprint });
      expect(problems(scripted)).toEqual([putBackEntry(reason)]);
      expect(scripted.logger.contains('marker')).toBe(false);
      expect(scripted.logger.contains(scripted.peopleDirectory)).toBe(false);

      // Everything works from there, and the same check ends the same way.
      await expect(scripted.gateway.readRecord(person)).resolves.toMatchObject({ fingerprint });
      expect(await read(scripted)).toEqual(PUT_BACK);
      expect(bytesOf(scripted)).toBe(before);
    },
  );

  it.each([
    [
      'was lost',
      () => {
        throw new UpstreamMcpError('timeout', 'Upstream did not finish in time');
      },
    ],
    ['is an error', says('It failed: marker')],
    ['is not one that upstream gives', answers('marker')],
  ] as const)('gives it back also when its answer %s', async (_, end) => {
    const scripted = checkThat(cutShort, end);
    const before = bytesOf(scripted);
    expect(await read(scripted)).toEqual(PUT_BACK);
    expect(bytesOf(scripted)).toBe(before);
    expect(beside(scripted)).toEqual([]);
    expect(problems(scripted)).toContainEqual(putBackEntry('not valid JSON'));
    expect(scripted.logger.contains('marker')).toBe(false);
  });

  it('has the copy ready before the check, exact, for the owner only, and out of reach', async () => {
    let seen: unknown;
    let before = '';
    const scripted = checkThat(
      (self) => {
        const copy = copyOf(self);
        seen = [readFileSync(copy, 'utf8') === before, statSync(copy).mode & 0o777, beside(self)];
      },
      DONE,
      {
        // The first call can change the record too, and that is kept.
        fdb_status: ScriptedUpstream.newList((state) => Object.assign(state, { lists: 'newer' })),
      },
    );
    before = JSON.stringify({ ...JSON.parse(bytesOf(scripted)), lists: 'newer' });
    await read(scripted);
    expect(seen).toEqual([true, 0o600, [`${person}.before-check`]]);
  });

  it('puts it back only when the process of upstream has ended', async () => {
    const scripted = checkThat(cutShort);
    const before = bytesOf(scripted);
    const { withSession } = scripted.parts.client;
    const { fingerprint } = await recordOf(scripted);
    let whileItEnds: unknown;
    scripted.parts.client.withSession = async (job, work, stop) => {
      const result = await withSession.call(scripted.parts.client, job, work, stop);
      // It has answered, and its process still runs.
      whileItEnds = [
        bytesOf(scripted) === before,
        (await scripted.gateway.readRecord(person)).fingerprint,
      ];
      return result as never;
    };
    expect(await read(scripted)).toEqual(PUT_BACK);
    // Until then the app goes by the copy.
    expect(whileItEnds).toEqual([false, fingerprint]);
    expect(bytesOf(scripted)).toBe(before);
  });
});

/** Changes something between the copy and the check. That is the second time that the job is asked for. */
const rightBefore = (change: () => void): JobHold => {
  let asked = 0;
  return {
    stop: NEVER_STOPS,
    confirm: () => {
      asked += 1;
      if (asked === 2) change();
      return Promise.resolve(true);
    },
  };
};

describe('[failure-contract] a record that cannot be used right before the mailbox check', () => {
  // It can be the first part of an older copy that somebody puts there, and whole by the time that
  // upstream reads it.
  it.each(UNUSABLE)(
    'keeps the mailbox shut when it %s, though there is a copy',
    async (_, leave, reason) => {
      const runs = new RecordingRuns();
      const scripted = checkThat(() => undefined, DONE, {}, runs);
      const hold = rightBefore(() => {
        saveBegins(scripted);
        leave(scripted);
      });
      expect(await failureOf(read(scripted, hold))).toMatchObject({
        problem: 'unreadable-record',
        message: expect.stringContaining(reason) as unknown,
      });
      expect(scripted.calls.map(([tool]) => tool)).toEqual(['fdb_status']);
      expect(runs.events.filter((event) => 'starts' in event)).toHaveLength(1);
      expect(beside(scripted)).toEqual([]);
      expect(scripted.logger.contains('RECORD-01')).toBe(false);

      // And no other work starts.
      expect(await failureOf(scripted.gateway.listForms(person, NEVER_STOPS))).toMatchObject({
        problem: 'unreadable-record',
      });
      expect(scripted.jobs).toBe(1);
    },
  );
});

describe('[failure-contract] something else that saves the record during a mailbox check', () => {
  /** Another run of upstream sends a letter. It saves after each one, and again at its end. */
  const letterGoes = (scripted: ScriptedUpstream, saves = 2): void => {
    for (let save = 1; save <= saves; save += 1) {
      saveBegins(scripted);
      scripted.edit(({ requests }) => {
        Object.assign(requests[SENT] ?? {}, { sent_at: 1, marker: save });
      });
    }
  };
  /** Nothing is put back, so what the other one did is not lost. The person's jobs stop. */
  async function isStopped(scripted: ScriptedUpstream, left: string): Promise<void> {
    const { gateway, jobs } = scripted;
    const why = {
      problem: 'unreadable-record',
      message: expect.stringMatching(/not valid JSON.* is not used, because /s) as unknown,
    };
    expect(await failureOf(gateway.readRecord(person))).toMatchObject(why);
    expect(await failureOf(gateway.listForms(person, NEVER_STOPS))).toMatchObject(why);
    expect(await failureOf(read(scripted))).toMatchObject(why);
    expect(scripted.jobs).toBe(jobs);
    expect(bytesOf(scripted)).toBe(left);
    expect(scripted.logger.contains('RECORD-01')).toBe(false);
    expect(scripted.logger.contains('marker')).toBe(false);
  }

  it.each([
    [
      'before the check saves',
      (scripted: ScriptedUpstream) => {
        letterGoes(scripted);
        saveBegins(scripted);
        cutShort(scripted);
      },
    ],
    [
      'before the check saves, and only once',
      (scripted: ScriptedUpstream) => {
        letterGoes(scripted, 1);
        saveBegins(scripted);
        cutShort(scripted);
      },
    ],
    [
      'after the check',
      (scripted: ScriptedUpstream) => {
        saveBegins(scripted);
        writeFileSync(recordFile(scripted), `${bytesOf(scripted)}marker`);
        saveBegins(scripted);
        cutShort(scripted);
      },
    ],
  ])('is not undone when it did so %s', async (_, happens) => {
    const runs = new RecordingRuns();
    let left = '';
    const scripted = new ScriptedUpstream(
      onTestFinished,
      {
        fdb_check_inbox: (args, self) => {
          happens(self);
          left = bytesOf(self);
          return DONE(args, self);
        },
      },
      runs,
    );
    const before = bytesOf(scripted);
    expect(await read(scripted)).toMatchObject({ stopped: 'interrupted' });
    // Otherwise the record from before would count as the one that the job left.
    expect(runs.events.at(-1)).toMatchObject({
      ended: person,
      error: { problem: 'unreadable-record' },
    });
    expect(problems(scripted)).toEqual([
      {
        level: 'warn',
        message: 'Reading the mailbox stopped',
        fields: {
          failure: 'unreadable-record',
          reason: expect.stringContaining('something else has saved') as unknown,
        },
      },
    ]);
    // Whoever looks into it has it at hand.
    expect(readFileSync(copyOf(scripted), 'utf8')).toBe(before);
    await isStopped(scripted, left);
  });

  it('is not undone when it did so after the answer, before the process of the check had ended', async () => {
    const scripted = checkThat(cutShort);
    const { withSession } = scripted.parts.client;
    scripted.parts.client.withSession = async (job, work, stop) => {
      const result = await withSession.call(scripted.parts.client, job, work, stop);
      saveBegins(scripted);
      cutShort(scripted);
      return result as never;
    };
    expect(await read(scripted)).toMatchObject({ stopped: 'interrupted' });
    expect(problems(scripted)).toMatchObject([
      { fields: { reason: expect.stringContaining('something else has saved') as unknown } },
    ]);
    await isStopped(scripted, bytesOf(scripted));
  });

  it('is not undone after the app was killed in between', async () => {
    const scripted = checkThat(() => undefined);
    writeFileSync(copyOf(scripted), bytesOf(scripted));
    letterGoes(scripted);
    saveBegins(scripted);
    cutShort(scripted);
    await isStopped(scripted, bytesOf(scripted));
  });

  it.each([
    ['is gone', () => undefined],
    [
      'is a link',
      (file: string) => {
        symlinkSync('state.json', file);
      },
    ],
    [
      'is cut short',
      (file: string) => {
        writeFileSync(file, '{');
      },
    ],
  ] as const)('may have been there when the record that was replaced last %s', async (_, make) => {
    const scripted = checkThat((self) => {
      cutShort(self);
      rmSync(replacedFile(self));
      make(replacedFile(self));
    });
    await read(scripted);
    await isStopped(scripted, bytesOf(scripted));
  });

  it('may have been there when the folder is empty, and then the person is not a new one', async () => {
    const scripted = checkThat((self) => {
      rmSync(replacedFile(self));
      self.removeRecord();
    });
    const before = bytesOf(scripted);
    const gone = {
      problem: 'unreadable-record',
      message: expect.stringContaining('it is gone') as unknown,
    };
    expect(await read(scripted)).toMatchObject({ stopped: 'interrupted' });
    expect(await failureOf(scripted.gateway.readRecord(person))).toMatchObject(gone);
    expect(await failureOf(scripted.gateway.listForms(person, NEVER_STOPS))).toMatchObject(gone);
    expect(scripted.jobs).toBe(1);
    expect(existsSync(recordFile(scripted))).toBe(false);
    expect(readFileSync(copyOf(scripted), 'utf8')).toBe(before);
  });

  // The check did not get as far as to save. So the one save in the folder is not from it.
  it.each([
    ['busy', 'Another run of this tool is still working (a scheduled "auto"). Nothing changed.'],
    ['server-unreachable', 'It failed: [Errno 111] Connection refused'],
    ['bad-certificate', 'Could not verify the mail server certificate for marker.'],
    ['wrong-password', 'Your mailbox said no (LOGIN failed.). It wants an app password, and more'],
  ])('was there for sure when the check itself ended with %s', async (stopped, words) => {
    const runs = new RecordingRuns();
    const scripted = checkThat(cutShort, says(words), {}, runs);
    const before = bytesOf(scripted);
    expect(await read(scripted)).toEqual({ ...NOTHING_READ, stopped });
    expect(runs.events.at(-1)).toMatchObject({ error: { problem: 'unreadable-record' } });
    expect(bytesOf(scripted)).not.toBe(before);
    // The copy is worth nothing then, and nobody may take it for one that is.
    expect(beside(scripted)).toEqual([]);
    expect(await failureOf(scripted.gateway.listForms(person, NEVER_STOPS))).toMatchObject({
      problem: 'unreadable-record',
    });
    expect(scripted.logger.contains('RECORD-01')).toBe(false);
  });
});

describe('[failure-contract] a copy that another process of the app made meanwhile', () => {
  it.each([
    ['of the record as it was earlier', false],
    // It is the record that the check replaced, so only its fingerprint tells.
    ['of the record as it was later', true],
  ])('is not put back: one %s', async (_, isLater) => {
    const runs = new RecordingRuns();
    let left = '';
    const scripted = checkThat(
      (self) => {
        const other = `${bytesOf(self)}\n`;
        writeFileSync(copyOf(self), other);
        if (isLater) writeFileSync(replacedFile(self), other);
        cutShort(self);
        left = bytesOf(self);
      },
      DONE,
      {},
      runs,
    );
    expect(await read(scripted)).toMatchObject({ stopped: 'interrupted' });
    expect(bytesOf(scripted)).toBe(left);
    expect(runs.events.at(-1)).toMatchObject({ error: { problem: 'unreadable-record' } });
    expect(problems(scripted)).toMatchObject([
      { fields: { reason: expect.stringContaining('is not used, because ') as unknown } },
    ]);
    expect(scripted.logger.contains('RECORD-01')).toBe(false);
  });
});

describe('[failure-contract] a folder that somebody changes during a mailbox check', () => {
  it('is not checked when it has another record than the one that upstream left', async () => {
    const runs = new RecordingRuns();
    const scripted = checkThat(cutShort, DONE, {}, runs);
    // The same requests, and yet not the bytes that upstream left.
    const other = `${bytesOf(scripted)} `;
    const ended = runs.ended.bind(runs);
    runs.ended = (...told) => {
      ended(...told);
      writeFileSync(recordFile(scripted), other);
    };
    expect(await failureOf(read(scripted))).toBeInstanceOf(RecordReplacedError);
    expect(scripted.calls.map(([tool]) => tool)).toEqual(['fdb_status']);
    expect(bytesOf(scripted)).toBe(other);
    expect(beside(scripted)).toEqual([]);
  });

  it('keeps the copy when the whole folder is gone, and is put right when it is back', async () => {
    const scripted = checkThat(
      (self) => {
        cutShort(self);
        renameSync(self.home, `${self.home}-elsewhere`);
        const affects = 'this-person';
        self.folderProblem = new PersonFolderError('missing', 'The folder is gone', affects);
      },
      answers({ replies: [] }),
    );
    const before = bytesOf(scripted);
    expect(await read(scripted)).toEqual({ ...NOTHING_READ, stopped: 'interrupted' });
    expect(existsSync(scripted.home)).toBe(false);
    expect(readFileSync(copyOf(scripted), 'utf8')).toBe(before);
    expect(problems(scripted)).toMatchObject([{ fields: { failure: 'missing' } }]);

    renameSync(`${scripted.home}-elsewhere`, scripted.home);
    scripted.folderProblem = undefined;
    await failureOf(scripted.gateway.listForms(person, NEVER_STOPS));
    expect(bytesOf(scripted)).toBe(before);
    expect(beside(scripted)).toEqual([]);
  });
});

describe('[failure-contract] a folder that is not safe any more after a mailbox check', () => {
  it('gets nothing put into it', async () => {
    const scripted = checkThat((self) => {
      cutShort(self);
      const affects = 'this-person';
      self.folderProblem = new PersonFolderError('unsafe', 'The folder is a link', affects);
    });
    const before = bytesOf(scripted);
    expect(await read(scripted)).toMatchObject({ stopped: 'interrupted' });
    expect(bytesOf(scripted)).not.toBe(before);
    expect(readFileSync(copyOf(scripted), 'utf8')).toBe(before);
    expect(problems(scripted)).toMatchObject([{ fields: { failure: 'unsafe' } }]);
  });
});

describe('[failure-contract] a mailbox check that leaves a record that can be used', () => {
  it.each([
    ['answers', DONE, undefined],
    ['fails', says('It failed: [Errno 111] Connection refused'), 'server-unreachable'],
  ] as const)('keeps that one, and no copy, when it %s', async (_, end, stopped) => {
    const scripted = checkThat(({ edit }) => {
      edit((state) => Object.assign(state, { read: ['<1@example.org>'] }));
    }, end);
    const before = bytesOf(scripted);
    expect((await read(scripted)).stopped).toBe(stopped);
    expect(bytesOf(scripted)).not.toBe(before);
    expect((await scripted.gateway.readRecord(person)).mailRead).toEqual(['<1@example.org>']);
    expect(beside(scripted)).toEqual([]);
  });

  // Another process of the app can have the person then, and may have sent letters already.
  it.each([
    ['as it was', () => undefined],
    ['that cannot be used', cutShort],
  ] as const)(
    'only removes the copy when the job lost its person right before the check, with a record %s',
    async (_, theOther) => {
      const scripted = checkThat(() => undefined);
      const seen: string[][] = [];
      let found = '';
      const confirm = (): Promise<boolean> => {
        seen.push(beside(scripted));
        if (seen.length === 1) return Promise.resolve(true);
        saveBegins(scripted);
        theOther(scripted);
        found = bytesOf(scripted);
        return Promise.resolve(false);
      };
      expect(await read(scripted, { stop: NEVER_STOPS, confirm })).toEqual({
        ...NOTHING_READ,
        stopped: 'interrupted',
      });
      // The last question comes after the copy, right before the check.
      expect(seen).toEqual([[], [`${person}.before-check`]]);
      expect(scripted.calls.map(([tool]) => tool)).toEqual(['fdb_status']);
      expect(bytesOf(scripted)).toBe(found);
      expect(beside(scripted)).toEqual([]);
      expect(scripted.logger.contains('RECORD-01')).toBe(false);
    },
  );
});

describe('[failure-contract] a call of upstream other than the mailbox check', () => {
  /** Every one that a job can begin with, and all of them do this. */
  const firstCall = (does: (scripted: ScriptedUpstream) => void): Record<string, Answers> =>
    Object.fromEntries(
      ['fdb_setup', 'fdb_status', 'fdb_business', 'fdb_import_brokers', 'fdb_forms'].map((tool) => [
        tool,
        (_args, scripted) => {
          does(scripted);
          return { ok: true, value: {} };
        },
      ]),
    );

  it.each(EVERY_JOB)('is never undone, and has no copy beside it: %s', async (_method, call) => {
    const seen: string[] = [];
    const tools = firstCall((scripted) => {
      seen.push(...beside(scripted));
      cutShort(scripted);
    });
    const scripted = new ScriptedUpstream(onTestFinished, tools);
    const before = bytesOf(scripted);
    await failureOf(call(scripted.gateway, person));
    expect(scripted.calls.length).toBeLessThan(2);
    // No tool is missing above.
    if (scripted.calls.length === 1) expect(bytesOf(scripted)).not.toBe(before);
    expect([...seen, ...beside(scripted)]).toEqual([]);
    expect(scripted.logger.contains('RECORD-01')).toBe(false);
  });

  it.each(EVERY_JOB.filter(([method]) => method !== 'readReplies'))(
    'does not count as undone because another process of the app has a copy: %s',
    async (_method, call) => {
      const runs = new RecordingRuns();
      const tools = firstCall((scripted) => {
        writeFileSync(copyOf(scripted), bytesOf(scripted));
        saveBegins(scripted);
        cutShort(scripted);
      });
      const scripted = new ScriptedUpstream(onTestFinished, tools, runs);
      await failureOf(call(scripted.gateway, person));
      if (scripted.calls.length > 0) {
        expect(runs.events.at(-1)).toMatchObject({ error: { problem: 'unreadable-record' } });
      }
    },
  );
});

describe('[failure-contract] a copy that an app left which was killed during a mailbox check', () => {
  /** As the app leaves it when it is killed in the middle of the check, after upstream did this. */
  const killedAfter = (leave: (scripted: ScriptedUpstream) => void) => {
    const scripted = checkThat(() => undefined, DONE, { fdb_status: answers({ by_state: {} }) });
    const before = bytesOf(scripted);
    writeFileSync(copyOf(scripted), before, { mode: 0o600 });
    saveBegins(scripted);
    leave(scripted);
    return { scripted, before };
  };

  it.each(UNUSABLE)(
    'counts as the record when the one in the folder %s, and the next job puts it back',
    async (_, leave, reason) => {
      const { scripted, before } = killedAfter(leave);
      const { requests, fingerprint } = await scripted.gateway.readRecord(person);
      expect(requests.length).toBeGreaterThan(0);
      // To read it changes nothing: somebody can look at a page while a job runs.
      expect(existsSync(copyOf(scripted))).toBe(true);
      expect(problems(scripted)).toEqual([]);

      let asJobFound: unknown;
      const { withSession } = scripted.parts.client;
      scripted.parts.client.withSession = (job, work, stop) => {
        asJobFound = [bytesOf(scripted) === before, beside(scripted)];
        return withSession.call(scripted.parts.client, job, work, stop) as never;
      };
      await scripted.gateway.listForms(person, NEVER_STOPS).catch(() => undefined);
      expect(asJobFound).toEqual([true, []]);
      expect((await scripted.gateway.readRecord(person)).fingerprint).toBe(fingerprint);
      expect(problems(scripted)[0]).toEqual(putBackEntry(reason));
    },
  );

  it.each(EVERY_JOB)(
    'is gone before %s calls upstream, when the record can be used',
    async (_method, call) => {
      const { scripted } = killedAfter(({ edit }) => {
        edit((state) => Object.assign(state, { lists: 'newer' }));
      });
      const { withSession } = scripted.parts.client;
      const newer = bytesOf(scripted);
      let asJobFound: unknown;
      scripted.parts.client.withSession = (job, work, stop) => {
        asJobFound = [bytesOf(scripted) === newer, beside(scripted)];
        return withSession.call(scripted.parts.client, job, work, stop) as never;
      };
      expect((await scripted.gateway.readRecord(person)).fingerprint).toBe(
        (await recordOf(scripted)).fingerprint,
      );
      await failureOf(call(scripted.gateway, person));
      expect(asJobFound).toEqual([true, []]);
      expect(scripted.logger.contains('RECORD-01')).toBe(false);
    },
  );

  it('is not used when it was not finished, and does not stay', async () => {
    const { scripted, before } = killedAfter(() => undefined);
    renameSync(copyOf(scripted), unfinishedCopyOf(scripted));
    writeFileSync(unfinishedCopyOf(scripted), before.slice(0, 1000));
    expect((await scripted.gateway.readRecord(person)).requests.length).toBeGreaterThan(0);
    await scripted.gateway.listForms(person, NEVER_STOPS).catch(() => undefined);
    expect(bytesOf(scripted)).toBe(before);
    expect(beside(scripted)).toEqual([]);
  });

  it('stops every job when it cannot be removed, before upstream is called', async () => {
    const { scripted } = killedAfter(() => undefined);
    // Nothing can remove a folder like a file.
    rmSync(copyOf(scripted));
    mkdirSync(copyOf(scripted));
    for (const [method, call] of EVERY_JOB) {
      expect(await failureOf(call(scripted.gateway, person)), method).toMatchObject({
        name: 'UpstreamError',
        problem: 'disk',
        problemCode: 'DISK-01',
      });
    }
    expect([scripted.jobs, scripted.calls]).toEqual([0, []]);
  });

  it('is of no use when it cannot be used itself, and hides nothing', async () => {
    const { scripted } = killedAfter(cutShort);
    writeFileSync(copyOf(scripted), '{"marker": 1}');
    // It says what is wrong with the record, and not with the copy.
    const refused = {
      problem: 'unreadable-record',
      message: expect.stringContaining('not valid JSON') as unknown,
    };
    await expect(scripted.gateway.readRecord(person)).rejects.toMatchObject(refused);
    await expect(scripted.gateway.listForms(person, NEVER_STOPS)).rejects.toMatchObject(refused);
    expect(scripted.jobs).toBe(0);
    expect(existsSync(copyOf(scripted))).toBe(true);
  });
});
