import {
  areSameLetters,
  UpstreamError,
  type JobHold,
  type LetterId,
  type MailboxLogin,
  type MailCheckAnswer,
  type SendOptions,
  type SendResult,
  type UpstreamRecord,
  type UpstreamRequest,
  type WaitingLetter,
} from '@unlisted/core';
import { isRecord, own, type JsonRecord } from '../state/json.js';
import { readSender } from '../state/index.js';
import { codeOf } from '../state/state-file.js';
import { isUnsent, notChosen } from './chosen-companies.js';
import { refused } from './decisions-refusal.js';
import { requireRecord } from './decisions-upstream.js';
import { MailStop, sendingFailure, type MailFailure, type SendingFailure } from './failures.js';
import type { PersonJob } from './job.js';
import { beginWithMail, confirm, isToldToStop, MailLog } from './mail-job.js';
import {
  doubtfulBounces,
  hasRefusedTwoInARow,
  isRefusingAddresses,
  type Tried,
} from './send-bounces.js';
import { ConsentOfSend } from './send-consent.js';
import {
  afterTheLast,
  callOutcomes,
  endedInRefusals,
  idOf,
  isThrough,
  nameOf,
  outcomes,
  type CallOutcome,
  type Fate,
  type Outcome,
} from './send-outcome.js';
import { trySaving } from './send-room.js';
import { SendWatch, type SoFar } from './send-watch.js';
import type { FolderSession } from './watched-calls.js';

/**
 * A call sends at most this many first letters, so that the app looks often whether it may go on. All
 * follow-ups go with the first call, because upstream has no way to hold them back.
 */
const FIRST_LETTERS_AT_ONCE = 10;
/**
 * As long as the mail server took no letter, and after a letter that bounced. A mail server that refuses
 * everyone would use up a whole batch, and upstream has no way to bring those letters back.
 */
const FIRST_LETTERS_TO_TRY = 1;
/** The most that upstream takes. */
const MOST_AT_ONCE = 500;

const SECOND = 1_000;
/** To connect, and for each letter with the two seconds that upstream waits after it. */
const TIME_LIMIT = { toConnect: 120 * SECOND, forEachLetter: 30 * SECOND } as const;

/**
 * Sends what waits, in batches. The first failure that leaves a letter without a result ends the job, and
 * nothing here tries it again. Only a letter that the mail server refused for its text can be tried once
 * more: upstream takes follow-ups along with every call, those last.
 *
 * What went is told from the record alone. Upstream saves it after each letter, so at most one letter
 * went without a trace: the one it was at when it was cut off, or could not save. Only what waits for the
 * same request as a letter that bounced can go without one too.
 *
 * It also ends in the middle of a batch, in the pause between two letters, when the mail server refuses two
 * addresses in a row or the person's consent ends (`SendWatch`). Nothing is in doubt then.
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
  const sending = new Sending(job, mailbox, { ...options, limit }, hold);
  try {
    await job.runWithMail(mailbox, firstLettersToGo, (upstream) => sending.run(upstream));
  } catch (error) {
    sending.stop(error);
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
  private readonly wentOn: MailLog;
  private readonly fates = new Map<string, { readonly id: LetterId; readonly fate: Fate }>();
  /** What the mail server said to each letter, in order, without a second refusal of the same one. */
  private readonly tried: Tried[] = [];
  /** The names of the letters that upstream took off its queue. */
  private readonly gone = new Set<string>();
  /** The names of the letters that a call did not come to, because it ended after three refusals in a row. */
  private readonly passedOver = new Set<string>();
  private hasAsked = false;
  /** The letters whose address the mail server refused when it was asked. */
  private refusedWhenAsked: readonly LetterId[] = [];
  private hasCalled = false;
  /** Set from the call until it is known what became of its letters. A refused call does not set it. */
  private underway: Batch | undefined;
  /** Of the last call. */
  private watch: SendWatch | undefined;
  private readonly consent: ConsentOfSend;
  private isAnyKeptBack = false;
  private heldForConsent = 0;
  private end: Pick<SendResult, 'stopped' | 'mayHaveGone' | 'stoppedAt'> = { mayHaveGone: 'none' };

  constructor(
    private readonly job: PersonJob,
    private readonly mailbox: MailboxLogin,
    private readonly options: SendOptions & { readonly limit: number },
    private readonly hold: JobHold,
  ) {
    this.consent = new ConsentOfSend(job.folder.personId, job.people);
    this.log = new MailLog(job.logger, 'Sending mail stopped');
    this.wentOn = new MailLog(job.logger, 'Sending mail went on after an error');
  }

  async run(upstream: FolderSession): Promise<void> {
    await requireRecord(this.job);
    await this.checkConsent();
    this.isAnyKeptBack = isAnyKeptBack(await beginWithMail(upstream, this.hold));
    await this.checkChosen(upstream, this.leftRecord());
    for (;;) {
      const record = this.leftRecord();
      this.checkApproved(record);
      const batch = this.nextBatch(record);
      if (batch === undefined) break;
      if (batch.first > 0 && !this.options.acceptFirstLetterWarning) {
        this.heldForConsent = record.waiting.filter(isFirstLetter).filter(isSentByUpstream).length;
        return;
      }
      if (!this.hasAsked && !this.options.sendAllTheSame) {
        await this.checkMayGoOn();
        // This can take minutes, so all of it is looked at again after it.
        await this.askMailServer(record.waiting.filter(isSentByUpstream));
      }
      await this.checkMayGoOn();
      if (!(await this.send(upstream, batch))) break;
    }
    if (this.isAnyPassedOver()) throw new MailStop(REFUSED_IN_A_ROW);
  }

  /**
   * Asks the mail server once, before the first letter, whether it takes letters from this person. Upstream
   * would take a "no" for missing addresses, and never try those letters again.
   */
  private async askMailServer(waiting: readonly WaitingLetter[]): Promise<void> {
    this.hasAsked = true;
    const { logger, folder } = this.job;
    const from = await readSender(folder.home);
    const answer: MailCheckAnswer =
      from === undefined
        ? { outcome: 'not-asked', reason: 'each company gets a letter from another address' }
        : await this.job.askMailServer(this.mailbox, { from, to: waiting.map(({ to }) => to) });
    if (answer.outcome === 'not-asked') {
      logger.info('The mail server was not asked before sending', { reason: answer.reason });
      return;
    }
    if (answer.leftOut > 0) {
      logger.info('The mail server was not asked about every address before sending', {
        leftOut: answer.leftOut,
        reason: 'not every mail server takes their characters',
      });
    }
    if (answer.outcome === 'taken') return;
    const refused = new Set(answer.refused.map((to) => to.toLowerCase()));
    this.refusedWhenAsked = waiting.filter(({ to }) => refused.has(to.toLowerCase())).map(idOf);
    const { problem: stopped, reason, code } = answer;
    throw new MailStop({ stopped, reason, ...(code === undefined ? {} : { code }) });
  }

  /** Gives whether any letter was tried that was not before. */
  private async send(upstream: FolderSession, batch: Batch): Promise<boolean> {
    const { letters, first } = batch;
    const answer = await upstream
      .callTool(
        'fdb_send',
        // Upstream takes no 0. Without a first letter in the batch, none waits that it sends.
        { limit: String(Math.max(1, first)), ...(first > 0 ? { accept_warning: 'yes' } : {}) },
        {
          timeoutMs: TIME_LIMIT.toConnect + letters.length * TIME_LIMIT.forEachLetter,
          onStart: () => {
            this.hasCalled = true;
            this.underway = batch;
            this.watch = new SendWatch({
              home: this.job.folder.home,
              timers: this.job.timers,
              consent: this.consent,
              soFar: (record) => this.soFar(batch, record),
              interrupt: (why) => upstream.interrupt(why),
            });
          },
        },
      )
      .finally(() => this.watch?.end());
    const after = answer.ok ? this.leftRecord() : this.recordDespite(batch, answer.reason);
    const before = this.fates.size;
    const { isClear } = this.settle(batch, after, answer.ok);
    if (!isClear) {
      throw new MailStop({
        stopped: 'interrupted',
        reason: 'the record does not say what became of a letter',
      });
    }
    this.underway = undefined;
    if (isRefusingAddresses(this.tried)) throw new MailStop(ADDRESSES_REFUSED);
    return this.fates.size > before;
  }

  /** What the record tells while a call is under way. It notes nothing. */
  private soFar({ record, letters }: Batch, now: UpstreamRecord): SoFar {
    const all = callOutcomes(letters, record, now, false);
    const isRefusing = hasRefusedTwoInARow([...this.tried, ...this.triedIn(all)]);
    return {
      told: all.filter(({ fate }) => fate !== undefined).length,
      isThrough: all.every(({ fate, isInCall }) => fate !== undefined || !isInCall),
      why: isRefusing ? new MailStop(ADDRESSES_REFUSED) : undefined,
    };
  }

  /**
   * The record after a call that failed, if the failure is about no letter that is still to come: each one
   * had its result. That is so when the mail server answers the end of the connection with an error, and
   * when it refused three letters in a row and had refused all that come after them before. Anything else
   * ends the send.
   */
  private recordDespite({ record, letters, first }: Batch, reason: string): UpstreamRecord {
    const said = sendingFailure(reason);
    const after = this.leftOrLogged();
    if (after === undefined) throw new MailStop(said);
    const all = outcomes(record.waiting, record, after).filter(({ letter }) =>
      isSentByUpstream(letter),
    );
    const told = all.filter(({ fate }) => fate === 'sent' || fate === 'bounced').length;
    // Upstream counts a first letter that went after another one of its request bounced, without a line.
    const batch = new Set(letters.map(nameOf));
    const offQueue = all.filter(({ letter, fate, waits }) => {
      return fate === undefined && !waits && isFirstLetter(letter) && batch.has(nameOf(letter));
    });
    if (said.recorded !== told) {
      throw new MailStop(whatItMeans(said, told + offQueue.length));
    }

    // Upstream can say something else then: the mail server's answer to the end of the connection.
    const isInARow = said.letter !== 'unclear' && endedInRefusals(all);
    const failure = isInARow ? { ...REFUSED_IN_A_ROW, recorded: told } : said;
    const hadRefused = new Set(
      record.requests.filter(({ sendRefused }) => sendRefused).map(({ ref }) => ref),
    );
    // After any other failure, a letter that was refused before can be the one that it was at.
    const isNoMatter = ({ ref }: WaitingLetter): boolean => isInARow && hadRefused.has(ref);
    if (!isThrough(all, first, isNoMatter)) throw new MailStop(failure);
    for (const name of afterTheLast(all).map(({ letter }) => nameOf(letter))) {
      // Any other one is for a later batch, or `limit` holds it back.
      if (batch.has(name)) this.passedOver.add(name);
    }
    this.wentOn.add(new MailStop(isInARow ? failure : { ...failure, ...ENDED_AFTER_ALL }));
    return after;
  }

  /** Throws what stopped it if no letter was tried by then, and it is no result of sending mail. */
  stop(error: unknown): void {
    if (!this.hasCalled && !(error instanceof MailStop) && !isToldToStop(error, this.hold)) {
      throw error;
    }
    this.log.add(error, true);
    const failure: MailFailure & Pick<SendingFailure, 'letter'> = {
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
    const after = this.leftOrLogged();
    if (after === undefined) {
      this.end = { stopped, mayHaveGone: 'any' };
      return;
    }
    const { isClear, untold } = this.settle(this.underway, after, false);
    if (!isClear) {
      this.end = { stopped, mayHaveGone: 'any' };
      return;
    }
    const between = this.watch?.stoppedBetween;
    if (between !== undefined && between.fingerprint === after.fingerprint) {
      // No letter had begun after the last one that has a result.
      this.end = { stopped, mayHaveGone: 'none' };
      return;
    }
    const waiting = untold.filter(({ waits }) => waits).map(({ letter }) => letter);
    // Upstream took the others off its queue when another one of their request bounced. It can have sent any
    // of them without a line, up to the first one that still waits: it did not get past that one.
    const next = this.isAnyKeptBack ? -1 : untold.findIndex(({ waits }) => waits);
    const offQueue = (next < 0 ? untold : untold.slice(0, next)).filter(({ waits }) => !waits);
    const at = offQueue.length === 0 ? this.whereItStopped(failure, waiting) : undefined;
    const inDoubt = offQueue.length + (failure.letter === 'unclear' && waiting.length > 0 ? 1 : 0);
    // What it said to that letter before is no longer all there is to say.
    if (at !== undefined) this.fates.delete(nameOf(at));
    const hasAll = untold.length === 0;
    const isRefusing = hasAll && isRefusingAddresses(this.tried);
    if (isRefusing) this.log.add(new MailStop(ADDRESSES_REFUSED));
    this.end = {
      // It can have come to the end all the same.
      ...(isRefusing
        ? { stopped: ADDRESSES_REFUSED.stopped }
        : hasAll && this.nextBatch(after) === undefined
          ? {}
          : { stopped }),
      mayHaveGone: inDoubt === 0 ? 'none' : inDoubt === 1 ? 'one' : 'any',
      ...(at === undefined ? {} : { stoppedAt: idOf(at) }),
    };
  }

  result(): SendResult {
    const those = (fate: Fate): LetterId[] =>
      [...this.fates.values()].filter((each) => each.fate === fate).map(({ id }) => id);
    const [sent, bounced, refused] = [those('sent'), those('bounced'), those('refused')];
    const inDoubt = new Set(doubtfulBounces(this.tried).map(({ ref }) => ref));
    const doubtful = bounced.filter(({ ref }) => inDoubt.has(ref));
    if (bounced.length + refused.length > 0) {
      this.job.logger.warn('The mail server did not take every letter', {
        sent: sent.length,
        bounced: bounced.length,
        doubtful: doubtful.length,
        refused: refused.length,
      });
    }
    return {
      sent,
      bounced,
      doubtfulBounces: doubtful,
      refused,
      heldForConsent: this.heldForConsent,
      ...(this.refusedWhenAsked.length === 0 ? {} : { refusedWhenAsked: this.refusedWhenAsked }),
      ...this.end,
    };
  }

  /** A later call can have come to it. */
  private isAnyPassedOver(): boolean {
    return [...this.passedOver].some((name) => !this.fates.has(name));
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
   * Somebody can go back to fewer companies after the letters were approved, or before `prepare` took
   * them out. Upstream sends its whole queue, so then nothing goes.
   */
  private async checkChosen(upstream: FolderSession, record: UpstreamRecord): Promise<void> {
    this.checkApproved(record);
    const unsent = firstLettersToGo(record).filter(isUnsent);
    const asking: FolderSession = {
      listTools: (options) => upstream.listTools(options),
      callTool: async (...call) => {
        await confirm(this.hold);
        return upstream.callTool(...call);
      },
      interrupt: (why) => upstream.interrupt(why),
    };
    const others = await notChosen(asking, this.job.folder.home, unsent, this.options.chosen);
    if (others.length === 0) return;
    throw new MailStop({
      stopped: 'not-chosen',
      reason: `first letters to ${String(others.length)} companies wait that are not chosen any more`,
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
    const isSure = this.tried.length > 0 && this.tried.at(-1)?.fate !== 'bounced';
    const atOnce = isSure ? FIRST_LETTERS_AT_ONCE : FIRST_LETTERS_TO_TRY;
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

  /** Before each call, and before the mail server is asked. */
  private async checkMayGoOn(): Promise<void> {
    await this.checkRoom();
    await confirm(this.hold);
    await this.checkConsent();
  }

  private async checkConsent(): Promise<void> {
    const why = await this.consent.whyNot();
    if (why !== undefined) throw why;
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
  private leftRecord(): UpstreamRecord {
    const record = this.job.leftRecord();
    if (record.fingerprint !== undefined) return record;
    throw new UpstreamError('unreadable-record', "The person's record is gone");
  }

  /** The record tells what upstream did until it ended. */
  private leftOrLogged(): UpstreamRecord | undefined {
    try {
      return this.leftRecord();
    } catch (error) {
      this.log.add(error);
      return undefined;
    }
  }

  /**
   * Notes what one call did. `untold` are the letters of the batch that upstream may not have come to, in
   * order: it wrote nothing about them. It is not clear when one of them no longer waits for a reason that
   * the app does not know.
   */
  private settle(
    { record, letters }: Batch,
    after: UpstreamRecord,
    isFinished: boolean,
  ): { readonly isClear: boolean; readonly untold: readonly Outcome[] } {
    const all = callOutcomes(letters, record, after, isFinished);
    this.tried.push(...this.triedIn(all));
    let isClear = true;
    for (const { letter, waits, fate, isWithBounced } of all) {
      const name = nameOf(letter);
      if (!waits) this.gone.add(name);
      // Refused for its text, and then taken off the queue because another one of its request bounced.
      const isLost = isWithBounced && (fate === undefined || fate === 'refused');
      const became = isLost ? 'bounced' : fate;
      if (became === undefined) {
        isClear &&= waits;
        continue;
      }
      // Last, also when it was refused before.
      this.fates.delete(name);
      this.fates.set(name, { id: idOf(letter), fate: became });
    }
    return { isClear, untold: all.filter(({ fate, isInCall }) => isInCall && fate === undefined) };
  }

  /** What the mail server said to the letters of one call. A second refusal of the same one says nothing new. */
  private triedIn(all: readonly CallOutcome[]): readonly Tried[] {
    return all.flatMap(({ letter, fate }) =>
      fate === undefined || (fate === 'refused' && this.fates.has(nameOf(letter)))
        ? []
        : [{ ref: letter.ref, to: letter.to, fate }],
    );
  }

  private whereItStopped(
    { letter, stopped }: MailFailure & Pick<SendingFailure, 'letter'>,
    untold: readonly WaitingLetter[],
  ): WaitingLetter | undefined {
    if (letter === 'untouched') return undefined;
    if (stopped === 'address-not-supported') return untold.find(({ to }) => !/^[ -~]*$/.test(to));
    // Upstream passes over a letter that its rules by region keep back, and the record does not tell.
    return this.isAnyKeptBack ? undefined : untold[0];
  }
}

const ADDRESSES_REFUSED: MailFailure = {
  stopped: 'addresses-refused',
  reason: 'the mail server refuses the address of one letter after another',
};

const REFUSED_IN_A_ROW = {
  stopped: 'interrupted',
  reason: 'the mail server refused several letters in a row',
  letter: 'untouched',
} as const;

const ENDED_AFTER_ALL: MailFailure = {
  stopped: 'interrupted',
  reason: 'upstream ended with an error after the last letter had its result',
};

/** When upstream counted another number of letters than it wrote down. */
function whatItMeans(failure: SendingFailure, mostTold: number): SendingFailure {
  if (failure.recorded <= mostTold || failure.stopped === 'disk-full') {
    return { ...failure, letter: 'unclear' };
  }
  return {
    ...failure,
    stopped: 'disk-full',
    reason: 'upstream could not save what became of a letter',
    letter: 'unclear',
  };
}

const isFirstLetter = ({ followUp }: LetterId): boolean => followUp === undefined;
const isSentByUpstream = ({ byHandOnly }: WaitingLetter): boolean => !byHandOnly;

/** The requests whose first letter waits for upstream to send it, also when it goes for the second time. */
function firstLettersToGo({ requests, waiting }: UpstreamRecord): readonly UpstreamRequest[] {
  const first = waiting.filter(isFirstLetter).filter(isSentByUpstream);
  const refs = new Set<string>(first.map(({ ref }) => ref));
  return requests.filter(({ ref }) => refs.has(ref));
}

/** Whether upstream sends some letters to nobody, because of its rules by region. */
function isAnyKeptBack(status: JsonRecord): boolean {
  const counts = own(status, 'by_state');
  return (
    !isRecord(counts) ||
    Object.keys(counts).some((words) => words.startsWith('outside current regional coverage'))
  );
}
