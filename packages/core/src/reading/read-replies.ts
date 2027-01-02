import { describeError } from '../errors/describe-error.js';
import type { PersonId, RequestRef } from '../ids.js';
import { jobFailureOf, type JobFailure } from '../jobs/job-failure.js';
import type { JobHandler, JobHold, JobResult } from '../jobs/job-handler.js';
import type { Job } from '../jobs/job.js';
import type { Clock } from '../ports/clock.js';
import type { Logger } from '../ports/logger.js';
import type { MailboxLookRepository } from '../ports/mailbox-look-repository.js';
import type { MailboxesToLookInto, MailboxToLookInto } from '../ports/mailboxes-to-look-into.js';
import type { PersonRepository } from '../ports/person-repository.js';
import { UnreadableReplyError } from '../ports/reply-repository.js';
import {
  lettersThatWent,
  type FoundMail,
  type MailboxLook,
  type ReplyTextReader,
} from '../ports/reply-text-reader.js';
import {
  UpstreamError,
  type MailProblem,
  type ReplyLogLine,
  type UpstreamGateway,
  type UpstreamRecord,
} from '../ports/upstream.js';
import type { ProblemCode } from '../problems/problems.js';
import type { ReadMail, ReplyKeeper } from '../replies/reply-keeper.js';
import type { LastLook } from './last-look.js';
import { matchTexts, type ToMatch } from './match-texts.js';
import type { UnclearMail } from './unclear-mail.js';

export interface ReadRepliesParts {
  readonly people: Pick<PersonRepository, 'find'>;
  readonly mailboxes: MailboxesToLookInto;
  /** No other handler gets what reads mail, and this one gets nothing that sends. */
  readonly gateway: Pick<UpstreamGateway, 'readReplies' | 'readRecord'>;
  readonly reader: Pick<ReplyTextReader, 'read'>;
  readonly keeper: Pick<
    ReplyKeeper,
    'save' | 'readsTexts' | 'notLookedAt' | 'listWithoutText' | 'addTexts'
  >;
  readonly looks: Pick<MailboxLookRepository, 'save'>;
  readonly unclearMail: UnclearMail;
  readonly clock: Clock;
  readonly logger: Logger;
}

type Look = Omit<LastLook, 'lookedMyselfAt'>;

/** What came of the texts. */
interface Texts {
  readonly hadMore: boolean;
  /** Subjects of mails that the person has to look for themselves. */
  readonly subjects: readonly string[];
}

const FAILED: JobResult = { outcome: 'failed' };
/** As many as one call of `ReplyTextReader.read` looks for. */
const AT_ONCE = 100;
/** The rest is for the next looks. */
const MOST_TEXTS = 300;
/** A job has 30 minutes (`JOB_LIMITS`), and one call of the reader at most 5 with its end. */
const LAST_START_MS = 24 * 60_000;
const CHOICE_DAMAGED: ProblemCode = 'JOB-08';

/**
 * "Check now": upstream reads the mailbox once and says what the mail means, and then the app gets the texts
 * that the person wants to have here. It changes nothing in the mailbox and sends nothing. Nothing is tried
 * again by itself, so a password that is refused is used once.
 *
 * What came is known from the record, and not from what upstream answers (docs/architecture/decisions/0029).
 * Each line in it that tells of a reply has one stored reply at most. So wherever the app ends, the next look
 * does what is missing, and nothing twice.
 */
export class ReadReplies implements JobHandler {
  constructor(private readonly parts: ReadRepliesParts) {}

  async run(job: Job, hold: JobHold): Promise<JobResult> {
    const { clock, logger, looks, mailboxes, people, unclearMail } = this.parts;
    const { id: jobId, personId } = job;
    const begun = clock.now();
    const person = await people.find(personId);
    if (person?.isSetUp !== true) {
      logger.warn('Nobody looked for replies: the set-up of the person is not finished', { jobId });
      return person === undefined ? FAILED : { ...FAILED, failure: 'no-details' };
    }
    const mailbox = await mailboxes.open(personId);
    if (mailbox === undefined) return { ...FAILED, failure: 'no-mailbox' };
    if (!(await hold.confirm())) return FAILED;
    const look: Look = {
      ...{ jobId, startedAt: begun, gotToEnd: false, whyNot: undefined },
      ...{ newReplies: 0, unclearMail: 0, hadMore: false },
    };
    // Before the mailbox is opened, so that a look that is cut off counts as one that failed.
    if (!(await looks.save(personId, look))) return FAILED;
    unclearMail.forget(personId);
    try {
      return await this.look(look, personId, mailbox, hold);
    } catch (error) {
      await this.noteWhy(personId, { ...look, whyNot: jobFailureOf(error) });
      throw error;
    }
  }

  private async look(
    look: Look,
    personId: PersonId,
    mailbox: MailboxToLookInto,
    hold: JobHold,
  ): Promise<JobResult> {
    const { gateway, keeper, logger, looks, unclearMail } = this.parts;
    const { jobId, startedAt } = look;
    const before = await gateway.readRecord(personId);
    // What the tool read in a look that was cut off, or outside the app. Nobody knows any more whether it
    // doubted one of these mails, so none of them is ever shown.
    const left = await keeper.save(personId, [
      ...this.repliesIn(before, undefined),
      ...before.mailRead.map((mailId) => ({ mailId, reply: undefined })),
    ]);
    if (left === undefined) return FAILED;
    const read = await gateway.readReplies(personId, mailbox.login, hold);
    const { stopped, takenAsSent, unconfirmed } = read;
    const record = await gateway.readRecord(personId);
    const isOld = new Set(before.mailRead);
    // At once and without a text, so that whatever comes next, the app knows who has answered, and about whom
    // the tool had a doubt. A look that stopped cannot tell that, so its mails stay unknown.
    const added = await keeper.save(
      personId,
      this.repliesIn(record, stopped === undefined ? 'later' : undefined),
      stopped === undefined
        ? {
            at: startedAt,
            toFetch: record.mailRead.filter((mailId) => !isOld.has(mailId)),
            doubted: unconfirmed.flatMap(({ ref }) => (ref === undefined ? [] : [ref])),
          }
        : undefined,
    );
    if (added === undefined) return FAILED;
    const newReplies = left.length + added.length;
    const texts =
      stopped === undefined
        ? await this.getTexts(personId, mailbox, record, startedAt, hold, {
            newReplies: new Set(added),
            newMails: new Set(record.mailRead.filter((mailId) => !isOld.has(mailId))),
          })
        : { hadMore: false, subjects: [] };
    const subjects = [
      ...unconfirmed.flatMap(({ subject }) => (subject === undefined ? [] : [subject])),
      ...texts.subjects,
    ];
    unclearMail.keep(personId, jobId, subjects);
    const whyNot = stopped === undefined ? undefined : whyStopped(stopped);
    await looks.save(personId, {
      ...look,
      ...{ gotToEnd: stopped === undefined, whyNot, hadMore: texts.hadMore },
      newReplies,
      unclearMail: unconfirmed.length + texts.subjects.length,
    });
    logger.info('Looked for replies', {
      jobId,
      newReplies,
      unclearMail: unconfirmed.length + texts.subjects.length,
      // Letters that waited and that upstream now counts as sent. Nobody sent them.
      takenAsSent: takenAsSent.length,
      ...(whyNot === undefined ? {} : { failure: whyNot }),
    });
    return stopped === undefined
      ? { outcome: 'done' }
      : { ...FAILED, failure: whyNot ?? 'mailbox-not-read', stopped };
  }

  private repliesIn(record: UpstreamRecord, text: 'later' | undefined): readonly ReadMail[] {
    const now = this.parts.clock.now();
    return linesIn(record).map((line) => toMail(line, now, text));
  }

  /** Whatever goes wrong in here, the look itself has worked, and the next one tries again. */
  private async getTexts(
    personId: PersonId,
    mailbox: MailboxToLookInto,
    record: UpstreamRecord,
    begun: Date,
    hold: JobHold,
    brought: Pick<ToMatch, 'newReplies' | 'newMails'>,
  ): Promise<Texts> {
    const { keeper, logger } = this.parts;
    const all = record.mailRead;
    const nothing = { texts: [], done: [], tried: [], all };
    try {
      // What counts is what the person wants now. Without the texts, nothing signs in for them.
      if (!(await keeper.readsTexts(personId))) {
        await keeper.addTexts(personId, nothing);
        return NO_TEXTS;
      }
      const left = await keeper.notLookedAt(personId, all);
      const waiting = await keeper.listWithoutText(personId);
      if (waiting.length === 0 || left.length === 0) {
        // No reply waits for a text, so what is left is other mail. Nobody has to look at that.
        await keeper.addTexts(personId, { ...nothing, done: left });
        return NO_TEXTS;
      }
      const asked = left.slice(0, MOST_TEXTS);
      const { found, stopped } = await this.fetch(personId, mailbox, asked, record, begun, hold);
      if (found.length === 0) return { hadMore: true, subjects: [] };
      const again = new Set(found.filter(isForNextTime).map(({ mailId }) => mailId));
      const matched = matchTexts({
        ...brought,
        waiting,
        found: found.filter(({ mailId }) => !again.has(mailId)),
        requests: record.requests,
        cameBack: cameBackIn(record),
        isAll: again.size === 0 && new Set(found.map(({ mailId }) => mailId)).size === left.length,
      });
      const sentAt = new Map(record.requests.map((request) => [request.ref, request.sentAt]));
      await keeper.addTexts(personId, {
        texts: matched.texts.map(({ id, mail: { content, receivedAt, ref }, forOwnerOnly }) => ({
          ...{ id, content, receivedAt, forOwnerOnly },
          letterSentAt: sentAt.get(ref),
        })),
        done: matched.done,
        tried: [...new Set([...matched.tried, ...hadTheirTurn(found, stopped)])],
        all,
      });
      return {
        hadMore: matched.hadMore || again.size > 0 || asked.length < left.length,
        subjects: matched.sameId.map(({ content }) => content.subject),
      };
    } catch (error) {
      if (error instanceof UnreadableReplyError) {
        logger.error(
          'No text of a reply was fetched, because nobody can tell whether the person wants that. ' +
            'Choosing again repairs it',
          { personId, problemCode: CHOICE_DAMAGED, ...describeError(error) },
        );
        return NO_TEXTS;
      }
      if (!(error instanceof UpstreamError)) throw error;
      logger.warn('The texts of replies were not fetched. The next look tries again', {
        personId,
        ...describeError(error),
      });
      return { hadMore: true, subjects: [] };
    }
  }

  private async fetch(
    personId: PersonId,
    { fingerprint }: MailboxToLookInto,
    mailIds: readonly string[],
    record: UpstreamRecord,
    begun: Date,
    hold: JobHold,
  ): Promise<{ readonly found: readonly FoundMail[]; readonly stopped: MailboxLook['stopped'] }> {
    const { clock, mailboxes, reader } = this.parts;
    const found: FoundMail[] = [];
    const letters = lettersThatWent(record);
    for (let from = 0; from < mailIds.length; from += AT_ONCE) {
      if (clock.now().getTime() - begun.getTime() > LAST_START_MS) break;
      // Somebody may have changed it since. These mails are in the one that upstream has read.
      const mailbox = await mailboxes.open(personId);
      if (mailbox?.fingerprint !== fingerprint || !(await hold.confirm())) break;
      const question = { mailIds: mailIds.slice(from, from + AT_ONCE), letters };
      const { mails, stopped } = await reader.read(mailbox.login, question, hold.stop);
      found.push(...mails);
      if (stopped !== undefined) return { found, stopped };
    }
    return { found, stopped: undefined };
  }

  /** The row says already that the look failed, so this only adds why. */
  private async noteWhy(personId: PersonId, look: Look): Promise<void> {
    try {
      await this.parts.looks.save(personId, look);
    } catch (error) {
      this.parts.logger.warn('Why a look for replies failed could not be saved', {
        personId,
        ...describeError(error),
      });
    }
  }
}

const NO_TEXTS: Texts = { hadMore: false, subjects: [] };

interface LineOfRequest extends ReplyLogLine {
  readonly ref: RequestRef;
  readonly sentAt: Date | undefined;
  readonly text: string;
}

const linesIn = ({ requests }: UpstreamRecord): readonly LineOfRequest[] =>
  requests.flatMap(({ log, ref, replyLines = [], sentAt }) =>
    replyLines.map((its) => ({ ...its, ref, sentAt, text: log[its.line] ?? '' })),
  );

const CAME_BACK = 'bounced';

const cameBackIn = ({ requests }: UpstreamRecord): ReadonlyMap<RequestRef, number> =>
  new Map(
    requests.map(({ ref, replyLines = [] }) => [
      ref,
      replyLines.filter(({ kind }) => kind === CAME_BACK).length,
    ]),
  );

/** That a letter came back is no text of the company, and it can be a copy of the letter. */
const toMail = (
  { day, kind, line, ref, sentAt, text }: LineOfRequest,
  now: Date,
  content: 'later' | undefined,
): ReadMail => ({
  mailId: undefined,
  reply: {
    ...{ ref, kind, letterSentAt: sentAt },
    receivedAt: notLaterThan(day, now),
    content: kind === CAME_BACK ? undefined : content,
    line: { place: line, text },
  },
});

/** Until the mail itself says when it came: now, or the end of that day for a line of an earlier look. */
function notLaterThan(day: string | undefined, now: Date): Date {
  const end = Date.parse(`${day ?? ''}T23:59:59.000Z`);
  return end < now.getTime() ? new Date(end) : now;
}

const isForNextTime = (
  mail: FoundMail,
): mail is Extract<FoundMail, { readonly outcome: 'not-read' }> =>
  mail.outcome === 'not-read' && (mail.because === 'refused' || mail.because === 'not-reached');

/**
 * The mails without an answer that count as tried, so that none of them holds back the others for ever. After a
 * lost connection, that is the mail at which it ended, because it can be the reason each time. Those after it
 * had no turn. When the program failed, one of them all can be the reason, and nobody knows which.
 */
function hadTheirTurn(
  found: readonly FoundMail[],
  stopped: MailboxLook['stopped'],
): readonly string[] {
  const isForAll = stopped === undefined || stopped.problem === 'mailbox-not-read';
  const at = new Set(stopped?.at);
  return found.flatMap((mail) => {
    const { mailId } = mail;
    if (!isForNextTime(mail)) return [];
    return isForAll || mail.because === 'refused' || at.has(mailId) ? [mailId] : [];
  });
}

function whyStopped(problem: MailProblem): JobFailure {
  switch (problem) {
    case 'wrong-password':
    case 'server-not-usable':
      return problem;
    case 'record-put-back':
      return 'mailbox-stops-reading';
    case 'disk-full':
      return 'system';
    default:
      return 'mailbox-not-read';
  }
}
