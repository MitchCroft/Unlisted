import { createHash } from 'node:crypto';
import {
  asRequestRef,
  UpstreamError,
  type AddReplyResult,
  type BrokerReply,
  type Clock,
  type FormProblem,
  type LetterId,
  type MailboxLogin,
  type MailProblem,
  type PastedReply,
  type PersonFolders,
  type PersonId,
  type PersonProfile,
  type PrepareOptions,
  type PrepareResult,
  type ReadRepliesResult,
  type RequestRef,
  type SendOptions,
  type SendResult,
  type SentLetter,
  type UpstreamGateway,
  type UpstreamRecord,
  type UpstreamRequest,
  type WaitingForm,
  type WaitingLetter,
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
}

/**
 * Upstream without upstream: it keeps people, letters and answers in memory. The suite in
 * packages/upstream-adapter/src/gateway checks what it does against the pinned release. The rest is
 * copied from docs/research/upstream-findings.md, sections 3 to 7, in its simplest form.
 *
 * What it cannot know, a test tells it: which brokers there are, what a broker answers (`receive`),
 * how a pasted text reads (`classify`), and that a mail server fails (`mailProblem`).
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
  /** While it is set, sending and reading mail stop with it before they do anything. */
  mailProblem: MailProblem | undefined;

  private readonly people = new Map<PersonId, FakePerson>();
  private made = 0;

  /** With `folders`, it refuses people without a folder, as the real one does. */
  constructor(
    private readonly folders?: Pick<PersonFolders, 'open'>,
    private readonly clock: Clock = new FakeClock(),
  ) {}

  /** Puts a broker's answer in the person's mailbox. `readReplies` finds it. */
  receive(personId: PersonId, reply: BrokerReply): void {
    this.person(personId).mailbox.push(reply);
  }

  async setProfile(personId: PersonId, profile: PersonProfile): Promise<void> {
    const person = await this.begin('setProfile', personId);
    checkProfile(profile);
    person.profile = profile;
    for (const request of person.requests) {
      if (request.sentAt === undefined) write(request, profile);
    }
  }

  async prepare(personId: PersonId, options: PrepareOptions): Promise<PrepareResult> {
    const person = await this.begin('prepare', personId);
    const profile = profileOf(person);
    const known = new Set(person.requests.map(({ broker }) => broker.key));
    const next = this.brokers.filter(
      ({ key, peopleSearch = false }) =>
        !known.has(key) && !person.leftOut.has(key) && (options.brokers === 'all' || peopleSearch),
    );
    const letters = next.filter(({ email }) => email !== undefined).slice(0, options.letters);
    const forms = next.filter(({ email }) => email === undefined).slice(0, options.forms);
    for (const broker of [...letters, ...forms]) {
      const request: FakeRequest = {
        ref: asRequestRef(`req-${this.nextId()}`),
        broker,
        state: 'draft',
        via: broker.email === undefined ? 'form' : 'email',
        subject: '',
        text: '',
        log: [],
      };
      write(request, profile);
      person.requests.push(request);
    }
    return { letters: letters.length, forms: forms.length, reminders: 0 };
  }

  async setAside(personId: PersonId, letter: LetterId): Promise<void> {
    const person = await this.begin('setAside', personId);
    const request = requestOf(person, letter.ref);
    if (letter.followUp !== undefined) {
      takeFollowUp(person, letter);
    } else {
      if (request.sentAt !== undefined) throw refused();
      person.requests.splice(person.requests.indexOf(request), 1);
      person.leftOut.add(request.broker.key);
    }
  }

  async markSent(personId: PersonId, letter: LetterId): Promise<void> {
    const person = await this.begin('markSent', personId);
    markSent(person, letter, this.clock.now());
  }

  async listForms(personId: PersonId): Promise<readonly WaitingForm[]> {
    const person = await this.begin('listForms', personId);
    const { name, email } = profileOf(person);
    return person.requests
      .filter(({ state, via }) => via === 'form' && (state === 'draft' || state === 'form'))
      .map(({ ref, broker, text }) => ({
        ref,
        brokerName: broker.name,
        page: broker.form ?? '',
        enter: { name, email, request_text: text },
      }));
  }

  async reportForm(personId: PersonId, ref: RequestRef, problem: FormProblem): Promise<void> {
    const person = await this.begin('reportForm', personId);
    const request = requestOf(person, ref);
    if (request.via !== 'form') throw refused();
    if (problem === 'try-again') request.state = request.sentAt === undefined ? 'draft' : 'form';
    else request.state = problem === 'demands-id' ? 'id_wall' : 'form_blocked';
  }

  async addReply(personId: PersonId, { text, ref }: PastedReply): Promise<AddReplyResult> {
    const person = await this.begin('addReply', personId);
    const found = ref ?? person.requests.find((request) => text.includes(request.ref))?.ref;
    if (found === undefined) {
      const sent = person.requests.filter(({ sentAt }) => sentAt !== undefined);
      return { recorded: false, mayAnswer: sent.map((request) => request.ref) };
    }
    const reply = { ref: found, kind: this.classify(text) };
    answer(person, reply);
    return { recorded: true, reply };
  }

  async sendQueued(
    personId: PersonId,
    _mailbox: MailboxLogin,
    { approved, acceptFirstLetterWarning, limit = Infinity }: SendOptions,
  ): Promise<SendResult> {
    const person = await this.begin('sendQueued', personId);
    const waiting = waitingFor(person);
    const nothing = { sent: [], bounced: [], refused: [], heldForConsent: 0 };
    if (JSON.stringify(waiting) !== JSON.stringify(approved)) {
      return { ...nothing, stopped: 'letters-changed', oneLetterMayHaveGone: false };
    }
    if (this.mailProblem !== undefined) {
      const mayHaveGone = ['server-unreachable', 'interrupted'].includes(this.mailProblem);
      return { ...nothing, stopped: this.mailProblem, oneLetterMayHaveGone: mayHaveGone };
    }
    const first = waiting.filter(({ followUp }) => followUp === undefined);
    const going = [
      ...waiting.filter(({ followUp }) => followUp !== undefined),
      ...(acceptFirstLetterWarning ? first.slice(0, limit) : []),
    ];
    for (const letter of going) {
      this.delivered.push({ personId, letter });
      markSent(person, letter, this.clock.now());
    }
    return {
      ...nothing,
      sent: going.map(({ ref, followUp }) => ({
        ref,
        ...(followUp === undefined ? {} : { followUp }),
      })),
      heldForConsent: acceptFirstLetterWarning ? 0 : first.length,
      oneLetterMayHaveGone: false,
    };
  }

  async readReplies(personId: PersonId, _mailbox: MailboxLogin): Promise<ReadRepliesResult> {
    const person = await this.begin('readReplies', personId);
    const nothing = { replies: [], unconfirmed: [], foldersNotFound: [] };
    if (this.mailProblem !== undefined) return { ...nothing, stopped: this.mailProblem };
    const replies = person.mailbox.splice(0);
    for (const reply of replies) {
      answer(person, reply);
      person.mailRead.push(`<${this.nextId()}@example.org>`);
    }
    return { ...nothing, replies };
  }

  async readRecord(personId: PersonId): Promise<UpstreamRecord> {
    const person = await this.begin('readRecord', personId);
    const requests = person.requests.map(toRequest);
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

  private async begin(method: keyof UpstreamGateway, personId: PersonId): Promise<FakePerson> {
    this.calls.push({ method, personId });
    await this.folders?.open(personId);
    return this.person(personId);
  }

  private person(personId: PersonId): FakePerson {
    let person = this.people.get(personId);
    if (person === undefined) {
      person = { requests: [], followUps: [], leftOut: new Set(), mailbox: [], mailRead: [] };
      this.people.set(personId, person);
    }
    return person;
  }
}

interface FakePerson {
  profile?: PersonProfile;
  readonly requests: FakeRequest[];
  readonly followUps: (LetterId & Pick<WaitingLetter, 'kind' | 'subject' | 'text'>)[];
  readonly leftOut: Set<string>;
  readonly mailbox: BrokerReply[];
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
  sentLetter?: SentLetter;
  readonly log: string[];
}

const DAY = 24 * 60 * 60 * 1000;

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

function checkProfile({ otherEmails = [], ...profile }: PersonProfile): void {
  const isAddress = (text: string): boolean => /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(text);
  const { name, email, city = '', region = '', country = '' } = profile;
  const isGood =
    /\p{L}/u.test(name) &&
    [email, ...otherEmails].every(isAddress) &&
    !otherEmails.some((other) => other.toLowerCase() === email.toLowerCase()) &&
    (otherEmails.length > 0 || profile.replyOnly !== true) &&
    /^[a-z_]+$/.test(profile.place) &&
    ![name, city, region, country].some((text) => /\p{Cc}/u.test(text));
  if (!isGood) throw refused();
}

/** The parts of upstream's letter that depend on the person, in upstream's words. */
function write(request: FakeRequest, profile: PersonProfile): void {
  const { name, email, otherEmails = [], replyOnly = false } = profile;
  const { ref, broker } = request;
  const [searchBy = email, ...others] = replyOnly ? otherEmails : [email, ...otherEmails];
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

function takeFollowUp(person: FakePerson, { ref, followUp }: LetterId): void {
  const index = person.followUps.findIndex(
    (mail) => mail.ref === ref && mail.followUp === followUp,
  );
  if (index < 0) throw refused();
  person.followUps.splice(index, 1);
}

function markSent(person: FakePerson, letter: LetterId, now: Date): void {
  const request = requestOf(person, letter.ref);
  if (letter.followUp !== undefined) {
    takeFollowUp(person, letter);
    return;
  }
  if (request.state !== 'draft' && request.state !== 'form') throw refused();
  if (request.via === 'email') {
    request.sentLetter = { subject: request.subject, text: request.text };
  } else {
    // Upstream forgets the letter once the form went.
    delete request.sentLetter;
  }
  request.state = 'sent';
  request.sentAt = now;
}

/** What a reply changes: an ID demand is answered, a form takes the place of the letter. */
function answer(person: FakePerson, { ref, kind }: BrokerReply): void {
  const request = requestOf(person, ref);
  request.log.push(`Reply: ${kind}.`);
  if (kind === 'use_form' && request.broker.form !== undefined) {
    request.state = 'form';
    request.via = 'form';
    request.text = `Please delete my personal information. Reference ${ref}.`;
  } else if (kind === 'wants_id') {
    request.state = 'answered';
    person.followUps.push({
      ref,
      followUp: 'answer-wants_id',
      kind: 'answer',
      subject: `Re: ${request.subject}`,
      text: 'You have asked for an identity document. I do not agree to send one.',
    });
  } else if (['done', 'no_record', 'refused', 'suppressed', 'bounced'].includes(kind)) {
    request.state = kind;
  } else if (kind === 'received') {
    request.state = 'acknowledged';
  }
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
    const { broker } = requestOf(person, letter.ref);
    return {
      ...letter,
      brokerName: broker.name,
      to: broker.email ?? '',
      subject,
      text,
      byHandOnly: false,
    };
  });
}

function toRequest(request: FakeRequest): UpstreamRequest {
  const { ref, broker, state, via, sentAt, sentLetter } = request;
  return {
    ref,
    brokerKey: broker.key,
    brokerName: broker.name,
    state,
    via,
    log: [...request.log],
    sendRefused: false,
    ...(sentAt === undefined ? {} : { sentAt, dueAt: new Date(sentAt.getTime() + 30 * DAY) }),
    ...(sentLetter === undefined ? {} : { sentLetter }),
    ...(via === 'form' ? { formText: request.text } : {}),
  };
}
