import type { AccountId, PersonId } from '../ids.js';
import { MEANING_WORDS } from '../replies/meaning.js';

declare const brand: unique symbol;
/** The app's own id of an audit entry. It is random and says nothing about what happened. */
export type AuditEntryId = string & { readonly [brand]: 'AuditEntryId' };
export const asAuditEntryId = (value: string): AuditEntryId => value as AuditEntryId;

/**
 * What a detail can be: a whole number from 0 to 100,000, yes or no, the random id of an account (`app-id`)
 * or of a link (`link-id`), upstream's reference of a request, or one of the words that stand here.
 */
export type DetailForm =
  'count' | 'yes-or-no' | 'app-id' | 'link-id' | 'request-ref' | readonly [string, ...string[]];

/**
 * Everything that the audit trail can say: each action, with exactly the details that it has. An entry
 * cannot be corrected, and it stays when the person is deleted, so nothing else is ever written down.
 *
 * Here are the actions that the design names (docs/design.md, "Audit trail"), and those of the issues of
 * phase 1. A feature that writes another one adds a line here, in the same pull request:
 *
 * - The action and the names of its details are fixed words of the app.
 * - A detail that is a word lists all words that it can be. There is no form for free text, and none may
 *   be added: what somebody typed must not get in, also not in small letters.
 * - At most 10 details. The entry has the person, the account and the time already.
 * - An action that was written once keeps its name, because the old entries keep theirs. If its details
 *   change, whoever shows the trail has to cope with both.
 */
export const AUDIT_ACTIONS = {
  /** From before the app wrote down with what it was (#437). Nothing writes it any more. */
  login: {},
  /** Somebody got into the account of the entry. Who that was, nobody knows. */
  'login-with-password': {},
  'login-with-service': {},
  /**
   * With a name that no account has, or without a look at the name. This and the next one are one entry
   * for a stretch of time, written when that is over (#73, #423). The words after the first two are for
   * somebody from the sign-in service, see `ServiceRefusal`.
   */
  'login-refused': {
    why: [
      'unknown-address',
      'too-many-tries',
      'no-access',
      'groups-missing',
      'address-has-account',
      'no-account',
      'address-not-confirmed',
      'domain-not-allowed',
      'address-unusable',
      'subject-unusable',
    ],
    times: 'count',
    minutes: 'count',
  },
  /**
   * Somebody tried to get into `account`. Nobody knows who, so it is not the account of the entry. Where
   * somebody was signed in already and a password was asked for once more, it has a word of its own:
   * `wrong-old-password` when they wanted to change it, and `wrong-password-to-connect` when they wanted to
   * connect or disconnect the sign-in service.
   */
  'login-refused-to-account': {
    account: 'app-id',
    why: [
      'wrong-password',
      'wrong-old-password',
      'wrong-password-to-connect',
      'account-not-active',
      'no-access',
      'groups-missing',
      'was-disconnected',
    ],
    times: 'count',
    minutes: 'count',
  },
  /**
   * In these ten, `account` is the one that was changed. The entry itself has no account when the
   * sign-in service decided it.
   */
  'account-added': { account: 'app-id', role: ['admin', 'user'] },
  'account-disabled': { account: 'app-id' },
  'account-enabled': { account: 'app-id' },
  'password-changed': { account: 'app-id' },
  /** Of an account from the sign-in service, by its owner. */
  'first-password-chosen': { account: 'app-id' },
  'address-changed': { account: 'app-id' },
  'admin-right-given': { account: 'app-id' },
  'admin-right-taken': { account: 'app-id' },
  /** An account with a password can be signed in to through the service as well from now on, or not any more. */
  'service-connected': { account: 'app-id' },
  'service-disconnected': { account: 'app-id' },
  /**
   * A link that works once (#78). `link` is its random id, with which nobody gets in. The address that it is
   * for is never here. Who made it is the account of the entry, which has none when that is not known, or when
   * it was the command on the computer that runs the app.
   */
  'link-made': {
    link: 'link-id',
    purpose: ['invitation', 'sign-up'],
    how: ['by-hand', 'by-mail'],
  },
  'link-made-for-account': {
    link: 'link-id',
    account: 'app-id',
    purpose: ['new-password', 'first-password', 'other-service', 'changed-address'],
    how: ['by-hand', 'by-mail', 'by-command'],
  },
  /** `unknown` when it was damaged, or from another version of the app. */
  'link-withdrawn': { link: 'link-id', purpose: ['invitation', 'sign-up', 'unknown'] },
  'link-withdrawn-from-account': {
    link: 'link-id',
    account: 'app-id',
    purpose: ['new-password', 'first-password', 'other-service', 'changed-address', 'unknown'],
  },
  /** Nobody knows who used it. `account` is the one that it was for, or that came of it. */
  'link-used': {
    link: 'link-id',
    account: 'app-id',
    purpose: [
      'invitation',
      'new-password',
      'first-password',
      'other-service',
      'sign-up',
      'changed-address',
    ],
  },
  'mailbox-connected': {},
  'mailbox-changed': {},
  'mailbox-removed': {},
  /** The owner chose to send every letter by hand, or took that back (#552). */
  'sending-by-hand-switched': { on: 'yes-or-no' },
  /**
   * A place outside the app that gets the messages of the account (#603). Which one is never here: its server
   * and its topic were typed.
   */
  'channel-added': {},
  'channel-changed': {},
  'channel-switched': { on: 'yes-or-no' },
  'channel-removed': {},
  'person-added': {},
  'profile-changed': {},
  /** Also to what the consent screen says about first letters. What it was stands in the consent itself. */
  'consent-given': {},
  'consent-taken-back': {},
  /** The owner said yes to so many more companies. The settings are those after it (#171, #296). */
  'more-companies-agreed': {
    startingSet: ['people-search', 'all'],
    workContacts: 'yes-or-no',
    companies: 'count',
  },
  /** Because the person lives in another place now (#171). */
  'companies-back-to-fewest': {},
  'batch-approved': { letters: 'count' },
  /** What somebody said about so many letters of which nobody knows whether they went (#178). */
  'letters-in-doubt-answered': {
    said: ['went', 'did-not-go', 'cannot-tell', 'send-again', 'count-as-sent', 'close-anyway'],
    letters: 'count',
  },
  /** An admin let the work for a person go on from what is in their folder (#354). */
  'used-what-is-there': {
    problem: ['lost', 'older', 'other', 'cut-off', 'unknown', 'damaged'],
  },
  /**
   * An admin allowed a mail server on a private network, and took that back (#460). `server` is its number on
   * the list. What it is called is never here. `mailboxes` is how many used it at that moment.
   */
  'mail-server-allowed': { server: 'count' },
  'mail-server-taken-back': { server: 'count', mailboxes: 'count' },
  /**
   * An admin switched practice mode on or off (#371), for the whole app. What people did in between is not in
   * the trail, except who signed in.
   */
  'practice-mode-on': {},
  'practice-mode-off': {},
  'letter-skipped': { request: 'request-ref' },
  /** The owner undid that a reminder to this company was set aside (#289). */
  'reminder-wanted-again': { request: 'request-ref' },
  /** Somebody said what an answer of this company means (#523), or changed that. Never what is in the answer. */
  'answer-meaning-said': {
    request: 'request-ref',
    before: ['nobody-said', ...MEANING_WORDS],
    now: MEANING_WORDS,
  },
  /** `texts` is what counts from now on, and `deleted` is how many replies lost their text by it. */
  'reply-storing-switched': {
    texts: ['read-by-the-app', 'pasted', 'nothing'],
    deleted: 'count',
  },
  /**
   * How long the texts are kept from now on. `days` is 0 with `until-deleted`. So many `texts` were older than
   * that, and go with one of the next looks unless somebody chooses a time that is long enough before.
   */
  'reply-texts-time-chosen': {
    keep: ['for-days', 'until-deleted'],
    days: 'count',
    texts: 'count',
  },
  'autopilot-switched': { on: 'yes-or-no' },
  /** `account` is the one that the person is shared with. */
  'sharing-granted': { account: 'app-id' },
  'sharing-revoked': { account: 'app-id' },
  'person-exported': {},
  'person-deleted': {},
} as const satisfies Readonly<Record<string, Readonly<Record<string, DetailForm>>>>;

export type AuditAction = keyof typeof AUDIT_ACTIONS;

export type ValueOf<Form> = Form extends readonly (infer Word)[]
  ? Word
  : Form extends 'count'
    ? number
    : Form extends 'yes-or-no'
      ? boolean
      : string;
/** The details of one action. */
export type DetailsOf<Action extends AuditAction> =
  keyof (typeof AUDIT_ACTIONS)[Action] extends never
    ? Readonly<Record<string, never>>
    : {
        readonly [Name in keyof (typeof AUDIT_ACTIONS)[Action]]: ValueOf<
          (typeof AUDIT_ACTIONS)[Action][Name]
        >;
      };

interface WhoAndWhom {
  readonly id: AuditEntryId;
  /** Whom it is about. Undefined when it is about nobody, such as a login. */
  readonly personId: PersonId | undefined;
  /** Who did it. Undefined when that is not known, such as for every refused login. */
  readonly accountId: AccountId | undefined;
}

/** One of `AUDIT_ACTIONS`, with exactly its details. */
export type NewAuditEntry = {
  [Action in AuditAction]: WhoAndWhom & {
    readonly action: Action;
    readonly details: DetailsOf<Action>;
  };
}[AuditAction];

/** Details as they are read. Another version of the app may have had other ones. */
export type AuditDetails = Readonly<Record<string, string | number | boolean>>;

/** Who did what, and when the app wrote it down. It never changes. */
export interface AuditEntry extends WhoAndWhom {
  /** One of `AUDIT_ACTIONS`, or of another version of that list. */
  readonly action: string;
  readonly details: AuditDetails;
  readonly occurredAt: Date;
}

/** An entry that could hold a secret or personal data. The message repeats nothing of it. */
export class AuditEntryError extends Error {
  override readonly name = 'AuditEntryError';

  constructor() {
    super(
      'An audit entry can hold only an action of the list AUDIT_ACTIONS with exactly its details, and ' +
        'random ids of the app, never text',
    );
  }
}

/** As `randomUUID` makes them: version 4. */
const APP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** Such as `req-549c0580`. */
const REQUEST_REF = /^req-[0-9a-f]{8}$/;
/** Too small for a phone number or a day. */
const LARGEST_COUNT = 100_000;

const matches = (value: unknown, form: RegExp): boolean =>
  typeof value === 'string' && form.test(value);
const isAppId = (value: unknown): boolean => matches(value, APP_ID);

function hasForm(value: unknown, form: DetailForm): boolean {
  if (typeof form !== 'string') return form.some((word) => word === value);
  switch (form) {
    case 'count':
      return (
        Number.isInteger(value) && (value as number) >= 0 && (value as number) <= LARGEST_COUNT
      );
    case 'yes-or-no':
      return typeof value === 'boolean';
    case 'app-id':
    case 'link-id':
      return isAppId(value);
    case 'request-ref':
      return matches(value, REQUEST_REF);
  }
}

/** Whether the list has this action, and exactly these details for it. */
export function isOnTheList(action: unknown, details: unknown): boolean {
  if (typeof action !== 'string' || !Object.hasOwn(AUDIT_ACTIONS, action)) return false;
  if (typeof details !== 'object' || details === null || Array.isArray(details)) return false;
  const forms = Object.entries<DetailForm>(AUDIT_ACTIONS[action as AuditAction]);
  const given = new Map<string, unknown>(Object.entries(details));
  return (
    given.size === forms.length &&
    forms.every(([name, form]) => given.has(name) && hasForm(given.get(name), form))
  );
}

/**
 * Throws an `AuditEntryError` for anything but an action of `AUDIT_ACTIONS` with exactly its details, and
 * ids in the form of the app's own ones. So nothing that somebody typed fits anywhere, whatever a caller
 * passes on by mistake. It cannot tell whether an id is the right one.
 *
 * Every `AuditRepository` calls it before it saves an entry, so no caller can go around it.
 */
export function checkAuditEntry(entry: NewAuditEntry): void {
  // Whatever its type says.
  const { id, personId, accountId, action, details }: Record<keyof NewAuditEntry, unknown> = entry;
  const isAllowed =
    isAppId(id) &&
    [personId, accountId].every((each) => each === undefined || isAppId(each)) &&
    isOnTheList(action, details);
  if (!isAllowed) throw new AuditEntryError();
}
