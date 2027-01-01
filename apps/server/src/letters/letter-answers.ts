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
  triesSince,
  withoutKeptBack,
  type AccessDecision,
  type AccessService,
  type Actor,
  type Clock,
  type CredentialStore,
  type DailyLimit,
  type FolderDetails,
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
  type RequestRepository,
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
  type WhyNotSend,
} from '@unlisted/core';
import type { HistoryLine } from '@unlisted/upstream-adapter';
import type { KnownPlaces } from '../people/known-places.js';
import { DamageReports } from '../requests/damage-reports.js';
import type { HoldOf } from '../requests/request-answers.js';
import { timelineOf } from '../requests/timeline.js';
import { lastSend, type LastSend } from './last-send.js';
import { onlyTakesOut } from './letter-decisions.js';
import { waitingLetterAnswer } from './waiting-letter.js';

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
  readonly mailboxes: Pick<CredentialStore, 'listMailConnections'>;
  readonly remindersWait: Pick<RemindersWait, 'lookOf'>;
  readonly keptBackReminders: Pick<KeptBackReminders, 'of'>;
  readonly places: KnownPlaces;
  readonly readHistoryLine: (line: string) => HistoryLine;
  readonly daily: DailyLimit;
  readonly hash: TextHash;
  readonly clock: Clock;
  readonly logger: Logger;
}

/**
 * Those of these letters that have gone by now, from what the removal tool has noted while it sends. It comes
 * from the jobs, because only they have the folder of a person.
 */
export type WentSoFar = (
  personId: PersonId,
  letters: readonly LetterInDoubt[],
) => Promise<readonly LetterId[]>;

/** Both come from the jobs. */
export interface LettersFromJobs {
  readonly holdOf: HoldOf;
  readonly wentSoFar: WentSoFar;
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
    const laws = new Map(stored.requests.map(({ law, ref }) => [ref, law]));
    const look = await this.parts.remindersWait.lookOf(personId);
    const isOn = look !== undefined && (await isLookOn(this.parts.jobs, personId, look));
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
          laws.get(letter.ref),
          stored.sent.filter(({ ref }) => ref === letter.ref),
          undone,
        ),
      ),
      hasLetters: places.of(person.profile)?.hasLetters ?? false,
      today: { limit, left, isOneMoreUsed },
      whyNotSend: await this.whyNotSend({ decision, person, mailbox, stored }, holdOf),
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
    { holdOf, wentSoFar }: LettersFromJobs,
  ): Promise<Answer<Sending, No | 'unreadable'>> {
    const decision = await this.parts.access.authorise(actor, personId, 'view');
    if (!decision.allowed) return { ok: false, reason: decision.reason };
    const last = await lastSend(this.parts, personId);
    const { inDoubt, isAtWork, job, sending } = last;
    if (sending === undefined) return { ok: true, answer: { state: 'none' } };
    const sendId = sending === 'unreadable' ? inDoubt[0]?.sendId : sending.id;
    const its = inDoubt.filter((letter) => letter.sendId === sendId);
    const known = isAtWork ? NONE : await this.goneWhileHeld(personId, its, { holdOf, wentSoFar });
    if (sending === 'unreadable') return this.damagedSending(personId, last, known);
    const { id } = sending;
    if (isAtWork) {
      const toSend = sending.letters.filter(({ part }) => part === 'send');
      const gone = new Set((await this.goneOf(personId, its, wentSoFar)).map(letterName));
      const went = toSend.filter(
        (letter) => letter.state === 'went' || gone.has(letterName(letter)),
      );
      const state = job?.state === 'running' ? 'running' : 'waiting';
      const held = await this.heldBackOf(sending);
      const counts = { of: toSend.length - held, ...(held === 0 ? {} : { forAnotherDay: held }) };
      return { ok: true, answer: { state, id, went: went.map(named), ...counts } };
    }
    const { waiting } = await this.parts.requests.list(personId);
    const keptBack = await this.parts.keptBackReminders.of(personId);
    const stillWaits = new Set(withoutKeptBack(waiting, keptBack).map(letterName));
    // When something stopped it, nobody can tell which of them had no turn because of that.
    const isToTheEnd = sending.ended !== undefined && sending.ended.stopped === undefined;
    const answer = {
      ...endedAnswer(
        { ...sending, letters: sending.letters.map(asKnown(known)) },
        stillWaits,
        job?.finishedAt,
        isToTheEnd ? await this.heldBackOf(sending) : 0,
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
    const lines = this.linesOf(stored);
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
    }: {
      readonly decision: Extract<AccessDecision, { readonly allowed: true }>;
      readonly person: Person;
      readonly mailbox: MailConnection | undefined;
      readonly stored: StoredRequests;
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
    if (mailbox === undefined) return 'no-mailbox';
    if (connectedSettings(mailbox) === undefined) return 'mailbox-not-ready';
    if (stored.damaged.waiting.length > 0) return 'unreadable';
    const inFolder = await this.parts.folderDetails.versionIn(person.id);
    if (stored.waiting.length > 0 && inFolder !== person.profileVersion) return 'folder-behind';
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
   * How many of the letters that were approved could not go on the day of the send, because of the limit. It is
   * worked out as the job does it right before the first letter. Before that, it is how it stands now.
   */
  private async heldBackOf({ beganAt, letters, personId }: StoredSending): Promise<number> {
    const { clock, daily, sendings } = this.parts;
    const at = beganAt ?? clock.now();
    const tries = await sendings.listTries(personId, triesSince(at));
    const { heldBack, followUpsHeldBack } = lettersToday({
      ...{ now: at, timeZone: daily.timeZone, limit: daily.letters },
      // Without this send, and without those after it.
      tries: tries.filter((each) => each.beganAt < at),
      letters: letters
        .filter(({ part }) => part === 'send')
        .map((letter) => ({ ...letter, byHandOnly: false })),
    });
    return heldBack + followUpsHeldBack;
  }

  /**
   * After a send that was cut off, those in doubt that have gone, as the removal tool has noted. They are stored
   * as gone only when an admin has looked at the folder, and nothing can be sent before that. So until then the
   * answer says it, and nobody is asked about them. Without a hold, the next job stores it.
   */
  private async goneWhileHeld(
    personId: PersonId,
    letters: readonly LetterInDoubt[],
    { holdOf, wentSoFar }: LettersFromJobs,
  ): Promise<ReadonlySet<string>> {
    // Of the others somebody has said already that they went.
    const open = letters.filter(({ state }) => state !== 'to-mark');
    if (open.length === 0 || (await holdOf(personId)) === undefined) return NONE;
    return new Set((await this.goneOf(personId, open, wentSoFar)).map(letterName));
  }

  private async goneOf(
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
    known: ReadonlySet<string>,
  ): Promise<Answer<Sending, 'unreadable'>> {
    const [first] = inDoubt;
    if (first === undefined) return { ok: false, reason: 'unreadable' };
    const { sendId: id } = first;
    const its = inDoubt.filter(({ sendId }) => sendId === id);
    if (isAtWork) return { ok: true, answer: { state: 'running', id, went: [], of: its.length } };
    const answer: SendingEnded = {
      ...{ state: 'ended', id, at: job?.finishedAt?.toISOString() },
      went: its.filter((letter) => known.has(letterName(letter))).map(named),
      ...{ notDelivered: [], doubtful: [], refused: [], refusedWhenAsked: [] },
      ...{ setAside: [], stillWait: [] },
      stopped: { why: 'damaged', problemCode: codeOf('damaged'), letter: undefined },
      ...questionsAbout(its.filter((letter) => !known.has(letterName(letter)))),
      canCloseAnyway: await this.canCloseAnyway(personId, its),
      mayHaveGone: 'any',
    };
    return { ok: true, answer };
  }

  private linesOf({ requests, sent }: StoredRequests): readonly SentLine[] {
    const known = new Set<string>(requests.map(({ ref }) => ref));
    const lines = requests.flatMap((request) =>
      timelineOf({
        request,
        sent: sent.filter(({ ref }) => ref === request.ref),
        replies: [],
        history: request.log.map(this.parts.readHistoryLine),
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
      .map(({ brokerName, sentAt, subject, to, ...letter }) =>
        lineOf(brokerName, sentAt?.toISOString(), { ...letter, subject, to }),
      );
    const timeOf = ({ at }: SentLine): number => (at === undefined ? -Infinity : Date.parse(at));
    // Of those at the same time, the last one that went comes first as well.
    return [...lines, ...others].reverse().sort((a, b) => {
      const [first, second] = [timeOf(a), timeOf(b)];
      return first === second ? 0 : second - first;
    });
  }
}

const NONE: ReadonlySet<string> = new Set();

const asKnown =
  (known: ReadonlySet<string>) =>
  (letter: SendingLetter): SendingLetter =>
    known.has(letterName(letter)) ? { ...letter, state: 'went' } : letter;

const lineOf = (
  company: string,
  at: string | undefined,
  { followUp, kind, ref, subject, text, to }: Omit<SentLine, 'at' | 'company' | 'how'>,
): SentLine => ({
  ref,
  ...(followUp === undefined ? {} : { followUp }),
  company,
  at,
  kind,
  // The app always notes where a letter goes. Upstream does not.
  how: to === undefined ? 'not-by-the-app' : 'mail',
  to,
  subject,
  text,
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
): Pick<SendingEnded, 'open' | 'toTell'> => ({
  open: letters
    .filter(({ state }) => state === 'open' || state === 'cannot-tell')
    .map((letter) => ({
      ...named(letter),
      said: letter.state === 'open' ? 'nothing' : 'cannot-tell',
    })),
  toTell: letters
    .filter(({ state }) => state === 'to-mark')
    .map((letter) =>
      letter.said === 'went' || letter.said === 'count-as-sent'
        ? { ...named(letter), said: letter.said }
        : named(letter),
    ),
});

function endedAnswer(
  { approvedAt, beganAt, ended, id, letters }: StoredSending,
  stillWaits: ReadonlySet<string>,
  /** When its job was over. */
  jobEnded: Date | undefined,
  /** From `heldBackOf`. */
  heldBack: number,
): Omit<SendingEnded, 'canCloseAnyway'> {
  // Its job is over, and has not said how it ended. The next approval or answer notes the same.
  const { at, mayHaveGone, stopped, stoppedAt }: NonNullable<StoredSending['ended']> = ended ?? {
    at: jobEnded ?? approvedAt,
    stopped: 'cut-off',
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
  // Of the others somebody was asked, and said that they did not go.
  const forAnotherDay = Math.min(
    heldBack,
    stillWait.filter(({ said }) => said === undefined).length,
  );
  const stoppedLetter =
    stoppedAt && letters.find((letter) => letterName(letter) === letterName(stoppedAt));
  return {
    state: 'ended',
    id,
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
    ...(forAnotherDay === 0 ? {} : { forAnotherDay }),
    stopped: stopped && {
      why: stopped,
      problemCode: codeOf(stopped),
      letter: stoppedLetter && named(stoppedLetter),
    },
    ...questionsAbout(letters),
    mayHaveGone,
  };
}

/** What somebody decided, or time. The page says it in words of its own, and there is nothing to repair. */
const NO_FAILURE: readonly SendStop[] = ['no-consent', 'not-chosen'];

/** Undefined when nothing went wrong in the app or at the mail server. */
function codeOf(stop: SendStop): ProblemCode | undefined {
  if (NO_FAILURE.includes(stop)) return undefined;
  if (isMailProblem(stop)) return mailProblemCode(stop);
  if (stop === 'unknown-place' || stop === 'unknown-law') return 'JOB-09';
  return stop === 'cut-off' || stop === 'damaged' || stop === 'not-set-aside'
    ? 'APP-01'
    : undefined;
}
