import {
  CONSENT_WORDINGS,
  checkMailPassword,
  checkMailSettings,
  checkProfile,
  countMoreCompanies,
  isSameProfile,
  olderThan,
  placeListOf,
  stayUntil,
  wordingAsText,
  type AddsCompanies,
  type MailboxAnswer,
  type PersonAnswer,
  type PersonProfile,
  type SavedPerson,
} from '@unlisted/core';
import type { Answers } from './answers.js';
import { Refused, refuse } from './refused.js';
import { NOW, PLACES, newPerson, run, type PersonWorld } from './world.js';

const placeOf = (details: PersonProfile | undefined) =>
  PLACES.places.find(({ place }) => place === details?.place);

/** A set-up that is finished stays so. */
function needsTestAgain({ person }: PersonWorld): void {
  if (person.setUp === 'reply-texts') person.setUp = 'mailbox';
}

const mailboxOf = ({ mailbox, sendsByHand }: PersonWorld): MailboxAnswer => ({
  ...mailbox,
  ...(mailbox.state === 'none' && sendsByHand ? { sendsByHand: true } : {}),
});

/** As in `Mailboxes`, and with what the set-up asks for next. */
function chooseByHand(of: PersonWorld, byHand: boolean): void {
  if (of.mailbox.state !== 'none') return;
  of.sendsByHand = byHand;
  const { person } = of;
  if (byHand && person.setUp === 'mailbox') person.setUp = 'reply-texts';
  if (!byHand) needsTestAgain(of);
}

/** In the order of `People.changeProfile`: the same details change nothing, whatever the version. */
function saveDetails(
  of: PersonWorld,
  given: PersonProfile,
  basedOn: number,
  placeConfirmed = false,
): SavedPerson {
  const checked = checkProfile(given, placeListOf(PLACES));
  if (!checked.ok) throw new Refused(400, { problems: checked.problems });
  const { person } = of;
  const isDamaged = of.isDamaged === true;
  if (!isDamaged && person.details && isSameProfile(person.details, checked.profile)) {
    return { person, mustAgreeAgain: false, backToFewest: [] };
  }
  if (checked.unclear !== undefined && !placeConfirmed) {
    const details = { unclear: checked.unclear };
    throw new Refused(409, { refusal: { reason: 'confirm-place', details } });
  }
  if (basedOn !== (isDamaged ? 0 : person.detailsVersion)) throw refuse('changed-since');
  const mustAgreeAgain = person.hasConsent;
  const isMove = person.details?.place !== checked.profile.place;
  const backToFewest: AddsCompanies[] = [];
  if (isMove && person.startingSet === 'all') backToFewest.push('startingSet');
  if (isMove && person.workContacts) backToFewest.push('workContacts');
  Object.assign(person, {
    details: checked.profile,
    detailsVersion: person.detailsVersion + 1,
    hasConsent: false,
    wordingId: undefined,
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
  | 'chooseByHand'
  | 'chooseReplyTexts'
  | 'chooseTextsKeptFor'
> = {
  places: () => PLACES,

  people: ({ world }) => ({
    people: [...world.people.values()]
      .filter(({ isDamaged }) => isDamaged !== true)
      .map(({ person: { id, displayName, mayDo, setUp, hasConsent, givenFor, needsYou } }) => ({
        id,
        displayName,
        mayDo,
        setUp,
        hasConsent,
        givenFor,
        needsYou,
      })),
    unreadable: [...world.people].filter(([, of]) => of.isDamaged === true).map(([id]) => id),
  }),

  addPerson: ({ world, asks: { body } }) => {
    const of = newPerson(world.newId('person'), body.displayName);
    const saved = saveDetails(of, body.details, 0, body.placeConfirmed);
    world.people.set(of.person.id, of);
    return saved;
  },

  person: ({ of }) => {
    if (of.isDamaged === true) throw refuse('unreadable');
    return of.person;
  },

  saveDetails: ({ of, asks: { body } }) => {
    const saved = saveDetails(of, body.details, body.basedOn, body.placeConfirmed);
    of.isDamaged = false;
    return saved;
  },

  saveChoices: ({ of, asks: { body } }) => {
    const { person } = of;
    const { moreCompanies: yes, ...wanted } = body;
    const settings: AddsCompanies[] = [];
    if (wanted.startingSet === 'all' && person.startingSet !== 'all') settings.push('startingSet');
    if (wanted.workContacts === true && !person.workContacts) settings.push('workContacts');
    if (settings.length > 0) {
      if (person.mayDo !== 'everything') throw refuse('only-the-owner', 403);
      const counts = placeOf(person.details)?.companies;
      const companies = counts === undefined ? 0 : countMoreCompanies(counts, person, wanted);
      const basedOn = person.detailsVersion;
      if (yes !== undefined && yes.basedOn !== basedOn) throw refuse('changed-since');
      const isYes =
        yes?.companies === companies && settings.every((setting) => yes.settings.includes(setting));
      if (!isYes) {
        const details = { settings, companies, basedOn };
        throw new Refused(409, { refusal: { reason: 'confirm-more-companies', details } });
      }
    }
    Object.assign(person, wanted);
    return { person, mustAgreeAgain: false, backToFewest: [] };
  },

  consentWording: ({ asks: { query } }) => CONSENT_WORDINGS[query?.givenFor ?? 'self'],

  agree: ({ world, of, asks: { body } }) => {
    if (body.basedOn !== of.person.detailsVersion) throw refuse('changed-since');
    const { givenFor } = body;
    const newest = CONSENT_WORDINGS[givenFor];
    if (body.wordingId !== newest.id) throw refuse('wording-changed');
    const wording = wordingAsText(newest);
    const consent = { givenBy: world.displayName, givenAt: NOW, givenFor, wording };
    of.consents = [{ ...consent, takenBack: undefined }, ...of.consents];
    Object.assign(of.person, { hasConsent: true, givenFor, wordingId: newest.id });
    if (of.person.setUp === 'consent') of.person.setUp = 'mailbox';
    return of.person;
  },

  takeBackConsent: ({ world, of }) => {
    const takenBack = { by: world.displayName, at: NOW };
    of.consents = of.consents.map((consent) => ({ ...consent, takenBack }));
    of.person.hasConsent = false;
    of.person.wordingId = undefined;
    of.person.detailsVersion += 1;
    return of.person;
  },

  consents: ({ of }) => ({ consents: of.consents }),

  finishSetUp: ({ of, asks: { body } }) => {
    if (!of.person.hasConsent) throw refuse('no-consent');
    if (!body.byHand && of.mailbox.test.state !== 'passed') throw refuse('set-up-not-finished');
    if (of.person.setUp !== 'none' && of.person.hasLetters) {
      of.runs = [run('run-first', 'prepare'), ...of.runs];
    }
    if (body.byHand && of.person.mayDo === 'everything') chooseByHand(of, true);
    of.person.setUp = 'none';
    return of.person;
  },

  mailbox: ({ of }) => {
    // A test takes until somebody asks how it went.
    if (of.mailbox.test.state === 'running') {
      const test = of.testEnds ?? ({ state: 'passed', at: NOW } as const);
      of.mailbox = { ...of.mailbox, test };
      const isPassed = test.state === 'passed';
      if (isPassed && of.person.setUp === 'mailbox') of.person.setUp = 'reply-texts';
    }
    return mailboxOf(of);
  },

  saveMailbox: ({ of, asks: { body } }) => {
    const settings = checkMailSettings(body.settings);
    const password = checkMailPassword(body.password);
    if (!settings.ok || !password.ok) {
      const problems = [
        ...(settings.ok
          ? []
          : settings.problems.map((one) => ({ ...one, field: `settings.${one.field}` }))),
        ...(password.ok ? [] : password.problems),
      ];
      throw new Refused(400, { problems });
    }
    of.mailbox = { state: 'saved', settings: settings.settings, test: { state: 'running' } };
    of.sendsByHand = false;
    needsTestAgain(of);
    return mailboxOf(of);
  },

  saveMailboxesToRead: ({ of, asks: { body } }) => {
    if (of.mailbox.settings === undefined) throw new Refused(404);
    const { mailboxes: _, ...others } = of.mailbox.settings;
    of.mailbox = { ...of.mailbox, settings: { ...others, ...body }, test: { state: 'running' } };
    needsTestAgain(of);
    return mailboxOf(of);
  },

  testMailbox: ({ of }) => {
    if (of.mailbox.settings === undefined) throw new Refused(404);
    of.mailbox = { ...of.mailbox, test: { state: 'running' } };
    needsTestAgain(of);
    return mailboxOf(of);
  },

  removeMailbox: ({ of }) => {
    if (of.mailbox.state !== 'none') of.sendsByHand = true;
    of.mailbox = { state: 'none', settings: undefined, test: { state: 'never' } };
    needsTestAgain(of);
    return undefined;
  },

  chooseByHand: ({ of, asks: { body } }) => {
    chooseByHand(of, body.byHand);
    return mailboxOf(of);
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
    of.choiceIsDamaged = false;
    return { replyTexts: body.replyTexts };
  },

  chooseTextsKeptFor: ({ of, asks: { body } }) => {
    const { days, deletes } = body;
    const textsKeptFor = body.keep === 'until-deleted' ? body.keep : days;
    if (textsKeptFor === undefined) throw new Refused(400);
    const now = new Date(NOW);
    const texts = of.replies.filter(
      ({ text, receivedAt }) =>
        textsKeptFor !== 'until-deleted' &&
        (text === 'kept' || text === 'pasted') &&
        new Date(receivedAt) < olderThan(textsKeptFor, now).before,
    ).length;
    const isNew = of.person.textsKeptFor !== textsKeptFor;
    if (isNew && texts > (deletes ?? 0)) {
      throw new Refused(409, {
        refusal: { reason: 'confirm-delete-replies', details: { texts } },
      });
    }
    of.person.textsKeptFor = textsKeptFor;
    const until = isNew && texts > 0 ? stayUntil(now).toISOString() : undefined;
    return { textsKeptFor, older: texts, stayUntil: until };
  },
};
