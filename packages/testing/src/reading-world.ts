import {
  AfterJobs,
  CredentialReader,
  ReadReplies,
  ReplyKeeper,
  StoredMailboxesToLookInto,
  UnclearMail,
  UpToDate,
  asJobId,
  type FoundMail,
  type Happened,
  type Job,
  type JobHold,
  type JobResult,
  type ReadRepliesParts,
  type Reply,
  type RequestRef,
} from '@unlisted/core';
import { FakeReplyRepository } from './fake-reply-repository.js';
import { FakeReplyTextReader } from './fake-reply-text-reader.js';
import { FakeTimers } from './fake-timers.js';
import { EVERY_BROKER } from './fake-upstream-gateway.js';
import type { KillSteps } from './kill-steps.js';
import { HELD } from './never-stops.js';
import { sendJob, type SendJob } from './send-job-world.js';
import { box, NOW, zoe } from './sending-world.js';
import { testHash } from './test-hash.js';

/** Helpers for the tests of the job that looks for replies. All data is synthetic. */

export const SUBJECT = 'marker: your order of 12 December';

export interface ReadingWorld extends SendJob {
  /** The requests of Zoë. Their letters have gone. */
  readonly refs: readonly RequestRef[];
  readonly replies: FakeReplyRepository;
  readonly reader: FakeReplyTextReader;
  /** What people were told, once for each job and kind, as `Events` has it. */
  readonly told: readonly string[];
  /** How often the mailbox had to be connected again. */
  readonly refused: () => number;
  /** A company writes this. The tool takes it to mean `kind`, and the text program finds `mail`. */
  readonly receive: (ref: RequestRef, kind: string, mail: Partial<FoundMail>) => string;
  /** One look, in an app that has just started and ends after it, or at one of `steps`. */
  readonly look: (options?: LookOptions) => Promise<JobResult | undefined>;
  /** The app starts, and tells what is left to tell. */
  readonly restart: () => Promise<void>;
  readonly stored: () => Promise<readonly Reply[]>;
}

export interface LookOptions {
  readonly hold?: JobHold;
  readonly parts?: Partial<ReadRepliesParts>;
  readonly steps?: KillSteps;
}

const NEVER = new Promise<never>(() => undefined);

/** Zoë, who has set everything up, and whose letters to two companies have gone. */
export async function lettersWent(): Promise<ReadingWorld> {
  const it = await sendJob({ first: 2 });
  const { clock, gateway, ids, logger, looks, mailboxes, people, requests } = it;
  await people.noteSetUpFinished(zoe);
  const approved = await it.waiting();
  const login = {} as Parameters<typeof gateway.sendQueued>[1];
  await gateway.sendQueued(
    zoe,
    login,
    { approved, chosen: EVERY_BROKER, acceptFirstLetterWarning: true },
    HELD,
  );
  await it.readModel.rebuild(zoe);

  const [replies, reader] = [new FakeReplyRepository([zoe]), new FakeReplyTextReader()];
  const told = new Map<string, string>();
  let [refused, jobs, mails] = [0, 0, 0];

  const start = (steps?: KillSteps) => {
    const around = <Target extends object>(name: string, target: Target): Target =>
      steps === undefined ? target : steps.around(name, target);
    const upToDate = new UpToDate({
      ...{ readModel: it.readModel, ids, logger, timers: new FakeTimers() },
      repository: around('news', requests),
      events: around('events', {
        raise: (_person, jobId, happened) => {
          for (const each of happened) told.set(`${String(jobId)} ${each.kind}`, words(each));
          return Promise.resolve();
        },
      }),
      mailboxes: {
        needsNewConnection: () => {
          refused += 1;
          return Promise.resolve();
        },
      },
    });
    const credentials = new CredentialReader(mailboxes, box, logger);
    const parts: ReadRepliesParts = {
      ...{ clock, logger, unclearMail: new UnclearMail(clock) },
      people: around('people', people),
      gateway: around('gateway', gateway),
      reader: around('reader', reader),
      looks: around('looks', looks),
      mailboxes: around(
        'mailboxes',
        new StoredMailboxesToLookInto(mailboxes, credentials, testHash),
      ),
      keeper: around('keeper', new ReplyKeeper({ repository: replies, clock, ids, logger })),
    };
    return { parts, upToDate };
  };

  const look = async ({ hold = HELD, parts: more, steps }: LookOptions = {}) => {
    const { parts, upToDate } = start(steps);
    jobs += 1;
    const job: Job = {
      ...{
        id: asJobId(`look-${String(jobs)}`),
        personId: zoe,
        kind: 'read_replies',
        arguments: {},
      },
      ...{ state: 'running', createdAt: NOW, startedAt: clock.now(), finishedAt: undefined },
      ...{ requestedBy: undefined, exitCode: undefined, failure: undefined },
    };
    const { read_replies: handler } = new AfterJobs({
      upToDate,
      repository: requests,
      timers: new FakeTimers(),
    }).around({ read_replies: new ReadReplies({ ...parts, ...more }) });
    if (handler === undefined) throw new Error('There is no handler');
    const ended = await Promise.race([handler.run(job, hold), steps?.killed ?? NEVER]);
    return ended === 'killed' ? undefined : ended;
  };

  const receive: ReadingWorld['receive'] = (ref, kind, mail) => {
    mails += 1;
    // The names are in another order than the mail.
    const mailId = mail.mailId ?? `<${String(900 - mails)}@broker.example.org>`;
    const broker = it.gateway.brokers.find((_, index) => refs[index] === ref);
    const found = {
      ...{ withThisId: 1, outcome: 'read', ref, receivedAt: clock.now(), place: [0, mails] },
      senderAddress: broker?.email ?? '',
      content: {
        ...{ sender: 'Privacy team', subject: `Re: ${ref}`, text: `Text ${String(mails)}` },
        ...{ isCut: false, hasAttachments: false },
      },
      ...mail,
      mailId,
    } as FoundMail;
    reader.mails.set(mailId, [...(reader.mails.get(mailId) ?? []), found]);
    gateway.receive(zoe, { ref, kind }, mailId);
    return mailId;
  };
  const { requests: known } = await gateway.readRecord(zoe);
  const refs = known.map(({ ref }) => ref);
  return {
    ...it,
    ...{ refs, replies, reader, receive, look },
    refused: () => refused,
    get told() {
      return [...told.values()];
    },
    restart: async () => {
      const { upToDate } = start();
      await upToDate.bringUpToDate(zoe);
      await upToDate.tellNews();
    },
    stored: async () => {
      const { replies: list } = await replies.list(zoe);
      const all = await Promise.all(list.map(({ id }) => replies.find(zoe, id)));
      return all.filter((reply) => reply !== undefined);
    },
  };
}

const words = ({ kind, payload }: Happened): string =>
  [kind, ...Object.entries(payload).flatMap(([name, refs]) => [name, ...(refs as string[])])].join(
    ' ',
  );
