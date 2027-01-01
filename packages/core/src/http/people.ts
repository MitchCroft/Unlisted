import type { AddsCompanies, ConsentFor, ConsentWording, PersonSettings } from '../people/index.js';
import type { PersonProfile } from '../ports/upstream.js';
import type { ReplyTexts } from '../replies/reply.js';
import type { KeptFor } from '../replies/retention.js';
import { route, type IsoTime } from './route.js';
import { list, object, oneOf, optional, text, wholeNumber, yesOrNo, type Shape } from './shape.js';

/** What this account may do with a person. */
export type MayDo = 'everything' | 'manage' | 'view';

/**
 * What the set-up of a person needs next. `none` when it is finished. Everything after the mailbox has an
 * answer from the beginning, so the server says `reply-texts` from there on, and never `companies`: how far
 * somebody has read is for the page to know.
 */
export type SetUpStep = 'details' | 'consent' | 'mailbox' | 'reply-texts' | 'companies' | 'none';

export interface PersonLine {
  readonly id: string;
  readonly displayName: string;
  readonly mayDo: MayDo;
  readonly setUp: SetUpStep;
  readonly hasConsent: boolean;
  /** Whose requests they are, by the newest consent, whether it still counts or not. */
  readonly givenFor: ConsentFor | undefined;
  /** Requests that wait for somebody. */
  readonly needsYou: number;
}

export interface PeopleAnswer {
  readonly people: readonly PersonLine[];
  /** The ids of people whose details cannot be read. Entering them again repairs that. */
  readonly unreadable: readonly string[];
}

export interface ConsentAnswer {
  /** Undefined when the account is gone. */
  readonly givenBy: string | undefined;
  readonly givenAt: IsoTime;
  readonly givenFor: ConsentFor;
  readonly wording: string;
  readonly takenBack: { readonly by: string | undefined; readonly at: IsoTime } | undefined;
}

export interface PersonAnswer extends PersonLine {
  /** Undefined until somebody fills them in. */
  readonly details: PersonProfile | undefined;
  /** Send it back as `basedOn`. 0 without details. */
  readonly detailsVersion: number;
  /**
   * Which wording the consent that counts was given to, as in `ConsentWording`. Undefined without one, and
   * when the text was an older one, which `consents` has in full: then the page asks again.
   */
  readonly wordingId: string | undefined;
  readonly startingSet: PersonSettings['startingSet'];
  readonly workContacts: boolean;
  /** Letters can be written for where they live. */
  readonly hasLetters: boolean;
  readonly replyTexts: ReplyTexts;
  /** Undefined when nobody can tell. Then no text goes until the owner chooses again. */
  readonly textsKeptFor: KeptFor | undefined;
}

/** What somebody has to be told after something was saved. */
export interface SavedPerson {
  readonly person: PersonAnswer;
  /** Another consent is needed, because the one before was for other details. */
  readonly mustAgreeAgain: boolean;
  /** Another place takes these choices back to the fewest companies. Ask again with the new number. */
  readonly backToFewest: readonly AddsCompanies[];
}

const version = wholeNumber(0, 2_147_483_647);

/** Room for what somebody types. `checkProfile` has the real limits, and the words for them. */
const typed = text(1000, 0);
const details: Shape<PersonProfile> = object({
  name: typed,
  email: typed,
  otherEmails: optional(list(typed, 50)),
  replyOnly: optional(yesOrNo),
  city: optional(typed),
  region: optional(typed),
  country: optional(typed),
  place: text(100, 0),
});

const choices = {
  startingSet: optional(oneOf('people-search', 'all')),
  workContacts: optional(yesOrNo),
  /** The yes to `confirm-more-companies`, with the number that was on the screen. The server counts again. */
  moreCompanies: optional(
    object({
      settings: list(oneOf('startingSet', 'workContacts'), 2),
      companies: wholeNumber(0, 100_000),
      basedOn: version,
    }),
  ),
};
/** The yes to `confirm-place`. */
const placeConfirmed = optional(yesOrNo);
const givenFor = oneOf('self', 'guardian');

export const peopleRoutes = {
  people: route<PeopleAnswer>()({ method: 'GET', url: '/api/people', access: 'signed-in' }),
  addPerson: route<SavedPerson>()({
    method: 'POST',
    url: '/api/people',
    access: 'signed-in',
    body: object({ displayName: typed, details, placeConfirmed }),
  }),
  person: route<PersonAnswer>()({
    method: 'GET',
    url: '/api/people/:personId',
    access: { person: 'view' },
  }),
  saveDetails: route<SavedPerson>()({
    method: 'PUT',
    url: '/api/people/:personId/details',
    access: { person: 'manage' },
    body: object({ basedOn: version, details, placeConfirmed }),
  }),
  /** Only what changes. */
  saveChoices: route<SavedPerson>()({
    method: 'PUT',
    url: '/api/people/:personId/choices',
    access: { person: 'manage' },
    body: object({ displayName: optional(typed), ...choices }),
  }),
  consentWording: route<ConsentWording>()({
    method: 'GET',
    url: '/api/consent-wording',
    access: 'signed-in',
    query: object({ givenFor }),
  }),
  agree: route<PersonAnswer>()({
    method: 'POST',
    url: '/api/people/:personId/consent',
    access: { person: 'manage' },
    ownerOnly: true,
    body: object({ wordingId: text(100), givenFor, basedOn: version }),
  }),
  /** The owner, and a helper with the permission for it, who may have no other right than to look. */
  takeBackConsent: route<PersonAnswer>()({
    method: 'DELETE',
    url: '/api/people/:personId/consent',
    access: { person: 'view' },
  }),
  consents: route<{ readonly consents: readonly ConsentAnswer[] }>()({
    method: 'GET',
    url: '/api/people/:personId/consents',
    access: { person: 'view' },
  }),
  /** Ends the set-up, and has the first letters written. `byHand`: without a mailbox. */
  finishSetUp: route<PersonAnswer>()({
    method: 'POST',
    url: '/api/people/:personId/set-up',
    access: { person: 'manage' },
    body: object({ byHand: yesOrNo }),
  }),
} as const;
