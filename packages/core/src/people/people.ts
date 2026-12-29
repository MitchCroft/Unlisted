import type { AccessDecision, AccessService, Actor } from '../access/authorise.js';
import type { PersonId } from '../ids.js';
import type { PlaceList } from '../places/places.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { Logger } from '../ports/logger.js';
import type { PersonFolders } from '../ports/person-folders.js';
import type { PersonRepository } from '../ports/person-repository.js';
import type { Consent, ConsentFor, Person, PersonSettings } from './person.js';
import type { PersonProblem } from './problems.js';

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

const NOT_YET: Refused = { ok: false, reason: 'no_such_person' };

export class People {
  constructor(protected readonly parts: PeopleParts) {}

  add(_actor: Actor, _input: NewPersonInput): Promise<PersonResult> {
    return Promise.resolve(NOT_YET);
  }

  list(_actor: Actor): Promise<readonly Person[]> {
    return Promise.resolve([]);
  }

  find(_actor: Actor, _personId: PersonId): Promise<PersonResult> {
    return Promise.resolve(NOT_YET);
  }

  changeProfile(
    _actor: Actor,
    _personId: PersonId,
    _input: ProfileInput & BasedOn,
  ): Promise<PersonResult> {
    return Promise.resolve(NOT_YET);
  }

  changeSettings(
    _actor: Actor,
    _personId: PersonId,
    _settings: Partial<PersonSettings>,
  ): Promise<PersonResult> {
    return Promise.resolve(NOT_YET);
  }

  giveConsent(
    _actor: Actor,
    _personId: PersonId,
    _consent: AgreedTo & BasedOn,
  ): Promise<PersonResult> {
    return Promise.resolve(NOT_YET);
  }

  listConsents(_actor: Actor, _personId: PersonId): Promise<ConsentsResult> {
    return Promise.resolve(NOT_YET);
  }
}
