import type { AccountId, PersonId } from '../ids.js';
import type { Reach } from '../people/more-companies.js';
import type {
  Consent,
  Person,
  PersonSettings,
  RecordedConsent,
  TakenBack,
} from '../people/person.js';
import { DatabaseError, UNREADABLE_VALUE } from './database-error.js';
import type { PersonProfile } from './upstream.js';

/** A consent before it is saved. The repository says which details it is for. */
export type NewConsent = Omit<Consent, 'profileVersion'>;

export interface NewPerson extends PersonSettings {
  readonly id: PersonId;
  /** The account that adds the person owns them. */
  readonly owner: AccountId;
  readonly profile: PersonProfile;
  readonly consent: NewConsent | undefined;
}

export interface ProfileChange {
  readonly profile: PersonProfile;
  /** The consent to these details. */
  readonly consent?: NewConsent | undefined;
  /**
   * The owner, when they make the change themselves. Then it is refused when it would make the person
   * the same as another of theirs. When somebody else makes it, leave this out, and nobody is compared:
   * a refusal would tell them whom else the owner has.
   */
  readonly owner?: AccountId | undefined;
}

export type ProfileSaved =
  | 'saved'
  /** Nothing was changed, because the person is not as the caller took them to be, or not there. */
  | 'not-current'
  /** Nothing was changed: with these details the person would be the same as this other one. */
  | { readonly sameAs: PersonId };

/**
 * Something stored about a person is damaged, so nobody can tell what it was. All else about them, and
 * everybody else, can still be used. Holds no stored value.
 */
export class UnreadablePersonError extends DatabaseError {
  readonly code = UNREADABLE_VALUE;
  readonly place: string;

  constructor(
    readonly personId: PersonId,
    /** The first damaged column that was found, with its table: `person.other_emails`. */
    readonly column: string,
    options?: { readonly cause: unknown },
  ) {
    super('The record of a person cannot be read', options);
    this.place = column;
  }
}

/** Whom an account owns or was given a right to. */
export interface ListedPeople {
  /** Those whom the access check can tell about, in the order of their ids. */
  readonly ids: readonly PersonId[];
  /**
   * For each of the others the column that is damaged, with its table: `person.owner_account_id`. Nobody
   * can tell whether the account may see them.
   */
  readonly leftOut: readonly string[];
}

/**
 * The people in the database, with their consents. It does not check who may see or change a person:
 * `People` does that for requests, and the job runner for jobs. Use nothing else to get here.
 *
 * Each method saves all of its change or nothing. When only the answer was lost, the change may have
 * been saved. Every method names one person or one account, and errors never repeat a stored value.
 */
export interface PersonRepository {
  /**
   * Saves a new person and their consent. Fails when the id is taken.
   *
   * Changes nothing when this account already owns the same person (`isSamePerson`), also when both are
   * added at the same moment. It then returns the id of that one, and otherwise the new id.
   */
  add(person: NewPerson): Promise<PersonId>;
  /** Fails with an `UnreadablePersonError` when what is stored is damaged. */
  find(personId: PersonId): Promise<Person | undefined>;
  listFor(accountId: AccountId): Promise<ListedPeople>;
  /**
   * Replaces the profile that has the version `basedOn`, and saves the consent to the new one. Earlier
   * consents stay as they are and none of them counts, also when `basedOn` is lower than what one of them
   * is for. A display name that was the name in the old profile becomes the new name. When the place is
   * another one, or there was no profile, `startingSet` and `workContacts` go back to what a new person
   * has: a yes to more companies was to their number for the old place.
   * `not-current` when there is no such person or their profile has another version by now.
   */
  changeProfile(personId: PersonId, basedOn: number, change: ProfileChange): Promise<ProfileSaved>;
  /**
   * Enters a person anew whom `find` cannot read. The profile gets a version that no consent was ever
   * given for, so none of them counts, and the settings are those of a new person. The owner, the
   * rights of others, the consents and the record of the folder stay. `not-current` when there is no
   * such person or they can be read by now.
   */
  replaceUnreadable(personId: PersonId, change: ProfileChange): Promise<ProfileSaved>;
  /**
   * Changes what is given and leaves the rest. False, with nothing changed, when there is no such person,
   * or when `basedOn` is given and their profile has another version by now, or when `countedFrom` is
   * given and either of the two choices is another one by now. All of it is one step.
   */
  changeSettings(
    personId: PersonId,
    settings: Partial<PersonSettings>,
    basedOn?: number,
    countedFrom?: Reach,
  ): Promise<boolean>;
  /**
   * Changes only the key of the place in the profile that has the version `basedOn`. For when another version of the
   * removal tool has a place of its own for where the person lives: they have not moved, and nobody changed what they
   * said. So the version, the consent and the settings stay, unlike with `changeProfile`. False, with nothing changed,
   * when there is no such person or their profile has another version by now.
   */
  putInPlace(personId: PersonId, basedOn: number, place: string): Promise<boolean>;
  /** Keeps that the set-up is finished (`Person.isSetUp`). False when there is no such person. */
  noteSetUpFinished(personId: PersonId): Promise<boolean>;
  /** Keeps `Person.sendsByHand`. True only when it was the other one before. */
  rememberByHand(personId: PersonId, sendsByHand: boolean): Promise<boolean>;
  /**
   * Adds a consent to the profile that has the version `basedOn`. False, with nothing saved, when there
   * is no such person or their profile has another version by now.
   */
  addConsent(personId: PersonId, basedOn: number, consent: NewConsent): Promise<boolean>;
  /**
   * Ends the consent that counts, whatever version the profile has, and says in the history who did it.
   * The profile gets the next version, so no consent to what was shown before is taken any more. False,
   * with nothing changed, when none counts or there is no such person. Fails with an
   * `UnreadablePersonError` when nobody can tell whether one does.
   */
  takeBackConsent(personId: PersonId, takenBack: TakenBack): Promise<boolean>;
  /**
   * Every consent that was ever given for the person, oldest first, with who took it back. Fails with
   * an `UnreadablePersonError` when one of them is damaged, or what says that one was taken back.
   */
  listConsents(personId: PersonId): Promise<readonly RecordedConsent[]>;

  /**
   * Everybody whose folder has not been recorded, in the order of their ids. Without those whose id is
   * damaged: nobody can open them, and `listFor` says so.
   */
  listWithoutFolder(): Promise<readonly PersonId[]>;
  /**
   * Everybody whose folder has been recorded, in the order of their ids. A name that is damaged is
   * undefined, and somebody whose id is damaged is left out, as above.
   */
  listWithFolder(): Promise<
    readonly { readonly id: PersonId; readonly displayName: string | undefined }[]
  >;
  /**
   * Takes back a person whose folder was not recorded. True when the person is not there any more.
   * False, with nothing changed, when their folder was recorded.
   */
  removeWithoutFolder(personId: PersonId): Promise<boolean>;
}
