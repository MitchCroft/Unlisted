import type { AccountId, PersonId } from '../ids.js';
import type { PersonProfile, PrepareOptions } from '../ports/upstream.js';

/** Which brokers get the first letters. `people-search` is the small set to start with. */
export type StartingSet = PrepareOptions['brokers'];

/**
 * How letters are checked before they go. With `every_batch`, somebody looks at all of them. It is the
 * only one until the app can send by itself (docs/design.md, "Two autopilot levels").
 */
export type ReviewMode = 'every_batch';

/**
 * What the app does for a person. None of it is in a letter, so it changes without a new consent. What
 * lets more companies get the name and address needs a yes of the owner (`MoreCompanies`).
 */
export interface PersonSettings {
  /** What the app calls the person. Letters use the name in the profile. */
  readonly displayName: string;
  readonly startingSet: StartingSet;
  /** Whether those are written to as well that sell the contact details of people at work. */
  readonly workContacts: boolean;
  readonly reviewMode: ReviewMode;
}

/** Whose request it is: the person's own, or that of a parent or guardian for a child. */
export type ConsentFor = 'self' | 'guardian';

/** Somebody agreed that requests are sent in the person's name. Nothing in it ever changes. */
export interface Consent {
  /** The account may have been deleted since. */
  readonly givenBy: AccountId;
  readonly givenAt: Date;
  readonly givenFor: ConsentFor;
  /** All of the text that was agreed to, as it was shown. */
  readonly wording: string;
  /** The details it was given for: `Person.profileVersion` at that moment. */
  readonly profileVersion: number;
}

/** Somebody ended a consent. Nothing in it ever changes either. */
export interface TakenBack {
  /** The account may have been deleted since. */
  readonly by: AccountId;
  readonly at: Date;
}

/** A consent as the history shows it, whether it counts or not. */
export interface RecordedConsent extends Consent {
  readonly takenBack: TakenBack | undefined;
}

/** Someone whose data is being removed. */
export interface Person extends PersonSettings {
  readonly id: PersonId;
  /** What letters say about the person. Undefined when nobody has filled it in yet. */
  readonly profile: PersonProfile | undefined;
  /**
   * Another one after every change of the profile, and after a consent was taken back. So whatever was
   * shown, agreed to or approved before that does not fit any more. 0 when there is no profile.
   */
  readonly profileVersion: number;
  /**
   * The consent that counts now. Without one, nothing may be sent for the person. It is undefined until
   * somebody agrees, after every change of the profile, because a consent stands only for the details
   * that it was given for, and after it was taken back.
   */
  readonly consent: Consent | undefined;
  /**
   * Somebody went through the whole set-up once. It stays so when the details, the consent or the mailbox
   * change later.
   */
  readonly isSetUp: boolean;
  /**
   * The owner chose to send every letter by hand, so that no mailbox is missing. It counts only while there is
   * none: ask `Mailboxes.sendsByHand`, or look yourself whether there is one.
   */
  readonly sendsByHand: boolean;
}
