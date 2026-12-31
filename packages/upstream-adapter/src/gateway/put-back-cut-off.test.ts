import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type * as fs from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { ReadRepliesResult } from '@unlisted/core';
import { HELD, NEVER_STOPS } from '@unlisted/testing';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { MAILBOX } from './every-method.test-helper.js';
import { answers, person, ScriptedUpstream } from './scripted-upstream.test-helper.js';

/**
 * What the app does to the disk, one step after the other. A test can end the app at any of them, or let
 * it fail. Everything is as it is on the disk, and half a file is half a file.
 */
const disk = vi.hoisted(() => {
  /** The app was killed. Nothing that it still tries has an effect. */
  class Killed extends Error {}
  return {
    Killed,
    isDead: false,
    steps: [] as string[],
    /** Throws what the step at this place ends with. */
    at: (_place: number, _step: string): void => undefined,
    take(step: string): void {
      if (this.isDead) throw new Killed();
      this.steps.push(step);
      this.at(this.steps.length, step);
    },
  };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  const nameOf = (path: unknown): string => basename(String(path)).replace(/^[0-9a-f-]{36}/, 'ID');
  const open = async (path: string, flags?: string | number, mode?: number): Promise<unknown> => {
    const name = nameOf(path);
    disk.take(flags === 'wx' ? `make ${name}` : `open ${name}`);
    const file = await actual.open(path, flags, mode);
    return {
      stat: (options: { bigint: true }) => file.stat(options),
      read: (into: Buffer, offset: number, length: number, position: number) =>
        file.read(into, offset, length, position),
      writeFile: async (bytes: Buffer) => {
        await file.writeFile(bytes.subarray(0, bytes.length / 2));
        disk.take(`write ${name}`);
        await file.writeFile(bytes.subarray(bytes.length / 2));
      },
      // It takes time, and only a power cut shows the difference.
      sync: () => {
        disk.take(`flush ${name}`);
        return Promise.resolve();
      },
      close: () => file.close(),
    };
  };
  return {
    ...actual,
    open,
    rename: async (from: string, to: string) => {
      disk.take(`rename ${nameOf(from)} to ${nameOf(to)}`);
      await actual.rename(from, to);
    },
    rm: async (path: string, options?: { force?: boolean }) => {
      disk.take(`remove ${nameOf(path)}`);
      await actual.rm(path, options);
    },
  };
});

beforeEach(() => {
  allIsWell();
});

function allIsWell(): void {
  disk.isDead = false;
  disk.steps.length = 0;
  disk.at = () => undefined;
}
const killedAt = (place: number) => (now: number) => {
  if (now < place) return;
  disk.isDead = true;
  throw new disk.Killed();
};
const failure = (code: string): Error => Object.assign(new Error(`${code} marker`), { code });

const SENT = 'req-3c050abf';
const NOTHING_READ = { replies: [], unconfirmed: [], takenAsSent: [], foldersNotFound: [] };

/** What upstream makes of the record. The last one is no usable record. */
const LEAVES = {
  'a record that can be used': (before: string): string =>
    JSON.stringify({ ...(JSON.parse(before) as object), read: ['<1@example.org>'] }),
  'a record that cannot be used': (before: string): string => before.slice(0, -20),
} as const;
const OUTCOMES = Object.keys(LEAVES) as (keyof typeof LEAVES)[];

/** A mailbox check that saves the way upstream does, each part of it a step of its own. */
function personWith(outcome: keyof typeof LEAVES) {
  const scripted = new ScriptedUpstream(onTestFinished, {
    fdb_check_inbox: (_args, { home }) => {
      const [file, unfinished] = [join(home, 'state.json'), join(home, '.state-marker')];
      disk.take('upstream reads mail');
      writeFileSync(unfinished, after.slice(0, 100));
      disk.take('upstream writes');
      writeFileSync(unfinished, after);
      writeFileSync(join(home, 'state.bak'), before);
      disk.take('upstream saves');
      renameSync(unfinished, file);
      disk.take('upstream answers');
      return { ok: true, value: { replies: [{ ref: SENT, kind: 'done' }] } };
    },
    fdb_forms: answers({ forms: [] }),
  });
  // One request is enough, and these tests read the record thousands of times.
  scripted.edit((state) => {
    const request = state.requests[SENT] ?? {};
    const broker = String(request['broker']);
    state.requests = { [SENT]: request };
    state.brokers = { [broker]: state.brokers[broker] ?? {} };
    state.mail = [];
  });
  const { gateway, home, peopleDirectory, logger } = scripted;
  const bytes = (): string => readFileSync(join(home, 'state.json'), 'utf8');
  const before = bytes();
  const after = LEAVES[outcome](before);
  return {
    scripted,
    before,
    after,
    bytes,
    check: (): Promise<ReadRepliesResult> => gateway.readReplies(person, MAILBOX, HELD),
    /** Another job, of a kind that changes nothing. */
    nextJob: () => gateway.listForms(person, NEVER_STOPS),
    read: () => gateway.readRecord(person),
    copy: join(peopleDirectory, `${person}.before-check`),
    beside: () =>
      readdirSync(peopleDirectory).flatMap((name) =>
        name === person ? [] : name.replace(person, 'ID'),
      ),
    codes: () => logger.entries.flatMap(({ fields }) => fields['problemCode'] ?? []),
    says: (text: string) => logger.contains(text),
  };
}
type Zoe = ReturnType<typeof personWith>;

/** The steps that this takes when nothing goes wrong. */
async function stepsOf(work: () => Promise<unknown>): Promise<readonly string[]> {
  allIsWell();
  await work();
  return [...disk.steps];
}
/** The places of those that change something. At any other, the disk is as it is at the next of these. */
const changesIn = (steps: readonly string[]): readonly number[] =>
  steps.flatMap((step, index) => (step.startsWith('open ') ? [] : [index + 1]));

/** Whatever happened: the person has a record that can be used, and it is one of the two. */
async function hasRecord({ read, before, after }: Zoe, outcome: string): Promise<void> {
  const { requests, mailRead } = await read();
  expect(requests).toHaveLength(Object.keys((JSON.parse(before) as Saved).requests).length);
  const saved = JSON.stringify(mailRead);
  if (outcome === 'a record that cannot be used') expect(saved).toBe('[]');
  else expect(['[]', JSON.stringify((JSON.parse(after) as Saved).read)]).toContain(saved);
}
interface Saved {
  readonly requests: object;
  readonly read?: readonly string[];
}

/** The next job runs, and then all is as if the check had been done, or never begun. */
async function goesOn(zoe: Zoe, outcome: string): Promise<void> {
  const { bytes, nextJob, beside, before, after } = zoe;
  expect(await nextJob()).toEqual([]);
  expect(beside()).toEqual([]);
  if (outcome === 'a record that cannot be used') expect(bytes()).toBe(before);
  else expect([before, after]).toContain(bytes());
  await hasRecord(zoe, outcome);
  expect(zoe.says('marker')).toBe(false);
}

describe('[failure-contract] the steps of a mailbox check on the disk', () => {
  const COPY = [
    'make ID.before-check.new',
    'write ID.before-check.new',
    'flush ID.before-check.new',
    'rename ID.before-check.new to ID.before-check',
  ];
  const UPSTREAM = [
    'upstream reads mail',
    'upstream writes',
    'upstream saves',
    'upstream answers',
    'remove ID.before-check.new',
  ];

  it('make sure of a record before they give up the one from before', async () => {
    const steps = async (outcome: keyof typeof LEAVES): Promise<readonly string[]> => {
      allIsWell();
      await personWith(outcome).check();
      const all = disk.steps.filter((step) => !step.startsWith('open '));
      return all.slice(all.indexOf('make ID.before-check.new'));
    };
    const [people, home] = [expect.stringMatching(/^flush unlisted-/) as unknown, 'flush ID'];
    expect(await steps('a record that can be used')).toEqual([
      ...COPY,
      people,
      ...UPSTREAM,
      'flush state.json',
      home,
      'remove ID.before-check.new',
      'remove ID.before-check',
      people,
    ]);
    expect(await steps('a record that cannot be used')).toEqual([
      ...COPY,
      people,
      ...UPSTREAM,
      'rename ID.before-check to state.json',
      home,
      people,
    ]);
  });
});

describe(
  '[failure-contract] an app that is killed during a mailbox check',
  { timeout: 60_000 },
  () => {
    it.each(OUTCOMES)('leaves the person their record at every step, with %s', async (outcome) => {
      const steps = await stepsOf(personWith(outcome).check);
      expect(steps.length).toBeGreaterThan(15);
      for (let place = 1; place <= steps.length; place += 1) {
        const zoe = personWith(outcome);
        disk.at = killedAt(place);
        await zoe.check().catch(() => undefined);
        expect(disk.isDead).toBe(true);

        allIsWell();
        await hasRecord(zoe, outcome);
        await goesOn(zoe, outcome);
      }
    });

    it.each(OUTCOMES)(
      'can be killed again at every step while the next job deals with it, with %s',
      async (outcome) => {
        const steps = await stepsOf(personWith(outcome).check);
        const checkBegins = steps.indexOf('upstream reads mail') + 1;
        expect(checkBegins).toBeGreaterThan(1);
        for (const place of changesIn(steps).filter((each) => each >= checkBegins)) {
          const killed = async (): Promise<Zoe> => {
            allIsWell();
            const zoe = personWith(outcome);
            disk.at = killedAt(place);
            await zoe.check().catch(() => undefined);
            allIsWell();
            return zoe;
          };
          for (const next of changesIn(await stepsOf((await killed()).nextJob))) {
            const zoe = await killed();
            disk.at = killedAt(next);
            await zoe.nextJob().catch(() => undefined);
            allIsWell();
            await hasRecord(zoe, outcome);
            await goesOn(zoe, outcome);
          }
        }
      },
    );
  },
);

describe('[failure-contract] a disk that fails during a mailbox check', { timeout: 60_000 }, () => {
  const isUpstream = (step: string): boolean => step.startsWith('upstream');

  /** Runs a check once for each step of the app, with a disk that fails there. */
  async function atEachStep(
    outcome: keyof typeof LEAVES,
    isBroken: (now: number, place: number) => boolean,
    look: (zoe: Zoe, result: ReadRepliesResult | undefined, wasOpened: boolean) => Promise<void>,
  ): Promise<void> {
    const steps = await stepsOf(personWith(outcome).check);
    for (const [index, itsStep] of steps.entries()) {
      if (isUpstream(itsStep)) continue;
      allIsWell();
      const zoe = personWith(outcome);
      disk.at = (now, step) => {
        if (isBroken(now, index + 1) && !isUpstream(step)) throw failure('ENOSPC');
      };
      const result = await zoe.check().catch(() => undefined);
      await look(zoe, result, disk.steps.some(isUpstream));
      allIsWell();
      await hasRecord(zoe, outcome);
      await goesOn(zoe, outcome);
      expect(zoe.codes().filter((code) => code === 'RECORD-01').length).toBeLessThan(2);
    }
  }

  it.each(OUTCOMES)('costs the person nothing when one step fails, with %s', async (outcome) => {
    await atEachStep(
      outcome,
      (now, place) => now === place,
      async ({ bytes, before, codes }, result, wasOpened) => {
        if (!wasOpened) {
          expect(bytes()).toBe(before);
          if (result !== undefined)
            expect(result).toEqual({ ...NOTHING_READ, stopped: 'disk-full' });
          return Promise.resolve();
        }
        // Mail counts as read only when the record says so too.
        if (result?.replies.length !== 0) expect(bytes()).not.toBe(before);
        if (outcome === 'a record that cannot be used') {
          // The result and the log say what is so: the record is back, or it is not.
          const isBack = bytes() === before;
          const stopped = isBack ? 'record-put-back' : 'disk-full';
          expect(result).toEqual({ ...NOTHING_READ, stopped });
          const right = isBack ? [['RECORD-01'], ['RECORD-01', 'DISK-01']] : [['DISK-01']];
          expect(right).toContainEqual(codes());
        }
        return Promise.resolve();
      },
    );
  });

  it.each(OUTCOMES)(
    'starts no job and leaves everything as it is while it goes on failing, with %s',
    async (outcome) => {
      await atEachStep(
        outcome,
        (now, place) => now >= place,
        async ({ scripted, nextJob }, _result, wasOpened) => {
          const calls = scripted.calls.length;
          await expect(nextJob()).rejects.toMatchObject({ problem: 'disk' });
          expect(scripted.calls).toHaveLength(calls);
          if (wasOpened) expect(scripted.logger.contains('DISK-01')).toBe(true);
        },
      );
    },
  );

  it('does not open the mailbox when there is no room for the copy, and says so', async () => {
    const { check, beside, scripted } = personWith('a record that can be used');
    disk.at = (_now, step) => {
      if (step === 'write ID.before-check.new') throw failure('ENOSPC');
    };
    expect(await check()).toEqual({ ...NOTHING_READ, stopped: 'disk-full' });
    expect(scripted.calls.map(([tool]) => tool)).toEqual(['fdb_status']);
    expect(beside()).toEqual([]);
    expect(scripted.logger.entries.filter(({ level }) => level !== 'info')).toEqual([
      {
        level: 'warn',
        message: 'Reading the mailbox stopped',
        fields: {
          failure: 'disk-full',
          problemCode: 'DISK-01',
          reason: expect.stringContaining("cannot save a copy of the person's record") as unknown,
          code: 'ENOSPC',
        },
      },
    ]);
  });

  it('says once that the record from before cannot be put back, and why', async () => {
    const { check, nextJob, codes, scripted, bytes, after } = personWith(
      'a record that cannot be used',
    );
    disk.at = (_now, step) => {
      if (step.endsWith('to state.json')) throw failure('EROFS');
    };
    expect(await check()).toEqual({ ...NOTHING_READ, stopped: 'disk-full' });
    expect(bytes()).toBe(after);
    expect(scripted.logger.entries.filter(({ level }) => level !== 'info')).toEqual([
      {
        level: 'error',
        message: expect.stringContaining('cannot put back or remove') as unknown,
        fields: {
          personId: person,
          problemCode: 'DISK-01',
          reason: 'the system says EROFS',
          code: 'EROFS',
        },
      },
    ]);
    allIsWell();
    await nextJob();
    expect(codes()).toEqual(['DISK-01', 'RECORD-01']);
  });

  it.each([
    ['the folder of the person', /^flush ID$/],
    ['the folder that it is in', /^flush unlisted-/],
  ])('says that the record is back when only %s cannot be flushed after that', async (_, which) => {
    const { check, nextJob, codes, scripted, bytes, before, beside } = personWith(
      'a record that cannot be used',
    );
    disk.at = (_now, step) => {
      const isBack = disk.steps.includes('rename ID.before-check to state.json');
      if (isBack && which.test(step)) throw failure('EIO');
    };
    expect(await check()).toEqual({ ...NOTHING_READ, stopped: 'record-put-back' });
    expect([bytes() === before, beside()]).toEqual([true, []]);
    expect(scripted.logger.entries.filter(({ level }) => level !== 'info')).toEqual([
      {
        level: 'warn',
        message: expect.stringContaining('The one from before the check is back') as unknown,
        fields: {
          personId: person,
          problemCode: 'RECORD-01',
          reason: expect.stringContaining('not valid JSON') as unknown,
        },
      },
      {
        level: 'error',
        message: expect.stringMatching(/is back.* not confirm/) as unknown,
        fields: {
          personId: person,
          problemCode: 'DISK-01',
          reason: 'the system says EIO',
          code: 'EIO',
        },
      },
    ]);
    // So the next job starts, as the log says.
    expect(await nextJob()).toEqual([]);
    expect(codes()).toEqual(['RECORD-01', 'DISK-01']);
  });

  it('trusts no folder that the disk could not write', async () => {
    const zoe = personWith('a record that can be used');
    const failsAt = (broken: string | RegExp): void => {
      disk.at = (_now, step) => {
        if (step.match(broken)) throw failure('EIO');
      };
    };
    failsAt(/^flush unlisted-/);
    expect(await zoe.check()).toEqual({ ...NOTHING_READ, stopped: 'disk-full' });
    expect(disk.steps.some(isUpstream)).toBe(false);
    expect(zoe.codes()).toEqual(['DISK-01']);

    allIsWell();
    failsAt(/^flush ID$/);
    await zoe.check();
    // The new record may not be safe yet, so the one from before stays.
    expect([zoe.bytes() === zoe.after, zoe.beside()]).toEqual([true, ['ID.before-check']]);
    expect(zoe.codes()).toEqual(['DISK-01', 'DISK-01']);
    allIsWell();
    await goesOn(zoe, 'a record that can be used');
  });

  it('goes on with a disk that cannot flush a folder, as some network drives', async () => {
    const zoe = personWith('a record that cannot be used');
    disk.at = (_now, step) => {
      if (step === 'flush ID' || step.startsWith('flush unlisted-')) throw failure('EINVAL');
    };
    expect(await zoe.check()).toEqual({ ...NOTHING_READ, stopped: 'record-put-back' });
    expect(zoe.codes()).toEqual(['RECORD-01']);
    await goesOn(zoe, 'a record that cannot be used');
  });
});

describe('[failure-contract] somebody who looks at the record while the copy is put back', () => {
  it('sees the one from before', async () => {
    const zoe = personWith('a record that cannot be used');
    writeFileSync(zoe.copy, zoe.before);
    writeFileSync(join(zoe.scripted.home, 'state.bak'), zoe.before);
    writeFileSync(join(zoe.scripted.home, 'state.json'), zoe.after);
    disk.at = (_now, step) => {
      // Between the look at the record and the look at the copy.
      if (step === 'open ID.before-check' && zoe.beside().length > 0) {
        renameSync(zoe.copy, join(zoe.scripted.home, 'state.json'));
      }
    };
    await hasRecord(zoe, 'a record that cannot be used');
    expect(zoe.beside()).toEqual([]);
  });
});
