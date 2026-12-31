import type { AccessDecision, AccessService, Actor } from '../access/authorise.js';
import {
  asAuditEntryId,
  type AuditAction,
  type DetailsOf,
  type NewAuditEntry,
} from '../audit/audit-entry.js';
import { describeError } from '../errors/describe-error.js';
import { asPersonId, type PersonId } from '../ids.js';
import type { PlaceList } from '../places/places.js';
import type { AuditRepository } from '../ports/audit-repository.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { Logger } from '../ports/logger.js';
import type { PersonFolders } from '../ports/person-folders.js';
import {
  UnreadablePersonError,
  type NewConsent,
  type NewPerson,
  type PersonRepository,
  type ProfileSaved,
} from '../ports/person-repository.js';
import type { PersonProfile } from '../ports/upstream.js';
import type { ProblemCode } from '../problems/problems.js';
import {
  FEWEST_COMPANIES,
  addsCompanies,
  isConfirmed,
  withoutRepeats,
  type AddsCompanies,
  type MoreCompanies,
  type Reach,
} from './more-companies.js';
import { folderProblemCode, makeFolderOnce } from './person-folder.js';
import type {
  ConsentFor,
  Person,
  PersonSettings,
  RecordedConsent,
  ReviewMode,
  StartingSet,
} from './person.js';
import { Problems, checkLine, type PersonProblem } from './problems.js';
import { checkProfile, isSameProfile } from './profile.js';
import { FIELD_NAMES_IN_SETTINGS } from './strings.js';

export interface PeopleParts {
  readonly repository: PersonRepository;
  readonly access: AccessService;
  readonly folders: PersonFolders;
  /**
   * Gets an entry for each change that was saved, and never what was changed. Another name in the app,
   * another review mode and a choice for fewer companies leave none.
   */
  readonly audit: Pick<AuditRepository, 'add'>;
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
  /** Given together with these details, so that nobody has to be asked twice. Only by the owner. */
  readonly consent?: AgreedTo;
}

export interface NewPersonInput extends ProfileInput, Partial<PersonSettings> {
  /** Needed for each setting that lets more companies get the name and address than it does at first. */
  readonly moreCompaniesConfirmed?: MoreCompanies;
}

/** What a number of companies was counted from. When either is another one by now, so is the number. */
interface CountedFrom extends BasedOn {
  /** Both choices as they were stored then. */
  readonly countedFrom: Reach;
}

interface BasedOn {
  /** `Person.profileVersion` of the details that were on the screen. 0 when there were none. */
  readonly basedOn: number;
}

export interface SettingsInput extends Partial<PersonSettings> {
  /** Needed for each setting that lets more companies get the name and address than it does now. */
  readonly moreCompaniesConfirmed?: MoreCompanies & CountedFrom;
}

export interface Refused {
  readonly ok: false;
  readonly reason: Extract<AccessDecision, { readonly allowed: false }>['reason'];
}

/** The record of the person is damaged. `changeProfile` with all of their details repairs it. */
export interface Unreadable {
  readonly ok: false;
  readonly reason: 'unreadable';
}

export type PersonResult =
  | { readonly ok: true; readonly person: Person }
  | Refused
  | Unreadable
  /** Nothing was saved. For now only the account that owns a person can consent for them. */
  | { readonly ok: false; readonly reason: 'only-owner-consents' }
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
  /**
   * Nothing was saved: with these settings more companies get the name and address. Say how many more, and
   * send the same again with `moreCompaniesConfirmed` after a yes. The consent still counts.
   */
  | {
      readonly ok: false;
      readonly reason: 'confirm-more-companies';
      readonly settings: readonly AddsCompanies[];
    }
  /** Nothing was saved. Only the account that owns a person can say that yes. */
  | { readonly ok: false; readonly reason: 'only-owner-adds-companies' }
  /**
   * Nothing was saved: the details are other ones by now, a consent was taken back since, or a yes was to
   * a number that was counted from other choices. Show the person, and ask again.
   */
  | { readonly ok: false; readonly reason: 'changed-since'; readonly person: Person }
  /** Nothing was saved: this account has the same person already. */
  | { readonly ok: false; readonly reason: 'already-added'; readonly personId: PersonId }
  /** Only from `add`: the log says why. Adding the same person again goes on from there. */
  | {
      readonly ok: false;
      readonly reason: 'folder-failed';
      readonly problemCode: ProblemCode;
    };

/** Only from `add` and `changeSettings`, which choose the companies. */
export type NeedsYes = Extract<PersonResult, { readonly reason: 'confirm-more-companies' }>;
/** From everything else that is about one person. */
export type FoundPerson = Exclude<PersonResult, NeedsYes>;
type NotSaved = Extract<FoundPerson, { readonly ok: false }>;

export type ProfileResult =
  | {
      readonly ok: true;
      readonly person: Person;
      /**
       * A consent counted before, and none does now. Also after a damaged record was entered again,
       * because nobody can tell whether one counted.
       */
      readonly mustAgreeAgain: boolean;
      /** What went back to the fewest companies, because the person lives in another place now. */
      readonly backToFewest: readonly AddsCompanies[];
    }
  | NotSaved;

export type ConsentsResult =
  { readonly ok: true; readonly consents: readonly RecordedConsent[] } | Refused | Unreadable;

export interface PeopleList {
  readonly people: readonly Person[];
  /** Whom the actor may see as well, but whose record is damaged. */
  readonly unreadable: readonly PersonId[];
}

const NO_SUCH_PERSON: Refused = { ok: false, reason: 'no_such_person' };
const ONLY_OWNER_CONSENTS = { ok: false, reason: 'only-owner-consents' } as const;
const ONLY_OWNER_ADDS_COMPANIES = { ok: false, reason: 'only-owner-adds-companies' } as const;

/**
 * The people whose data is removed: who may see them, what may be saved, and their folders. Everything
 * that a request does with a person goes through here. Each method asks the one access check first
 * (docs/design.md, isolation rule 2), and says nothing else to those it refuses.
 *
 * Methods throw only the errors of the database, which are for the caller to log. What they answer with
 * a result is in the log already, if it was a failure.
 */
export class People {
  /** Which damage is in the log. What can be read again is taken out. */
  private readonly reported = new Map<string, string>();

  constructor(private readonly parts: PeopleParts) {}

  /**
   * Adds a person, whom the actor then owns. The order makes a crash harmless: the person is saved with
   * their consent, then gets a folder. If the app stops in between, `NewPersonFolders` goes on from
   * there. If the folder cannot be made, the person is taken back.
   */
  async add(actor: Actor, input: NewPersonInput): Promise<PersonResult> {
    const { folders, ids, logger, places } = this.parts;
    const details = checkProfile(input.profile, places);
    const settings = checkSettings(input);
    const consent = this.checkConsent(actor, input.consent);
    if (!details.ok || !settings.ok || !consent.ok) return invalid(details, settings, consent);
    if (details.unclear !== undefined && input.placeConfirmed !== true) {
      return { ok: false, reason: 'confirm-place', unclear: details.unclear };
    }
    const adds = addsCompanies(FEWEST_COMPANIES, settings.settings);
    const yes = input.moreCompaniesConfirmed;
    const isMore = adds.length > 0;
    if (isMore && !isConfirmed(adds, yes)) return confirmMoreCompanies(adds);

    const { profile } = details;
    const id = asPersonId(ids.newId());
    const personId = await this.save(actor, {
      id,
      owner: actor.accountId,
      displayName: profile.name,
      ...FEWEST_COMPANIES,
      reviewMode: 'every_batch',
      ...settings.settings,
      profile,
      consent: consent.consent,
    });
    if (personId !== id) {
      // Their folder may still be missing, when the app stopped the first time.
      try {
        await makeFolderOnce(folders, personId);
      } catch (error) {
        const problemCode = folderProblemCode(error);
        logger.error(
          'The folder of somebody who was added before could not be made. Nothing is sent for them',
          { ...describeError(error), problemCode },
        );
        return folderFailed(problemCode);
      }
      return { ok: false, reason: 'already-added', personId };
    }
    const problemCode = await this.makeFolderOrTakeBack(id);
    if (problemCode !== undefined) return folderFailed(problemCode);
    await this.note(actor, id, 'person-added', {});
    if (consent.consent !== undefined) await this.note(actor, id, 'consent-given', {});
    if (isMore && yes !== undefined) {
      const after = { ...FEWEST_COMPANIES, ...settings.settings };
      await this.noteMoreCompanies(actor, id, after, yes);
    }
    return this.find(actor, id);
  }

  /**
   * Everybody the actor may see. An admin sees no more than others do. Somebody of whom nobody can tell
   * who may see them is only in the log.
   */
  async list(actor: Actor): Promise<PeopleList> {
    const people: Person[] = [];
    const unreadable: PersonId[] = [];
    const { ids, leftOut } = await this.parts.repository.listFor(actor.accountId);
    this.reportLeftOut(actor, leftOut);
    for (const personId of ids) {
      const result = await this.find(actor, personId);
      if (result.ok) people.push(result.person);
      // Anybody else was removed, or is not for this actor any more, since the list was made.
      else if (result.reason === 'unreadable') unreadable.push(personId);
    }
    return { people, unreadable };
  }

  async find(actor: Actor, personId: PersonId): Promise<FoundPerson> {
    const decision = await this.parts.access.authorise(actor, personId, 'view');
    return decision.allowed ? this.read(personId) : refused(decision);
  }

  /**
   * Replaces the details that letters state. Any change of them ends the consent, unless a new one comes
   * with it. Details that are the same as before change nothing. After a move to another place, only the
   * fewest companies are written to, until the owner says yes to the number for the new place.
   *
   * For a person whose record is damaged this enters them anew, with the settings of a new person. No
   * earlier consent counts after that, even if the details are the same: nobody can tell what it was
   * given for. A new consent cannot come with it, and nothing is saved then: no version says when the
   * screen was opened, and somebody may have taken their consent back since. Ask for it afterwards.
   */
  async changeProfile(
    actor: Actor,
    personId: PersonId,
    input: ProfileInput & BasedOn,
  ): Promise<ProfileResult> {
    const { access, repository, places } = this.parts;
    const decision = await access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return refused(decision);
    const isOwner = decision.via === 'owner';
    if (input.consent !== undefined && !isOwner) return ONLY_OWNER_CONSENTS;
    const details = checkProfile(input.profile, places);
    const consent = this.checkConsent(actor, input.consent);
    if (!details.ok || !consent.ok) return invalid(details, consent);

    const current = await this.read(personId);
    if (!current.ok && (current.reason !== 'unreadable' || consent.consent !== undefined)) {
      return current;
    }
    const before = current.ok ? current.person : undefined;
    if (before?.profile !== undefined && isSameProfile(before.profile, details.profile)) {
      if (consent.consent === undefined) return changed(before, before);
      const isGiven = await repository.addConsent(personId, input.basedOn, consent.consent);
      if (isGiven) await this.note(actor, personId, 'consent-given', {});
      const now = await this.answer(personId, isGiven);
      return now.ok ? changed(before, now.person) : now;
    }
    if (details.unclear !== undefined && input.placeConfirmed !== true) {
      return { ok: false, reason: 'confirm-place', unclear: details.unclear };
    }
    const change = {
      profile: details.profile,
      consent: consent.consent,
      owner: isOwner ? actor.accountId : undefined,
    };
    const saved =
      before === undefined
        ? await repository.replaceUnreadable(personId, change)
        : await repository.changeProfile(personId, input.basedOn, change);
    const backToFewest = before === undefined ? [] : goBack(before, details.profile);
    if (saved === 'saved') {
      await this.note(actor, personId, 'profile-changed', {});
      if (backToFewest.length > 0) {
        await this.note(actor, personId, 'companies-back-to-fewest', {});
      }
      if (consent.consent !== undefined) await this.note(actor, personId, 'consent-given', {});
    }
    const now = await this.answer(personId, saved);
    return now.ok ? changed(before, now.person, backToFewest) : now;
  }

  /**
   * Changes what is given and leaves the rest. The consent still counts. Whoever may change the person
   * can go back to fewer companies. Only the owner can let more of them get the name and address, after a
   * yes to how many more they are, and for the details and the choices that they were counted from:
   * another place has another number, and so has another choice.
   */
  async changeSettings(
    actor: Actor,
    personId: PersonId,
    input: SettingsInput,
  ): Promise<PersonResult> {
    const { access, repository } = this.parts;
    const decision = await access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return refused(decision);
    const checked = checkSettings(input, FIELD_NAMES_IN_SETTINGS);
    if (!checked.ok) return invalid(checked);
    const current = await this.read(personId);
    if (!current.ok) return current;
    const settings = withoutRepeats(current.person, checked.settings);
    const adds = addsCompanies(current.person, settings);
    if (adds.length === 0) {
      await repository.changeSettings(personId, settings);
      return this.read(personId);
    }
    if (decision.via !== 'owner') return ONLY_OWNER_ADDS_COMPANIES;
    const yes = input.moreCompaniesConfirmed;
    // Without a version it would be saved for any details, also for those of a place that nobody saw.
    if (!isConfirmed(adds, yes) || !Number.isSafeInteger(yes.basedOn)) {
      return confirmMoreCompanies(adds);
    }
    const isSaved = await repository.changeSettings(
      personId,
      settings,
      yes.basedOn,
      yes.countedFrom,
    );
    if (isSaved) {
      await this.noteMoreCompanies(actor, personId, { ...current.person, ...settings }, yes);
    }
    return this.answer(personId, isSaved);
  }

  /**
   * Consent to the details that were on the screen, which `basedOn` names. Only from the owner, also as
   * a parent or guardian, until it is decided who else may (docs/architecture/decisions, 0010).
   */
  async giveConsent(
    actor: Actor,
    personId: PersonId,
    given: AgreedTo & BasedOn,
  ): Promise<FoundPerson> {
    const { access, repository } = this.parts;
    const decision = await access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return refused(decision);
    if (decision.via !== 'owner') return ONLY_OWNER_CONSENTS;
    const checked = this.checkConsent(actor, given);
    if (!checked.ok) return invalid(checked);

    const current = await this.read(personId);
    if (!current.ok) return current;
    if (current.person.profile === undefined || checked.consent === undefined) {
      const problems = new Problems();
      problems.add('profile', 'noDetails');
      return { ok: false, reason: 'invalid', problems: problems.list };
    }
    const isGiven = await repository.addConsent(personId, given.basedOn, checked.consent);
    if (isGiven) await this.note(actor, personId, 'consent-given', {});
    return this.answer(personId, isGiven);
  }

  /**
   * Ends the consent, so that nothing more may be sent in the person's name until the owner agrees
   * again. Replies are still read. It needs no version of the details: it only ever stops something, and
   * does nothing when no consent counts. For the owner, and for a helper whom the owner allowed it.
   */
  async takeBackConsent(actor: Actor, personId: PersonId): Promise<FoundPerson> {
    const { access, repository, clock } = this.parts;
    const decision = await access.authorise(actor, personId, 'take-back-consent');
    if (!decision.allowed) return refused(decision);
    const takenBack = { by: actor.accountId, at: clock.now() };
    const ended = await this.unlessDamaged(personId, () =>
      repository.takeBackConsent(personId, takenBack),
    );
    if (typeof ended !== 'boolean') return ended;
    if (ended) await this.note(actor, personId, 'consent-taken-back', {});
    return this.read(personId);
  }

  /** Every consent there ever was, oldest first, also those that no longer count. */
  async listConsents(actor: Actor, personId: PersonId): Promise<ConsentsResult> {
    const { access, repository } = this.parts;
    const decision = await access.authorise(actor, personId, 'view');
    if (!decision.allowed) return refused(decision);
    return this.unlessDamaged(`consents of ${personId}`, async () => ({
      ok: true,
      consents: await repository.listConsents(personId),
    }));
  }

  private read(personId: PersonId): Promise<FoundPerson> {
    return this.unlessDamaged(personId, async () =>
      found(await this.parts.repository.find(personId)),
    );
  }

  /**
   * What `read` answers, or that a record is damaged. The log gets one entry for that, and the next one
   * only when something else is damaged or after it could be read again: a screen may ask often.
   */
  private async unlessDamaged<Answer>(
    what: string,
    read: () => Promise<Answer>,
  ): Promise<Answer | Unreadable> {
    try {
      const answer = await read();
      this.reported.delete(what);
      return answer;
    } catch (error) {
      if (!(error instanceof UnreadablePersonError)) throw error;
      const { personId, column, cause } = error;
      if (this.reported.get(what) !== column) {
        this.reported.set(what, column);
        this.parts.logger.error(
          'What is stored about a person cannot be read. Nobody else is affected',
          { personId, column, ...describeError(cause ?? error) },
        );
      }
      return { ok: false, reason: 'unreadable' };
    }
  }

  /** One entry for all of them, and the next one only when that changes. */
  private reportLeftOut({ accountId }: Actor, columns: readonly string[]): void {
    const what = `the list of ${accountId}`;
    const column = [...new Set(columns)].sort().join(', ');
    const damage = `${String(columns.length)} ${column}`;
    if (columns.length === 0) {
      this.reported.delete(what);
    } else if (this.reported.get(what) !== damage) {
      this.reported.set(what, damage);
      this.parts.logger.error(
        'Somebody is missing from a list of people: what is stored about who may see them cannot be ' +
          'read. Nobody else is affected',
        { people: columns.length, column },
      );
    }
  }

  /**
   * Writes down what was saved. It is saved all the same when that fails, so the answer has to say so. The
   * log then has who, whom and what, which is all that an entry has.
   */
  private async note<Action extends AuditAction>(
    { accountId }: Actor,
    personId: PersonId,
    action: Action,
    details: DetailsOf<Action>,
  ): Promise<void> {
    const { audit, ids, logger } = this.parts;
    try {
      const id = asAuditEntryId(ids.newId());
      // The compiler does not see that `action` and `details` belong together, although the caller's do.
      await audit.add({ id, personId, accountId, action, details } as NewAuditEntry);
    } catch (error) {
      logger.error('A change was saved, and the audit trail has no entry about it', {
        ...describeError(error),
        action,
        accountId,
        personId,
      });
    }
  }

  private noteMoreCompanies(
    actor: Actor,
    personId: PersonId,
    { startingSet, workContacts }: Pick<PersonSettings, AddsCompanies>,
    { companies }: MoreCompanies,
  ): Promise<void> {
    const details = { startingSet, workContacts, companies };
    return this.note(actor, personId, 'more-companies-agreed', details);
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

  /** The new state after a save, or why nothing was saved. */
  private async answer(personId: PersonId, saved: ProfileSaved | boolean): Promise<FoundPerson> {
    if (typeof saved === 'object') {
      return { ok: false, reason: 'already-added', personId: saved.sameAs };
    }
    const now = await this.read(personId);
    if (!now.ok || saved === true || saved === 'saved') return now;
    return { ok: false, reason: 'changed-since', person: now.person };
  }

  private async save(actor: Actor, person: NewPerson): Promise<PersonId> {
    try {
      return await this.parts.repository.add(person);
    } catch (error) {
      // The person may be there all the same, when only the answer was lost. This asks as the actor, so
      // that it never finds somebody else's person who has the same id.
      // If this fails too, the first error is passed on, and says the same.
      const saved = await this.find(actor, person.id).catch(() => undefined);
      if (saved?.ok !== true) throw error;
      this.parts.logger.warn(
        'Saving a new person gave an error, but they were saved. Adding them goes on',
        describeError(error),
      );
      return person.id;
    }
  }

  /** Undefined when the person has a folder now, and otherwise the code of what was in the way. */
  private async makeFolderOrTakeBack(personId: PersonId): Promise<ProblemCode | undefined> {
    const { repository, folders, logger } = this.parts;
    try {
      await makeFolderOnce(folders, personId);
      return undefined;
    } catch (error) {
      const problemCode = folderProblemCode(error);
      const cause = { ...describeError(error), problemCode };
      try {
        if (!(await repository.removeWithoutFolder(personId))) {
          logger.warn('Adding a person failed after their folder was made', cause);
          return undefined;
        }
        logger.error('A person was not added: their folder could not be made', cause);
      } catch (removal) {
        logger.error(
          'The folder of a new person could not be made, and taking the person back failed too. If ' +
            'they are still there, nothing is sent for them until the next start makes the folder',
          { ...cause, takingBack: describeError(removal) },
        );
      }
      return problemCode;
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
function checkSettings(
  given: Partial<PersonSettings>,
  names?: typeof FIELD_NAMES_IN_SETTINGS,
): SettingsCheck {
  const problems = new Problems(names);
  const { displayName, startingSet, workContacts, reviewMode } = given;
  const name = checkLine(displayName, 'displayName', problems);
  if (displayName !== undefined && name === undefined && problems.list.length === 0) {
    problems.add('displayName', 'emptyName');
  }
  if (startingSet !== undefined && !STARTING_SETS.includes(startingSet)) {
    problems.add('startingSet', 'startingSet');
  }
  if (workContacts !== undefined && typeof workContacts !== 'boolean') {
    problems.add('workContacts', 'notYesOrNo');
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
      ...(workContacts === undefined ? {} : { workContacts }),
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
): NotSaved {
  const problems = checks.flatMap((check) => (check.ok ? [] : check.problems));
  return { ok: false, reason: 'invalid', problems };
}

/** What a person has to be told after the details were saved. */
const changed = (
  before: Person | undefined,
  person: Person,
  backToFewest: readonly AddsCompanies[] = [],
): ProfileResult => ({
  ok: true,
  person,
  mustAgreeAgain:
    person.consent === undefined && (before === undefined || before.consent !== undefined),
  backToFewest,
});

/** Which choices of these settings end with a move to where these details are. */
const goBack = (before: Person, { place }: PersonProfile): readonly AddsCompanies[] =>
  before.profile?.place === place ? [] : addsCompanies(FEWEST_COMPANIES, before);

const folderFailed = (problemCode: ProblemCode): PersonResult => ({
  ok: false,
  reason: 'folder-failed',
  problemCode,
});

const confirmMoreCompanies = (settings: readonly AddsCompanies[]): NeedsYes => ({
  ok: false,
  reason: 'confirm-more-companies',
  settings,
});

const found = (person: Person | undefined): FoundPerson =>
  person === undefined ? NO_SUCH_PERSON : { ok: true, person };

const refused = ({ reason }: Extract<AccessDecision, { readonly allowed: false }>): Refused => ({
  ok: false,
  reason,
});
