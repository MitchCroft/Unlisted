import { randomUUID } from 'node:crypto';
import { once, type EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import {
  AccessService,
  asAccountId,
  asJobId,
  asPersonId,
  consentFingerprint,
  connectionFingerprint,
  CredentialStore,
  fingerprintOf,
  letterName,
  mostThatWent,
  type LastLook,
  NewPersonFolders,
  RecordCheck,
  KeptBackReminders,
  RemindersWait,
  RequestReadModel,
  RunRecords,
  Secret,
  Sendings,
  storeMailTest,
  type Actor,
  type MailSettings,
  type SaidOfEach,
  type SendId,
  type StoredSending,
  type UpstreamGateway,
  type WaitingLetter,
  type WhatWasShown,
} from '@unlisted/core';
import { openRepositories, SystemClock } from '../../../../apps/server/src/compose.js';
import { AesGcmSecretBox } from '../../../../apps/server/src/infrastructure/aes-gcm-secret-box.js';
import { NodeTextHash } from '../../../../apps/server/src/infrastructure/node-text-hash.js';
import { openDatabase, type SqliteAppDatabase } from '../../../db/src/index.js';
import { seedAccounts } from '../../../db/src/test-support.js';
import { DiskPersonFolders, NodeTimers } from '../../../jobs/src/index.js';
import { expect, vi } from 'vitest';
import { nobodyIsTold } from '../nobody-is-told.js';
import { RecordingLogger } from '../recording-logger.js';
import type { SendingProcess } from './sending-in-own-process.test-helper.js';

/** Zoë, whose letters are approved here and sent by other processes, which end. All data is synthetic. */
export const PASSWORD = 'synthetic-app-password';
const KEY = Buffer.from('made-up-secret-of-32-characters!');
const owner: Actor = { accountId: asAccountId(randomUUID()), role: 'user' };
const admin: Actor = { accountId: asAccountId(randomUUID()), role: 'admin' };
const PROFILE = { name: 'Zoë Example', email: 'zoe@example.org', place: 'australia' };

/** What this needs of a `ChildProcess`. */
export interface StartedProcess extends EventEmitter {
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  readonly exitCode: number | null;
  readonly signalCode: string | null;
  readonly killed: boolean;
  kill(signal: 'SIGKILL' | 'SIGTERM'): boolean;
}

export interface Needs {
  readonly folder: string;
  readonly databaseUrl: string;
  readonly mail: MailSettings;
  /** Puts letters that wait into the folder of the person, as the tool would have written them. */
  readonly write: (home: string) => void;
  /** What the tool has in this folder. */
  readonly readRecord: (home: string) => ReturnType<UpstreamGateway['readRecord']>;
  /** What the mail server has now, in the order in which it came. */
  readonly delivered: () => readonly Pick<WaitingLetter, 'to' | 'text'>[];
  readonly settings?: Readonly<Record<string, string>>;
  readonly deliverTo?: string;
  /** Starts a process that does the jobs. Only the tests themselves may start one. */
  readonly start: (given: SendingProcess) => StartedProcess;
}

export interface Across {
  /** The person types the password of the mailbox in again, and its test passes. */
  readonly connect: () => Promise<void>;
  readonly approve: (setAside?: number) => Promise<SendId | string>;
  /** What came of each letter of the last approval. */
  readonly last: () => Promise<StoredSending>;
  /** Until no job is left, or until the process has ended: by `end`, or because the test stopped it. */
  readonly runUntil: (end?: SendingProcess['end']) => Promise<'ended' | 'stopped' | 'done'>;
  /** What an admin and time do after a process was cut off. */
  readonly recover: () => Promise<void>;
  /**
   * Fails when the database says of a letter what the mail server does not bear out, or when more of those in
   * doubt went than the page would say can have gone.
   */
  readonly compare: () => Promise<{ readonly gone: number; readonly inDoubt: number }>;
  /** How many of those in doubt can have gone at most, as the page says it. */
  readonly atMost: () => Promise<number | undefined>;
  /** The person says the truth about each letter in doubt, and lets the rest go. Then all is compared. */
  readonly finish: () => Promise<void>;
  readonly steps: () => readonly string[];
  readonly output: () => string;
  readonly waiting: () => Promise<readonly WaitingLetter[]>;
  /** The owner presses "Check now". */
  readonly look: () => Promise<void>;
  /** What the app knows of the replies, and what it told the owner of them. */
  readonly answers: () => Promise<{
    readonly replies: readonly string[];
    readonly told: readonly string[];
    readonly look: LastLook | undefined;
  }>;
  /** The folder of the person. */
  readonly home: string;
  readonly close: () => Promise<void>;
}

export async function across(needs: Needs): Promise<Across> {
  const { databaseUrl, folder, start } = needs;
  const [clock, timers, logger, hash] = [
    new SystemClock(),
    new NodeTimers(),
    new RecordingLogger(),
    new NodeTextHash(),
  ];
  const [dataRoot, notes] = [join(folder, 'data'), join(folder, 'notes')];
  mkdirSync(dataRoot, { recursive: true, mode: 0o755 });
  const options = { url: databaseUrl, clock, timers, logger, appVersion: '0.0.0-test' };
  const repositories = await openRepositories(options);
  await addAccounts(options);
  const {
    credentialRepository,
    folderDetails,
    jobRepository: jobs,
    people,
    requests,
  } = repositories;
  const { sendings } = repositories;
  const zoe = asPersonId(randomUUID());
  await people.add({
    ...{ id: zoe, owner: owner.accountId, displayName: 'Zoë', profile: PROFILE },
    ...{ startingSet: 'all', workContacts: true, reviewMode: 'every_batch' },
    consent: { givenBy: owner.accountId, givenAt: clock.now(), givenFor: 'self', wording: 'Yes' },
  });
  const folders = new DiskPersonFolders({
    ...{ dataRoot, people: repositories.knownPeople, userId: process.geteuid?.() },
  });
  await folders.setUp();
  await new NewPersonFolders(people, folders, logger).makeMissing();
  const home = await folders.open(zoe);
  needs.write(home);

  const ids = { newId: randomUUID };
  const store = new CredentialStore(credentialRepository, new AesGcmSecretBox(KEY), ids);
  const connect: Across['connect'] = async () => {
    const saved = { personId: zoe, kind: 'smtp', preset: undefined, settings: { ...needs.mail } };
    const { mailbox } = await store.saveOnlyMailbox({ ...saved, secret: new Secret(PASSWORD) });
    // It passed its test. That job has tests of its own.
    const { sealedSecret = '' } =
      (await credentialRepository.findMailConnection(zoe, mailbox.id)) ?? {};
    const passed = storeMailTest({ state: 'passed', refused: 0 }, clock.now());
    expect(await credentialRepository.recordMailTest(zoe, mailbox.id, sealedSecret, passed)).toBe(
      true,
    );
  };
  await connect();
  const access = new AccessService(repositories.accessRepository);
  const remindersWait = new RemindersWait({ looks: repositories.looks, mailboxes: store });
  const keptBackReminders = new KeptBackReminders({ repository: requests, logger });
  const service = new Sendings({
    keptBackReminders,
    ...{ access, people, remindersWait, mailboxes: store, requests, sendings, hash, clock, ids },
  });
  const gateway = { readRecord: () => needs.readRecord(home) };
  const readModel = new RequestReadModel({
    ...{ gateway, repository: requests, sendings, jobs, clock, logger },
  });
  const check = new RecordCheck({
    ...{ gateway, repository: requests, readModel, jobs: repositories.openJobs, folderDetails },
    ...{ runs: new RunRecords(), logger, clock, ids, holds: nobodyIsTold },
  });
  /** An admin says it. The first time, the app knows nothing about the folder. */
  const useWhatIsThere = async (): Promise<void> => {
    const look = await check.look(admin, zoe);
    if (!look.ok) throw new Error(`The admin cannot look: ${look.reason}`);
    if (look.problem === undefined) return;
    expect(await check.useWhatIsThere(admin, zoe, look.fingerprint)).toEqual({ ok: true });
  };
  await useWhatIsThere();
  await folderDetails.noteVersion(zoe, 1);

  const written: string[] = [];
  const running = new Set<StartedProcess>();
  const startOne = (end?: SendingProcess['end'], more: Needs['settings'] = {}): StartedProcess => {
    const child = start({
      settings: {
        BASE_URL: 'http://localhost:3000',
        ...{ DATA_ROOT: dataRoot, DATABASE_URL: databaseUrl, SECRET_KEY: KEY.toString('base64') },
        ...needs.settings,
        ...more,
      },
      ...(needs.deliverTo === undefined ? {} : { deliverTo: needs.deliverTo }),
      mailServers: (['sending', 'reading'] as const).map((use) => {
        const { host, port } = needs.mail[use];
        return { host, port, use };
      }),
      notes,
      ...(end === undefined ? {} : { end }),
    });
    running.add(child);
    for (const stream of [child.stdout, child.stderr]) {
      stream?.on('data', (text: Buffer) => written.push(text.toString()));
    }
    return child;
  };
  const isOver = (child: StartedProcess): boolean =>
    child.exitCode !== null || child.signalCode !== null;
  const stopOne = async (child: StartedProcess): Promise<void> => {
    if (!isOver(child)) {
      const over = once(child, 'exit');
      child.kill('SIGTERM');
      await over;
    }
    running.delete(child);
  };
  const { openJobs } = repositories;
  const steps = (): readonly string[] =>
    existsSync(notes)
      ? readFileSync(notes, 'utf8')
          .split('\n')
          .filter((line) => line !== '')
      : [];

  const untilNoJob = (child: StartedProcess): Promise<void> =>
    vi.waitFor(
      async () => {
        if (isOver(child)) return;
        expect(await openJobs.hasOpenJobs(zoe), written.join('')).toBe(false);
      },
      { timeout: 90_000, interval: 20 },
    );
  const runUntil: Across['runUntil'] = async (end) => {
    const child = startOne(end);
    await untilNoJob(child);
    // One that is told to stop can have saved the end of its job before it is gone.
    const hasEnded = end !== undefined && steps().some((step) => step.startsWith('ends '));
    if (hasEnded && !isOver(child)) await once(child, 'exit');
    if (!hasEnded && child.killed) {
      if (!isOver(child)) await once(child, 'exit');
      return 'stopped';
    }
    if (!hasEnded && isOver(child)) throw new Error(`It ended by itself: ${written.join('')}`);
    await stopOne(child);
    return hasEnded ? 'ended' : 'done';
  };

  const page = async (setAside = 0): Promise<WhatWasShown> => {
    const [person, stored] = [await people.find(zoe), await requests.load(zoe)];
    const [mailbox] = await store.listMailConnections(zoe);
    if (person?.consent === undefined || stored === undefined) throw new Error('No Zoë');
    if (mailbox === undefined) throw new Error('No mailbox');
    const shown = stored.waiting.map(({ followUp, ref, ...letter }) => ({
      ref,
      ...(followUp === undefined ? {} : { followUp }),
      fingerprint: fingerprintOf(
        { ref, ...(followUp === undefined ? {} : { followUp }), ...letter },
        hash,
      ),
    }));
    // From the end, where the first letters are.
    const count = shown.length - setAside;
    return {
      ...{ listVersion: stored.lettersVersion, profileVersion: person.profileVersion },
      ...{ letters: shown.slice(0, count), setAside: shown.slice(count) },
      consent: consentFingerprint(person.consent, hash),
      mailbox: connectionFingerprint(mailbox, hash) ?? '',
      sendAllTheSame: false,
    };
  };
  const approve: Across['approve'] = async (setAside) => {
    const answer = await service.approve(owner, zoe, await page(setAside));
    return answer.ok ? answer.sendId : answer.reason;
  };
  const last = async (): Promise<StoredSending> => {
    const found = await sendings.findLast(zoe);
    if (found === undefined) throw new Error('Nothing was approved');
    return found;
  };
  const waiting = async (): Promise<readonly WaitingLetter[]> =>
    (await needs.readRecord(home)).waiting;

  const recover = async (): Promise<void> => {
    // The app that is back takes two minutes for that.
    for (const job of await jobs.listRunning()) {
      expect(await jobs.failAbandoned(job, clock.now(), 'cut-off')).toBe(true);
    }
    // A stop can come before the job has begun. It then still waits.
    if (await openJobs.hasOpenJobs(zoe)) return;
    // Before anybody has looked at what the tool has noted.
    if ((await sendings.findLast(zoe)) !== undefined) await compareMost();
    await useWhatIsThere();
  };

  const look: Across['look'] = async () => {
    await people.noteSetUpFinished(zoe);
    await jobs.add({
      ...{ id: asJobId(randomUUID()), personId: zoe, kind: 'read_replies', arguments: {} },
      ...{ requestedBy: owner.accountId, createdAt: clock.now() },
    });
  };
  const answers: Across['answers'] = async () => {
    const { replies } = repositories;
    const found = await Promise.all(
      (await replies.list(zoe)).replies.map(({ id }) => replies.find(zoe, id)),
    );
    const wanted = { onlyUnread: false, after: undefined, atMost: 50 };
    const { messages } = (await repositories.events.list(owner.accountId, [zoe], wanted)) ?? {
      messages: [],
    };
    return {
      replies: found
        .map((reply) => {
          const { content = 'gone', kind, ref } = reply ?? {};
          const text = typeof content === 'string' ? content : content.text;
          return `${String(ref)} ${String(kind)}: ${text}`;
        })
        .sort(),
      told: messages
        .flatMap(({ kind, payload }) =>
          Object.entries(payload).flatMap(([what, refs]) =>
            // Not for the event that the work of the person is on hold, which is about no request.
            Array.isArray(refs) ? refs.map((ref) => `${kind} ${what} ${String(ref)}`) : [],
          ),
        )
        .sort(),
      look: await repositories.looks.find(zoe),
    };
  };

  /** Of everything that was ever shown here, by its name. */
  const known = new Map<string, WaitingLetter>();
  const learn = async (): Promise<void> => {
    for (const letter of await waiting()) known.set(letterName(letter), letter);
  };
  await learn();
  const isGone = (letter: WaitingLetter): boolean =>
    needs.delivered().some(({ text, to }) => to === letter.to && text === letter.text);
  const atMost: Across['atMost'] = async () => mostThatWent(await last());
  const compareMost = async (): Promise<void> => {
    const open = (await last()).letters.filter(({ state }) => state === 'open');
    const gone = open.filter((letter) => {
      const its = known.get(letterName(letter));
      return its !== undefined && isGone(its);
    });
    expect(await atMost()).toBeGreaterThanOrEqual(gone.length);
    expect(await atMost()).toBeLessThanOrEqual(open.length);
  };
  const compare: Across['compare'] = async () => {
    await compareMost();
    const inDoubt = await sendings.listInDoubt(zoe);
    const { letters } = await last();
    for (const { state, ...letter } of letters) {
      const its = known.get(letterName(letter));
      if (its === undefined) throw new Error('Nobody was shown this letter');
      const what = [letterName(letter), state, isGone(its) ? 'gone' : 'not gone'];
      if (isGone(its)) expect(['went', 'open'], String(what)).toContain(state);
      else expect(['waits', 'open', 'set-aside'], String(what)).toContain(state);
    }
    // They went in the order in which the page lists them, so those that can have gone come first there.
    const places = letters.map((letter) => {
      const its = known.get(letterName(letter));
      return needs.delivered().findIndex(({ text, to }) => to === its?.to && text === its.text);
    });
    const went = places.filter((place) => place >= 0);
    expect(went).toEqual([...went].sort((a, b) => a - b));
    return { gone: needs.delivered().length, inDoubt: inDoubt.length };
  };

  /** One process does all the jobs that are left. */
  const finish: Across['finish'] = async () => {
    // With room for all of them, as on another day.
    const child = startOne(undefined, { LETTERS_A_DAY: '50' });
    try {
      await finishWith(child);
      if (isOver(child)) throw new Error('It ended by itself');
    } finally {
      await stopOne(child);
    }
  };
  const finishWith = async (child: StartedProcess): Promise<void> => {
    const { letters } = await last();
    const leftOut = letters.filter(({ part }) => part === 'set-aside').map(letterName);
    const inDoubt = await sendings.listInDoubt(zoe);
    if (inDoubt.length > 0) expect(await approve()).toBe('open-question');
    const [first] = inDoubt;
    if (first !== undefined) {
      const wentAll = inDoubt.filter((letter) => {
        const its = known.get(letterName(letter));
        if (its === undefined) throw new Error('Nobody was shown this letter');
        return isGone(its);
      });
      const others = inDoubt.filter((letter) => !wentAll.includes(letter));
      const answer = async (about: SaidOfEach): Promise<void> => {
        const said = { sendId: first.sendId, about };
        // A second window says the same at the same moment.
        const both = await Promise.all([1, 2].map(() => service.answerList(owner, zoe, said)));
        expect(both).toContainEqual({ ok: true });
        expect(both).toContainEqual({ ok: false, reason: 'look-again' });
      };
      if (needs.delivered().length % 2 === 0) {
        await answer({ went: wentAll, 'did-not-go': others, 'cannot-tell': [] });
      } else {
        // They cannot tell, and then choose in the second list what counts, as it was.
        await answer({ went: [], 'did-not-go': [], 'cannot-tell': inDoubt });
        expect(await approve()).toBe('open-question');
        await answer({ 'send-again': others, 'count-as-sent': wentAll });
      }
    }
    await untilNoJob(child);
    expect(await sendings.listInDoubt(zoe)).toEqual([]);
    // "Use what is there" makes the app forget which details the tool has, and this brings them there.
    await jobs.add({
      ...{ id: asJobId(randomUUID()), personId: zoe, kind: 'update_profile', arguments: {} },
      ...{ requestedBy: owner.accountId, createdAt: clock.now() },
    });
    await untilNoJob(child);
    await learn();
    const still = await waiting();
    const setAside = still.filter((letter) => leftOut.includes(letterName(letter))).length;
    if (still.length > setAside) {
      const answer = await approve(setAside);
      await untilNoJob(child);
      expect([answer, (await last()).ended]).toEqual([
        expect.stringMatching(/^[0-9a-f-]{36}$/),
        expect.not.objectContaining({ stopped: expect.anything() as unknown }),
      ]);
    }
    // Each company has its letter once, whatever happened in between, and the database has each once.
    const { sent = [] } = (await requests.load(zoe)) ?? {};
    const wanted = [...known.values()].filter((each) => !leftOut.includes(letterName(each)));
    const byAddress = (letters: readonly { readonly to: string }[]): readonly string[] =>
      letters.map(({ to }) => to).sort();
    expect(byAddress(needs.delivered())).toEqual(byAddress(wanted));
    for (const { followUp, ref, text } of wanted) {
      const its = sent.filter((each) => each.ref === ref && each.followUp === followUp);
      expect(its.map((each) => each.text)).toEqual([text]);
    }
  };

  return {
    connect,
    ...{ answers, approve, atMost, compare, finish, home, last, look, recover, runUntil, waiting },
    steps,
    output: () => written.join(''),
    close: async () => {
      for (const child of running) if (!isOver(child)) child.kill('SIGKILL');
      await repositories.close();
    },
  };
}

async function addAccounts(options: Parameters<typeof openDatabase>[0]): Promise<void> {
  // The two databases have the same tables, so the SQLite types describe the Postgres ones too.
  const { db, schema, close } = (await openDatabase(options)) as SqliteAppDatabase;
  await db.insert(schema.account).values(seedAccounts([owner.accountId, admin.accountId]));
  await close();
}
