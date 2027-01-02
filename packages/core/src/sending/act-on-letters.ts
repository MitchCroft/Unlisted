import type { AccessService } from '../access/authorise.js';
import { asAuditEntryId, type NewAuditEntry } from '../audit/audit-entry.js';
import { describeError } from '../errors/describe-error.js';
import type { PersonId } from '../ids.js';
import type { JobArguments } from '../jobs/job-arguments.js';
import { jobFailureOf } from '../jobs/job-failure.js';
import type { JobHandler, JobHold, JobResult } from '../jobs/job-handler.js';
import type { Job } from '../jobs/job.js';
import type { AuditRepository } from '../ports/audit-repository.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { Logger } from '../ports/logger.js';
import type { RequestRepository } from '../ports/request-repository.js';
import type { SendingRepository } from '../ports/sending-repository.js';
import type { TextHash } from '../ports/text-hash.js';
import {
  UpstreamError,
  type FormProblem,
  type LetterId,
  type ShownLetter,
  type UpstreamGateway,
  type UpstreamRecord,
  type UpstreamRequest,
} from '../ports/upstream.js';
import type { PastedAnswers } from '../replies/pasted-answers.js';
import { asReplyId } from '../replies/reply.js';
import { isDecline, whyNoAnswer } from '../replies/say-meaning.js';
import type { KeptLetter } from '../requests/request.js';
import { storedLetter } from '../requests/stored-text.js';
import { fingerprintOf, formFingerprint } from './fingerprints.js';
import { isFormOnHold, isFormWaiting } from './list-waiting-forms.js';
import { letterName, type LetterInDoubt } from './sending.js';
import type { ShownOnPage } from './sendings.js';

export interface ActOnLettersParts {
  readonly access: Pick<AccessService, 'authorise'>;
  readonly sendings: Pick<SendingRepository, 'listInDoubt' | 'isStillSaid'>;
  readonly requests: Pick<RequestRepository, 'load' | 'addSent'>;
  readonly audit: Pick<AuditRepository, 'add' | 'list'>;
  readonly gateway: Pick<UpstreamGateway, 'readRecord' | 'setAside' | 'markSent' | 'reportForm'>;
  /** What gives a pasted answer to the removal tool. */
  readonly answers: Pick<PastedAnswers, 'run'>;
  readonly hash: TextHash;
  readonly ids: IdGenerator;
  readonly logger: Logger;
}

type Action = 'set-aside' | 'mark-sent';

/** What an `act` job gets for letters and forms, as the page showed them. */
export const whatToAct = (
  action: NonNullable<JobArguments['action']>,
  shown: readonly ShownOnPage[],
): JobArguments => ({
  action,
  letters: shown.map(({ followUp, ref }) => (followUp === undefined ? ref : `${ref}:${followUp}`)),
  shown: shown.map(({ fingerprint }) => fingerprint),
});

/** Something that waits, as the removal tool has it now. */
interface Found {
  readonly id: LetterId;
  readonly shown: ShownLetter;
}

/** Those for which it was done, those that are not as they were shown, and what ended it early. */
interface Done {
  readonly done: readonly Found[];
  readonly stayed: number;
  readonly error?: unknown;
  readonly isOver: boolean;
}

/**
 * Has the removal tool set letters aside or count them as sent: the job `act`. It sends nothing.
 *
 * With `mark-sent` and no letters, it is about every letter in doubt of which the person said that it went
 * or counts as sent. `Sendings.answer` queues that.
 *
 * With `add-reply`, somebody pasted an answer. If its letter still waits here and they said that they sent
 * exactly that one, it is marked first. If that does not work, the answer goes nowhere.
 *
 * With `decline-details`, somebody said that an answer asks for an ID or more details (#523). The removal tool
 * writes its answer that declines, and that waits for a look like every letter.
 */
export class ActOnLetters implements JobHandler {
  constructor(private readonly parts: ActOnLettersParts) {}

  async run(job: Job, hold: JobHold): Promise<JobResult> {
    const { action, letters, shown } = job.arguments;
    if (action === 'mark-sent' && letters === undefined) return this.tellWhatWent(job, hold);
    if (action === 'report-form') return this.reportForm(job, hold);
    if (action === 'add-reply') return this.addAnswer(job, hold);
    if (action === 'decline-details') return this.declineDetails(job, hold);
    const isKnown = action === 'set-aside' || action === 'mark-sent';
    if (isKnown && letters !== undefined && letters.length === shown?.length) {
      return this.act(
        action,
        new Map(letters.map((name, index) => [name, shown[index]])),
        job,
        hold,
      );
    }
    return this.notClear(job);
  }

  private notClear({ id: jobId }: Job): JobResult {
    this.parts.logger.warn('A job was not done: it does not say what to do', { jobId });
    return { outcome: 'failed', failure: 'not-started' };
  }

  private async addAnswer(job: Job, hold: JobHold): Promise<JobResult> {
    const { letters, shown } = job.arguments;
    if (letters === undefined) return this.parts.answers.run(job, hold);
    const [[name], [fingerprint]] = [letters, shown ?? []];
    const isOne = letters.length === 1 && shown?.length === 1 && name !== undefined;
    if (!isOne) return this.notClear(job);
    const marked = await this.act('mark-sent', new Map([[name, fingerprint]]), job, hold);
    if (marked.outcome !== 'done') return marked;
    const { saveFirst } = marked;
    const added = await this.parts.answers.run(job, hold);
    return { ...added, ...(saveFirst === undefined ? {} : { saveFirst }) };
  }

  /** What the person says about a form, as it was on their screen. */
  private async reportForm(job: Job, hold: JobHold): Promise<JobResult> {
    const { gateway, hash, logger } = this.parts;
    const { id: jobId, personId } = job;
    const { letters, problem, shown } = job.arguments;
    const [name, fingerprint] = [letters?.[0], shown?.[0]];
    const isOne = letters?.length === 1 && shown?.length === 1;
    if (!isOne || fingerprint === undefined || problem === undefined) return this.notClear(job);
    const { requests } = await gateway.readRecord(personId);
    const form = requests.find(({ ref }) => ref === name);
    const isThere =
      form !== undefined &&
      canReport(problem, form) &&
      formFingerprint({ ref: form.ref, formText: form.formText ?? '' }, hash) === fingerprint;
    if (!isThere) return { outcome: 'failed', failure: 'letters-changed' };
    if (!(await hold.confirm())) return { outcome: 'failed' };
    try {
      await gateway.reportForm(personId, form.ref, problem, hold.stop);
    } catch (error) {
      if (!(error instanceof UpstreamError) || error.problem !== 'refused') throw error;
      logger.warn('The removal tool did not take what was said about a form', {
        jobId,
        ...describeError(error),
      });
      return { outcome: 'failed', failure: 'letters-changed' };
    }
    logger.info('The removal tool was told what is wrong with a form', { jobId });
    return { outcome: 'done' };
  }

  /** Looks at everything once more, right before: somebody can have changed what they said, or it waits since. */
  private async declineDetails(job: Job, hold: JobHold): Promise<JobResult> {
    const { gateway, logger, sendings } = this.parts;
    const { id: jobId, personId } = job;
    const { letters, reply } = job.arguments;
    const [name] = letters ?? [];
    if (letters?.length !== 1 || reply === undefined) return this.notClear(job);
    const { requests, waiting } = await gateway.readRecord(personId);
    const request = requests.find(({ ref }) => ref === name);
    if (request === undefined) return { outcome: 'failed', failure: 'letters-changed' };
    const { answersFrom, ref } = request;
    const its = waiting.filter((letter) => letter.ref === ref);
    if (its.some(isDecline)) return { outcome: 'done' };
    const why = whyNoAnswer(request, its) ?? (answersFrom === undefined ? 'no-address' : undefined);
    if (why !== undefined) {
      logger.warn('The removal tool was not asked for an answer that declines', { jobId, why });
      return { outcome: 'failed', failure: 'no-answer-written' };
    }
    if (!(await hold.confirm())) return { outcome: 'failed' };
    // Last, and in turn with whoever says something else.
    if (!(await sendings.isStillSaid(personId, asReplyId(reply), 'details'))) {
      logger.info('An answer that declines is not needed any more', { jobId });
      return { outcome: 'done' };
    }
    try {
      await gateway.reportForm(personId, ref, 'asks-for-more', hold.stop);
    } catch (error) {
      if (!(error instanceof UpstreamError) || error.problem !== 'refused') throw error;
      logger.warn('The removal tool wrote no answer that declines', {
        jobId,
        ...describeError(error),
      });
      return { outcome: 'failed', failure: 'no-answer-written' };
    }
    logger.info('The removal tool has written an answer that declines', { jobId });
    return { outcome: 'done' };
  }

  private async act(
    action: Action,
    wanted: ReadonlyMap<string, string | undefined>,
    job: Job,
    hold: JobHold,
  ): Promise<JobResult> {
    const { gateway, hash, requests } = this.parts;
    const { personId } = job;
    // To leave a company out is part of deciding what goes (#356), and that is for the owner alone.
    if (action === 'set-aside' && !(await this.isOwner(job))) {
      return { outcome: 'failed', failure: 'not-allowed' };
    }
    const record = await gateway.readRecord(personId);
    const waiting = whatWaits(record);
    const same = [...wanted].flatMap(([name, fingerprint]) => {
      const found = waiting.get(name);
      return found !== undefined && printOf(found, hash) === fingerprint ? [found] : [];
    });
    // Before anything is marked, to tell later whether the letters were added.
    const sentBefore = (await requests.load(personId))?.sent ?? [];
    const outcome = await this.each(action, same, job, hold);
    const stayed = outcome.stayed + wanted.size - same.length;
    const save =
      action === 'set-aside'
        ? this.savingWhoDidIt(job, outcome.done)
        : this.savingFollowUps(personId, sentBefore, outcome.done);
    return this.over(job, { ...outcome, stayed }, 'letters-changed', save);
  }

  private async tellWhatWent(job: Job, hold: JobHold): Promise<JobResult> {
    const { gateway, hash, sendings } = this.parts;
    const { personId } = job;
    const toMark = (await sendings.listInDoubt(personId)).filter(
      ({ state }) => state === 'to-mark',
    );
    if (toMark.length === 0) return { outcome: 'done' };
    const waiting = whatWaits(await gateway.readRecord(personId));
    // One that does not wait any more is settled by the look at the record after the job.
    const still = toMark.flatMap((each) => {
      const found = waiting.get(nameInJob(each));
      return found === undefined ? [] : [{ each, found }];
    });
    const same = still.filter(({ each, found }) => isSameText(each, found, hash));
    const outcome = await this.each(
      'mark-sent',
      same.map(({ found }) => found),
      job,
      hold,
    );
    const stayed = outcome.stayed + still.length - same.length;
    return this.over(job, { ...outcome, stayed }, 'upstream');
  }

  /** One after the other. One that the removal tool does not take keeps no other one from its turn. */
  private async each(
    action: Action,
    letters: readonly Found[],
    { id: jobId, personId }: Job,
    hold: JobHold,
  ): Promise<Done> {
    const { gateway, logger } = this.parts;
    const done: Found[] = [];
    let stayed = 0;
    // The removal tool refuses a first letter while something else waits for the same request.
    const inOrder = [...letters].sort(
      (a, b) => Number(a.id.followUp === undefined) - Number(b.id.followUp === undefined),
    );
    for (const letter of inOrder) {
      if (!(await hold.confirm())) return { done, stayed, isOver: true };
      try {
        await (action === 'set-aside'
          ? gateway.setAside(personId, letter.shown, hold.stop)
          : gateway.markSent(personId, letter.shown, hold.stop));
        done.push(letter);
      } catch (error) {
        const isRefused = error instanceof UpstreamError && error.problem === 'refused';
        logger.warn('The removal tool did not do what was decided about a letter', {
          jobId,
          ...describeError(error),
        });
        if (!isRefused) return { done, stayed, error, isOver: true };
        stayed += 1;
      }
    }
    return { done, stayed, isOver: false };
  }

  private over(
    { id: jobId }: Job,
    { done, error, isOver, stayed }: Done,
    whenStayed: 'letters-changed' | 'upstream',
    saveFirst?: () => Promise<void>,
  ): JobResult {
    const isDone = !isOver && stayed === 0;
    this.parts.logger[isDone ? 'info' : 'warn'](
      'The removal tool was told what was decided about letters',
      { jobId, done: done.length, stayed },
    );
    const failure = isOver ? (error === undefined ? 'other' : jobFailureOf(error)) : whenStayed;
    return {
      ...(isDone ? { outcome: 'done' } : { outcome: 'failed', failure }),
      ...(saveFirst === undefined || done.length === 0 ? {} : { saveFirst }),
    };
  }

  private async isOwner({ personId, requestedBy }: Job): Promise<boolean> {
    if (requestedBy === undefined) return false;
    const actor = { accountId: requestedBy, role: 'user' } as const;
    const decision = await this.parts.access.authorise(actor, personId, 'manage');
    return decision.allowed && decision.via === 'owner';
  }

  /** Saves each entry once, however often it is called. */
  private savingWhoDidIt(
    { personId, requestedBy }: Job,
    letters: readonly Found[],
  ): () => Promise<void> {
    const { audit, ids } = this.parts;
    const entries = letters.map(({ id: { ref } }): NewAuditEntry => ({
      id: asAuditEntryId(ids.newId()),
      personId,
      accountId: requestedBy,
      action: 'letter-skipped',
      details: { request: ref },
    }));
    return async () => {
      const there = new Set((await audit.list(personId)).entries.map(({ id }) => id));
      for (const entry of entries) if (!there.has(entry.id)) await audit.add(entry);
    };
  }

  /**
   * The removal tool keeps no text of a follow-up that went. A first letter comes from its record. Saves
   * each once, however often it is called.
   */
  private savingFollowUps(
    personId: PersonId,
    before: readonly KeptLetter[],
    letters: readonly Found[],
  ): () => Promise<void> {
    const { requests } = this.parts;
    const kept = letters.flatMap(({ shown }): KeptLetter[] => {
      if (!('kind' in shown) || shown.followUp === undefined) return [];
      // Nobody knows when it went, or whether the person took this address.
      const { byHandOnly: _byHandOnly, to: _to, ...letter } = storedLetter(shown);
      return [letter];
    });
    return async () => {
      const now = await requests.load(personId);
      if (now === undefined) return;
      const missing = kept.filter((letter) => {
        const isIt = (each: KeptLetter): boolean =>
          letterName(each) === letterName(letter) && each.text === letter.text;
        return now.sent.filter(isIt).length <= before.filter(isIt).length;
      });
      if (missing.length > 0) await requests.addSent(personId, missing);
    };
  }
}

/**
 * Whether this can be said of the form now. That it demands an identity document is said once: a second time
 * can make the removal tool write a final notice, as if the company had asked twice.
 */
export const canReport = (
  problem: FormProblem,
  request: Pick<UpstreamRequest, 'formText' | 'state' | 'formDemandsId'>,
): boolean => {
  if (problem === 'try-again') return isFormOnHold(request);
  return isFormWaiting(request) && !(problem === 'demands-id' && request.formDemandsId === true);
};

/** Upstream's name for a letter or a form, as `JobArguments.letters` has it. */
export const nameInJob = ({ followUp, ref }: LetterId): string =>
  followUp === undefined ? ref : `${ref}:${followUp}`;

/** Every letter and form that waits, by its name. */
function whatWaits({ requests, waiting }: UpstreamRecord): ReadonlyMap<string, Found> {
  const forms = requests
    .filter(isFormWaiting)
    .map(({ formText = '', ref }): Found => ({ id: { ref }, shown: { ref, formText } }));
  const letters = waiting.map((letter): Found => ({ id: letter, shown: letter }));
  return new Map([...forms, ...letters].map((each) => [nameInJob(each.id), each]));
}

const printOf = ({ shown }: Found, hash: TextHash): string =>
  'kind' in shown ? fingerprintOf(shown, hash) : formFingerprint(shown, hash);

/**
 * Whether this is the letter that was given to the removal tool. Its address can be another one by now,
 * because that is looked up in the list of companies.
 */
function isSameText(letter: LetterInDoubt, { shown }: Found, hash: TextHash): boolean {
  if (!('kind' in shown)) return false;
  if (fingerprintOf(shown, hash) === letter.fingerprint) return true;
  const now = storedLetter(shown);
  return now.subject === letter.letter?.subject && now.text === letter.letter.text;
}
