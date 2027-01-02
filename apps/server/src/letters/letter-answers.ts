import {
  connectedSettings,
  connectionFingerprint,
  consentFingerprint,
  isAbout,
  isLookOn,
  isMailProblem,
  letterName,
  lettersToday,
  listVersionShown,
  mailProblemCode,
  mostThatWent,
  triesSince,
  withoutKeptBack,
  type AccessDecision,
  type AccessService,
  type Actor,
  type Clock,
  type CountedAsSent,
  type CredentialStore,
  type DailyLimit,
  type FolderDetails,
  type Job,
  type JobRepository,
  type KeptBackReminders,
  type LetterId,
  type LetterInDoubt,
  type LettersToCheck,
  type Logger,
  type MailConnection,
  type NamedLetter,
  type OpenJobs,
  type People,
  type Person,
  type PersonId,
  type ProblemCode,
  type RefusedLetter,
  type RemindersWait,
  type Replies,
  type RequestRef,
  type RequestRepository,
  type RequestSummary,
  type SaidToHaveGone,
  type Sending,
  type SendingEnded,
  type SendingLetter,
  type SendingRepository,
  type SendStop,
  type SentLetters,
  type SentLine,
  type StoredRequests,
  type StoredSending,
  type TextHash,
  type WaitingLetter,
  type WhyNotSend,
} from '@unlisted/core';
import type { HistoryLine } from '@unlisted/upstream-adapter';
import { SOMEBODY } from '../audit/shown-accounts.js';
import type { KnownPlaces } from '../people/known-places.js';
import type { CountedLetters } from '../requests/counted-letters.js';
import { DamageReports } from '../requests/damage-reports.js';
import type { HoldOf } from '../requests/request-answers.js';
import { timelineOf } from '../requests/timeline.js';
import type { GoneByFolder, LettersFromJobs, WentSoFar } from './gone-by-folder.js';
import { lastSend, type LastSend } from './last-send.js';
import { onlyTakesOut } from './letter-decisions.js';
import { unclearAnswers, waitingLetterAnswer } from './waiting-letter.js';

export interface LetterAnswersParts {
  readonly access: Pick<AccessService, 'authorise'>;
  readonly people: Pick<People, 'find'>;
  readonly requests: Pick<RequestRepository, 'load' | 'list'>;
  readonly sendings: Pick<
    SendingRepository,
    'find' | 'findLast' | 'listInDoubt' | 'listTries' | 'listUndone'
  >;
  readonly folderDetails: Pick<FolderDetails, 'versionIn'>;
  readonly jobs: Pick<JobRepository, 'find' | 'listNewest'>;
  readonly openJobs: Pick<OpenJobs, 'hasOpenJobs'>;
  readonly goneByFolder: Pick<GoneByFolder, 'of'>;
  readonly mailboxes: Pick<CredentialStore, 'listMailConnections'>;
  readonly remindersWait: Pick<RemindersWait, 'lookOf'>;
  readonly keptBackReminders: Pick<KeptBackReminders, 'of'>;
  readonly replies: Pick<Replies, 'list'>;
  readonly countedLetters: Pick<CountedLetters, 'among'>;
  readonly places: KnownPlaces;
  readonly readHistoryLine: (line: string) => HistoryLine;
  readonly daily: DailyLimit;
  readonly hash: TextHash;
  readonly clock: Clock;
  readonly logger: Logger;
}

type Answer<Value, Reason> =
  { readonly ok: true; readonly answer: Value } | { readonly ok: false; readonly reason: Reason };
type No = 'no_such_person' | 'no_access' | 'insufficient_right';

/** As many as the page with the runs shows. */
const MOST_RUNS = 100;

/**
 * What the pages with letters get to know: those that wait, what became of the last send, and all that went.
 * Each method asks first who may see the person, and says nothing else to those who may not. Nothing of a
 * letter is ever in the log.
 */
export class LetterAnswers {
  private readonly damage: DamageReports;

  constructor(private readonly parts: LetterAnswersParts) {
    this.damage = new DamageReports(parts.logger);
  }

  async letters(
    actor: Actor,
    personId: PersonId,
    holdOf: HoldOf,
  ): Promise<Answer<LettersToCheck, No | 'unreadable'>> {
    const { access, clock, daily, hash, mailboxes, places, requests, sendings } = this.parts;
    const decision = await access.authorise(actor, personId, 'view');
    if (!decision.allowed) return { ok: false, reason: decision.reason };
    const found = await this.parts.people.find(actor, personId);
    if (!found.ok) {
      const isGone = found.reason === 'no_such_person';
      return { ok: false, reason: isGone ? 'no_such_person' : 'unreadable' };
    }
    const { person } = found;
    const loaded = await requests.load(personId);
    if (loaded === undefined) return { ok: false, reason: 'no_such_person' };
    const keptBack = await this.parts.keptBackReminders.of(personId);
    const stored = { ...loaded, waiting: withoutKeptBack(loaded.waiting, keptBack) };
    const damaged = stored.damaged.waiting;
    this.damage.report(`the waiting letters of ${personId}`, personId, damaged);

    const now = clock.now();
    const { isOneMoreUsed, left, limit } = lettersToday({
      ...{ now, timeZone: daily.timeZone, limit: daily.letters, letters: [] },
      tries: await sendings.listTries(personId, triesSince(now)),
    });
    const [mailbox] = await mailboxes.listMailConnections(personId);
    const undone = (await sendings.listUndone(personId)).filter((each) =>
      stored.waiting.some((letter) => isAbout(each, letter)),
    );
    const mayApprove = decision.via === 'owner';
    const maySeeMailbox = (await access.authorise(actor, personId, 'manage')).allowed;
    const { consent } = person;
    const requestOf = new Map(
      stored.requests.map((request) => [
        request.ref,
        stored.notCovered?.has(request.ref) === true
          ? { ...request, notCovered: true as const }
          : request,
      ]),
    );
    const unclear = await this.unclearAnswers(actor, personId, stored.waiting);
    const look = await this.parts.remindersWait.lookOf(personId);
    const isOn = look !== undefined && (await isLookOn(this.parts.jobs, personId, look));
    const inFolder = await this.parts.folderDetails.versionIn(personId);
    const isBehind = inFolder !== person.profileVersion;
    const counted = await this.parts.countedLetters.among(personId, loaded);
    const answer: LettersToCheck = {
      listVersion: listVersionShown(stored.lettersVersion, undone, hash),
      detailsVersion: person.profileVersion,
      consent: mayApprove && consent ? consentFingerprint(consent, hash) : undefined,
      mailbox: mayApprove && mailbox ? connectionFingerprint(mailbox, hash) : undefined,
      ...(maySeeMailbox ? { hasMailbox: mailbox !== undefined } : {}),
      letters: stored.waiting.map((letter) =>
        waitingLetterAnswer(
          this.parts,
          letter,
          requestOf.get(letter.ref),
          stored.sent.filter(({ ref }) => ref === letter.ref),
          undone,
          unclear,
          isBehind,
          counted,
        ),
      ),
      hasLetters: places.of(person.profile)?.hasLetters ?? false,
      today: { limit, left, isOneMoreUsed },
      whyNotSend: await this.whyNotSend({ decision, person, mailbox, stored, isBehind }, holdOf),
      remindersWait: look !== undefined,
      failedLook: isOn ? undefined : look,
      damaged: damaged.length,
    };
    return { ok: true, answer };
  }

  /** What became of the last send, or how far the one is that is on. */
  async sending(
    actor: Actor,
    personId: PersonId,
    fromJobs: LettersFromJobs,
  ): Promise<Answer<Sending, No | 'unreadable'>> {
    const decision = await this.parts.access.authorise(actor, personId, 'view');
    if (!decision.allowed) return { ok: false, reason: decision.reason };
    const last = await lastSend(this.parts, personId);
    const { requests, waiting } = await this.parts.requests.list(personId);
    const { inDoubt, isAtWork, job } = last;
    const sending = withoutNotCovered(last, requests);
    if (sending === undefined) return { ok: true, answer: { state: 'none' } };
    const sendId = sending === 'unreadable' ? inDoubt[0]?.sendId : sending.id;
    const its = inDoubt.filter((letter) => letter.sendId === sendId);
    const known = isAtWork ? NONE : await this.parts.goneByFolder.of(personId, its, fromJobs);
    if (sending === 'unreadable') return this.damagedSending(personId, last, known);
    const { id } = sending;
    if (isAtWork) {
      const toSend = sending.letters.filter(({ part }) => part === 'send');
      const gone = new Set(
        (await this.goneSoFar(personId, its, fromJobs.wentSoFar)).map(letterName),
      );
      const went = toSend.filter(
        (letter) => letter.state === 'went' || gone.has(letterName(letter)),
      );
      const state = job?.state === 'running' ? 'running' : 'waiting';
      const held = await this.heldBackOf(sending, toSend);
      const counts = {
        of: toSend.length - held - withoutTurn(sending).length,
        ...(held === 0 ? {} : { forAnotherDay: held }),
      };
      return { ok: true, answer: { state, id, went: went.map(named), ...counts } };
    }
    const keptBack = await this.parts.keptBackReminders.of(personId);
    const stillWaits = new Set(withoutKeptBack(waiting, keptBack).map(letterName));
    const answer = {
      ...endedAnswer(
        {
          ...sending,
          letters: known === 'unreadable' ? sending.letters : sending.letters.map(asKnown(known)),
        },
        { inDoubt: its, stillWaits, job, isFolderReadable: known !== 'unreadable' },
      ),
      canCloseAnyway: await this.canCloseAnyway(personId, sending.letters),
    };
    return { ok: true, answer };
  }

  /** Everything that went, also what the person sent or submitted. */
  async sent(actor: Actor, personId: PersonId, search = ''): Promise<Answer<SentLetters, No>> {
    const decision = await this.parts.access.authorise(actor, personId, 'view');
    if (!decision.allowed) return { ok: false, reason: decision.reason };
    const stored = await this.parts.requests.load(personId);
    if (stored === undefined) return { ok: false, reason: 'no_such_person' };
    this.damage.report(`the sent letters of ${personId}`, personId, stored.damaged.sent);
    const counted = await this.parts.countedLetters.among(personId, stored);
    const lines = this.linesOf(stored, counted);
    const part = search.trim().toLowerCase();
    const sent = lines.filter(({ company }) => company.toLowerCase().includes(part));
    return {
      ok: true,
      answer: { sent, total: lines.length, damaged: stored.damaged.sent.length },
    };
  }

  private async whyNotSend(
    {
      decision,
      mailbox,
      person,
      stored,
      isBehind,
    }: {
      readonly decision: Extract<AccessDecision, { readonly allowed: true }>;
      readonly person: Person;
      readonly mailbox: MailConnection | undefined;
      readonly stored: StoredRequests;
      readonly isBehind: boolean;
    },
    holdOf: HoldOf,
  ): Promise<WhyNotSend | undefined> {
    if (decision.via !== 'owner') return 'only-the-owner';
    const last = await lastSend(this.parts, person.id);
    if (last.isAtWork) return 'letters-on-their-way';
    const jobs = await this.parts.jobs.listNewest(person.id, MOST_RUNS);
    // While a job is at work, nobody can say whether it leaves the folder as it should be.
    const isAtWork = jobs.some(({ state }) => state === 'running');
    if (!isAtWork && (await holdOf(person.id)) !== undefined) return 'on-hold';
    if (person.consent === undefined) return 'no-consent';
    if (last.inDoubt.some(({ state }) => state !== 'to-mark')) return 'open-question';
    const isTelling = await this.parts.openJobs.hasOpenJobs(person.id, 'act');
    if (last.inDoubt.length > 0 || isTelling) return 'still-telling';
    if (mailbox === undefined) return person.sendsByHand ? 'sends-by-hand' : 'no-mailbox';
    if (connectedSettings(mailbox) === undefined) return 'mailbox-not-ready';
    if (stored.damaged.waiting.length > 0) return 'unreadable';
    if (stored.waiting.length > 0 && isBehind) return 'folder-behind';
    // The newest first. One that failed or was cut off has taken nothing out, as far as anybody knows.
    const takingOut = jobs.find(
      (job) => job.kind === 'prepare' && (job.state === 'done' || onlyTakesOut(job)),
    );
    if (takingOut !== undefined && takingOut.state !== 'done') return 'not-chosen';
    const ended = last.sending === 'unreadable' ? undefined : last.sending?.ended;
    if (ended?.stopped !== 'not-chosen') return undefined;
    const isTakenOut = jobs.some(
      ({ createdAt, kind, state }) =>
        kind === 'prepare' && state === 'done' && createdAt >= ended.at,
    );
    return isTakenOut ? undefined : 'not-chosen';
  }

  /**
   * How many letters of a send that is on wait for another day. Right before the first letter, the job saved how
   * many may go. Before that, it is how it stands now. Once it has ended, `tries` has another meaning, and nothing
   * stored has the limit that counted.
   */
  private async heldBackOf(
    { beganAt, ended, personId, tries }: StoredSending,
    toSend: readonly SendingLetter[],
  ): Promise<number> {
    if (ended !== undefined) return 0;
    if (beganAt !== undefined) return Math.max(0, toSend.length - tries);
    const { clock, daily, sendings } = this.parts;
    const now = clock.now();
    const { heldBack, followUpsHeldBack } = lettersToday({
      ...{ now, timeZone: daily.timeZone, limit: daily.letters },
      tries: await sendings.listTries(personId, triesSince(now)),
      letters: toSend.map((letter) => ({ ...letter, byHandOnly: false })),
    });
    return heldBack + followUpsHeldBack;
  }

  /** The same by request for all letters that wait. Nothing is asked for when none is a reminder. */
  private async unclearAnswers(
    actor: Actor,
    personId: PersonId,
    waiting: readonly Pick<WaitingLetter, 'kind'>[],
  ): Promise<ReadonlyMap<RequestRef, Date>> {
    if (!waiting.some(({ kind }) => kind === 'reminder')) return new Map();
    const received = await this.parts.replies.list(actor, personId);
    // Somebody can have lost the right to see them a moment ago.
    return received.ok ? unclearAnswers(received.replies) : new Map();
  }

  /** While a send is on. Nobody is asked about a letter then. */
  private async goneSoFar(
    personId: PersonId,
    letters: readonly LetterInDoubt[],
    wentSoFar: WentSoFar,
  ): Promise<readonly LetterId[]> {
    if (letters.length === 0) return [];
    // The removal tool writes to the file at this moment. The next question comes soon.
    return wentSoFar(personId, letters).catch(() => []);
  }

  private async canCloseAnyway(
    personId: PersonId,
    letters: readonly Pick<SendingLetter, 'state'>[],
  ): Promise<boolean> {
    return (
      letters.some(({ state }) => state === 'to-mark') &&
      !(await this.parts.openJobs.hasOpenJobs(personId, 'act'))
    );
  }

  /** The letters in doubt can be read one by one, so somebody can still say what became of them. */
  private async damagedSending(
    personId: PersonId,
    { inDoubt, isAtWork, job }: LastSend,
    found: ReadonlySet<string> | 'unreadable',
  ): Promise<Answer<Sending, 'unreadable'>> {
    const [first] = inDoubt;
    if (first === undefined) return { ok: false, reason: 'unreadable' };
    const { sendId: id } = first;
    const its = inDoubt.filter(({ sendId }) => sendId === id);
    if (isAtWork) return { ok: true, answer: { state: 'running', id, went: [], of: its.length } };
    const known = found === 'unreadable' ? NONE : found;
    const answer: SendingEnded = {
      ...{ state: 'ended', id, at: job?.finishedAt?.toISOString() },
      went: its.filter((letter) => known.has(letterName(letter))).map(named),
      ...{ notDelivered: [], doubtful: [], refused: [], refusedWhenAsked: [] },
      ...{ setAside: [], stillWait: [] },
      stopped: { why: 'damaged', problemCode: codeOf('damaged'), letter: undefined },
      // How many of them can have gone is not known, because nobody can read how many could go.
      ...questionsAbout(
        its.filter((letter) => !known.has(letterName(letter))),
        its,
      ),
      ...(found === 'unreadable' ? FOLDER_UNREADABLE : {}),
      canCloseAnyway: await this.canCloseAnyway(personId, its),
      mayHaveGone: 'any',
    };
    return { ok: true, answer };
  }

  private linesOf({ requests, sent }: StoredRequests, counted: CountedAsSent): readonly SentLine[] {
    const known = new Set<string>(requests.map(({ ref }) => ref));
    const lines = requests.flatMap((request) =>
      timelineOf({
        request,
        sent: sent.filter(({ ref }) => ref === request.ref),
        replies: [],
        history: request.log.map(this.parts.readHistoryLine),
        who: () => SOMEBODY,
        counted,
      }).flatMap((entry): SentLine[] => {
        const { ref, brokerName: company } = request;
        if (entry.kind === 'form') {
          const { at, text } = entry;
          return [
            {
              ref,
              company,
              at,
              kind: undefined,
              how: 'form',
              to: undefined,
              subject: undefined,
              text,
            },
          ];
        }
        return entry.kind === 'letter' ? [lineOf(company, entry.at, entry.letter)] : [];
      }),
    );
    // The removal tool has forgotten their requests, or those cannot be read. The letters went all the same.
    const others = sent
      .filter(({ ref }) => !known.has(ref))
      .map((letter) => {
        const { brokerName, sentAt, subject, to, ...rest } = letter;
        const isCounted = counted.letters.has(letter);
        return lineOf(brokerName, sentAt?.toISOString(), {
          ...{ ...rest, subject, to },
          ...(isCounted ? { countedAsSent: true } : {}),
        });
      });
    const timeOf = ({ at }: SentLine): number => (at === undefined ? -Infinity : Date.parse(at));
    // Of those at the same time, the last one that went comes first as well.
    return [...lines, ...others].reverse().sort((a, b) => {
      const [first, second] = [timeOf(a), timeOf(b)];
      return first === second ? 0 : second - first;
    });
  }
}

const NONE: ReadonlySet<string> = new Set();
const FOLDER_UNREADABLE = { folderUnreadable: true } as const;

const asKnown =
  (known: ReadonlySet<string>) =>
  (letter: SendingLetter): SendingLetter =>
    known.has(letterName(letter)) ? { ...letter, state: 'went' } : letter;

const lineOf = (
  company: string,
  at: string | undefined,
  {
    countedAsSent,
    followUp,
    kind,
    ref,
    subject,
    text,
    to,
  }: Omit<SentLine, 'at' | 'company' | 'how'>,
): SentLine => ({
  ref,
  ...(followUp === undefined ? {} : { followUp }),
  company,
  at,
  kind,
  // The app always notes where a letter goes. Upstream does not.
  how: to === undefined && countedAsSent !== true ? 'not-by-the-app' : 'mail',
  to,
  subject,
  text,
  ...(countedAsSent === true ? { countedAsSent } : {}),
});

const named = ({
  brokerName: company,
  followUp,
  kind,
  ref,
}: Pick<SendingLetter, 'brokerName' | 'followUp' | 'kind' | 'ref'>): NamedLetter => ({
  ref,
  ...(followUp === undefined ? {} : { followUp }),
  company,
  kind,
});

/** Whether a letter went only because somebody said so. */
const wentAsSaid = (letter: SendingLetter): readonly SaidToHaveGone[] => {
  const { said } = letter;
  return said === 'went' || said === 'count-as-sent' || said === 'close-anyway'
    ? [{ ...named(letter), said }]
    : [];
};

const questionsAbout = (
  letters: readonly Pick<
    SendingLetter,
    'brokerName' | 'followUp' | 'kind' | 'ref' | 'state' | 'said'
  >[],
  inDoubt: readonly LetterInDoubt[],
): Pick<SendingEnded, 'open' | 'toTell'> => ({
  open: letters
    .filter(({ state }) => state === 'open' || state === 'cannot-tell')
    .map((letter) => {
      const its = inDoubt.find((each) => letterName(each) === letterName(letter))?.letter;
      return {
        ...named(letter),
        said: letter.state === 'open' ? 'nothing' : 'cannot-tell',
        ...(its === undefined ? {} : { to: its.to, subject: its.subject }),
      };
    }),
  toTell: letters
    .filter(({ state }) => state === 'to-mark')
    .map((letter) =>
      letter.said === 'went' || letter.said === 'count-as-sent'
        ? { ...named(letter), said: letter.said }
        : named(letter),
    ),
});

/**
 * First letters that were to go and had no turn, although nothing stopped the send. An answer or a reminder is
 * never among them, because the limit of the day holds none back alone.
 */
const withoutTurn = ({ ended, letters }: StoredSending): readonly SendingLetter[] =>
  ended === undefined || ended.stopped !== undefined || ended.mayHaveGone !== 'none'
    ? []
    : letters.filter(
        ({ followUp, part, said, state }) =>
          // Of one with an answer, somebody was asked, and said that it did not go.
          part === 'send' && state === 'waits' && followUp === undefined && said === undefined,
      );

/**
 * A send without the letters that the removal tool has no checked way for. They are approved with the others,
 * and nobody expected them to go.
 */
function withoutNotCovered(
  { isAtWork, sending }: LastSend,
  requests: readonly RequestSummary[],
): LastSend['sending'] {
  if (sending === undefined || sending === 'unreadable') return sending;
  const notCovered = new Set(requests.flatMap((one) => (one.notCovered === true ? [one.ref] : [])));
  const didNotGo = ({ said, state }: SendingLetter): boolean =>
    said === undefined && (state === 'waits' || (isAtWork && state === 'open'));
  return {
    ...sending,
    letters: sending.letters.filter((one) => !(notCovered.has(one.ref) && didNotGo(one))),
  };
}

function endedAnswer(
  sending: StoredSending,
  {
    inDoubt,
    isFolderReadable,
    job,
    stillWaits,
  }: {
    readonly isFolderReadable: boolean;
    readonly inDoubt: readonly LetterInDoubt[];
    readonly job: Job | undefined;
    readonly stillWaits: ReadonlySet<string>;
  },
): Omit<SendingEnded, 'canCloseAnyway'> {
  const { approvedAt, beganAt, ended, id, letters } = sending;
  // Its job is over, and has not said how it ended. The next approval or answer notes the same.
  const { at, mayHaveGone, stopped, stoppedAt }: NonNullable<StoredSending['ended']> = ended ?? {
    at: job?.finishedAt ?? approvedAt,
    // That one never began, because whoever approved may not send any more.
    stopped: job?.failure === 'not-allowed' ? 'not-allowed' : 'cut-off',
    mayHaveGone: beganAt === undefined ? 'none' : 'any',
  };
  const those = (...states: readonly SendingLetter['state'][]): readonly SendingLetter[] =>
    letters.filter(({ state }) => states.includes(state));
  // Somebody can have set one aside since, or sent it by hand.
  const waitsStill = (letter: SendingLetter): boolean => stillWaits.has(letterName(letter));
  const withPrint = (letter: SendingLetter): RefusedLetter => ({
    ...named(letter),
    fingerprint: letter.fingerprint,
  });
  const stillWait = those('waits').filter(
    (letter) => letter.part !== 'by-hand' && waitsStill(letter),
  );
  const hadNoTurn = withoutTurn(sending).filter(waitsStill).length;
  const atMost = (state: 'open' | 'cannot-tell'): number | undefined =>
    those(state).length === 0 || !isFolderReadable ? undefined : mostThatWent(sending, state);
  const [openAtMost, unsureAtMost] = [atMost('open'), atMost('cannot-tell')];
  const stoppedLetter =
    stoppedAt && letters.find((letter) => letterName(letter) === letterName(stoppedAt));
  return {
    state: 'ended',
    id,
    ...(beganAt === undefined ? {} : { beganAt: beganAt.toISOString() }),
    at: at.toISOString(),
    went: those('went').map(named),
    saidToHaveGone: those('went').flatMap(wentAsSaid),
    of: letters.filter(({ part, state }) => part !== 'by-hand' && state !== 'set-aside').length,
    notDelivered: those('not-delivered', 'doubtful').map(named),
    doubtful: those('doubtful').map(named),
    refused: those('refused').filter(waitsStill).map(withPrint),
    refusedWhenAsked: those('refused-when-asked').filter(waitsStill).map(withPrint),
    setAside: those('set-aside').map(named),
    stillWait: stillWait.map(named),
    ...(hadNoTurn === 0 ? {} : { hadNoTurn }),
    stopped: stopped && {
      why: stopped,
      problemCode: codeOf(stopped),
      letter: stoppedLetter && named(stoppedLetter),
    },
    ...questionsAbout(letters, inDoubt),
    ...(openAtMost === undefined ? {} : { openAtMost }),
    ...(unsureAtMost === undefined ? {} : { unsureAtMost }),
    ...(isFolderReadable ? {} : FOLDER_UNREADABLE),
    mayHaveGone,
  };
}

/** What somebody decided, or time. The page says it in words of its own, and there is nothing to repair. */
const NO_FAILURE: readonly SendStop[] = ['no-consent', 'not-chosen', 'answer-said'];

/** Undefined when nothing went wrong in the app or at the mail server. */
function codeOf(stop: SendStop): ProblemCode | undefined {
  if (NO_FAILURE.includes(stop)) return undefined;
  if (isMailProblem(stop)) return mailProblemCode(stop);
  if (stop === 'unknown-place' || stop === 'unknown-law') return 'JOB-09';
  return stop === 'cut-off' || stop === 'damaged' || stop === 'not-set-aside'
    ? 'APP-01'
    : undefined;
}
