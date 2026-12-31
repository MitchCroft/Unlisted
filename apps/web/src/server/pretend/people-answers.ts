import {
  checkMailPassword,
  checkMailSettings,
  checkProfile,
  countMoreCompanies,
  placeListOf,
  type AddsCompanies,
  type ConsentWording,
  type PersonAnswer,
  type PersonProfile,
  type SavedPerson,
} from '@unlisted/core';
import type { Answers } from './answers.js';
import { Refused, refuse } from './refused.js';
import { NOW, PLACES, newPerson, run, type PersonWorld } from './world.js';

const WORDING: ConsentWording = {
  id: 'wording-1',
  text: 'I agree that Unlisted writes to companies in my name.',
};

const placeOf = (details: PersonProfile | undefined) =>
  PLACES.places.find(({ place }) => place === details?.place);

function saveDetails(of: PersonWorld, given: PersonProfile): SavedPerson {
  const checked = checkProfile(given, placeListOf(PLACES));
  if (!checked.ok) throw new Refused(400, { problems: checked.problems });
  const { person } = of;
  const mustAgreeAgain = person.hasConsent;
  const isMove = person.details?.place !== checked.profile.place;
  const backToFewest: AddsCompanies[] = [];
  if (isMove && person.startingSet === 'all') backToFewest.push('startingSet');
  if (isMove && person.workContacts) backToFewest.push('workContacts');
  Object.assign(person, {
    details: checked.profile,
    detailsVersion: person.detailsVersion + 1,
    hasConsent: false,
    hasLetters: placeOf(checked.profile)?.hasLetters ?? false,
    ...(isMove ? { startingSet: 'people-search', workContacts: false } : {}),
    ...(person.setUp === 'details' ? { setUp: 'consent' } : {}),
  } satisfies Partial<PersonAnswer>);
  return { person, mustAgreeAgain, backToFewest };
}

export const peopleAnswers: Answers<
  | 'places'
  | 'people'
  | 'addPerson'
  | 'person'
  | 'saveDetails'
  | 'saveChoices'
  | 'consentWording'
  | 'agree'
  | 'takeBackConsent'
  | 'consents'
  | 'finishSetUp'
  | 'mailbox'
  | 'saveMailbox'
  | 'saveMailboxesToRead'
  | 'testMailbox'
  | 'removeMailbox'
  | 'chooseReplyTexts'
> = {
  places: () => PLACES,

  people: ({ world }) => ({
    people: [...world.people.values()].map(
      ({ person: { id, displayName, mayDo, setUp, hasConsent, needsYou } }) => ({
        id,
        displayName,
        mayDo,
        setUp,
        hasConsent,
        needsYou,
      }),
    ),
    unreadable: [],
  }),

  addPerson: ({ world, asks: { body } }) => {
    const of = newPerson(world.newId('person'), body.displayName);
    const saved = saveDetails(of, body.details);
    world.people.set(of.person.id, of);
    return saved;
  },

  person: ({ of }) => of.person,

  saveDetails: ({ of, asks: { body } }) => {
    if (body.basedOn !== of.person.detailsVersion) throw refuse('changed-since');
    return saveDetails(of, body.details);
  },

  saveChoices: ({ of, asks: { body } }) => {
    const { person } = of;
    const { moreCompanies: yes, ...wanted } = body;
    const settings: AddsCompanies[] = [];
    if (wanted.startingSet === 'all' && person.startingSet !== 'all') settings.push('startingSet');
    if (wanted.workContacts === true && !person.workContacts) settings.push('workContacts');
    if (settings.length > 0) {
      const counts = placeOf(person.details)?.companies;
      const companies = counts === undefined ? 0 : countMoreCompanies(counts, person, wanted);
      const basedOn = person.detailsVersion;
      const isYes =
        yes?.companies === companies &&
        yes.basedOn === basedOn &&
        settings.every((setting) => yes.settings.includes(setting));
      if (!isYes) {
        const details = { settings, companies, basedOn };
        throw new Refused(409, { refusal: { reason: 'confirm-more-companies', details } });
      }
    }
    Object.assign(person, wanted);
    return { person, mustAgreeAgain: false, backToFewest: [] };
  },

  consentWording: () => WORDING,

  agree: ({ world, of, asks: { body } }) => {
    if (body.wordingId !== WORDING.id) throw refuse('wording-changed');
    if (of.person.mayDo !== 'everything') throw refuse('only-the-owner');
    if (body.basedOn !== of.person.detailsVersion) throw refuse('changed-since');
    const { givenFor } = body;
    const consent = { givenBy: world.displayName, givenAt: NOW, givenFor, wording: WORDING.text };
    of.consents = [{ ...consent, takenBack: undefined }, ...of.consents];
    of.person.hasConsent = true;
    if (of.person.setUp === 'consent') of.person.setUp = 'mailbox';
    return of.person;
  },

  takeBackConsent: ({ world, of }) => {
    const takenBack = { by: world.displayName, at: NOW };
    of.consents = of.consents.map((consent) => ({ ...consent, takenBack }));
    of.person.hasConsent = false;
    of.person.detailsVersion += 1;
    return of.person;
  },

  consents: ({ of }) => ({ consents: of.consents }),

  finishSetUp: ({ of, asks: { body } }) => {
    if (!of.person.hasConsent) throw refuse('no-consent');
    if (!body.byHand && of.mailbox.test.state !== 'passed') throw refuse('set-up-not-finished');
    of.person.setUp = 'none';
    of.runs = [run('run-first', 'prepare'), ...of.runs];
    return of.person;
  },

  mailbox: ({ of }) => {
    // A test takes until somebody asks how it went.
    if (of.mailbox.test.state === 'running') {
      of.mailbox = { ...of.mailbox, test: { state: 'passed', at: NOW } };
    }
    return of.mailbox;
  },

  saveMailbox: ({ of, asks: { body } }) => {
    const settings = checkMailSettings(body.settings);
    const password = checkMailPassword(body.password);
    if (!settings.ok || !password.ok) {
      const problems = [
        ...(settings.ok ? [] : settings.problems),
        ...(password.ok ? [] : password.problems),
      ];
      throw new Refused(400, { problems });
    }
    of.mailbox = { state: 'saved', settings: settings.settings, test: { state: 'running' } };
    if (of.person.setUp === 'mailbox') of.person.setUp = 'reply-texts';
    return of.mailbox;
  },

  saveMailboxesToRead: ({ of, asks: { body } }) => {
    if (of.mailbox.settings === undefined) throw new Refused(404);
    const { mailboxes: _, ...others } = of.mailbox.settings;
    of.mailbox = { ...of.mailbox, settings: { ...others, ...body }, test: { state: 'running' } };
    return of.mailbox;
  },

  testMailbox: ({ of }) => {
    if (of.mailbox.settings === undefined) throw new Refused(404);
    of.mailbox = { ...of.mailbox, test: { state: 'running' } };
    return of.mailbox;
  },

  removeMailbox: ({ of }) => {
    of.mailbox = { state: 'none', settings: undefined, test: { state: 'never' } };
    return undefined;
  },

  chooseReplyTexts: ({ of, asks: { body } }) => {
    const isKept = (text: string) => text === 'kept' || text === 'pasted';
    const texts = of.replies.filter(({ text }) => isKept(text)).length;
    if (body.replyTexts === 'nothing') {
      if (texts > 0 && body.deletes !== texts) {
        throw new Refused(409, {
          refusal: { reason: 'confirm-delete-replies', details: { texts } },
        });
      }
      of.replies = of.replies.map((reply) =>
        isKept(reply.text) ? { ...reply, text: 'switched-off', content: undefined } : reply,
      );
    }
    of.person.replyTexts = body.replyTexts;
    if (of.person.setUp === 'reply-texts') of.person.setUp = 'companies';
    return { replyTexts: body.replyTexts };
  },
};
