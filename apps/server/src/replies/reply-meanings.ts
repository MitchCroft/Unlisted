import { isDeepStrictEqual } from 'node:util';
import {
  OneAtATime,
  asAuditEntryId,
  fingerprintOf,
  isDecline,
  isRequestOpen,
  letterName,
  nameInJob,
  whatToAct,
  whyNoAnswer,
  whyNoLongerHandled,
  withoutKeptBack,
  type AccessService,
  type Actor,
  type CanSayMeaning,
  type Clock,
  type IdGenerator,
  type Job,
  type JobArguments,
  type JobRepository,
  type JobToQueue,
  type KeptBackReminders,
  type KnownRequest,
  type MeaningResult,
  type MeaningToSave,
  type MeaningWord,
  type PersonId,
  type Refused,
  type Replies,
  type ReplyId,
  type RequestRepository,
  type RunAnswer,
  type SendingRepository,
  type ShownReply,
  type TextHash,
  type Unreadable,
  type WaitingLetter,
  type NoLongerHandled,
  type WhyNoAnswer,
} from '@unlisted/core';
import type { HistoryLine } from '@unlisted/upstream-adapter';
import { isOpen, runAnswer } from '../requests/run-answer.js';
import type { JobStarts } from '../worker/job-starts.js';

export interface ReplyMeaningsParts {
  readonly access: Pick<AccessService, 'authorise'>;
  readonly replies: Pick<Replies, 'find'>;
  readonly requests: Pick<RequestRepository, 'load'>;
  readonly keptBackReminders: Pick<KeptBackReminders, 'of'>;
  readonly sendings: Pick<SendingRepository, 'sayMeaning'>;
  readonly jobs: Pick<JobRepository, 'find' | 'listNewest'>;
  readonly jobStarts: Pick<JobStarts, 'add'>;
  readonly readHistoryLine: (line: string) => Pick<HistoryLine, 'toldThem'>;
  readonly hash: TextHash;
  readonly clock: Clock;
  readonly ids: IdGenerator;
}

interface Said {
  readonly ok: true;
  readonly reply: ShownReply;
  readonly run?: RunAnswer;
  readonly noAnswerBecause?: WhyNoAnswer;
}
export type SayMeaningResult =
  | Said
  | Refused
  | Unreadable
  | {
      readonly ok: false;
      readonly reason:
        | 'no-such-reply'
        | 'only-the-owner'
        | 'changed-since'
        | 'letters-on-their-way'
        | 'open-question'
        | 'still-telling';
    }
  | { readonly ok: false; readonly reason: 'too-often'; readonly seconds: number };

/** An answer about which whoever asks can say something, as all of it is at this moment. */
interface Sayable {
  readonly reply: ShownReply;
  readonly request: KnownRequest;
  /** Those of its request that a page shows. */
  readonly waiting: readonly WaitingLetter[];
  readonly lettersVersion: string;
  readonly mark: string;
  readonly noAnswerBecause: WhyNoAnswer | undefined;
  readonly noLongerHandled: NoLongerHandled | undefined;
  /** The answer that declines waits, and no job is about to take it out. */
  readonly declineStays: boolean;
}

const MOST_RUNS = 100;
const CHANGED_SINCE = { ok: false, reason: 'changed-since' } as const;
const ONLY_THE_OWNER = { ok: false, reason: 'only-the-owner' } as const;

type NotSaid = Exclude<MeaningResult, 'said' | 'same'>;
/** What a page is told for each way in which nothing was saved. */
const NOT_SAID = {
  'no-such-reply': 'no-such-reply',
  'is-clear': 'changed-since',
  'newer-answer': 'changed-since',
  'look-again': 'changed-since',
  'on-their-way': 'letters-on-their-way',
  'open-question': 'open-question',
  'still-telling': 'still-telling',
} as const satisfies Readonly<Record<Exclude<NotSaid, 'no-such-person'>, string>>;
const isNotSaid = (reason: string): reason is keyof typeof NOT_SAID =>
  Object.hasOwn(NOT_SAID, reason);

function notSaid(reason: NotSaid | Refused['reason']): SayMeaningResult {
  if (isNotSaid(reason)) return { ok: false, reason: NOT_SAID[reason] };
  return { ok: false, reason: reason === 'no-such-person' ? 'no_such_person' : reason };
}

/**
 * Somebody says what an answer of a company means, where the app cannot tell (#523). It counts for this one
 * answer of this one request: nothing is matched with it, and the removal tool learns no word of it.
 *
 * Who may do it is asked first, and whoever may not read the answer is told nothing else.
 */
export class ReplyMeanings {
  /** So that a double press says it once. */
  private readonly turns = new OneAtATime<PersonId>();

  constructor(private readonly parts: ReplyMeaningsParts) {}

  /** What the page needs to offer it. Undefined when whoever asks can say nothing about this one. */
  async canSay(
    actor: Actor,
    personId: PersonId,
    reply: ShownReply,
  ): Promise<CanSayMeaning | undefined> {
    const isOwner = await this.isOwner(actor, personId);
    if (isOwner === undefined || !canRead(reply, isOwner)) return undefined;
    const sayable = await this.sayable(personId, reply);
    if (sayable === undefined) return undefined;
    const { mark, noAnswerBecause, noLongerHandled, waiting } = sayable;
    return {
      mark,
      takesOut: waiting.map(({ brokerName: company, followUp, kind, ref }) => ({
        ...{ ref, company, kind },
        ...(followUp === undefined ? {} : { followUp }),
      })),
      ...(noAnswerBecause === undefined ? {} : { noAnswerBecause }),
      ...(noLongerHandled === undefined ? {} : { noLongerHandled }),
    };
  }

  /** `seen` is the mark that the page got with the answer. */
  async say(
    actor: Actor,
    personId: PersonId,
    id: ReplyId,
    meaning: MeaningWord,
    seen: string,
  ): Promise<SayMeaningResult> {
    const decision = await this.parts.access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return { ok: false, reason: decision.reason };
    const isOwner = decision.via === 'owner';
    return this.turns.run(personId, async () => {
      const found = await this.parts.replies.find(actor, personId, id);
      if (!found.ok) return found;
      if (!canRead(found.reply, isOwner)) return ONLY_THE_OWNER;
      const sayable = await this.sayable(personId, found.reply);
      if (sayable === undefined) return CHANGED_SINCE;
      if (sayable.mark !== seen) return this.saidBefore(personId, sayable, meaning);
      // To leave a letter out is part of deciding what goes, and that is for the owner alone.
      if (sayable.waiting.length > 0 && !isOwner) return ONLY_THE_OWNER;
      // There is nothing to take back.
      if (meaning === 'not-sure' && wordOf(found.reply) === undefined) return CHANGED_SINCE;
      return this.sayAlone(actor, personId, sayable, meaning);
    });
  }

  private async sayAlone(
    actor: Actor,
    personId: PersonId,
    sayable: Sayable,
    meaning: MeaningWord,
  ): Promise<SayMeaningResult> {
    const { clock, ids, jobStarts, jobs, replies, sendings } = this.parts;
    const { lettersVersion, reply, request } = sayable;
    const before = wordOf(reply);
    const about = this.actFor(sayable, meaning);
    // A job that writes the answer does nothing while something else counts, and can be over before this is saved.
    // So one from before is enough only when the same is said again. Otherwise another one comes last in the queue.
    const canBeOld = about?.action !== 'decline-details' || before === meaning;
    const again = about && canBeOld ? await this.openRun(personId, about) : undefined;
    const isThere = meaning === 'details' && sayable.declineStays;
    const said: MeaningToSave = {
      ...{ replyId: reply.id, ref: request.ref, meaning, by: actor.accountId, at: clock.now() },
      seen: { meaning: before, text: textOf(reply), listVersion: lettersVersion },
    };
    const save = (job?: JobToQueue): Promise<MeaningResult> =>
      sendings.sayMeaning(
        personId,
        about === undefined || job === undefined ? said : { ...said, act: { about, job } },
        {
          id: asAuditEntryId(ids.newId()),
          personId,
          accountId: actor.accountId,
          action: 'answer-meaning-said',
          details: { request: request.ref, before: before ?? 'nobody-said', now: meaning },
        },
      );

    let run = again;
    if (about === undefined || again !== undefined || isThere) {
      const result = await save();
      if (result !== 'said' && result !== 'same') return notSaid(result);
    } else {
      const started = await jobStarts.add<NotSaid>(actor, personId, 'act', about, async (job) => {
        const result = await save(job);
        return result === 'said' || result === 'same' ? undefined : result;
      });
      if (!started.queued) {
        return started.reason === 'too-often'
          ? { ok: false, reason: 'too-often', seconds: started.seconds }
          : notSaid(started.reason);
      }
      const job = await jobs.find(personId, started.jobId);
      run = job && runAnswer(job);
    }
    const now = await replies.find(actor, personId, reply.id);
    if (!now.ok) return now;
    const { noAnswerBecause } = sayable;
    return {
      ok: true,
      reply: now.reply,
      ...(run === undefined ? {} : { run }),
      ...(meaning === 'details' && noAnswerBecause !== undefined ? { noAnswerBecause } : {}),
    };
  }

  /** What the removal tool has to do for it, if anything. */
  private actFor(
    { noAnswerBecause, reply, request, waiting }: Sayable,
    meaning: MeaningWord,
  ): JobArguments | undefined {
    if (meaning === 'details') {
      // Also when one waits that is about to be taken out, by what somebody said before. The job looks, and has
      // it written only when it is not there.
      return noAnswerBecause !== undefined
        ? undefined
        : { action: 'decline-details', letters: [request.ref], reply: reply.id };
    }
    // Once nobody is sure any more, only the answer that came of it has to go. A reminder may come then.
    const out = meaning === 'not-sure' ? waiting.filter(isDecline) : waiting;
    if (out.length === 0) return undefined;
    return whatToAct(
      'set-aside',
      out.map((letter) => ({
        ref: letter.ref,
        ...(letter.followUp === undefined ? {} : { followUp: letter.followUp }),
        fingerprint: this.printOf(letter),
      })),
    );
  }

  /**
   * The page shows something from before. If somebody has said the same by now, it was most likely this very
   * press, and there is nothing to say again.
   */
  private async saidBefore(
    personId: PersonId,
    sayable: Sayable,
    meaning: MeaningWord,
  ): Promise<SayMeaningResult> {
    const { noAnswerBecause, reply, request } = sayable;
    if (wordOf(reply) !== meaning) return CHANGED_SINCE;
    const runs = await this.parts.jobs.listNewest(personId, MOST_RUNS);
    const job = runs.find(
      ({ arguments: { action, letters }, kind, ...its }) =>
        kind === 'act' &&
        isOpen(its) &&
        action === (meaning === 'details' ? 'decline-details' : 'set-aside') &&
        letters?.every((name) => name.split(':', 1)[0] === request.ref) === true,
    );
    return {
      ok: true,
      reply,
      ...(job === undefined ? {} : { run: runAnswer(job) }),
      ...(meaning === 'details' && noAnswerBecause !== undefined ? { noAnswerBecause } : {}),
    };
  }

  private async openRun(personId: PersonId, about: JobArguments): Promise<RunAnswer | undefined> {
    const isIt = (each: Job): boolean => isDeepStrictEqual({ ...each.arguments }, { ...about });
    const undoes = (each: Job): boolean =>
      about.action === 'decline-details' &&
      takenOutBy(each).some((name) => about.letters?.some((ref) => isDeclineOf(ref, name)));
    const job = (await this.parts.jobs.listNewest(personId, MOST_RUNS)).find(
      (each) => each.kind === 'act' && each.state === 'queued' && (isIt(each) || undoes(each)),
    );
    return job && isIt(job) ? runAnswer(job) : undefined;
  }

  /** The letters that a job takes out which has not ended. */
  private async leaving(personId: PersonId): Promise<readonly string[]> {
    return (await this.parts.jobs.listNewest(personId, MOST_RUNS))
      .filter(isOpen)
      .flatMap(takenOutBy);
  }

  /** Undefined when nobody can say anything about it, or not any more. */
  private async sayable(personId: PersonId, reply: ShownReply): Promise<Sayable | undefined> {
    const { hash, keptBackReminders, readHistoryLine, requests } = this.parts;
    const keptBack = await keptBackReminders.of(personId);
    const last = keptBack.answers?.get(reply.ref);
    if (last?.id !== reply.id || last.isClear) return undefined;
    const stored = await requests.load(personId);
    const request = stored?.requests.find(({ ref }) => ref === reply.ref);
    if (stored === undefined || request === undefined || !isRequestOpen(request)) return undefined;
    // What waits for it is not known in full, so nobody can be shown what is taken out.
    if (stored.damaged.waiting.some(({ ref }) => ref === undefined || ref === reply.ref)) {
      return undefined;
    }
    const all = stored.waiting.filter(({ ref }) => ref === reply.ref);
    const waiting = withoutKeptBack(all, keptBack);
    // A first letter that waits is for a request that begins again.
    if (waiting.some(({ followUp }) => followUp === undefined)) return undefined;
    const leaving = waiting.length === 0 ? [] : await this.leaving(personId);
    const staying = waiting.filter((letter) => !leaving.includes(nameInJob(letter)));
    const went = request.log.some((line) => readHistoryLine(line).toldThem === 'asks-for-more');
    const noLongerHandled = whyNoLongerHandled({
      ...request,
      ...(stored.notCovered?.has(reply.ref) === true ? { notCovered: true } : {}),
    });
    const isDeclining = waiting.some(isDecline);
    // What waits for a company that is left out still goes.
    const nothingGoes =
      noLongerHandled !== undefined && !(noLongerHandled === 'left-out' && isDeclining);
    return {
      ...{ reply, request, waiting, lettersVersion: stored.lettersVersion, noLongerHandled },
      noAnswerBecause: nothingGoes
        ? 'nothing-goes'
        : isDeclining
          ? undefined
          : went
            ? 'went-before'
            : whyNoAnswer(request, staying),
      declineStays: staying.some(isDecline),
      mark: markOfAnswer(reply, request, waiting, hash),
    };
  }

  private printOf(letter: WaitingLetter): string {
    return fingerprintOf(letter, this.parts.hash);
  }

  /** Undefined for whoever may not decide anything. */
  private async isOwner(actor: Actor, personId: PersonId): Promise<boolean | undefined> {
    const decision = await this.parts.access.authorise(actor, personId, 'manage');
    return decision.allowed ? decision.via === 'owner' : undefined;
  }
}

/** As `JobArguments.letters` has them. */
const takenOutBy = ({ arguments: { action, letters }, kind }: Job): readonly string[] =>
  kind === 'act' && action === 'set-aside' ? (letters ?? []) : [];
const isDeclineOf = (ref: string, name: string): boolean => {
  const [its, followUp] = name.split(':');
  return its === ref && isDecline(followUp === undefined ? {} : { followUp });
};

/** Of all that a page shows before somebody says something. It changes as soon as any of that does. */
export const markOfAnswer = (
  reply: Pick<ShownReply, 'id' | 'content' | 'said'>,
  { state }: Pick<KnownRequest, 'state'>,
  waiting: readonly WaitingLetter[],
  hash: TextHash,
): string =>
  hash.sha256(
    JSON.stringify([
      reply.id,
      textOf(reply) ?? null,
      wordOf(reply) ?? null,
      state,
      waiting.map((letter) => [letterName(letter), fingerprintOf(letter, hash)]),
    ]),
  );

/** Where the app has no text, the owner can read it in their mailbox. Nobody knows that of somebody else. */
const canRead = ({ content }: ShownReply, isOwner: boolean): boolean =>
  typeof content === 'object' || (isOwner && content !== 'for-owner-only');
const textOf = ({ content }: Pick<ShownReply, 'content'>): string | undefined =>
  typeof content === 'object' ? content.text : undefined;
const wordOf = ({ said }: Pick<ShownReply, 'said'>): MeaningWord | undefined =>
  typeof said === 'object' ? said.meaning : undefined;
