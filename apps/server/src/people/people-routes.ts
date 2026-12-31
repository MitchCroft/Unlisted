import {
  CONSENT_WORDINGS,
  ROUTES,
  countMoreCompanies,
  wordingAsText,
  type Actor,
  type AnswerOf,
  type Asks,
  type FieldProblem,
  type FoundPerson,
  type NeedsYes,
  type People,
  type PersonId,
  type PersonProblem,
  type PersonResult,
  type ProfileResult,
  type Refusals,
  type SavedPerson,
} from '@unlisted/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { askToWait } from '../http/ask-to-wait.js';
import { addRoute, refuse, withStatus } from '../http/shared-route.js';
import type { DetailsHandOver } from './details-hand-over.js';
import type { FewerCompanies } from './fewer-companies.js';
import type { KnownPlaces } from './known-places.js';
import type { PersonAnswers } from './person-answers.js';
import type { SetUpEnd, SetUpEndResult } from './set-up-end.js';

export interface PeopleRoutesDependencies {
  readonly people: People;
  readonly personAnswers: PersonAnswers;
  readonly places: KnownPlaces;
  readonly detailsHandOver: DetailsHandOver;
  readonly fewerCompanies: FewerCompanies;
  readonly setUpEnd: SetUpEnd;
}

/**
 * The people whose data is removed, where they can live, and who agreed to what. Everything goes through
 * `People`, which asks who may do it once more. The number of companies in a question and the text of a
 * consent are always the server's own: a page only says which of them it has shown.
 */
export function installPeopleRoutes(
  app: FastifyInstance,
  {
    people,
    personAnswers,
    places,
    detailsHandOver,
    fewerCompanies,
    setUpEnd,
  }: PeopleRoutesDependencies,
): void {
  addRoute(app, ROUTES.places, () => Promise.resolve(places.answer));

  addRoute(app, ROUTES.people, async ({ actor }) => {
    const { people: known, unreadable } = await people.list(actor);
    const lines: AnswerOf<typeof ROUTES.people>['people'][number][] = [];
    for (const person of known) lines.push(await personAnswers.line(actor, person));
    return { people: lines, unreadable };
  });

  addRoute(app, ROUTES.addPerson, async ({ actor, body, reply }) => {
    const { displayName, details, placeConfirmed = false } = body;
    const result = await people.add(actor, { displayName, profile: details, placeConfirmed });
    if (result.ok) {
      await detailsHandOver.start(actor, result.person);
      return saved(actor, { ...result, mustAgreeAgain: false, backToFewest: [] });
    }
    if (result.reason === 'already-added') {
      // The first time may have broken off before there was a folder or a job.
      const same = await people.find(actor, result.personId);
      if (same.ok) await detailsHandOver.start(actor, same.person);
    }
    // The page chooses no companies here, so there is nothing to say yes to.
    if (needsYes(result)) throw new Error('A new person cannot need a yes to more companies');
    return no(reply, result);
  });

  addRoute(app, ROUTES.person, async ({ actor, personId, reply }) =>
    answer(actor, reply, await people.find(actor, personId)),
  );

  addRoute(app, ROUTES.saveDetails, async ({ actor, personId, body, reply }) => {
    const { basedOn, details, placeConfirmed = false } = body;
    const input = { basedOn, profile: details, placeConfirmed };
    const result = await people.changeProfile(actor, personId, input);
    if (!result.ok) return no(reply, result);
    await detailsHandOver.start(actor, result.person);
    return saved(actor, result);
  });

  addRoute(app, ROUTES.saveChoices, async ({ actor, personId, body, reply }) => {
    const before = await people.find(actor, personId);
    if (!before.ok) return no(reply, before);
    const result = await saveChoices(actor, personId, body);
    if (!result.ok) return no(reply, result);
    await fewerCompanies.start(actor, before.person, result.person);
    return saved(actor, { ...result, mustAgreeAgain: false, backToFewest: [] });
  });

  addRoute(app, ROUTES.consentWording, ({ query }) =>
    Promise.resolve(CONSENT_WORDINGS[query.givenFor]),
  );

  addRoute(app, ROUTES.agree, async ({ actor, personId, body, reply }) => {
    const { wordingId, givenFor, basedOn } = body;
    const newest = CONSENT_WORDINGS[givenFor];
    if (wordingId !== newest.id) {
      const known = await people.find(actor, personId);
      if (!known.ok) return no(reply, known);
      const isOwner = (await personAnswers.mayDo(actor, personId)) === 'everything';
      return no(reply, { ok: false, reason: isOwner ? 'wording-changed' : 'only-owner-consents' });
    }
    const wording = wordingAsText(newest);
    const given = { givenFor, wording, basedOn };
    return answer(actor, reply, await people.giveConsent(actor, personId, given));
  });

  addRoute(app, ROUTES.takeBackConsent, async ({ actor, personId, reply }) =>
    answer(actor, reply, await people.takeBackConsent(actor, personId)),
  );

  addRoute(app, ROUTES.consents, async ({ actor, personId, reply }) => {
    const result = await people.listConsents(actor, personId);
    if (!result.ok) return no(reply, result);
    return { consents: await personAnswers.consents(result.consents) };
  });

  addRoute(app, ROUTES.finishSetUp, async ({ actor, personId, body, reply }) => {
    const result = await setUpEnd.finish(actor, personId, body.byHand);
    if (!result.ok && result.reason === 'too-often') return askToWait(reply, result.seconds);
    return result.ok ? personAnswers.person(actor, result.person) : no(reply, result);
  });

  const answer = async (actor: Actor, reply: FastifyReply, result: FoundPerson) =>
    result.ok ? personAnswers.person(actor, result.person) : no(reply, result);

  const saved = async (
    actor: Actor,
    { person, mustAgreeAgain, backToFewest }: Extract<ProfileResult, { readonly ok: true }>,
  ): Promise<SavedPerson> => ({
    person: await personAnswers.person(actor, person),
    mustAgreeAgain,
    backToFewest,
  });

  /** Asks `People` first without the yes, because only `People` knows whether one is needed. */
  async function saveChoices(
    actor: Actor,
    personId: PersonId,
    { moreCompanies: yes, ...wanted }: Asks<typeof ROUTES.saveChoices>['body'],
  ): Promise<ChoicesResult> {
    const asked = await people.changeSettings(actor, personId, wanted);
    if (!needsYes(asked)) return asked;
    const now = await people.find(actor, personId);
    if (!now.ok) return now;
    const { profile, profileVersion: basedOn, startingSet, workContacts } = now.person;
    if (yes !== undefined && yes.basedOn !== basedOn) {
      return { ok: false, reason: 'changed-since', person: now.person };
    }
    const place = places.of(profile);
    if (profile !== undefined && place === undefined) return UNKNOWN_PLACE;
    // The whole change counts, also a choice for fewer that comes with it.
    const companies =
      place === undefined ? 0 : countMoreCompanies(place.companies, now.person, wanted);
    const { settings } = asked;
    const isYes =
      yes?.companies === companies && settings.every((setting) => yes.settings.includes(setting));
    if (!isYes) return { ...asked, companies, basedOn };
    const countedFrom = { startingSet, workContacts };
    const moreCompaniesConfirmed = { settings, companies, basedOn, countedFrom };
    const result = await people.changeSettings(actor, personId, {
      ...wanted,
      moreCompaniesConfirmed,
    });
    // Somebody has changed another choice at this moment, so there is another question.
    return needsYes(result) ? saveChoices(actor, personId, wanted) : result;
  }
}

const needsYes = (result: PersonResult): result is NeedsYes =>
  !result.ok && result.reason === 'confirm-more-companies';

/** With what the page has to show, and to send back after a yes. */
type Question = NeedsYes & Refusals['confirm-more-companies'];
const UNKNOWN_PLACE = { ok: false, reason: 'unknown-place' } as const;
type ChoicesResult = FoundPerson | Question | typeof UNKNOWN_PLACE;

type No =
  | Extract<FoundPerson, { readonly ok: false }>
  | Question
  | typeof UNKNOWN_PLACE
  | { readonly ok: false; readonly reason: 'wording-changed' }
  | Exclude<SetUpEndResult, { readonly ok: true } | { readonly reason: 'too-often' }>;

const NOTHING = {} as const;

/** The words are for whoever has no page that says it better. */
function no(reply: FastifyReply, result: No): FastifyReply {
  switch (result.reason) {
    // One answer for both, so that nobody learns from it that there is such a person.
    case 'no_such_person':
    case 'no_access':
      throw withStatus(404);
    case 'insufficient_right':
      throw withStatus(403);
    case 'only-owner-consents':
    case 'only-owner-adds-companies':
      return refuse(reply, {
        statusCode: 403,
        message: 'Only the owner of this person may do this',
        reason: 'only-the-owner',
        details: NOTHING,
      });
    case 'no-consent':
      return refuse(reply, {
        statusCode: 409,
        message: 'Nobody has agreed yet that letters are sent for this person',
        reason: 'no-consent',
        details: NOTHING,
      });
    case 'set-up-not-finished':
      return refuse(reply, {
        statusCode: 409,
        message: 'The mailbox has not passed its test yet. Test it, or choose to send by hand',
        reason: 'set-up-not-finished',
        details: NOTHING,
      });
    case 'unreadable':
      return refuse(reply, {
        statusCode: 409,
        message: 'What is stored about this person cannot be read. Enter the details again',
        reason: 'unreadable',
        details: NOTHING,
      });
    case 'changed-since':
      return refuse(reply, {
        statusCode: 409,
        message: 'The details have changed since. Load them again',
        reason: 'changed-since',
        details: NOTHING,
      });
    case 'already-added':
      return refuse(reply, {
        statusCode: 409,
        message: 'You have this person already',
        reason: 'already-added',
        details: { id: result.personId },
      });
    case 'confirm-place':
      return refuse(reply, {
        statusCode: 409,
        message: 'Say whether the place is right',
        reason: 'confirm-place',
        details: { unclear: result.unclear },
      });
    case 'confirm-more-companies': {
      const { settings, companies, basedOn } = result;
      return refuse(reply, {
        statusCode: 409,
        message: 'More companies would get the name and address. Say yes to their number first',
        reason: 'confirm-more-companies',
        details: { settings, companies, basedOn },
      });
    }
    case 'wording-changed':
      return refuse(reply, {
        statusCode: 409,
        message: 'There is a newer text to agree to',
        reason: 'wording-changed',
        details: NOTHING,
      });
    case 'invalid':
      return refuse(reply, {
        statusCode: 400,
        message: 'Something has to change',
        problems: result.problems.map(asSent),
      });
    case 'unknown-place':
      return refuse(reply, {
        statusCode: 400,
        message: 'Something has to change',
        problems: [
          {
            field: 'details.place',
            message:
              'The app does not know this place any more. Choose where the person lives again.',
          },
        ],
      });
    case 'folder-failed':
      return refuse(reply, {
        statusCode: 503,
        message: 'The folder for this person could not be made, so adding them did not work',
        problemCode: result.problemCode,
      });
  }
}

/** Those that are not in the details, with the names under which they were sent. */
const OUTSIDE: ReadonlySet<string> = new Set<PersonProblem['field']>([
  'displayName',
  'startingSet',
  'workContacts',
  'reviewMode',
  'consent',
]);

const asSent = ({ field, message }: PersonProblem): FieldProblem => ({
  field: field === 'profile' ? 'details' : OUTSIDE.has(field) ? field : `details.${field}`,
  message,
});
