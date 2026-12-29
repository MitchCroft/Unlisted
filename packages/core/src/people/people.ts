import type { AccessDecision, AccessService, Actor } from '../access/authorise.js';
import { asPersonId, type PersonId } from '../ids.js';
import type { PlaceList } from '../places/places.js';
import type { PersonRight } from '../ports/access-repository.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { Logger } from '../ports/logger.js';
import type { PersonFolders } from '../ports/person-folders.js';
import type { NewConsent, NewPerson, PersonRepository } from '../ports/person-repository.js';
import { describeError, makeFolderOnce } from './person-folder.js';
import type {
  Consent,
  ConsentFor,
  Person,
  PersonSettings,
  ReviewMode,
  StartingSet,
} from './person.js';
import { Problems, checkLine, type PersonProblem } from './problems.js';
import { checkProfile, isSameProfile } from './profile.js';

export interface PeopleParts {
  readonly repository: PersonRepository;
  readonly access: AccessService;
  readonly folders: PersonFolders;
  /** The places that upstream supports, to check where the person lives. */
  readonly places: PlaceList;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
}

/** Somebody agreed. Who and when is not theirs to say: that is the actor, and the clock. */
export interface AgreedTo {
  readonly givenFor: ConsentFor;
  /**
   * All of the text that was shown. Pass the server's own copy, never a text that a browser sent: this
   * is kept as the proof of what was agreed to.
   */
  readonly wording: string;
}

export interface ProfileInput {
  /** The details as they were typed, with the fields of `PersonProfile`. */
  readonly profile: unknown;
  /** The person was asked whether the place is right, and said yes. */
  readonly placeConfirmed?: boolean;
  /** Given together with these details, so that nobody has to be asked twice. */
  readonly consent?: AgreedTo;
}

export interface NewPersonInput extends ProfileInput, Partial<PersonSettings> {}

/** `Person.profileVersion` of the details that were on the screen. */
interface BasedOn {
  readonly basedOn: number;
}

export interface Refused {
  readonly ok: false;
  readonly reason: Extract<AccessDecision, { readonly allowed: false }>['reason'];
}

export type PersonResult =
  | { readonly ok: true; readonly person: Person }
  | Refused
  | {
      readonly ok: false;
      readonly reason: 'invalid';
      readonly problems: readonly PersonProblem[];
    }
  /** Ask whether the place is right, and send the same again with `placeConfirmed`. */
  | {
      readonly ok: false;
      readonly reason: 'confirm-place';
      readonly unclear: 'country' | 'region';
    }
  /** Nothing was saved: the details are other ones by now. Show them, and ask again. */
  | { readonly ok: false; readonly reason: 'changed-since'; readonly person: Person }
  /** Only from `add`: this account has added the same person before. */
  | { readonly ok: false; readonly reason: 'already-added'; readonly personId: PersonId };

export type ConsentsResult = { readonly ok: true; readonly consents: readonly Consent[] } | Refused;

const NO_SUCH_PERSON: Refused = { ok: false, reason: 'no_such_person' };

/**
 * The people whose data is removed: who may see them, what may be saved, and their folders. Everything
 * that a request does with a person goes through here. Each method asks the one access check first
 * (docs/design.md, isolation rule 2), and says nothing else to those it refuses.
 *
 * Methods throw only the errors of the database and of `PersonFolders`.
 */
export class People {
  constructor(private readonly parts: PeopleParts) {}

  /**
   * Adds a person, whom the actor then owns. The order makes a crash harmless: the person is saved with
   * their consent, then gets a folder. If the app stops in between, `NewPersonFolders` goes on from
   * there. If the folder cannot be made, the person is taken back.
   */
  async add(actor: Actor, input: NewPersonInput): Promise<PersonResult> {
    const { repository, folders, ids, places } = this.parts;
    const details = checkProfile(input.profile, places);
    const settings = checkSettings(input);
    const consent = this.checkConsent(actor, input.consent);
    if (!details.ok || !settings.ok || !consent.ok) return invalid(details, settings, consent);
    if (details.unclear !== undefined && input.placeConfirmed !== true) {
      return { ok: false, reason: 'confirm-place', unclear: details.unclear };
    }

    const { profile } = details;
    const id = asPersonId(ids.newId());
    const personId = await this.save({
      id,
      owner: actor.accountId,
      displayName: profile.name,
      startingSet: 'people-search',
      reviewMode: 'every_batch',
      ...settings.settings,
      profile,
      consent: consent.consent,
    });
    if (personId !== id) {
      // Their folder may still be missing, when the app stopped the first time.
      await makeFolderOnce(folders, personId);
      return { ok: false, reason: 'already-added', personId };
    }
    await this.makeFolderOrTakeBack(id);
    return found(await repository.find(id));
  }

  /** Everybody the actor may see. An admin sees no more than others do. */
  async list(actor: Actor): Promise<readonly Person[]> {
    const people: Person[] = [];
    for (const personId of await this.parts.repository.listFor(actor.accountId)) {
      const result = await this.find(actor, personId);
      if (result.ok) people.push(result.person);
    }
    return people;
  }

  async find(actor: Actor, personId: PersonId): Promise<PersonResult> {
    const refused = await this.refuse(actor, personId, 'view');
    return refused ?? found(await this.parts.repository.find(personId));
  }

  /**
   * Replaces the details that letters state. Any change of them ends the consent, unless a new one comes
   * with it. Details that are the same as before change nothing.
   */
  async changeProfile(
    actor: Actor,
    personId: PersonId,
    input: ProfileInput & BasedOn,
  ): Promise<PersonResult> {
    const { repository, places } = this.parts;
    const refused = await this.refuse(actor, personId, 'manage');
    if (refused !== undefined) return refused;
    const details = checkProfile(input.profile, places);
    const consent = this.checkConsent(actor, input.consent);
    if (!details.ok || !consent.ok) return invalid(details, consent);

    const person = await repository.find(personId);
    if (person === undefined) return NO_SUCH_PERSON;
    if (person.profileVersion !== input.basedOn) return changedSince(person);
    if (person.profile !== undefined && isSameProfile(person.profile, details.profile)) {
      if (consent.consent === undefined) return found(person);
      return this.answer(
        personId,
        await repository.addConsent(personId, input.basedOn, consent.consent),
      );
    }
    if (details.unclear !== undefined && input.placeConfirmed !== true) {
      return { ok: false, reason: 'confirm-place', unclear: details.unclear };
    }
    return this.answer(
      personId,
      await repository.changeProfile(personId, input.basedOn, details.profile, consent.consent),
    );
  }

  /** Changes what is given and leaves the rest. */
  async changeSettings(
    actor: Actor,
    personId: PersonId,
    settings: Partial<PersonSettings>,
  ): Promise<PersonResult> {
    const refused = await this.refuse(actor, personId, 'manage');
    if (refused !== undefined) return refused;
    const checked = checkSettings(settings);
    if (!checked.ok) return invalid(checked);
    await this.parts.repository.changeSettings(personId, checked.settings);
    return found(await this.parts.repository.find(personId));
  }

  /** Consent to the details that the person was looking at, which `basedOn` names. */
  async giveConsent(
    actor: Actor,
    personId: PersonId,
    given: AgreedTo & BasedOn,
  ): Promise<PersonResult> {
    const { repository } = this.parts;
    const refused = await this.refuse(actor, personId, 'manage');
    if (refused !== undefined) return refused;
    const checked = this.checkConsent(actor, given);
    if (!checked.ok) return invalid(checked);

    const person = await repository.find(personId);
    if (person === undefined) return NO_SUCH_PERSON;
    if (person.profileVersion !== given.basedOn) return changedSince(person);
    if (person.profile === undefined || checked.consent === undefined) {
      const problems = new Problems();
      problems.add('profile', 'noDetails');
      return { ok: false, reason: 'invalid', problems: problems.list };
    }
    return this.answer(
      personId,
      await repository.addConsent(personId, given.basedOn, checked.consent),
    );
  }

  /** Every consent there ever was, oldest first, also those that no longer count. */
  async listConsents(actor: Actor, personId: PersonId): Promise<ConsentsResult> {
    const refused = await this.refuse(actor, personId, 'view');
    if (refused !== undefined) return refused;
    return { ok: true, consents: await this.parts.repository.listConsents(personId) };
  }

  private async refuse(
    actor: Actor,
    personId: PersonId,
    right: PersonRight,
  ): Promise<Refused | undefined> {
    const decision = await this.parts.access.authorise(actor, personId, right);
    return decision.allowed ? undefined : { ok: false, reason: decision.reason };
  }

  /** Who gives a consent and when is never taken from the request. */
  private checkConsent(actor: Actor, given: AgreedTo | undefined): ConsentCheck {
    if (given === undefined) return { ok: true, consent: undefined };
    const { givenFor, wording }: { readonly [Key in keyof AgreedTo]?: unknown } = given;
    if (
      (givenFor !== 'self' && givenFor !== 'guardian') ||
      typeof wording !== 'string' ||
      wording.trim() === ''
    ) {
      const problems = new Problems();
      problems.add('consent', 'consent');
      return { ok: false, problems: problems.list };
    }
    const givenAt = this.parts.clock.now();
    return { ok: true, consent: { givenBy: actor.accountId, givenAt, givenFor, wording } };
  }

  /** The new state after a save, or that somebody else was first when nothing was saved. */
  private async answer(personId: PersonId, isSaved: boolean): Promise<PersonResult> {
    const person = await this.parts.repository.find(personId);
    return isSaved || person === undefined ? found(person) : changedSince(person);
  }

  private async save(person: NewPerson): Promise<PersonId> {
    const { repository } = this.parts;
    try {
      return await repository.add(person);
    } catch (error) {
      // The person may be there all the same, when only the answer was lost.
      if ((await repository.find(person.id).catch(() => undefined)) === undefined) throw error;
      return person.id;
    }
  }

  private async makeFolderOrTakeBack(personId: PersonId): Promise<void> {
    const { repository, folders, logger } = this.parts;
    try {
      await makeFolderOnce(folders, personId);
    } catch (error) {
      try {
        if (!(await repository.removeWithoutFolder(personId))) {
          logger.warn('Adding a person failed after their folder was made', describeError(error));
          return;
        }
      } catch (removal) {
        logger.error(
          'A person without a folder could not be taken back. They are still there, and nothing is ' +
            'sent for them. The app makes the folder at the next start',
          describeError(removal),
        );
      }
      logger.error('A person was not added: their folder could not be made', describeError(error));
      throw error;
    }
  }
}

type ConsentCheck =
  | { readonly ok: true; readonly consent: NewConsent | undefined }
  | { readonly ok: false; readonly problems: readonly PersonProblem[] };

type SettingsCheck =
  | { readonly ok: true; readonly settings: Partial<PersonSettings> }
  | { readonly ok: false; readonly problems: readonly PersonProblem[] };

/** Returns only the settings that were given, and nothing else that came with them. */
function checkSettings(given: Partial<PersonSettings>): SettingsCheck {
  const problems = new Problems();
  const { displayName, startingSet, reviewMode } = given;
  const name = checkLine(displayName, 'displayName', problems);
  if (displayName !== undefined && name === undefined && problems.list.length === 0) {
    problems.add('displayName', 'emptyName');
  }
  if (startingSet !== undefined && !STARTING_SETS.includes(startingSet)) {
    problems.add('startingSet', 'startingSet');
  }
  if (reviewMode !== undefined && !REVIEW_MODES.includes(reviewMode)) {
    problems.add('reviewMode', 'reviewMode');
  }
  if (problems.list.length > 0) return { ok: false, problems: problems.list };
  return {
    ok: true,
    settings: {
      ...(name === undefined ? {} : { displayName: name }),
      ...(startingSet === undefined ? {} : { startingSet }),
      ...(reviewMode === undefined ? {} : { reviewMode }),
    },
  };
}

const STARTING_SETS: readonly StartingSet[] = ['people-search', 'all'];
const REVIEW_MODES: readonly ReviewMode[] = ['every_batch'];

function invalid(
  ...checks: readonly (
    { readonly ok: true } | { readonly ok: false; readonly problems: readonly PersonProblem[] }
  )[]
): PersonResult {
  const problems = checks.flatMap((check) => (check.ok ? [] : check.problems));
  return { ok: false, reason: 'invalid', problems };
}

const found = (person: Person | undefined): PersonResult =>
  person === undefined ? NO_SUCH_PERSON : { ok: true, person };

const changedSince = (person: Person): PersonResult => ({
  ok: false,
  reason: 'changed-since',
  person,
});
