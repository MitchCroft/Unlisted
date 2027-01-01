import type {
  BrokerReply,
  JobHold,
  MailboxLogin,
  ReadRepliesResult,
  RequestRef,
  UnconfirmedMail,
  UpstreamRecord,
  UpstreamRequest,
} from '@unlisted/core';
import { oneLine } from '../reply-text/seen-text.js';
import { isRecord, isStrings, own, type JsonRecord } from '../state/json.js';
import { unexpected } from './decisions-refusal.js';
import { toReply } from './decisions-replies.js';
import { requireRecord } from './decisions-upstream.js';
import { MailStop, readingFailure, savedNothing } from './failures.js';
import type { PersonJob } from './job.js';
import { beginWithMail, confirm, isToldToStop, MailLog } from './mail-job.js';
import { copyRecord, settleCopy, type Settled } from './record-copy.js';
import { newLines } from './send-outcome.js';

const TOOL = 'fdb_check_inbox';

/**
 * Upstream waits up to two minutes for a silent mail server, and downloads each mail that can be an
 * answer: 2,000 answers of 20 KB took three and a half minutes on a fast connection. What it read is
 * saved only at its end, so a look that is stopped here starts from the beginning the next time. It holds
 * the person's folder meanwhile.
 */
const TIME_LIMIT_MS = 20 * 60_000;

/** What `fdb_check_inbox` answers, apart from what the record tells better. */
interface Answer extends Pick<ReadRepliesResult, 'replies' | 'unconfirmed' | 'foldersNotFound'> {
  /** Those of `unconfirmed` that upstream could not read to the end. */
  readonly unreadable: readonly UnconfirmedMail[];
}

/**
 * Reads the mailbox once, and tries nothing again. Upstream saves the record once, after the last
 * mail, and answers after that. So when there is no answer, this compares the record from before with
 * the one from after: it says which mail was acted on, if any.
 *
 * When upstream leaves a record that cannot be used, the person gets the one from before back, and nothing
 * counts as read.
 */
export async function readReplies(
  job: PersonJob,
  mailbox: MailboxLogin,
  hold: JobHold,
): Promise<ReadRepliesResult> {
  const log = new MailLog(job.logger, 'Reading the mailbox stopped');
  const begun: {
    /** There can be a copy of the record from now on. */
    copied?: true;
    /** The record as it was right before upstream opened the mailbox. None when it was not called for that. */
    record?: UpstreamRecord;
    /** Upstream may have saved what it read, as far as anybody knows. */
    maySave?: boolean;
  } = {};
  let thrown: { readonly error: unknown } | undefined;
  let answer: Answer | undefined;
  let stopped: ReadRepliesResult['stopped'];
  try {
    answer = await job.runWithMail(mailbox, openRequests, async (upstream) => {
      await requireRecord(job);
      await beginWithMail(upstream, hold);
      const record = job.leftRecord();
      await copyRecord(job.folder.home, record);
      begun.copied = true;
      await confirm(hold);
      const onStart = (): void => {
        begun.record = record;
        begun.maySave = true;
      };
      const options = { timeoutMs: TIME_LIMIT_MS, onStart, hasCopy: true };
      const result = await upstream.callTool(TOOL, {}, options);
      if (savedNothing(result)) begun.maySave = false;
      if (!result.ok) throw new MailStop(readingFailure(result.reason));
      return toAnswer(result.value);
    });
  } catch (error) {
    thrown = { error };
  }
  // Upstream's process has ended, whatever became of its answer.
  const { insteadOf, failed }: Settled = begun.copied
    ? await settleCopy(job.folder, job.logger, {
        maySave: begun.maySave === true,
        before: begun.record?.fingerprint,
      })
    : {};
  if (thrown !== undefined) {
    const { error } = thrown;
    if (!begun.record && !(error instanceof MailStop) && !isToldToStop(error, hold)) throw error;
    log.add(error, true);
    if (error instanceof MailStop) stopped = error.failure.stopped;
    else stopped = hold.stop.aborted ? 'interrupted' : 'mailbox-not-read';
  }
  /** Whether the app has seen the record that upstream made of the mail. */
  const isSaved = (): boolean => {
    try {
      return job.leftRecord().fingerprint !== begun.record?.fingerprint;
    } catch {
      // The log has why: `failed` is about the same disk.
      return false;
    }
  };
  if (insteadOf !== undefined || (failed?.problem === 'disk' && !isSaved())) {
    // Whatever upstream did with the mail is in no record that counts.
    return {
      replies: [],
      unconfirmed: [],
      takenAsSent: [],
      foldersNotFound: [],
      stopped: failed === undefined ? 'record-put-back' : 'disk-full',
    };
  }

  let changes: Changes = { replies: [], takenAsSent: [], mailRead: 0 };
  if (begun.record !== undefined) {
    try {
      changes = changesBetween(begun.record, job.leftRecord());
    } catch (error) {
      log.add(error);
      stopped ??= 'interrupted';
    }
  }
  if (failed !== undefined && failed.problem !== 'disk') {
    // It can be news: something else can have changed the folder after upstream had answered.
    log.add(failed);
    stopped ??= 'interrupted';
  }
  // Without an answer, there is no more to say about the other mail than how much it is.
  const neverNamed = Math.max(0, changes.mailRead - changes.replies.length);
  const { replies, unconfirmed, unreadable, foldersNotFound }: Answer = answer ?? {
    replies: [],
    unconfirmed: Array.from({ length: neverNamed }, () => ({})),
    unreadable: [],
    foldersNotFound: [],
  };
  const leftOut = without(changes.replies, replies);
  // Upstream names one that it failed on after it had written it down. That is not mail that changed nothing.
  const writtenDown = new Set<UnconfirmedMail>();
  for (const { ref } of leftOut) {
    const mail = unreadable.find((each) => each.ref === ref && !writtenDown.has(each));
    if (mail !== undefined) writtenDown.add(mail);
  }
  const notRead = unreadable.length + leftOut.length - writtenDown.size;
  if (answer !== undefined && notRead > 0) {
    job.logger.warn('Upstream could not read some mail to the end', { count: notRead });
  }
  if (foldersNotFound.length > 0) {
    job.logger.warn('Some mailboxes in the settings do not exist', {
      count: foldersNotFound.length,
    });
  }
  return {
    replies: [...replies, ...leftOut],
    unconfirmed: unconfirmed.filter((mail) => !writtenDown.has(mail)),
    takenAsSent: changes.takenAsSent,
    foldersNotFound,
    ...(stopped === undefined ? {} : { stopped }),
  };
}

/** The company has said what came of it, or the letter never got there. */
const ENDED: readonly string[] = ['done', 'no_record', 'bounced'];

/** The requests that went and that still wait for an outcome. */
const openRequests = ({ requests }: UpstreamRecord): readonly UpstreamRequest[] =>
  requests.filter(({ ownPhoneCompany, sentAt, state, via }) => {
    // Elsewhere, upstream goes on until the company says that it deleted too.
    const isOptOutEnough = via === 'form' || ownPhoneCompany;
    const hasEnded = ENDED.includes(state) || (state === 'suppressed' && isOptOutEnough);
    return sentAt !== undefined && !hasEnded;
  });

interface Changes extends Pick<ReadRepliesResult, 'replies' | 'takenAsSent'> {
  /** How much mail upstream now counts as read that it did not before. */
  readonly mailRead: number;
}

/**
 * What reading mail did to the requests, by the lines that their history got. Reading sends nothing.
 * So a letter that has a line "Sent." now was only taken for one that went.
 */
function changesBetween(before: UpstreamRecord, after: UpstreamRecord): Changes {
  const replies: BrokerReply[] = [];
  const takenAsSent: RequestRef[] = [];
  for (const { ref } of after.requests) {
    const lines = newLines(ref, before, after);
    for (const line of lines) {
      const kind = /^Reply: (\w+)\.$/.exec(line)?.[1];
      if (kind !== undefined) replies.push({ ref, kind });
    }
    // It can wait again since, for another new address.
    const waits = after.waiting.some((each) => each.ref === ref && each.followUp === undefined);
    if (!waits && lines.some((line) => line.startsWith('Sent. '))) takenAsSent.push(ref);
  }
  const known = new Set(before.mailRead);
  const mailRead = after.mailRead.filter((id) => !known.has(id)).length;
  return { replies, takenAsSent, mailRead };
}

/**
 * The replies that upstream wrote down and does not name as such in its answer: all of them when there was
 * none, and one that it failed on after it had written it down.
 */
function without(
  recorded: readonly BrokerReply[],
  answered: readonly BrokerReply[],
): readonly BrokerReply[] {
  const left = [...answered];
  return recorded.filter(({ ref, kind }) => {
    const at = left.findIndex((each) => each.ref === ref && each.kind === kind);
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
}

/** For these, upstream only says that there is mail, and changes nothing. */
const NOT_ACTED_ON: readonly string[] = ['unconfirmed', 'stranger', 'unreadable', 'delayed'];

function toAnswer(value: unknown): Answer {
  if (!isRecord(value)) throw unexpected(TOOL);
  const found = own(value, 'replies');
  const foldersNotFound = own(value, 'folders_not_found') ?? [];
  const earlier = own(value, 'set_aside_earlier') ?? [];
  if (!isListOfRecords(found) || !isStrings(foldersNotFound) || !isStrings(earlier)) {
    throw unexpected(TOOL);
  }
  const replies: BrokerReply[] = [];
  const unconfirmed: UnconfirmedMail[] = [];
  const unreadable: UnconfirmedMail[] = [];
  for (const mail of found) {
    const reply = toReply(mail);
    if (reply === undefined) throw unexpected(TOOL);
    if (NOT_ACTED_ON.includes(reply.kind)) {
      const named = { ref: reply.ref, ...subjectOf(own(mail, 'subject')) };
      unconfirmed.push(named);
      if (reply.kind === 'unreadable') unreadable.push(named);
    } else {
      replies.push(reply);
    }
  }
  // Upstream keeps these from a run of its own command that did not get to the end, as one text each.
  for (const text of earlier) {
    unconfirmed.push(subjectOf(/ Subject: "(.*)"\.$/s.exec(text)?.[1]));
  }
  return { replies, unconfirmed, unreadable, foldersNotFound };
}

/** A stranger wrote it. Without the letters that nobody sees, like the texts of replies. */
function subjectOf(said: unknown): Pick<UnconfirmedMail, 'subject'> {
  const subject = typeof said === 'string' ? oneLine(said).trim() : '';
  return subject === '' ? {} : { subject };
}

const isListOfRecords = (value: unknown): value is JsonRecord[] =>
  Array.isArray(value) && value.every(isRecord);
