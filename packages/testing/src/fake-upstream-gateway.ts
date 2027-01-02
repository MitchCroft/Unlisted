import { createHash } from 'node:crypto';
import {
  type AnswersFrom,
  areSameLetters,
  asRequestRef,
  isKeptBack,
  NOTHING_KEPT_BACK,
  UpstreamError,
  type AddReplyResult,
  type AnswerProgress,
  type BrokerReply,
  type ChosenCompanies,
  type Clock,
  type FormProblem,
  type JobHold,
  type LetterId,
  type MailboxLogin,
  type MailProblem,
  type PastedReply,
  type PerhapsNotSent,
  type PersonFolders,
  type PersonId,
  type PersonProfile,
  type PersonRepository,
  type LettersWritten,
  type PrepareOptions,
  type PrepareResult,
  type ReadRepliesResult,
  type ReminderProgress,
  type RequestRef,
  type SendOptions,
  type SendResult,
  type SentLetter,
  type ShownLetter,
  type StopSignal,
  type UnconfirmedMail,
  type UpstreamGateway,
  type UpstreamRecord,
  type UpstreamRequest,
  type WaitingForm,
  type WaitingLetter,
  type WentLine,
} from '@unlisted/core';
import { FakeClock } from './fake-clock.js';

export interface FakeBroker {
  readonly key: string;
  readonly name: string;
  /** Without one, the broker can only be asked through its form. */
  readonly email?: string;
  readonly form?: string;
  /** Belongs to the small set to start with. */
  readonly peopleSearch?: boolean;
  /** Sells the contact details of people at work. It is written to only when that is chosen. */
  readonly workContacts?: boolean;
}

/** For a test that is not about who gets a letter. */
export const EVERY_BROKER: PrepareOptions = {
  brokers: 'all',
  workContacts: false,
  mayHaveGone: [],
};

/**
 * Upstream without upstream: it keeps people, letters and answers in memory. The suite in
 * packages/upstream-adapter/src/gateway checks what it does against the pinned release. The rest is
 * copied from docs/research/upstream-findings.md, sections 3 to 7, in its simplest form.
 *
 * What it cannot know, a test tells it: which brokers there are, what a broker answers (`receive`),
 * how a pasted text reads (`classify`), that a mail server fails (`mailProblem`) or refuses an address
 * (`refusesAddress`) or the person (`refusesSender`), that a send is cut off (`cutOff`), and what happens
 * while a job runs (`whileRunning`).
 */
export class FakeUpstreamGateway implements UpstreamGateway {
  /** Every call, in order. Never holds the mailbox password. */
  readonly calls: { readonly method: keyof UpstreamGateway; readonly personId: PersonId }[] = [];
  /** What the mail server took. */
  readonly delivered: { readonly personId: PersonId; readonly letter: WaitingLetter }[] = [];
  brokers: readonly FakeBroker[] = [
    { key: 'fake-1', name: 'Example Broker', email: 'privacy@broker.example.org' },
    {
      key: 'fake-2',
      name: 'Example People Search',
      email: 'privacy@people.example.org',
      peopleSearch: true,
    },
    { key: 'fake-3', name: 'Example Form', form: 'https://form.example.org' },
  ];
  /** What a pasted reply means, in upstream's own words, such as `done` or `wants_id`. */
  classify: (text: string) => string = () => 'unclear';
  /**
   * While it is set, sending and reading mail stop with it before they do anything. After
   * `interrupted`, one letter may have gone. `record-put-back` is only about reading, so letters still go.
   */
  mailProblem: MailProblem | undefined;
  /**
   * Whether the mail server refuses this address. It is asked about the first five before a letter goes,
   * and nothing goes when it refuses all of them, unless the person sends all the same. After that, as with
   * upstream, a letter that it refuses counts as bounced, and a send ends when two addresses in a row are
   * refused, or a first letter is before the mail server took any.
   */
  refusesAddress: (to: string) => boolean = () => false;
  /** Whether the mail server says no to the person, whomever they write to. */
  refusesSender = false;
  /**
   * While it is set, a send ends right after the mail server took the first letter, before that is
   * recorded, and this is what the gateway can say about it.
   */
  cutOff: 'one' | 'any' | undefined;
  /** Whether this version has the place of somebody. Without it, no job does anything for them. */
  knowsPlace: (place: string) => boolean = (place) =>
    place !== 'atlantis' && /^[a-z_]+$/.test(place);
  /**
   * The requests with a law that this version does not have. Nothing goes while the first letter of one
   * waits, and nothing is read while one is open that went.
   */
  readonly unknownLaws = new Set<RequestRef>();
  /** Whether there is a checked way to this broker for its people. Without one, nothing is sent to it. */
  isCovered: (brokerKey: string) => boolean = () => true;
  /** What the next look for replies says about mail that changed nothing. */
  readonly unconfirmed: UnconfirmedMail[] = [];
  /** Called by every job once it has begun, before it changes anything. */
  whileRunning: (() => Promise<void> | void) | undefined;

  private readonly people = new Map<PersonId, FakePerson>();
  private made = 0;

  /**
   * With `folders`, it refuses people without a folder, as the real one does. With `consents`, it sends only
   * while the consent counts that a send began with. Without them, everybody agrees all the time.
   */
  constructor(
    private readonly folders?: Pick<PersonFolders, 'open'>,
    private readonly clock: Clock = new FakeClock(),
    private readonly consents?: Pick<PersonRepository, 'find'>,
  ) {}

  /** Puts a broker's answer in the person's mailbox. `readReplies` finds it. Left out, it gets an id. */
  receive(personId: PersonId, reply: BrokerReply, mailId?: string): void {
    this.person(personId).mailbox.push({ ...reply, ...(mailId === undefined ? {} : { mailId }) });
  }

  /** Puts a mail there that `readReplies` reads and names, and that changes nothing. */
  receiveDoubted(personId: PersonId, mail: UnconfirmedMail, mailId: string): void {
    this.person(personId).doubted.push({ mail, mailId });
  }

  async setProfile(personId: PersonId, profile: PersonProfile, stop: StopSignal): Promise<void> {
    const person = await this.begin('setProfile', personId, stop, profile);
    checkProfile(profile);
    person.profile = profile;
    for (const request of person.requests) {
      if (request.sentAt === undefined) write(request, profile);
    }
  }

  async prepare(
    personId: PersonId,
    what: PrepareOptions,
    stop: StopSignal,
    onWritten?: LettersWritten,
  ): Promise<PrepareResult> {
    const person = await this.begin('prepare', personId, stop);
    const profile = profileOf(person);
    const others = person.requests.filter(
      (request) => isUnsent(request) && !isChosen(request.broker, what),
    );
    const inDoubt = others.filter(({ ref }) => what.mayHaveGone.includes(ref));
    const takenOut = others.filter((request) => !inDoubt.includes(request));
    // Upstream can keep one to a seller only as long as it would write to other sellers too.
    const writesToSellers =
      what.brokers === 'all' && inDoubt.some(({ broker }) => broker.workContacts);
    for (const request of takenOut) this.takeOut(person, request);
    const known = new Set(person.requests.map(({ broker }) => broker.key));
    const next = this.brokers.filter(
      (broker) =>
        !writesToSellers &&
        !known.has(broker.key) &&
        !person.leftOut.has(broker.key) &&
        isChosen(broker, what),
    );
    const letters = next.filter(({ email }) => email !== undefined).slice(0, what.letters);
    const forms = next.filter(({ email }) => email === undefined).slice(0, what.forms);
    for (const broker of [...letters, ...forms]) {
      const request: FakeRequest = {
        ref: asRequestRef(`req-${this.nextId()}`),
        broker,
        state: 'draft',
        via: broker.email === undefined ? 'form' : 'email',
        subject: '',
        text: '',
        reported: new Set(),
        log: [],
        wentLines: [],
        letterIds: [],
      };
      write(request, profile);
      person.requests.push(request);
    }
    if (letters.length > 0) onWritten?.(letters.length);
    const late = what.withoutReminders
      ? []
      : person.requests.filter((request) => isLate(request, this.clock.now()));
    for (const request of late) remind(person, request, this.clock.now());
    const { keptBack = NOTHING_KEPT_BACK } = what;
    const keptBackNow = person.followUps.filter((letter) => isKeptBack(keptBack, letter));
    for (const letter of keptBackNow) setAside(person, letter);
    return {
      letters: letters.length,
      forms: forms.length,
      reminders: late.filter(({ ref }) => !keptBackNow.some((letter) => letter.ref === ref)).length,
      takenOut: takenOut.length,
      notTakenOut: inDoubt.map(({ ref }) => ref),
    };
  }

  /** Upstream takes a broker back by a part of the name, so this one can have to stay left out. */
  private takeOut(person: FakePerson, request: FakeRequest): void {
    person.requests.splice(person.requests.indexOf(request), 1);
    const { key, name } = request.broker;
    const isInAnother = this.brokers.some(
      (other) => person.leftOut.has(other.key) && other.name.includes(name),
    );
    if (isInAnother) person.leftOut.add(key);
  }

  async setAside(personId: PersonId, shown: ShownLetter, stop: StopSignal): Promise<void> {
    const person = await this.begin('setAside', personId, stop);
    checkShown(person, shown);
    const request = requestOf(person, shown.ref);
    if ('followUp' in shown) {
      setAside(person, shown);
    } else {
      if (request.state !== 'draft' || request.sentAt !== undefined) throw refused();
      person.requests.splice(person.requests.indexOf(request), 1);
      person.leftOut.add(request.broker.key);
    }
  }

  async markSent(personId: PersonId, shown: ShownLetter, stop: StopSignal): Promise<void> {
    const person = await this.begin('markSent', personId, stop);
    checkShown(person, shown);
    markSent(person, shown, this.clock.now());
  }

  async listForms(personId: PersonId, stop: StopSignal): Promise<readonly WaitingForm[]> {
    const person = await this.begin('listForms', personId, stop);
    const profile = profileOf(person);
    const { name, city, region, country } = profile;
    const emails = searchedEmails(profile).map(
      (email, index) => [index === 0 ? 'email' : `email${String(index + 1)}`, email] as const,
    );
    const place = Object.entries({ city, region, country }).filter(([, text]) => text);
    return person.requests.filter(isFormWaiting).map(({ ref, broker, text }) => ({
      ref,
      brokerName: broker.name,
      page: broker.form ?? '',
      enter: { name, ...Object.fromEntries([...emails, ...place]), request_text: text },
    }));
  }

  async listNotCovered(personId: PersonId, stop: StopSignal): Promise<readonly RequestRef[]> {
    const person = await this.begin('listNotCovered', personId, stop);
    return person.requests
      .filter(({ broker, state }) => !this.isCovered(broker.key) && !SAYS_NO_COVER.includes(state))
      .map(({ ref }) => ref);
  }

  async reportForm(
    personId: PersonId,
    ref: RequestRef,
    problem: FormProblem,
    stop: StopSignal,
  ): Promise<void> {
    const person = await this.begin('reportForm', personId, stop);
    const request = requestOf(person, ref);
    const { state, sentAt } = request;
    if (problem === 'try-again') {
      if (state !== 'form_blocked') throw refused();
      goBack(request);
      return;
    }
    const waits = isFormWaiting(request);
    const isOpen = sentAt !== undefined && ['sent', 'acknowledged', 'answered'].includes(state);
    const wentByMail = sentAt !== undefined && addressOf(request) !== undefined;
    if (problem === 'demands-id') {
      if (!waits && !(isOpen && request.via === 'form')) throw refused();
      request.log.push(FORM_DEMANDS_ID);
      if (wentByMail) {
        request.saidAt = request.log.length;
        answer(person, { ref, kind: 'wants_id' });
      } else request.state = 'id_wall';
      return;
    }
    const kind = problem === 'broken' ? 'form_broken' : 'form_details';
    const hasAnswer = person.followUps.some((mail) => mail.ref === ref && mail.kind !== 'reminder');
    if ((!waits && !isOpen) || request.reported.has(kind) || hasAnswer) throw refused();
    if (person.followUps.some((mail) => mail.ref === ref)) {
      setAside(person, { ref, followUp: 'reminder' });
    }
    request.stateBefore = state;
    request.state = wentByMail ? 'form_followup' : 'form_blocked';
    if (wentByMail) {
      request.reported.add(kind);
      person.followUps.push({
        ref,
        followUp: `answer-${kind}`,
        kind: 'answer',
        subject: `Re: ${request.subject}`,
        text: 'I cannot use your form. Please go on with my request by email.',
      });
    }
  }

  async addReply(
    personId: PersonId,
    { text, ref: given }: PastedReply,
    stop: StopSignal,
  ): Promise<AddReplyResult> {
    const person = await this.begin('addReply', personId, stop);
    profileOf(person);
    if (text.trim() === '') throw refused();
    const flat = text.toLowerCase();
    const named = person.requests
      .filter(({ ref }) => flat.includes(ref))
      .sort((a, b) => flat.indexOf(a.ref) - flat.indexOf(b.ref));
    const ref = given ?? named[0]?.ref;
    if (ref === undefined) {
      const companies = person.requests.filter(({ broker: { name, email = '' } }) =>
        [name, email.split('@')[1]].some((sign) => sign && flat.includes(sign.toLowerCase())),
      );
      return whichRequest(companies);
    }
    const request = requestOf(person, ref);
    if (named.length > 0 && !named.some(({ broker }) => broker.key === request.broker.key)) {
      return whichRequest(named);
    }
    if (request.state === 'draft') return { recorded: false, because: 'still-waits', ref };
    return { recorded: true, reply: answer(person, { ref, kind: this.classify(text) }) };
  }

  async sendQueued(
    personId: PersonId,
    _mailbox: MailboxLogin,
    {
      approved,
      chosen,
      acceptFirstLetterWarning,
      limit = Infinity,
      sendAllTheSame = false,
    }: SendOptions,
    hold: JobHold,
  ): Promise<SendResult> {
    const person = await this.arrive('sendQueued', personId);
    const nothing = {
      sent: [],
      bounced: [],
      doubtfulBounces: [],
      refused: [],
      heldForConsent: 0,
    } as const;
    if (limit < 1) throw refused();
    this.checkPlace(person.profile, hold.stop);
    this.checkLaws(waitingFor(person).filter(isToGo), hold.stop);
    if (await this.hasEnded(hold)) {
      return { ...nothing, stopped: 'interrupted', mayHaveGone: 'none' };
    }
    profileOf(person);
    const consent = await this.consentOf(personId);
    if (consent === undefined) return { ...nothing, stopped: 'no-consent', mayHaveGone: 'none' };
    const waiting = waitingFor(person);
    if (!areSameLetters(waiting, approved)) {
      return { ...nothing, stopped: 'letters-changed', mayHaveGone: 'none' };
    }
    const first = waiting.filter(isToGo);
    const isWanted = ({ ref }: LetterId): boolean => {
      const request = requestOf(person, ref);
      return !isUnsent(request) || isChosen(request.broker, chosen);
    };
    if (!first.every(isWanted)) {
      return { ...nothing, stopped: 'not-chosen', mayHaveGone: 'none' };
    }
    if (first.length > 0 && !acceptFirstLetterWarning) {
      return { ...nothing, heldForConsent: first.length, mayHaveGone: 'none' };
    }
    if (this.mailProblem !== undefined && this.mailProblem !== 'record-put-back') {
      const mayHaveGone = this.mailProblem === 'interrupted' ? 'one' : 'none';
      return { ...nothing, stopped: this.mailProblem, mayHaveGone };
    }
    const isReached = ({ ref }: LetterId): boolean =>
      this.isCovered(requestOf(person, ref).broker.key);
    const going = [
      ...waiting.filter((letter) => letter.followUp !== undefined && isReached(letter)),
      ...first.filter(isReached).slice(0, limit),
    ];
    if (going.length > 0 && this.refusesSender) {
      return { ...nothing, stopped: 'sender-refused', mayHaveGone: 'none' };
    }
    const sendable = waiting.filter((letter) => !letter.byHandOnly && isReached(letter));
    const asked =
      going.length > 0 && !sendAllTheSame
        ? [...new Set(sendable.map(({ to }) => to))].slice(0, 5)
        : [];
    const taken = asked.findIndex((to) => !this.refusesAddress(to));
    const dead = taken === -1 ? asked : asked.slice(0, taken);
    /** Of those that are not among `others`, the ones whose address was refused before anything went. */
    const refusedWhenAsked = (
      others: readonly LetterId[] = [],
    ): Pick<SendResult, 'refusedWhenAsked'> => {
      const those = sendable
        .filter(({ to }) => dead.includes(to))
        .map(idOf)
        .filter(
          (id) => !others.some(({ ref, followUp }) => ref === id.ref && followUp === id.followUp),
        );
      return those.length === 0 ? {} : { refusedWhenAsked: those };
    };
    if (asked.length > 0 && taken === -1) {
      return {
        ...nothing,
        ...refusedWhenAsked(),
        stopped: 'addresses-refused',
        mayHaveGone: 'none',
      };
    }
    const [sent, bounced]: [WaitingLetter[], WaitingLetter[]] = [[], []];
    /** Since the last letter that the mail server took. */
    let inARow: WaitingLetter[] = [];
    const isTwoInARow = (): boolean => new Set(inARow.map(({ to }) => to)).size > 1;
    const isInDoubt = (): boolean => inARow.length > 0 && (sent.length === 0 || isTwoInARow());
    let hasConsent = true;
    for (const letter of going) {
      if (isTwoInARow()) break;
      // It went off the queue with the one that bounced.
      if (bounced.some(({ ref }) => ref === letter.ref)) continue;
      // One alone ends nothing until all follow-ups and the first of the first letters had their turn.
      if (letter.followUp === undefined && letter !== first.find(isReached) && isInDoubt()) break;
      hasConsent = (await this.consentOf(personId)) === consent;
      if (!hasConsent) break;
      if (this.refusesAddress(letter.to)) {
        bounce(person, letter);
        bounced.push(letter);
        inARow.push(letter);
        continue;
      }
      inARow = [];
      this.delivered.push({ personId, letter });
      if (this.cutOff !== undefined) {
        const stoppedAt = this.cutOff === 'one' ? { stoppedAt: idOf(letter) } : {};
        return { ...nothing, stopped: 'interrupted', mayHaveGone: this.cutOff, ...stoppedAt };
      }
      markSent(person, letter, this.clock.now());
      requestOf(person, letter.ref).letterIds.push(`<${this.nextId()}@example.org>`);
      sent.push(letter);
    }
    /** With what else waited for the same requests. */
    const gone = (those: readonly WaitingLetter[]): LetterId[] =>
      waiting
        .filter((each) => !sent.includes(each) && those.some(({ ref }) => ref === each.ref))
        .map(idOf);
    return {
      ...nothing,
      sent: sent.map(idOf),
      bounced: gone(bounced),
      ...refusedWhenAsked([...sent, ...gone(bounced)]),
      ...(isInDoubt() ? { doubtfulBounces: gone(inARow), stopped: 'addresses-refused' } : {}),
      ...(hasConsent ? {} : { stopped: 'no-consent' }),
      mayHaveGone: 'none',
    };
  }

  async readReplies(
    personId: PersonId,
    _mailbox: MailboxLogin,
    hold: JobHold,
  ): Promise<ReadRepliesResult> {
    const person = await this.arrive('readReplies', personId);
    const nothing = { replies: [], unconfirmed: [], takenAsSent: [], foldersNotFound: [] };
    this.checkPlace(person.profile, hold.stop);
    const unanswered = person.requests.filter(
      (request) => request.sentAt && request.state !== 'bounced' && !hasResult(request),
    );
    this.checkLaws(unanswered, hold.stop);
    if (await this.hasEnded(hold)) return { ...nothing, stopped: 'interrupted' };
    profileOf(person);
    if (this.mailProblem !== undefined) return { ...nothing, stopped: this.mailProblem };
    const replies: BrokerReply[] = [];
    const takenAsSent: RequestRef[] = [];
    // Upstream looks once, before it reads, for the requests that something went for.
    const open = person.requests.filter(({ sentAt, state }) => sentAt && state !== 'draft');
    const refs = new Set(open.map(({ ref }) => ref));
    const mailbox = person.mailbox.splice(0);
    for (const { mailId, ...reply } of mailbox.filter(({ ref }) => refs.has(ref))) {
      const request = requestOf(person, reply.ref);
      if (request.state === 'draft') {
        const { sentLetter } = request;
        markSent(person, reply, this.clock.now());
        // The text that went before, or a new one that nobody sent.
        const isSame = sentLetter !== 'unknown' && sentLetter?.text === request.text;
        request.sentLetter = isSame ? sentLetter : 'unknown';
        takenAsSent.push(reply.ref);
      }
      replies.push(answer(person, reply));
      person.mailRead.push(mailId ?? `<${this.nextId()}@example.org>`);
    }
    const unconfirmed = this.unconfirmed.splice(0);
    for (const { mail, mailId } of person.doubted.splice(0)) {
      unconfirmed.push(mail);
      person.mailRead.push(mailId);
    }
    return { ...nothing, unconfirmed, replies, takenAsSent };
  }

  async readRecord(personId: PersonId): Promise<UpstreamRecord> {
    const person = await this.arrive('readRecord', personId);
    const requests = person.requests.map((request) => toRequest(person, request));
    const [waiting, mailRead] = [waitingFor(person), [...person.mailRead]];
    if (person.profile === undefined) {
      return { fingerprint: undefined, requests, waiting, mailRead };
    }
    const saved = JSON.stringify([person.profile, requests, waiting, mailRead]);
    const fingerprint = createHash('sha256').update(saved).digest('hex');
    return { fingerprint, requests, waiting, mailRead };
  }

  /** Eight digits, as upstream's references have. */
  private nextId(): string {
    this.made += 1;
    return this.made.toString(16).padStart(8, '0');
  }

  private async arrive(method: keyof UpstreamGateway, personId: PersonId): Promise<FakePerson> {
    this.calls.push({ method, personId });
    await this.folders?.open(personId);
    return this.person(personId);
  }

  private checkPlace(profile: PersonProfile | undefined, stop: StopSignal): void {
    if (stop.aborted || profile === undefined || this.knowsPlace(profile.place)) return;
    throw new UpstreamError('unknown-place', 'This version does not know the place', 'JOB-09');
  }

  private checkLaws(those: readonly Pick<LetterId, 'ref'>[], stop: StopSignal): void {
    if (stop.aborted || !those.some(({ ref }) => this.unknownLaws.has(ref))) return;
    throw new UpstreamError('unknown-law', 'This version does not know the law', 'JOB-09');
  }

  /** Whether the job was told to stop before it began, or before it did anything. */
  private async wasStopped(stop: StopSignal): Promise<boolean> {
    if (!stop.aborted) await this.whileRunning?.();
    return stop.aborted;
  }

  private async hasEnded(hold: JobHold): Promise<boolean> {
    return (await this.wasStopped(hold.stop)) || !(await hold.confirm());
  }

  /** Which consent counts now, by the version of the details that it is for. */
  private async consentOf(personId: PersonId): Promise<number | undefined> {
    if (this.consents === undefined) return 0;
    const person = await this.consents.find(personId).catch(() => undefined);
    return person?.consent?.profileVersion;
  }

  private async begin(
    method: keyof UpstreamGateway,
    personId: PersonId,
    stop: StopSignal,
    given?: PersonProfile,
  ): Promise<FakePerson> {
    const person = await this.arrive(method, personId);
    this.checkPlace(given ?? person.profile, stop);
    if (await this.wasStopped(stop)) {
      throw new UpstreamError('not-finished', 'Upstream was told to stop');
    }
    return person;
  }

  private person(personId: PersonId): FakePerson {
    let person = this.people.get(personId);
    if (person === undefined) {
      person = {
        ...{ requests: [], followUps: [], leftOut: new Set() },
        ...{ mailbox: [], doubted: [], mailRead: [] },
      };
      this.people.set(personId, person);
    }
    return person;
  }
}

/** Upstream says another thing of a request with one of these. */
const SAYS_NO_COVER = ['done', 'no_record', 'suppressed', 'bounced'];

interface FakePerson {
  profile?: PersonProfile;
  readonly requests: FakeRequest[];
  readonly followUps: (LetterId & Pick<WaitingLetter, 'kind' | 'subject' | 'text'>)[];
  readonly leftOut: Set<string>;
  readonly mailbox: (BrokerReply & { readonly mailId?: string })[];
  readonly doubted: { readonly mail: UnconfirmedMail; readonly mailId: string }[];
  readonly mailRead: string[];
}

interface FakeRequest {
  readonly ref: RequestRef;
  readonly broker: FakeBroker;
  state: string;
  via: 'email' | 'form';
  subject: string;
  /** The letter, or the text for the form. */
  text: string;
  sentAt?: Date;
  dueAt?: Date;
  remindedAt?: Date;
  /** Its reminder went, by mail or through the form. */
  reminderSent?: boolean;
  sentLetter?: SentLetter | 'unknown';
  /** Its letter, while `text` is for the form that the broker asked for. */
  letterText?: string;
  /** What the person told the broker about its form. It is told each problem once. */
  readonly reported: Set<string>;
  /** Where it goes on once a problem with the form is over. */
  stateBefore?: string;
  /** The address that the broker named instead of the one on the list. */
  movedTo?: string;
  bouncedTo?: string;
  /** The person said so, at any time before. */
  formSubmitted?: boolean;
  /** What became of the newest answer, unless it waits. */
  answer?: Extract<AnswerProgress, 'sent' | 'set_aside'>;
  readonly log: string[];
  readonly wentLines: WentLine[];
  /** The day of the newest line for its letter or form. */
  wentOn?: string;
  /** Of the letters that were mailed. */
  readonly letterIds: string[];
  /** The line of `log` for the demand that the person read in the form. No company wrote it. */
  saidAt?: number;
}

const DAY = 24 * 60 * 60 * 1000;
/** In upstream's words. */
const FORM_DEMANDS_ID = 'Their form demands an identity document.';

/** After these replies, what waits for the broker stays. */
const CHANGES_NOTHING: readonly string[] = ['received', 'unclear', 'click_link', 'suppressed'];

/** After a result, these are most likely automatic mail. */
const TOO_LATE: readonly string[] = ['wants_id', 'use_form', 'refused', 'suppressed'];
const hasResult = ({ state, via }: FakeRequest): boolean =>
  ['done', 'no_record'].includes(state) || (state === 'suppressed' && via === 'form');

/** A first letter that a send takes. */
const isToGo = ({ followUp, byHandOnly }: WaitingLetter): boolean =>
  followUp === undefined && !byHandOnly;

const refused = (): UpstreamError =>
  new UpstreamError('refused', 'Upstream does not accept what it was given');

/** Upstream does nothing before it knows who the person is. */
function profileOf(person: FakePerson): PersonProfile {
  if (person.profile === undefined) throw refused();
  return person.profile;
}

function requestOf(person: FakePerson, ref: RequestRef): FakeRequest {
  const request = person.requests.find((candidate) => candidate.ref === ref);
  if (request === undefined) throw refused();
  return request;
}

/** A decision is only about what still waits, as the person saw it. */
function checkShown(person: FakePerson, shown: ShownLetter): void {
  if ('formText' in shown) {
    const request = requestOf(person, shown.ref);
    if (!isFormWaiting(request) || request.text !== shown.formText) throw refused();
    return;
  }
  const waiting = waitingFor(person).filter(
    ({ ref, followUp }) => ref === shown.ref && followUp === shown.followUp,
  );
  if (!areSameLetters(waiting, [shown])) throw refused();
}

/**
 * One `@` with something in front of it, and a dot inside what follows. It looks in steps, because one
 * expression for all of it can take seconds for a long text.
 */
function isAddress(text: string): boolean {
  const [name, domain = '', ...more] = text.split('@');
  return (
    name !== '' && domain.slice(1, -1).includes('.') && more.length === 0 && !/[\s,]/.test(text)
  );
}

function checkProfile({ otherEmails = [], ...profile }: PersonProfile): void {
  const { name, email, city = '', region = '', country = '' } = profile;
  const isGood =
    /\p{L}/u.test(name) &&
    [email, ...otherEmails].every(isAddress) &&
    !otherEmails.some((other) => other.toLowerCase() === email.toLowerCase()) &&
    (otherEmails.length > 0 || profile.replyOnly !== true) &&
    ![name, city, region, country].some((text) => /\p{Cc}/u.test(text));
  if (!isGood) throw refused();
}

/** The addresses that brokers are asked to search by. */
const searchedEmails = ({ email, otherEmails = [], replyOnly = false }: PersonProfile): string[] =>
  replyOnly ? [...otherEmails] : [email, ...otherEmails];

const whichRequest = (requests: readonly FakeRequest[]): AddReplyResult => ({
  recorded: false,
  because: 'which-request',
  mayAnswer: requests.map(({ ref }) => ref),
});

const idOf = ({ ref, followUp }: LetterId): LetterId => ({
  ref,
  ...(followUp === undefined ? {} : { followUp }),
});

const addressOf = ({ movedTo, broker }: FakeRequest): string | undefined => movedTo ?? broker.email;

/** A first letter, or its form, of which nothing went. */
const isUnsent = ({ state, sentAt }: FakeRequest): boolean =>
  state === 'draft' && sentAt === undefined;

const isChosen = (
  { peopleSearch = false, workContacts = false }: FakeBroker,
  chosen: ChosenCompanies,
): boolean => (chosen.brokers === 'all' || peopleSearch) && (chosen.workContacts || !workContacts);

const isFormWaiting = ({ state, via }: FakeRequest): boolean =>
  via === 'form' && (state === 'draft' || state === 'form');

/** The broker did not answer in time, and got no reminder yet. */
const isLate = ({ state, via, dueAt, remindedAt }: FakeRequest, now: Date): boolean =>
  (['sent', 'acknowledged', 'answered'].includes(state) ||
    (state === 'suppressed' && via !== 'form')) &&
  dueAt !== undefined &&
  dueAt < now &&
  remindedAt === undefined;

function remind(person: FakePerson, request: FakeRequest, now: Date): void {
  request.remindedAt = now;
  const { ref, subject } = request;
  const text = 'I asked you to delete my personal information, and you did not answer.';
  if (addressOf(request) === undefined) {
    // It goes the way that the request went.
    request.state = 'form';
    request.text = text;
  } else {
    person.followUps.push({ ref, followUp: 'reminder', kind: 'reminder', subject, text });
  }
}

/** The parts of upstream's letter that depend on the person, in upstream's words. */
function write(request: FakeRequest, profile: PersonProfile): void {
  const { name, email, replyOnly = false } = profile;
  const { ref, broker } = request;
  const [searchBy = email, ...others] = searchedEmails(profile);
  const location = [profile.city, profile.region, profile.country].filter(Boolean).join(', ');
  request.subject = `Privacy request from ${name} [${ref}]`;
  if (request.via === 'form') {
    request.text = `Please delete my personal information. Reference ${ref}. ${name}`;
    return;
  }
  request.text = [
    `To the privacy contact at ${broker.name},`,
    '',
    'Please delete my personal information.',
    `  Full legal name: ${name}`,
    `  Email address: ${searchBy}`,
    ...others.map((address) => `  Other email address: ${address}`),
    ...(location === '' ? [] : [`  Location (no street address): ${location}`]),
    '',
    ...(replyOnly
      ? [`I am writing from ${email}, an address I use only for privacy requests.`, '']
      : []),
    `Reference ${ref}.`,
    '',
    name,
  ].join('\n');
}

function takeFollowUp(
  person: FakePerson,
  { ref, followUp }: LetterId,
  how: 'sent' | 'set_aside',
): void {
  const index = person.followUps.findIndex(
    (mail) => mail.ref === ref && mail.followUp === followUp,
  );
  if (index < 0) throw refused();
  const [taken] = person.followUps.splice(index, 1);
  if (taken?.kind === 'answer') requestOf(person, ref).answer = how;
}

/** Throws a follow-up away. It does not count, so upstream may write the same again. */
function setAside(person: FakePerson, letter: LetterId): void {
  takeFollowUp(person, letter, 'set_aside');
  const request = requestOf(person, letter.ref);
  if (letter.followUp === 'reminder') delete request.remindedAt;
  if (letter.followUp?.startsWith('answer-form_')) {
    request.reported.delete(letter.followUp.slice('answer-'.length));
    goBack(request);
  }
}

/** To where the request was before the person reported a problem with the form. */
function goBack(request: FakeRequest): void {
  request.state = request.stateBefore ?? request.state;
  delete request.stateBefore;
}

/** Nothing more waits for this request, unless the broker has a form. */
function bounce(person: FakePerson, { ref, to }: WaitingLetter): void {
  const request = requestOf(person, ref);
  for (const mail of person.followUps.filter((each) => each.ref === ref)) setAside(person, mail);
  request.log.push(`Bounced: ${to} does not exist.`);
  request.bouncedTo = to;
  request.state = request.broker.form === undefined ? 'bounced' : 'form';
  if (request.state === 'form') {
    request.via = 'form';
    request.text = `Please delete my personal information. Reference ${ref}.`;
  }
}

function markSent(person: FakePerson, letter: LetterId, now: Date): void {
  const request = requestOf(person, letter.ref);
  if (letter.followUp !== undefined) {
    takeFollowUp(person, letter, 'sent');
    noteSent(request, letter.followUp, now);
    if (letter.followUp === 'reminder')
      Object.assign(request, { remindedAt: now, reminderSent: true });
    if (letter.followUp.startsWith('answer-form_')) {
      if (request.stateBefore === 'form' && request.letterText !== undefined) {
        // It goes on by mail.
        request.via = 'email';
        request.text = request.letterText;
      }
      request.state = 'answered';
      delete request.stateBefore;
    }
    return;
  }
  if (request.state !== 'draft' && request.state !== 'form') throw refused();
  if (request.via === 'email') {
    request.sentLetter = { subject: request.subject, text: request.text };
  } else if (request.sentLetter !== undefined) {
    // Upstream forgets the letter once the form went.
    request.sentLetter = 'unknown';
  }
  if (request.via === 'form') request.formSubmitted = true;
  const isReminder = request.remindedAt !== undefined;
  if (isReminder) request.remindedAt = now;
  if (isReminder && request.via === 'form') request.reminderSent = true;
  noteSent(request, undefined, now);
  request.state = 'sent';
  request.sentAt ??= now;
  request.dueAt = new Date(now.getTime() + (isReminder ? 14 : 30) * DAY);
}

/** In the history. Upstream has other words for it. */
function noteSent(request: FakeRequest, followUp: string | undefined, now: Date): void {
  const { log, wentLines } = request;
  if (followUp === undefined) request.wentOn = now.toISOString().slice(0, 10);
  const what =
    followUp === undefined
      ? 'first-letter'
      : followUp === 'reminder' || followUp === 'final-notice'
        ? followUp
        : 'answer';
  wentLines.push({ line: log.length, what });
  log.push(`Sent: ${what}.`);
}

/**
 * What a reply changes: an ID demand is answered, a form takes the place of the letter, and the letter
 * goes again to a new address. Gives the reply, with the answer if that waits nowhere.
 */
function answer(person: FakePerson, reply: BrokerReply): BrokerReply {
  const { ref, kind } = reply;
  const request = requestOf(person, ref);
  request.log.push(`Reply: ${kind}.`);
  if (hasResult(request) && TOO_LATE.includes(kind)) return reply;
  // The person has done that, so this is most likely the same automatic mail again.
  if (kind === 'use_form' && request.formSubmitted === true && request.state !== 'form') {
    return reply;
  }
  if (!CHANGES_NOTHING.includes(kind)) {
    // What waits for the broker is out of date now.
    for (const mail of person.followUps.filter((each) => each.ref === ref)) setAside(person, mail);
  }
  if (kind === 'use_form' && request.broker.form !== undefined) {
    request.state = 'form';
    if (request.via === 'email') request.letterText = request.text;
    request.via = 'form';
    request.text = `Please delete my personal information. Reference ${ref}.`;
  } else if (kind === 'moved') {
    request.state = 'draft';
    request.movedTo = `dpo@${request.broker.email?.split('@')[1] ?? ''}`;
    if (request.via === 'form') {
      request.via = 'email';
      write(request, profileOf(person));
      if (typeof request.sentLetter === 'object') {
        // Upstream has only the subject of the new letter now.
        request.sentLetter = { text: request.sentLetter.text };
      }
    }
  } else if (kind === 'wants_id') {
    request.state = 'answered';
    // Upstream says that it answered also when it has no address to send the answer to.
    const written = {
      subject: `Re: ${request.subject}`,
      text: 'You have asked for an identity document. I do not agree to send one.',
    };
    if (addressOf(request) === undefined) return { ...reply, unsendableAnswer: written };
    person.followUps.push({ ref, followUp: 'answer-wants_id', kind: 'answer', ...written });
  } else if (['done', 'no_record', 'refused', 'suppressed', 'bounced'].includes(kind)) {
    request.state = kind;
  } else if (kind === 'received' && request.state === 'sent') {
    request.state = 'acknowledged';
  }
  return reply;
}

function waitingFor(person: FakePerson): WaitingLetter[] {
  const followUps = person.followUps.map(({ ref, followUp, ...mail }) => ({
    ref,
    ...(followUp === undefined ? {} : { followUp }),
    ...mail,
  }));
  const first = person.requests
    .filter(({ state, via }) => state === 'draft' && via === 'email')
    .map(({ ref, subject, text }) => ({ ref, kind: 'first-letter' as const, subject, text }));
  return [...followUps, ...first].map(({ subject, text, ...letter }) => {
    const request = requestOf(person, letter.ref);
    return {
      ...letter,
      brokerName: request.broker.name,
      to: addressOf(request) ?? '',
      subject,
      text,
      byHandOnly: false,
    };
  });
}

/** What became of a reminder that does not wait as a mail. */
function reminderOf(request: FakeRequest): ReminderProgress {
  const { dueAt, remindedAt, reminderSent = false, state, stateBefore } = request;
  if (remindedAt === undefined) return dueAt === undefined ? 'none' : 'not_written';
  if (reminderSent) return 'sent';
  // It is a form. That waits, or the person has a problem with it, or nothing sends it any more.
  const isOnHold = ['form_blocked', 'form_followup'].includes(state) && stateBefore === 'form';
  return state === 'form' || isOnHold ? 'queued' : 'never_went';
}

function toRequest(person: FakePerson, request: FakeRequest): UpstreamRequest {
  const { ref, broker, state, via, sentAt, dueAt, remindedAt, sentLetter, bouncedTo } = request;
  const waits = (kind: WaitingLetter['kind']): boolean =>
    person.followUps.some((mail) => mail.ref === ref && mail.kind === kind);
  const replyLines = request.log.flatMap((text, line) => {
    const kind = /^Reply: (\w+)\.$/.exec(text)?.[1];
    return kind === undefined || line === request.saidAt ? [] : [{ line, kind }];
  });
  const notSent = perhapsNotSent(request, addressOf(request));
  return {
    ref,
    brokerKey: broker.key,
    brokerName: broker.name,
    ...(person.leftOut.has(broker.key) ? { noLongerHandled: 'left-out' as const } : {}),
    ownPhoneCompany: broker.key.startsWith('tel-'),
    state,
    via,
    log: [...request.log],
    ...(request.wentLines.length === 0 ? {} : { wentLines: [...request.wentLines] }),
    ...(replyLines.length === 0 ? {} : { replyLines }),
    ...(notSent === undefined ? {} : { perhapsNotSent: notSent }),
    ...(person.profile === undefined
      ? {}
      : { details: detailsOf(person.profile, person, request) }),
    ...(request.log.includes(FORM_DEMANDS_ID) ? { formDemandsId: true } : {}),
    ...(broker.email === undefined ? {} : { answersFrom: answersFrom(broker.email) }),
    ...(request.letterIds.length === 0 ? {} : { letterIds: [...request.letterIds] }),
    sendRefused: false,
    answer: waits('answer') ? 'queued' : (request.answer ?? 'not_sent'),
    reminder: waits('reminder') ? 'queued' : reminderOf(request),
    ...(sentAt === undefined ? {} : { sentAt }),
    ...(dueAt === undefined ? {} : { dueAt }),
    ...(sentAt === undefined || dueAt === undefined
      ? {}
      : { reminderAfterDays: Math.round((dueAt.getTime() - sentAt.getTime()) / DAY) }),
    ...(remindedAt === undefined ? {} : { remindedAt }),
    ...(sentLetter === undefined ? {} : { sentLetter }),
    ...(bouncedTo === undefined ? {} : { bouncedTo }),
    ...(via === 'form' ? { formText: request.text } : {}),
  };
}

/** As upstream writes them (`text-details.ts` in `packages/upstream-adapter`). */
function detailsOf(
  profile: PersonProfile,
  { followUps }: Pick<FakePerson, 'followUps'>,
  { letterText, ref, text, via }: FakeRequest,
): NonNullable<UpstreamRequest['details']> {
  const { city, country, email, name, otherEmails, place, region, replyOnly } = profile;
  const letter = via === 'form' ? letterText : text;
  const all = ['name', 'addresses', 'where', 'place'] as const;
  return {
    now: {
      ...{ name, place, law: '' },
      addresses: JSON.stringify([email, otherEmails ?? [], replyOnly ?? false]),
      where: JSON.stringify([city ?? '', region ?? '', country ?? '']),
    },
    texts: [
      ...(letter === undefined ? [] : [{ what: 'letter' as const, text: letter, has: all }]),
      ...(via === 'form' ? [{ what: 'form' as const, text, has: ['name'] as const }] : []),
      ...followUps
        .filter((mail) => mail.ref === ref)
        .map(({ followUp, kind, text: written }) => ({
          ...{ what: 'follow-up' as const, text: written },
          ...(followUp === undefined ? {} : { followUp }),
          has: kind === 'final-notice' ? (['name', 'law'] as const) : (['name'] as const),
        })),
    ],
  };
}

/** The newest line for its letter, when one had gone before and a reply came right after it. */
function perhapsNotSent(
  { letterText, log, subject, text, via, wentLines, wentOn }: FakeRequest,
  to: string | undefined,
): PerhapsNotSent | undefined {
  const lines = wentLines.filter(({ what }) => what === 'first-letter').map(({ line }) => line);
  const line = lines.at(-1);
  if (line === undefined || lines.length < 2 || wentOn === undefined) return undefined;
  if (log[line + 1]?.startsWith('Reply: ') !== true) return undefined;
  const written = via === 'email' ? text : letterText;
  const isKnown = to !== undefined && written !== undefined;
  return { line, day: wentOn, ...(isKnown ? { letter: { to, subject, text: written } } : {}) };
}

function answersFrom(address: string): AnswersFrom {
  const ownDomains = [address.split('@')[1] ?? ''];
  return { address, ownDomains, domains: ownDomains };
}
