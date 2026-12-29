import {
  areSameLetters,
  UpstreamError,
  type JobHold,
  type LetterId,
  type MailboxLogin,
  type SendOptions,
  type SendResult,
  type UpstreamRecord,
  type WaitingLetter,
} from '@unlisted/core';
import type { McpSession } from '../mcp/index.js';
import { isRecord, own, type JsonRecord } from '../state/json.js';
import { codeOf } from '../state/state-file.js';
import { refused } from './decisions-refusal.js';
import { requireRecord } from './decisions-upstream.js';
import { MailStop, sendingFailure, type SendingFailure } from './failures.js';
import type { PersonJob } from './job.js';
import { beginWithMail, confirm, isToldToStop, MailLog } from './mail-job.js';
import { readRecord } from './read-record.js';
import { idOf, nameOf, outcomes, type Fate } from './send-outcome.js';
import { trySaving } from './send-room.js';

/**
 * A call sends at most this many first letters, so that the app looks often whether it may go on. All
 * follow-ups go with the first call, because upstream has no way to hold them back.
 */
const FIRST_LETTERS_AT_ONCE = 10;
/** The most that upstream takes. */
const MOST_AT_ONCE = 500;

const SECOND = 1_000;
/** To connect, and for each letter with the two seconds that upstream waits after it. */
const TIME_LIMIT = { toConnect: 120 * SECOND, forEachLetter: 30 * SECOND } as const;

/**
 * Sends what waits, in batches. Nothing here tries anything again: the first failure ends the job.
 *
 * What went is told from the record alone. Upstream saves it after each letter, so at most one letter
 * went without a trace: the one it was at when it was cut off, or could not save.
 */
export async function sendQueued(
  job: PersonJob,
  mailbox: MailboxLogin,
  options: SendOptions,
  hold: JobHold,
): Promise<SendResult> {
  const { limit = Infinity } = options;
  if (limit !== Infinity && !(Number.isInteger(limit) && limit >= 1)) {
    throw refused('the number of first letters to send has to be 1 or more');
  }
  const sending = new Sending(job, { ...options, limit }, hold);
  try {
    await job.runWithMail(mailbox, (upstream) => sending.run(upstream));
  } catch (error) {
    await sending.stop(error);
  }
  return sending.result();
}

/** One call of `fdb_send`: the record that it begins with, and what it goes through, in order. */
interface Batch {
  readonly record: UpstreamRecord;
  readonly letters: readonly WaitingLetter[];
  /** How many of them are first letters. */
  readonly first: number;
}

class Sending {
  private readonly log: MailLog;
  private readonly fates = new Map<string, { readonly id: LetterId; readonly fate: Fate }>();
  /** The names of the letters that upstream took off its queue. */
  private readonly gone = new Set<string>();
  private hasCalled = false;
  /** Set from the call until it is known what became of its letters. */
  private underway: Batch | undefined;
  private isAnyKeptBack = false;
  private heldForConsent = 0;
  private end: Pick<SendResult, 'stopped' | 'mayHaveGone' | 'stoppedAt'> = { mayHaveGone: 'none' };

  constructor(
    private readonly job: PersonJob,
    private readonly options: SendOptions & { readonly limit: number },
    private readonly hold: JobHold,
  ) {
    this.log = new MailLog(job.logger, 'Sending mail stopped');
  }

  async run(upstream: McpSession): Promise<void> {
    await requireRecord(this.job);
    this.isAnyKeptBack = isAnyKeptBack(await beginWithMail(upstream, this.hold));
    for (;;) {
      const record = await this.readRecord();
      this.checkApproved(record);
      const batch = this.nextBatch(record);
      if (batch === undefined) return;
      if (batch.first > 0 && !this.options.acceptFirstLetterWarning) {
        this.heldForConsent = record.waiting.filter(isFirstLetter).filter(isSentByUpstream).length;
        return;
      }
      await this.checkRoom();
      await this.job.checkMailSettings();
      await confirm(this.hold);
      if (!(await this.send(upstream, batch))) return;
    }
  }

  /** Gives whether any letter was tried that was not before. */
  private async send(upstream: McpSession, batch: Batch): Promise<boolean> {
    this.hasCalled = true;
    this.underway = batch;
    const { letters, first } = batch;
    const answer = await upstream.callTool(
      'fdb_send',
      // Upstream takes no 0. Without a first letter in the batch, none waits that it sends.
      { limit: String(Math.max(1, first)), ...(first > 0 ? { accept_warning: 'yes' } : {}) },
      { timeoutMs: TIME_LIMIT.toConnect + letters.length * TIME_LIMIT.forEachLetter },
    );
    if (!answer.ok) throw new MailStop(sendingFailure(answer.reason));
    const before = this.fates.size;
    const { isClear } = this.settle(batch, await this.readRecord(), true);
    if (!isClear) {
      throw new MailStop({
        stopped: 'interrupted',
        reason: 'the record does not say what became of a letter',
      });
    }
    this.underway = undefined;
    return this.fates.size > before;
  }

  /** Throws what stopped it if no letter was tried by then, and it is no result of sending mail. */
  async stop(error: unknown): Promise<void> {
    if (!this.hasCalled && !(error instanceof MailStop) && !isToldToStop(error, this.hold)) {
      throw error;
    }
    this.log.add(error, true);
    const failure: SendingFailure = {
      letter: this.underway === undefined ? 'untouched' : 'unclear',
      ...(error instanceof MailStop
        ? error.failure
        : { stopped: 'interrupted', reason: 'upstream was cut off' }),
    };
    const { stopped } = failure;
    if (this.underway === undefined) {
      this.end = { stopped, mayHaveGone: 'none' };
      return;
    }
    const after = await this.readAgain();
    if (after === undefined) {
      this.end = { stopped, mayHaveGone: 'any' };
      return;
    }
    const { isClear, untold } = this.settle(this.underway, after, false);
    if (!isClear) {
      this.end = { stopped, mayHaveGone: 'any' };
      return;
    }
    const at = this.whereItStopped(failure, untold);
    this.end = {
      // It can have come to the end all the same.
      ...(untold.length === 0 && this.nextBatch(after) === undefined ? {} : { stopped }),
      mayHaveGone: failure.letter === 'unclear' && untold.length > 0 ? 'one' : 'none',
      ...(at === undefined ? {} : { stoppedAt: idOf(at) }),
    };
  }

  result(): SendResult {
    const those = (fate: Fate): LetterId[] =>
      [...this.fates.values()].filter((each) => each.fate === fate).map(({ id }) => id);
    const [sent, bounced, refused] = [those('sent'), those('bounced'), those('refused')];
    if (bounced.length + refused.length > 0) {
      this.job.logger.warn('The mail server did not take every letter', {
        sent: sent.length,
        bounced: bounced.length,
        refused: refused.length,
      });
    }
    return { sent, bounced, refused, heldForConsent: this.heldForConsent, ...this.end };
  }

  /** Between two calls too: what did not go yet has to be what the person agreed to. */
  private checkApproved({ waiting }: UpstreamRecord): void {
    const left = this.options.approved.filter((letter) => !this.gone.has(nameOf(letter)));
    if (areSameLetters(waiting, left)) return;
    throw new MailStop({
      stopped: 'letters-changed',
      reason: 'what waits is not what the person agreed to',
    });
  }

  /**
   * What the next call goes through, or undefined when everything was tried. A letter that the mail
   * server refused goes last, so upstream only comes to it again when it is before one that was not
   * tried.
   */
  private nextBatch(record: UpstreamRecord): Batch | undefined {
    const waiting = record.waiting.filter(isSentByUpstream);
    const isNew = (letter: WaitingLetter): boolean => !this.fates.has(nameOf(letter));
    const [followUps, first] = [
      waiting.filter((letter) => !isFirstLetter(letter)),
      waiting.filter(isFirstLetter),
    ];
    const done = [...this.fates.values()].filter(({ id }) => id.followUp === undefined).length;
    // Every call tries a refused follow-up again, so then the rest goes in one call.
    const atOnce = followUps.every(isNew) ? FIRST_LETTERS_AT_ONCE : MOST_AT_ONCE;
    // More can be done than the limit: some leave the queue without being tried.
    const left = Math.max(0, this.options.limit - done);
    const last = first.filter(isNew).slice(0, Math.min(atOnce, left)).at(-1);
    const count = Math.min(MOST_AT_ONCE, last === undefined ? 0 : first.indexOf(last) + 1);
    // Every call takes at least one first letter along, so there is none for follow-ups alone while
    // one waits.
    if (count === 0 && (first.length > 0 || !followUps.some(isNew))) return undefined;
    const going = new Set([...followUps, ...first.slice(0, count)]);
    return { record, letters: waiting.filter((letter) => going.has(letter)), first: count };
  }

  private async checkRoom(): Promise<void> {
    try {
      await trySaving(this.job.folder.home);
    } catch (error) {
      await this.job.folder.checkAgain();
      throw new MailStop({
        stopped: 'disk-full',
        reason: "the app cannot write in the person's folder what upstream needs for its record",
        code: codeOf(error) ?? 'unknown',
      });
    }
  }

  /** An empty one in place of the record would say that every letter is gone. */
  private async readRecord(): Promise<UpstreamRecord> {
    const record = await readRecord(this.job.folder);
    if (record.fingerprint !== undefined) return record;
    throw new UpstreamError('unreadable-record', "The person's record is gone");
  }

  /** Once upstream has ended. The record tells what it did until then. */
  private async readAgain(): Promise<UpstreamRecord | undefined> {
    try {
      return await this.readRecord();
    } catch (error) {
      this.log.add(error);
      return undefined;
    }
  }

  /**
   * Notes what one call did. `untold` are the letters of the batch that upstream wrote nothing about,
   * in order. It is not clear when one of them no longer waits for a reason that the app does not know.
   */
  private settle(
    { record, letters }: Batch,
    after: UpstreamRecord,
    isFinished: boolean,
  ): { readonly isClear: boolean; readonly untold: readonly WaitingLetter[] } {
    const batch = new Set(letters.map(nameOf));
    const all = outcomes(record.waiting, record, after);
    const bounced = new Set(all.filter(({ fate }) => fate === 'bounced').map((o) => o.letter.ref));
    let isClear = true;
    for (const { letter, waits, ...told } of all) {
      const name = nameOf(letter);
      let { fate } = told;
      if (!waits) this.gone.add(name);
      if (fate === undefined && !waits && !bounced.has(letter.ref)) isClear = false;
      else if (fate === undefined && !waits) {
        // When one bounces, upstream takes the others of its request off the queue, and still tries those
        // of the batch. It has no line for one that the mail server then took.
        const wasTaken = isFinished && batch.has(name) && !isFirstLetter(letter);
        fate = wasTaken ? 'sent' : 'bounced';
      }
      if (fate === undefined) continue;
      // Last, also when it was refused before.
      this.fates.delete(name);
      this.fates.set(name, { id: idOf(letter), fate });
    }
    const untold = all.filter(
      ({ letter, fate }) => fate === undefined && batch.has(nameOf(letter)),
    );
    return { isClear, untold: untold.map(({ letter }) => letter) };
  }

  private whereItStopped(
    { letter, stopped }: SendingFailure,
    untold: readonly WaitingLetter[],
  ): WaitingLetter | undefined {
    if (letter === 'untouched') return undefined;
    if (stopped === 'address-not-supported') return untold.find(({ to }) => !/^[ -~]*$/.test(to));
    // Upstream passes over a letter that its rules by region keep back, and the record does not tell.
    return this.isAnyKeptBack ? undefined : untold[0];
  }
}

const isFirstLetter = ({ followUp }: LetterId): boolean => followUp === undefined;
const isSentByUpstream = ({ byHandOnly }: WaitingLetter): boolean => !byHandOnly;

/** Whether upstream sends some letters to nobody, because of its rules by region. */
function isAnyKeptBack(status: JsonRecord): boolean {
  const counts = own(status, 'by_state');
  return (
    !isRecord(counts) ||
    Object.keys(counts).some((words) => words.startsWith('outside current regional coverage'))
  );
}
