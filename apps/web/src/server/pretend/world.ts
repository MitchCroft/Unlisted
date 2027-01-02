import { CONSENT_WORDINGS, PROBLEM_CODES, REPLY_TO_READ, type Bucket } from '@unlisted/core';
import type {
  NoLongerHandled,
  AccountAnswer,
  AllowedServersAnswer,
  ChannelAnswer,
  ConsentAnswer,
  DeliveryProblemAnswer,
  InvitationsAnswer,
  LetterName,
  LettersToCheck,
  ListedInvitationAnswer,
  MailboxAnswer,
  MessageAnswer,
  NamedLetter,
  OnHoldAnswer,
  Overview,
  PersonAnswer,
  PlaceAnswer,
  PlacesAnswer,
  ProblemCode,
  RefusedLetter,
  RepliesAnswer,
  ReplyAnswer,
  RequestAnswer,
  RequestLine,
  RefusedSignInsAnswer,
  RunAnswer,
  SaidToHaveGone,
  Sending,
  SendingEnded,
  SentLine,
  SignInMethod,
  SignInSettingsAnswer,
  SignOutAtService,
  StartCheckPoint,
  StatusView,
  TrailAnswer,
  TrailLine,
  WaitingLetterAnswer,
  WhatToDo,
  WhoIsSignedIn,
  WhoIsToBeConnected,
  WhyNotSend,
} from '@unlisted/core';

/** Everybody and everything here is made up. */
export const ZOE = '3f0c1b52-7d7e-4a55-9a0e-1c2d3e4f5a6b';
export const BEN = '8a1d2c63-1b2c-4d3e-8f90-2d3e4f5a6b7c';
export const NOW = '2026-12-31T09:30:00.000Z';
export const day = (number: number): string =>
  `2026-12-${String(number).padStart(2, '0')}T10:00:00.000Z`;

type Changeable<T> = { -readonly [K in keyof T]: T[K] };

/** What the pretend server knows of one person. */
export interface PersonWorld {
  person: Changeable<PersonAnswer>;
  /** What is stored of them cannot be read, until their details are entered again. */
  isDamaged?: boolean;
  consents: readonly ConsentAnswer[];
  mailbox: MailboxAnswer;
  /** The owner chose to send every letter by hand. It counts only without a mailbox. */
  sendsByHand: boolean;
  /** How the tests of the mailbox end from now on. They pass unless something is here. */
  testEnds?: MailboxAnswer['test'];
  /** Goes up whenever the list of letters is another one. */
  listVersion: number;
  letters: readonly WaitingLetterAnswer[];
  /** The requests for which the removal tool writes nothing more, as far as an unclear answer is concerned. */
  noLongerHandled?: ReadonlyMap<string, NoLongerHandled>;
  /** Those of them whose company is not chosen any more. A send finds out. */
  notChosen?: readonly LetterName[];
  /** Those of them that somebody said went, and closed. They need a yes before they go again. */
  mayArriveTwice?: readonly LetterName[];
  /** It does not work to tell the removal tool what went. */
  cannotBeTold?: boolean;
  /** So nobody knows which letters went for certain after a send that was cut off. */
  folderUnreadable?: boolean;
  /** How many letters of the last send can have gone at most. What somebody says makes it no smaller. */
  canHaveGone?: number | undefined;
  /** Why nothing can be sent, where that does not follow from the rest. */
  whyNotSend?: WhyNotSend;
  /** Letters that wait and cannot be read. */
  damagedLetters?: number;
  /** What is left of the day. Left out, there is room for 50. */
  today?: LettersToCheck['today'];
  /** What the next send ends with, from the letters that were approved. Left out, all of them go. */
  sendEnds?: (letters: readonly RefusedLetter[]) => Partial<SendingEnded>;
  /** Setting letters aside, "I sent this myself" and handing over the details do not get done. */
  cannotAct?: boolean;
  /** What a run of such work says then. */
  actEnds?: Partial<Pick<RunAnswer, 'outcome' | 'needs'>>;
  /** A letter waits and cannot be shown, so nobody can say that they sent exactly that one. */
  cannotShowWaiting?: boolean;
  /** Such work goes on until `finishWork`. */
  takesLong?: boolean;
  finishWork?: (() => void) | undefined;
  /** The removal tool does not have the details of now. */
  folderBehind?: boolean;
  /** The last look for replies failed, and the owner has not said since that they looked themselves. */
  remindersWait?: boolean;
  /** How the looks for replies end from now on. They find nothing new unless something is here. */
  lookEnds?: Pick<RunAnswer, 'state' | 'outcome' | 'problemCode'>;
  /** Left out, the last look found one mail that belongs to no request. */
  unclearMail?: RepliesAnswer['unclearMail'];
  /** What is stored of the choice about the texts cannot be read. */
  choiceIsDamaged?: boolean;
  sending: Sending;
  /** What somebody said about letters of the last send. */
  answers?: readonly SaidToHaveGone[];
  sent: readonly SentLine[];
  requests: readonly RequestAnswer[];
  replies: readonly ReplyAnswer[];
  runs: readonly RunAnswer[];
  /** Who did what, the newest first. */
  trail: readonly TrailLine[];
  /** What the overview says of the work, apart from what follows from the rest. */
  work?: Pick<
    Partial<Overview>,
    'running' | 'stuck' | 'hold' | 'damaged' | 'damagedReplies' | 'isHistoryLarge' | 'sendsByHand'
  >;
}

const COMPANIES = [
  'Example People Search',
  'Sample Directory',
  'Made-up Data',
  'Placeholder Records',
  'Northern Example Lists',
  'Test Address Book',
  'Specimen Contacts',
  'Imaginary Background Checks',
  'Example Phone Pages',
  'Unknown Example',
  'Quiet Example Lists',
  'Reminded Example',
  'Empty Example Records',
] as const;

/** One request for each list, and for each thing that somebody can be asked to do. */
const SHOWN: readonly (readonly [WhatToDo | undefined, StatusView])[] = [
  ['check-letter', mapped('needs_you', 'Draft ready')],
  ['send-by-hand', mapped('needs_you', 'Draft ready', 'You have to send it yourself.')],
  ['fill-in-form', mapped('needs_you', 'Form needed')],
  ['identity', mapped('needs_escalation', 'Their only form demands ID')],
  ['details', mapped('needs_you', 'Answer drafted')],
  ['read-reply', mapped('needs_you', REPLY_TO_READ)],
  ['complain', mapped('needs_escalation', 'No result after the reminder')],
  [undefined, mapped('they_say_resolved', 'They say deleted')],
  [undefined, mapped('closed', 'Your letter could not be delivered')],
  ['look', { kind: 'unmapped', upstreamState: 'a_new_state' }],
  [
    undefined,
    mapped('waiting_on_broker', 'Sent and waiting', 'We wait 30 days before a reminder.'),
  ],
  [
    undefined,
    mapped('waiting_on_broker', 'Sent and waiting', 'The reminder has gone. We wait 14 days.'),
  ],
  [undefined, mapped('they_say_resolved', 'They say they hold nothing')],
];

/** The word of the removal tool for some of them. */
const STATES: Readonly<Record<number, string>> = {
  3: 'id_wall',
  7: 'done',
  8: 'bounced',
  12: 'no_record',
};

export function mapped(bucket: Bucket, label: string, note?: string): StatusView {
  return { kind: 'mapped', bucket, label, ...(note === undefined ? {} : { note }) };
}

export const refOf = (at: number): string => `req-${String(at).padStart(8, '0')}`;
const company = (at: number): string => COMPANIES[at] ?? 'Another Example';

const textOf = (at: number) => ({
  to: `privacy${String(at)}@example.org`,
  subject: 'Request to delete my personal data',
  text: `To ${company(at)},\n\nPlease delete what you hold about me.\n\nZoe Example`,
});

export const waitingLetter = (
  at: number,
  more: Partial<WaitingLetterAnswer> = {},
): WaitingLetterAnswer => ({
  ref: refOf(at),
  company: company(at),
  kind: 'first-letter',
  ...textOf(at),
  law: 'UK GDPR',
  byHandOnly: false,
  fingerprint: `letter-${String(at)}`,
  wentAlready: undefined,
  ...more,
});

const LETTERS = [
  waitingLetter(0),
  waitingLetter(1, { byHandOnly: true }),
  waitingLetter(4, { kind: 'answer', followUp: 'answer-1' }),
  waitingLetter(6, { wentAlready: { at: day(3) } }),
];

const REPLIES: readonly ReplyAnswer[] = [
  {
    id: 'reply-1',
    ref: refOf(5),
    company: company(5),
    receivedAt: day(20),
    kind: 'unclear',
    isRead: false,
    waitsToBeRead: true,
    text: 'kept',
    content: {
      sender: 'Test Address Book <privacy5@example.org>',
      subject: 'About your request',
      text: 'We have looked at your request. See http://example.org/made-up for more.',
      isCut: false,
      hasAttachments: true,
    },
    answerToSendByHand: undefined,
  },
  {
    id: 'reply-2',
    ref: refOf(7),
    company: company(7),
    receivedAt: day(18),
    kind: 'done',
    isRead: true,
    waitsToBeRead: false,
    text: 'not-fetched',
    content: undefined,
    answerToSendByHand: undefined,
  },
];

/** Of the first ones there is one for each case. */
function requestAt(at: number): RequestAnswer {
  const [toDo, status] = SHOWN[at] ?? [undefined, mapped('closed', 'Closed')];
  const sentAt = at < 3 ? undefined : day(at);
  const waiting = LETTERS.filter(({ ref }) => ref === refOf(at));
  const letter = { ...waitingLetter(at), kind: 'first-letter' } as const;
  return {
    ref: refOf(at),
    company: company(at),
    status,
    toDo,
    via: at === 2 || at === 3 ? 'form' : 'email',
    sentAt,
    answeredAt: REPLIES.find(({ ref }) => ref === refOf(at))?.receivedAt,
    remindedAt: at === 6 || at === 11 ? day(at === 6 ? 8 : 23) : undefined,
    next:
      at === 10
        ? { what: 'reminder', at: '2027-01-09T10:00:00.000Z' }
        : at === 11
          ? { what: 'complain', at: '2027-01-06T10:00:00.000Z' }
          : undefined,
    timeline: [
      { kind: 'note', at: day(1), text: 'drafted' },
      ...(sentAt === undefined
        ? []
        : [
            at === 3
              ? ({
                  kind: 'form',
                  at: sentAt,
                  text: 'Please delete what you hold about me.',
                } as const)
              : ({ kind: 'letter', at: sentAt, letter } as const),
          ]),
      ...REPLIES.filter(({ ref }) => ref === refOf(at)).map(
        ({ content: _, answerToSendByHand: __, ...reply }) =>
          ({ kind: 'reply', at: reply.receivedAt, reply }) as const,
      ),
    ],
    waiting,
    damagedLetters: 0,
    damagedReplies: 0,
    damagedToRead: [],
    form:
      at === 2
        ? {
            fingerprint: 'form-1',
            page: 'https://example.org/made-up-form',
            enter: [
              { label: 'Name', value: 'Zoe Example' },
              { label: 'Email address', value: 'zoe@example.org' },
            ],
            asksFor: 'It asks for a name and an email address.',
            text: 'Please delete what you hold about me.',
            canDemandId: true,
            toldThem: [],
          }
        : undefined,
    expert: {
      state: STATES[at] ?? 'made_up',
      law: 'uk_gdpr',
      theirRef: undefined,
      bouncedTo: undefined,
    },
  };
}

const zoe = (): PersonWorld => ({
  person: {
    id: ZOE,
    displayName: 'Zoe Example',
    mayDo: 'everything',
    setUp: 'none',
    hasConsent: true,
    givenFor: 'self',
    needsYou: 5,
    details: {
      name: 'Zoe Example',
      email: 'zoe@example.org',
      city: 'York',
      country: 'United Kingdom',
      place: 'uk',
    },
    detailsVersion: 3,
    wordingId: CONSENT_WORDINGS.self.id,
    startingSet: 'people-search',
    workContacts: false,
    hasLetters: true,
    replyTexts: 'read-by-the-app',
    textsKeptFor: 365,
  },
  consents: [
    {
      givenBy: 'Zoe',
      givenAt: day(1),
      givenFor: 'self',
      wording: 'I agree that Unlisted writes to companies in my name.',
      takenBack: undefined,
    },
  ],
  mailbox: {
    state: 'saved',
    settings: {
      username: 'zoe@example.org',
      sending: { host: 'smtp.example.org', port: 465, security: 'ssl' },
      reading: { host: 'imap.example.org', port: 993, security: 'ssl' },
    },
    test: { state: 'passed', at: day(1) },
  },
  sendsByHand: false,
  listVersion: 1,
  letters: LETTERS,
  sending: { state: 'none' },
  sent: [3, 5, 6, 7, 8].reverse().map((at) => ({
    ref: refOf(at),
    company: company(at),
    at: day(at),
    ...(at === 3
      ? { kind: undefined, how: 'form', to: undefined, subject: undefined, text: 'For the form.' }
      : { ...textOf(at), kind: 'first-letter', how: 'mail' }),
  })),
  requests: COMPANIES.map((_, at) => requestAt(at)),
  replies: REPLIES,
  runs: [
    {
      ...run('run-4', 'read_replies', '2026-12-30T18:00:00.000Z'),
      outcome: 'There is no new reply.',
    },
    {
      ...run('run-3', 'read_replies', day(30)),
      state: 'failed',
      outcome: 'The mailbox did not accept the password. Nothing was read, and nothing is lost.',
      problemCode: 'MAILBOX-02',
    },
    run('run-2', 'read_replies', day(20)),
    run('run-1', 'prepare', day(1)),
  ],
  trail: [],
});

/** Somebody who has only been added. The account helps them, and may not do everything. */
const ben = (): PersonWorld => ({
  ...newPerson(BEN, 'Ben Example'),
  person: { ...newPerson(BEN, 'Ben Example').person, mayDo: 'manage' },
});

export function newPerson(id: string, displayName: string): PersonWorld {
  return {
    person: {
      id,
      displayName,
      mayDo: 'everything',
      setUp: 'details',
      hasConsent: false,
      givenFor: undefined,
      needsYou: 0,
      details: undefined,
      detailsVersion: 0,
      wordingId: undefined,
      startingSet: 'people-search',
      workContacts: false,
      hasLetters: true,
      replyTexts: 'read-by-the-app',
      textsKeptFor: 365,
    },
    consents: [],
    mailbox: { state: 'none', settings: undefined, test: { state: 'never' } },
    sendsByHand: false,
    listVersion: 1,
    letters: [],
    sending: { state: 'none' },
    sent: [],
    requests: [],
    replies: [],
    runs: [],
    trail: [],
  };
}

export function run(id: string, kind: RunAnswer['kind'], at = NOW): RunAnswer {
  return {
    id,
    kind,
    state: 'done',
    at,
    outcome: 'Everything went as it should.',
    problemCode: undefined,
    needs: undefined,
  };
}

export const lineOf = ({
  ref,
  company: name,
  status,
  toDo,
  via,
  sentAt,
  answeredAt,
  remindedAt,
  next,
  waiting,
  form,
  setAsideByMove,
  countedAsSent,
  reminderCountedAsSent,
  said,
}: RequestAnswer): RequestLine => ({
  ref,
  company: name,
  status,
  toDo,
  via,
  sentAt,
  answeredAt,
  remindedAt,
  next,
  ...oldDetailsIn([...waiting, ...(form === undefined ? [] : [form])]),
  ...(setAsideByMove && { setAsideByMove }),
  ...(countedAsSent && { countedAsSent }),
  ...(reminderCountedAsSent && { reminderCountedAsSent }),
  ...(said && { said }),
});

/** As the real server, for which one text is enough. */
function oldDetailsIn(
  texts: readonly Pick<WaitingLetterAnswer, 'oldDetails'>[],
): Pick<RequestLine, 'oldDetails'> {
  const old = texts.flatMap(({ oldDetails }) => oldDetails ?? []);
  return old.length === 0
    ? {}
    : {
        oldDetails: {
          isCertain: old.some(({ isCertain }) => isCertain),
          ...(old.some(({ isBehind }) => isBehind === true) ? { isBehind: true as const } : {}),
        },
      };
}

export const sameLetter = (some: LetterName, other: LetterName): boolean =>
  some.ref === other.ref && some.followUp === other.followUp;

export const nameOf = ({ ref, followUp, company: name, kind }: NamedLetter): NamedLetter => ({
  ref,
  company: name,
  kind,
  ...(followUp === undefined ? {} : { followUp }),
});

const place = (
  name: string,
  countries: readonly string[] | 'any',
  more: Partial<PlaceAnswer> = {},
): PlaceAnswer => ({
  place: name.toLowerCase().replaceAll(' ', '_'),
  name,
  countries,
  hasLetters: true,
  law: undefined,
  reminderAfterDays: 30,
  localCompanies: { byEmail: 0, byForm: 0 },
  companies: { peopleSearch: 12, all: 90, allWithWorkContacts: 98 },
  ...more,
});

/** One of each kind: a country, a country with several laws, one whose law has not started, and one without letters. */
export const PLACES: PlacesAnswer = {
  places: [
    place('United Kingdom', ['GB'], {
      place: 'uk',
      law: { name: 'UK GDPR', regulator: 'the ICO', complain: 'Write to the ICO.' },
      localCompanies: { byEmail: 4, byForm: 1 },
    }),
    place('China', ['CN'], {
      hasLetters: false,
      companies: { peopleSearch: 0, all: 0, allWithWorkContacts: 0 },
    }),
    place('Australia', ['AU'], {
      law: {
        name: 'Privacy Act 1988 direct marketing opt-out and destruction request',
        regulator: 'the Office of the Australian Information Commissioner (OAIC)',
        complain: 'Complain to the company first.',
      },
      localCompanies: { byEmail: 8, byForm: 4 },
      companies: { peopleSearch: 41, all: 719, allWithWorkContacts: 725 },
    }),
    place('Paraguay', ['PY'], { localCompanies: { byEmail: 0, byForm: 1 } }),
    place('Texas', ['US'], {
      law: {
        name: 'Texas Business and Commerce Code chapter 541',
        regulator: 'the Texas Attorney General',
        complain: 'Write to the Attorney General.',
      },
      reminderAfterDays: 45,
      localCompanies: { byEmail: 7, byForm: 20 },
    }),
    place('Another US state', ['US'], {
      place: 'us_other',
      law: {
        name: 'State privacy law',
        regulator: 'your state attorney general',
        complain: 'Write to them.',
      },
      reminderAfterDays: 45,
    }),
    place('Anywhere else', 'any', {
      place: 'other',
      law: { name: 'Deletion request', regulator: null, complain: 'Nobody takes complaints.' },
    }),
  ],
  countries: [
    { code: 'GB', name: 'United Kingdom', otherNames: ['uk'] },
    { code: 'CN', name: 'China', otherNames: [] },
    { code: 'AU', name: 'Australia', otherNames: [] },
    { code: 'PY', name: 'Paraguay', otherNames: [] },
    { code: 'US', name: 'United States', otherNames: ['usa'] },
    { code: 'KE', name: 'Kenya', otherNames: [] },
  ],
  regions: [
    { country: 'US', code: 'TX', name: 'Texas', place: 'texas' },
    { country: 'US', code: 'FL', name: 'Florida', place: 'us_other' },
    { country: 'US', code: 'OH', name: 'Ohio', place: 'us_other' },
  ],
};

const messages = (): readonly MessageAnswer[] =>
  (
    [
      ['action_needed', 'warning', 5, 'unclear', false],
      ['letters_ready', 'info', 0, 'firstLetters', false],
      ['reply_received', 'info', 7, 'requests', true],
    ] as const
  ).map(([kind, severity, at, about, isRead], index) => ({
    id: `message-${String(index + 1)}`,
    personId: ZOE,
    personName: 'Zoe Example',
    kind,
    severity,
    at: day(20 - index),
    isRead,
    requests: [{ ref: refOf(at), company: company(at), about, isOpen: !isRead }],
    unnamed: 0,
    why: undefined,
  }));

const channels = (): readonly ChannelAnswer[] => [
  {
    id: 'channel-1',
    kind: 'ntfy',
    isEnabled: true,
    kinds: ['action_needed'],
    server: 'https://ntfy.example.org',
    failure: { at: day(19), problem: 'not-reached' },
  },
];

/** Somebody whose work is on hold, for the page of the admins. */
export const onHold = (more: Partial<OnHoldAnswer> = {}): OnHoldAnswer => ({
  id: BEN,
  name: 'Ben Example',
  why: 'older',
  since: day(29),
  folder: `/data/people/${BEN}`,
  lastEntryOn: '2026-12-20',
  fingerprint: 'made-up-1',
  ...more,
});

type Checked = Partial<
  Record<StartCheckPoint['what'], readonly ['weaker' | 'wrong' | 'not-known', ProblemCode]>
>;

/** Everything is right but these. The sign-in service is there only when it is not right. */
export const pointsWith = (wrong: Checked): readonly StartCheckPoint[] =>
  (['address', 'service', 'data', 'key', 'limits', 'tool'] as const).flatMap((what) => {
    const found = wrong[what];
    if (found === undefined) return what === 'service' ? [] : { what, state: 'right' };
    const [state, code] = found;
    if (state === 'not-known') return { what, state, code };
    const detail = 'Made-up words about what to do, for whoever runs Unlisted.';
    return { what, state, problem: { code, sentence: PROBLEM_CODES[code], detail } };
  });

/** An account of somebody else, with what it signs in with. */
export interface OtherAccount {
  readonly id: string;
  readonly displayName: string;
  readonly email: string;
  readonly role: WhoIsSignedIn['role'];
  readonly status: 'active' | 'disabled';
  readonly has: AccountAnswer['signsInWith'];
  /** Somebody has chosen its password with a link since the page was loaded. */
  readonly hasNewPassword?: boolean;
}

export const NADIA = '00000000-0000-4000-8000-0000000000a1';
export const TOM = '00000000-0000-4000-8000-0000000000a2';
const otherAccounts = (): readonly OtherAccount[] => [
  {
    ...{ id: TOM, displayName: 'Tom Example', email: 'tom@example.org', role: 'user' },
    ...{ status: 'disabled', has: ['password'] },
  },
  {
    ...{ id: NADIA, displayName: 'Nadia Example', email: 'nadia@example.org', role: 'user' },
    ...{ status: 'active', has: ['password'] },
  },
];

/** With what stands behind the # of its link, which no answer but the first has. */
export interface PretendInvitation extends ListedInvitationAnswer {
  readonly token: string;
}

/** One that is open, for a new password of that account. */
export interface PretendPasswordLink {
  readonly id: string;
  readonly account: string;
  readonly endsAt: string;
  readonly token: string;
}

/** All that the pretend server knows. It is gone with the page. A test may change anything in it. */
export class World {
  signedIn = true;
  needsFirstAdmin = false;
  /** Undefined for the same as `needsFirstAdmin`. */
  takesCode: boolean | undefined;
  /** An account from the sign-in service has it, so the first admin would be a second account. */
  addressFromService: string | undefined;
  takesPasswords = true;
  /** The sign-in service, with what its button calls it. */
  service: { readonly name?: string } | undefined;
  /** How whoever is signed in did it. */
  signedInWith: SignInMethod = 'local';
  /** Who has just signed in at the service and is to be connected with an account. */
  waits: WhoIsToBeConnected | undefined;
  /** With whom from the service the account of this person is connected. */
  connectedWith: { readonly email: string } | undefined;
  /** The account has a password as well. */
  canDisconnect = true;
  /** They have just signed in at the service once more, to choose a first password. */
  hasSignedInAnew = false;
  /** Whoever waits is in no group for admins at the service. */
  losesAdminRight = false;
  /** What somebody gets who signs out and came through the service. */
  signOutAtService: SignOutAtService | undefined;
  /** For the page of the admins. */
  signInSettings: SignInSettingsAnswer = { takesPasswords: true };
  needsHttps = false;
  /** What the signed-in account did, and what was done to it, the newest first. */
  ownTrail: readonly TrailLine[] = [];
  refusedSignIns: RefusedSignInsAnswer = { lastWeek: 0, all: 0, damaged: 0 };
  auditKeptForDays: number | undefined;
  accountId = 'account-1';
  displayName = 'Zoe';
  email = 'zoe@example.org';
  /** Without the one who is signed in. */
  otherAccounts = otherAccounts();
  /** The newest first. */
  invitations: readonly PretendInvitation[] = [];
  /** At most one for each account. */
  passwordLinks: readonly PretendPasswordLink[] = [];
  /** Links that cannot be read. */
  damagedLinks: InvitationsAnswer['damaged'] = [];
  /** The group of the sign-in service that says who is an admin. */
  adminGroup: string | undefined;
  role: WhoIsSignedIn['role'] = 'admin';
  /** Ben's is an older copy, for the page of the admins. */
  onHold: readonly OnHoldAnswer[] = [onHold()];
  /** The mail servers that an admin has allowed, each with the number of mailboxes that use it. */
  allowedServers: AllowedServersAnswer = { servers: [], unreadable: [] };
  /** What each look at the settings finds, and the last one stays. */
  checks: Checked[] = [{}];
  readonly people = new Map([
    [ZOE, zoe()],
    [BEN, ben()],
  ]);
  messages = messages();
  /** So many more cannot be read. */
  damagedMessages = 0;
  channels = channels();
  damagedChannels = 0;
  /** What is wrong with every test message. Undefined when they arrive. */
  testFails: DeliveryProblemAnswer | undefined;
  testMessages = 0;
  private count = 0;

  /** The ntfy server of the app. */
  appServer: string | undefined = 'https://ntfy.example.org';

  /** The person, who has to be there: a test asks for somebody whom it knows. */
  of(id: string): PersonWorld {
    const found = this.people.get(id);
    if (found === undefined) throw new Error('There is no such made-up person');
    return found;
  }

  newId(what: string): string {
    this.count += 1;
    return `${what}-new-${String(this.count)}`;
  }
}

/** One page of a trail. The cursor says how many entries are older, so that new ones change nothing. */
export function trailPage(
  { auditKeptForDays: keptForDays }: World,
  all: readonly TrailLine[],
  after: string | undefined,
): TrailAnswer {
  const begin = after === undefined ? 0 : all.length - Number(after);
  const older = all.length - begin - TRAIL_PAGE;
  return {
    lines: all.slice(begin, begin + TRAIL_PAGE),
    next: older > 0 ? String(older) : undefined,
    keptForDays,
  };
}
const TRAIL_PAGE = 50;
