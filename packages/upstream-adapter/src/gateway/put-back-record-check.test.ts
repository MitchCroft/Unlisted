import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  asAccountId,
  asJobId,
  RecordCheck,
  RecordReplacedError,
  RequestReadModel,
  RunRecords,
  UpstreamError,
  type Job,
  type ReadRepliesResult,
  type UpstreamGateway,
} from '@unlisted/core';
import {
  FakeClock,
  FakeFolderDetails,
  FakeOpenJobs,
  FakeRequestRepository,
  HELD,
  NEVER_STOPS,
  nobodyIsTold,
  nothingInDoubt,
  noJobsKnown,
} from '@unlisted/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import { SubprocessUpstreamGateway } from '../subprocess-upstream-gateway.js';
import { MAILBOX } from './every-method.test-helper.js';
import { answers, person, ScriptedUpstream } from './scripted-upstream.test-helper.js';
import { recordOf } from './send-scripted.test-helper.js';

const admin = {
  accountId: asAccountId('0c6d3b1e-5f0a-4b7e-9d53-0000000000ad'),
  role: 'admin',
} as const;

/**
 * A person whose jobs are guarded by the real `RecordCheck`. Their mailbox makes the record unusable.
 * Every other call of upstream adds an empty line to it.
 */
async function world() {
  /** With each save, upstream first keeps the record that it is about to replace. */
  const saveBegins = (): void => {
    copyFileSync(file, join(home, 'state.bak'));
  };
  const scripted = new ScriptedUpstream(onTestFinished, {
    fdb_check_inbox: () => {
      saveBegins();
      writeFileSync(file, read().slice(0, -20));
      return { ok: true, value: { replies: [] } };
    },
    fdb_status: answers({}),
    fdb_forms: () => {
      saveBegins();
      writeFileSync(file, `${read()}\n`);
      return { ok: true, value: { forms: [] } };
    },
  });
  const { home, logger, parts } = scripted;
  const file = join(home, 'state.json');
  const read = (): string => readFileSync(file, 'utf8');
  const repository = new FakeRequestRepository();
  const { fingerprint } = await recordOf(scripted);
  if (fingerprint === undefined) throw new Error('Expected a record');
  await repository.replaceMark(person, { kind: 'none' }, { kind: 'left', fingerprint });

  /** What one run of the app has in its memory. */
  const start = () => {
    const runs = new RunRecords();
    const gateway = new SubprocessUpstreamGateway({ ...parts, runs });
    const check = new RecordCheck({
      gateway,
      repository,
      readModel: new RequestReadModel({
        jobs: noJobsKnown,
        sendings: nothingInDoubt,
        gateway,
        repository,
        clock: new FakeClock(),
        logger,
      }),
      jobs: new FakeOpenJobs(),
      runs,
      folderDetails: new FakeFolderDetails(),
      holds: nobodyIsTold,
      clock: new FakeClock(),
      ids: { newId: randomUUID },
      logger,
    });
    return { gateway, check };
  };
  let app = start();
  let jobs = 0;
  /** Runs one guarded job, and gives what its work gave. Undefined when it did not start. */
  const job = async <T>(
    work: (gateway: UpstreamGateway) => Promise<T>,
    isKilled = false,
  ): Promise<T | undefined> => {
    const id = asJobId(`job-${String((jobs += 1))}`);
    const { gateway, check } = app;
    let given: T | undefined;
    const { handlers, repository: queue } = check.guard(
      {
        chase: {
          run: async () => {
            given = await work(gateway);
            return { outcome: 'done' };
          },
        },
      },
      QUEUE,
    );
    await handlers.chase?.run({ id, personId: person, kind: 'chase' } as Job, HELD);
    if (isKilled) app = start();
    else
      await queue.finish({ id, mark: '' }, { state: 'done', exitCode: 0, finishedAt: new Date(0) });
    return given;
  };
  return {
    /** `rightBefore` runs between the copy and the check itself. */
    checkMail: (rightBefore?: () => void) => {
      let asked = 0;
      const confirm = (): Promise<boolean> => {
        asked += 1;
        if (asked === 2) rightBefore?.();
        return Promise.resolve(true);
      };
      return job((gateway): Promise<ReadRepliesResult | Error> =>
        gateway
          .readReplies(person, MAILBOX, { ...HELD, confirm })
          .catch((error: unknown) => error as Error),
      );
    },
    /** Works on the record, as a send does. */
    otherJob: () => job((gateway) => gateway.listForms(person, NEVER_STOPS)),
    /** The app is killed right after upstream saved, so nothing is noted or put back. */
    killedWhileChecking: async () => {
      const before = read();
      await job(() => {
        writeFileSync(`${home}.before-check`, before);
        saveBegins();
        writeFileSync(file, before.slice(0, -20));
        return Promise.resolve();
      }, true);
    },
    look: () => app.check.look(admin, person),
    use: (shown: string | undefined) => app.check.useWhatIsThere(admin, person, shown),
    read,
    write: (text: string) => {
      writeFileSync(file, text);
    },
    /** As for a new person. */
    empty: () => {
      rmSync(file);
      rmSync(join(home, 'state.bak'));
    },
    hasCopy: () => existsSync(`${home}.before-check`),
    calls: () => scripted.calls.map(([tool]) => tool),
    stops: () => logger.entries.filter(({ message }) => message.startsWith('No job starts')),
    codes: () => logger.entries.flatMap(({ fields }) => fields['problemCode'] ?? []),
  };
}
const QUEUE = { finish: () => Promise.resolve(true) } as unknown as Parameters<
  RecordCheck['guard']
>[1];
const PUT_BACK = { stopped: 'record-put-back' };

describe('[isolation-rule-7] a record that was put back after a mailbox check', () => {
  it('is no older copy: the next jobs start, also after another check', async () => {
    const zoe = await world();
    const before = zoe.read();
    for (let round = 0; round < 2; round += 1) {
      expect(await zoe.checkMail()).toMatchObject(PUT_BACK);
      expect(await zoe.otherJob()).toEqual([]);
    }
    expect(zoe.read()).toBe(`${before}\n\n`);
    expect(zoe.stops()).toEqual([]);
    expect(await zoe.look()).toEqual({ ok: true, problem: undefined });
  });

  it.each([
    ['is only half there yet', 'unreadable-record'],
    ['has taken the place of the whole folder, which is empty', undefined],
  ])('is not made while an older copy %s: the check does not begin', async (what, problem) => {
    const zoe = await world();
    const older = zoe.read();
    await zoe.otherJob();
    const opened = zoe.calls().length;
    const failure = await zoe.checkMail(() => {
      if (what.startsWith('is only half')) zoe.write(older.slice(0, older.length / 2));
      else zoe.empty();
    });
    expect(failure).toBeInstanceOf(problem === undefined ? RecordReplacedError : UpstreamError);
    if (problem !== undefined) expect(failure).toMatchObject({ problem });
    expect(zoe.calls().slice(opened)).toEqual(['fdb_status']);
    // The older copy is whole by now, and letters that went since are not in it.
    zoe.write(older);
    expect(await zoe.otherJob()).toBeUndefined();
    expect(zoe.read()).toBe(older);
    expect(zoe.hasCopy()).toBe(false);
    // The person is stopped, and nothing was put back.
    expect(zoe.codes()).toEqual(['RECORD-02']);
  });

  it('hides no older copy that somebody puts there after that', async () => {
    const zoe = await world();
    const older = zoe.read();
    await zoe.otherJob();
    await zoe.checkMail();
    zoe.write(older);
    expect(await zoe.otherJob()).toBeUndefined();
    expect(await zoe.checkMail()).toBeUndefined();
    expect(zoe.read()).toBe(older);
    expect(zoe.stops()).toHaveLength(1);
  });

  it('is what an admin sees and accepts when the app was killed in the middle', async () => {
    const zoe = await world();
    await zoe.otherJob();
    const before = zoe.read();
    await zoe.killedWhileChecking();
    // As after any job that was cut off. Nothing changes in the folder before somebody has looked.
    expect(await zoe.otherJob()).toBeUndefined();
    expect(zoe.read()).not.toBe(before);
    expect(zoe.hasCopy()).toBe(true);

    const seen = await zoe.look();
    if (!seen.ok || seen.problem === undefined) throw new Error('Expected a problem');
    expect(seen.problem).toBe('cut-off');
    expect(await zoe.use(seen.fingerprint)).toEqual({ ok: true });
    expect(await zoe.otherJob()).toEqual([]);
    expect(zoe.read()).toBe(`${before}\n`);
    expect(zoe.hasCopy()).toBe(false);
    expect(zoe.codes()).toEqual(['RECORD-02', 'RECORD-01']);
  });

  it('is not taken for the record while an older copy is in the folder that can be used', async () => {
    const zoe = await world();
    const older = zoe.read();
    await zoe.otherJob();
    await zoe.killedWhileChecking();
    const own = await zoe.look();
    zoe.write(older);
    const seen = await zoe.look();
    if (!seen.ok || seen.problem === undefined) throw new Error('Expected a problem');
    expect(own).not.toEqual(seen);

    // The admin agrees to exactly this one, and the one from before the check is not put over it.
    expect(await zoe.use(seen.fingerprint)).toEqual({ ok: true });
    expect(await zoe.otherJob()).toEqual([]);
    expect(zoe.read()).toBe(`${older}\n`);
    expect(zoe.hasCopy()).toBe(false);
  });
});
