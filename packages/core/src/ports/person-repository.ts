import type { AccountId, PersonId } from '../ids.js';
import type { Consent, Person, PersonSettings } from '../people/person.js';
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
  find(personId: PersonId): Promise<Person | undefined>;
  /** Everybody whom the account owns or was given a right to, in the order of their ids. */
  listFor(accountId: AccountId): Promise<readonly PersonId[]>;
  /**
   * Replaces the profile that has the version `basedOn`, and saves the consent to the new one. Earlier
   * consents stay as they are and no longer count. A display name that was the name in the old profile
   * becomes the new name. False, with nothing changed, when there is no such person or their profile
   * has another version by now.
   */
  changeProfile(
    personId: PersonId,
    basedOn: number,
    profile: PersonProfile,
    consent: NewConsent | undefined,
  ): Promise<boolean>;
  /** Changes what is given and leaves the rest. False when there is no such person. */
  changeSettings(personId: PersonId, settings: Partial<PersonSettings>): Promise<boolean>;
  /**
   * Adds a consent to the profile that has the version `basedOn`. False, with nothing saved, when there
   * is no such person or their profile has another version by now.
   */
  addConsent(personId: PersonId, basedOn: number, consent: NewConsent): Promise<boolean>;
  /** Every consent that was ever given for the person, oldest first. */
  listConsents(personId: PersonId): Promise<readonly Consent[]>;

  /** Everybody whose folder has not been recorded, in the order of their ids. */
  listWithoutFolder(): Promise<readonly PersonId[]>;
  /**
   * Takes back a person whose folder was not recorded. True when the person is not there any more.
   * False, with nothing changed, when their folder was recorded.
   */
  removeWithoutFolder(personId: PersonId): Promise<boolean>;
}
