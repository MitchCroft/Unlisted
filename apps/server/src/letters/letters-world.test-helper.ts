import {
  NOTHING_KEPT_BACK,
  asRequestRef,
  mayBeSent,
  storeMailTest,
  type JobFailure,
  type KnownRequest,
  type LetterOutcome,
  type LettersToCheck,
  type LetterState,
  type RequestRef,
  type Job,
  type SendingEnd,
  type StoredSending,
  type WaitingLetter,
} from '@unlisted/core';
import { expect } from 'vitest';
import { AesGcmSecretBox } from '../infrastructure/aes-gcm-secret-box.js';
import { NodeTextHash } from '../infrastructure/node-text-hash.js';
import { ZOE, owner, world, type World } from '../people/people-world.test-helper.js';

/** Zoe, who agreed, with letters that wait, her details in the folder and a mailbox that works. All data is synthetic. */

export const at = (day: number, hour = 9): Date => new Date(Date.UTC(2026, 11, day, hour));
export const ref = (digit: string): RequestRef => asRequestRef(`req-0000000${digit}`);
/** In the text of each letter. It may be in no log and in no refusal. */
export const WORDS = 'marker-of-what-a-letter-says';

export const waits = (digit: string, more: Partial<WaitingLetter> = {}): WaitingLetter => ({
  ref: ref(digit),
  kind: 'first-letter',
  brokerName: `Company ${digit}`,
  to: `privacy@company-${digit}.example.org`,
  subject: `Privacy request ${digit}`,
  text: `Company ${digit}, please delete my data. ${WORDS}`,
  byHandOnly: false,
  ...more,
});
export const request = (digit: string, more: Partial<KnownRequest> = {}): KnownRequest => ({
  ref: ref(digit),
  brokerKey: `company-${digit}`,
  brokerName: `Company ${digit}`,
  ownPhoneCompany: false,
  state: 'draft',
  via: 'email',
  law: 'uk_gdpr',
  answer: 'not_sent',
  reminder: 'none',
  sendRefused: false,
  byHandOnly: false,
  log: ['2026-12-02  Drafted.'],
  ...more,
});

export const REMINDER = waits('3', { kind: 'reminder', followUp: 'reminder' });
export const BY_HAND = waits('4', { byHandOnly: true });
export const LETTERS = [REMINDER, waits('1'), waits('2'), BY_HAND];

type Sent = Parameters<World['requests']['addSent']>[1];

/** What the jobs have left. The letters in it are all that wait then. */
export async function store(
  { requests }: World,
  waiting: readonly WaitingLetter[],
  { changed, sent = [] }: { changed?: readonly KnownRequest[]; sent?: Sent } = {},
): Promise<void> {
  const version = (await requests.load(ZOE))?.version ?? '';
  const digits = [...new Set(waiting.map((letter) => letter.ref.slice(-1)))];
  const its = changed ?? digits.map((digit) => request(digit));
  const changes = { readAt: at(28), readFrom: undefined, removed: [], changed: its, waiting, sent };
  expect(await requests.save(ZOE, version, changes)).toBe(true);
}

/** With the key that the app in `world` has. */
const SEALED = new AesGcmSecretBox(Buffer.alloc(32, 1)).seal('a made-up password', {
  kind: 'mail-connection',
  personId: ZOE,
  connectionId: 'mailbox-1',
});
export const connect = ({ credentialRepository }: World, more: object = {}): Promise<unknown> =>
  credentialRepository.addMailConnection({
    ...{ id: 'mailbox-1', personId: ZOE, kind: 'password', preset: undefined },
    settings: {
      username: 'zoe@example.org',
      sending: { host: 'smtp.example.org', port: 465, security: 'ssl' },
      reading: { host: 'imap.example.org', port: 993, security: 'ssl' },
    },
    lastTest: storeMailTest({ state: 'passed', refused: 0 }, at(1)),
    sealedSecret: SEALED,
    ...more,
  });

const CONSENT = {
  givenBy: owner.accountId,
  givenAt: at(1),
  givenFor: 'self',
  wording: 'Yes',
} as const;

export async function ready(
  jobParts?: Parameters<typeof world>[0],
  waiting: readonly WaitingLetter[] = LETTERS,
): Promise<World> {
  const it = await world(jobParts);
  await it.addPerson(ZOE, { consent: CONSENT, startingSet: 'all' });
  await connect(it);
  await store(it, waiting);
  await it.folderDetails.noteVersion(ZOE, 1);
  return it;
}

export const url = (path: string, person: string = ZOE): string =>
  `/api/people/${person}/letters${path}`;

export async function page(it: World, who = owner): Promise<LettersToCheck> {
  const response = await it.ask(who, 'GET', url(''));
  expect(response.statusCode, response.body).toBe(200);
  return response.json<LettersToCheck>();
}

export interface Named {
  readonly ref: string;
  readonly followUp?: string;
  readonly fingerprint: string;
}
export const named = ({ ref: its, followUp, fingerprint }: Named): Named => ({
  ref: its,
  ...(followUp === undefined ? {} : { followUp }),
  fingerprint,
});

export interface Approval {
  readonly listVersion: string;
  readonly basedOn: number;
  readonly consent: string;
  readonly mailbox: string;
  readonly letters: readonly Named[];
  readonly setAside: readonly Named[];
}

/** What a page sends for "Send", with so many of the last letters set aside. */
export function approval(
  { consent, detailsVersion, letters, listVersion, mailbox }: LettersToCheck,
  setAside = 0,
): Approval {
  const all = letters.filter(({ byHandOnly }) => !byHandOnly).map(named);
  const count = all.length - setAside;
  return {
    ...{
      listVersion,
      basedOn: detailsVersion,
      consent: consent ?? 'none',
      mailbox: mailbox ?? 'none',
    },
    ...{ letters: all.slice(0, count), setAside: all.slice(count) },
  };
}

export const send = (it: World, body: object, who = owner): ReturnType<World['ask']> =>
  it.ask(who, 'POST', url('/send'), body);

export async function approve(it: World, setAside = 0): Promise<StoredSending> {
  const response = await send(it, approval(await page(it), setAside));
  expect(response.statusCode, response.body).toBe(200);
  return last(it);
}

export async function last({ sendings }: World): Promise<StoredSending> {
  const found = await sendings.findLast(ZOE);
  if (found === undefined) throw new Error('Nothing was approved');
  return found;
}

/** The next job of the person begins. */
export async function begin({ jobRepository }: World): Promise<Job> {
  const job = await jobRepository.claimNext({ mark: 'mark', startedAt: at(29), except: [] });
  if (job === undefined) throw new Error('No job waits');
  return job;
}

/** It ends, with this failure or none. */
export async function finish(
  { jobRepository }: World,
  { id }: Pick<Job, 'id'>,
  failure?: JobFailure,
): Promise<void> {
  const end = { exitCode: undefined, finishedAt: at(29, 10) };
  const how =
    failure === undefined ? ({ state: 'done' } as const) : ({ state: 'failed', failure } as const);
  expect(await jobRepository.finish({ id, mark: 'mark' }, { ...end, ...how })).toBe(true);
}

/**
 * The job of the last send begins to send, and the app is stopped. `tries` is how many letters could go then: all
 * answers and reminders, and as many first letters as the day had room for.
 */
export async function cutOffWhileSending(it: World, tries: number): Promise<StoredSending> {
  const job = await begin(it);
  const sending = await last(it);
  const now = {
    ...({ stage: 'set-aside', access: { allowed: true, via: 'owner' } } as const),
    ...{ inDoubt: [], remindersWait: false, keptBack: NOTHING_KEPT_BACK },
    ...{ folderVersion: 1, mailbox: sending.mailbox, listVersion: sending.listVersion },
    person: await it.people.find(ZOE),
    waiting: (await it.requests.load(ZOE))?.waiting ?? [],
  };
  const answer = mayBeSent(sending, now, new NodeTextHash());
  if (!answer.ok) throw new Error(`It may not be sent: ${answer.reason}`);
  const more = { jobId: job.id, at: at(29, 9), yes: answer.yes, isOneMore: false };
  expect(await it.sendings.begin(ZOE, sending.id, { ...more, tries })).toBe(true);
  await finish(it, job, 'cut-off');
  return last(it);
}

/** The job of the last send runs and ends like this. `states` are those of the letters, by their digit. */
export async function over(
  it: World,
  states: Readonly<Record<string, LetterState>>,
  { failure, ...more }: Partial<SendingEnd> & { readonly failure?: JobFailure } = {},
): Promise<StoredSending> {
  const job = await begin(it);
  const { id, letters } = await last(it);
  const outcomes = letters.flatMap(({ followUp, ref: its }): LetterOutcome[] => {
    const state = states[its.slice(-1)];
    return state === undefined
      ? []
      : [{ ref: its, ...(followUp === undefined ? {} : { followUp }), state }];
  });
  const end = { at: at(29, 10), mayHaveGone: 'none', tries: 0, isOneMore: false } as const;
  expect(await it.sendings.end(ZOE, id, { ...end, ...more, outcomes }, [])).toBe(true);
  await finish(it, job, failure ?? (more.stopped === undefined ? undefined : 'sending-stopped'));
  return last(it);
}
