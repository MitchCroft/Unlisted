/**
 * What the parts "About you" and "Your agreement" say, in one place so that it can be translated. What is
 * wrong with a field, the names of the fields and the agreement itself come from `packages/core`.
 *
 * `you` is for somebody who sets up their own requests, `them` for whoever does it for somebody else.
 */
const you = {
  title: 'About you',
  lead: 'Every letter says who you are, so that companies can find you. Watch the letter while you type.',
  nameHint:
    'Your full name, as these companies would know it. It is how they find you in their records. A nickname finds nothing.',
  emailHint:
    'The letters go out from this address, and the answers come back to it. You connect it further down.',
  where: 'Where you live now',
  whereHint:
    'Where you live now, not where you are from. The country decides which law the letters use. Your street is never asked for.',
  whereBelow: 'Every letter states where you live now, and always the country.',
  honest: (place: string) =>
    `Most companies on the list are in the United States. Many of them may not be bound by the law in ${place}, so for them your letter is a request and not a demand.`,
  noLetters: (place: string) =>
    `Unlisted cannot write letters for ${place} yet. You can save your details, and nothing is written or sent.`,
  more: 'Other addresses, and what Unlisted calls you',
  othersHint:
    'Old or second addresses that companies may have about you. They search for these as well, so each letter names them. Put one on each line.',
  shownHint: 'What Unlisted calls you on its own screens. It is in no letter.',

  letterName: 'your name',
  letterAddress: 'your address',
  letterTown: 'your town',
  goes: 'After you have checked it',
  never:
    'Marked: what companies learn about you. Never in a letter: your street, birthday, phone number or an identity document.',
};

const them: typeof you = {
  title: 'About the person',
  lead: 'Every letter says who the person is, so that companies can find them. Watch the letter while you type.',
  nameHint:
    'Their full name, as these companies would know it. It is how they are found in the records. A nickname finds nothing.',
  emailHint:
    'The letters go out from this address, and the answers come back to it. You connect it further down.',
  where: 'Where they live now',
  whereHint:
    'Where they live now, not where they are from. The country decides which law the letters use. Their street is never asked for.',
  whereBelow: 'Every letter states where they live now, and always the country.',
  honest: (place) =>
    `Most companies on the list are in the United States. Many of them may not be bound by the law in ${place}, so for them the letter is a request and not a demand.`,
  noLetters: (place) =>
    `Unlisted cannot write letters for ${place} yet. You can save the details, and nothing is written or sent.`,
  more: 'Other addresses, and what Unlisted calls them',
  othersHint:
    'Old or second addresses that companies may have about them. They are searched for as well, so each letter names them. Put one on each line.',
  shownHint: 'What Unlisted calls them on its own screens. It is in no letter.',

  letterName: 'their name',
  letterAddress: 'their address',
  letterTown: 'their town',
  goes: 'After you have checked it',
  never:
    'Marked: what companies learn about them. Never in a letter: their street, birthday, phone number or an identity document.',
};

export const aboutTexts = { you, them } as const;

/** Names of countries that need "the" within a sentence. */
const WITH_THE =
  /^(United|Netherlands|Philippines|Bahamas|Maldives|Gambia|Seychelles|Comoros|Isle|U\.S\.|British|French Southern)|(Republic|Islands|Territory)$|^(Democratic )?Republic/;

export const texts = {
  inPlace: (name: string) => (WITH_THE.test(name) ? `the ${name}` : name),

  chooseCountry: 'Choose a country',
  law: 'Which law the letters use',
  lawHint:
    'It depends on where in the country somebody lives. Unlisted chooses it from the state or region if it can.',
  chooseLaw: 'Choose one',
  replyOnlyHint:
    'For an address that was made only for this. Companies are asked to search by the other addresses, and not to add this one to their records.',

  // What it means to live there
  means: (place: string) => `What this means in ${place}`,
  factLaw: 'Law',
  factLawHint: 'The law that the letters quote. It follows from the country.',
  factWait: 'Waiting time',
  wait: (days: number) => `We wait ${String(days)} days before a reminder.`,
  factComplain: 'Complaints go to',
  factCompanies: 'Companies there',
  companies: (place: string, byEmail: number, byForm: number) => {
    const all = byEmail + byForm;
    if (all === 0) return `No company on the list is there for ${place} only.`;
    const some =
      all === 1 ? '1 company on the list is' : `${String(all)} companies on the list are`;
    return `${some} there for ${place} only: ${String(byEmail)} by email, ${String(byForm)} by form.`;
  },

  // The letter beside the form. The words of the letter itself are those of the real one.
  from: 'From',
  to: 'To',
  whenGoes: 'Goes',
  notConnected: 'Mailbox not connected yet',
  connected: 'Mailbox connected',
  byHand: 'You send it from your own mail',
  aboutCompanies: (count: number) => `About ${String(count)} companies`,
  someCompanies: 'The companies on the list',
  oneEach: 'One letter each',
  iAm: 'I am',
  ownRequest: 'This is my own request about my own personal information.',
  between: 'Then the law, and what you ask for',
  details: 'Details, provided only so that you can locate my records:',
  fullName: 'Full legal name:',
  emailAddress: 'Email address:',
  otherAddress: 'Other email address:',
  location: 'Location (no street address):',
  writingFrom: 'I am writing from',
  onlyForRequests:
    'an address I use only for privacy requests. It is not in your records; please do not add it to them or link it to me, and use it only to reply to this request.',
  notAgreed: 'Not agreed yet',

  // The agreement
  agreementLead: 'Letters go out in your name, so Unlisted needs your word first.',
  agreementLeadOther: 'Letters go out in the person’s name, so Unlisted needs your word first.',
  whose: 'Whose requests these are',
  own: 'These are my own requests',
  guardian: 'They are for a child, or somebody I look after',
  guardianSmall: 'You are the parent or guardian and answer for the letters.',
  agreeAgain: 'You changed the details since you agreed, so please agree again.',
  newerWording: 'There is a newer text since you agreed. Read it, and agree again.',
  newWording: 'The text has changed since it was on this page. Read it, and agree again.',
  onlyOwner:
    'Only the owner of these requests can agree. Nothing is sent until the owner agrees to the details as they are now.',

  // Saving
  save: 'Save',
  saving: 'Saving',
  saved: 'Saved.',
  savedAgreed: 'Saved, with your agreement.',
  savedNotAgreed: 'Saved. Nothing is sent until you agree.',
  savedForOwner: 'Saved. Nothing is sent until the owner agrees to the new details.',
  backToFewest:
    'The place is another one, so letters go only to people-search sites again. “Which companies” asks whether to write to more again.',
  backToFewestForOwner:
    'The place is another one, so letters go only to people-search sites again. Only the owner of these requests can choose more.',
  backToFewestNoneThere:
    'The place is another one, so letters go only to people-search sites again.',
  notSaved: 'The details could not be saved',
  notAgreedNow: 'The details are saved, but your agreement is not',
  notTakenBack: 'Your agreement could not be taken back',

  // Written before the details changed
  oldTexts:
    'The text for these companies was written before the details changed, and it stays as it is. Look at each, and decide whether it should go:',
  unsureTexts:
    'Unlisted cannot tell which details the text for these companies has. Read it before it goes:',
  behindTitle: 'The newest details may not be in the letters yet',
  behindTexts: (count: number) =>
    `What waits for ${count === 1 ? '1 company' : `${String(count)} companies`} can still say what was there before, because the tool that Unlisted uses may not have the newest details yet. Read a letter or a form before you send it yourself.`,
  movedTitle: 'Some letters did not go because the place is another one',
  movedText:
    'The tool that Unlisted uses does not write to these companies for the new place, so it set what waited for them aside:',
  moreCompanies: (count: number) =>
    `${count === 1 ? '1 company' : `${String(count)} companies`} more. All of them are on the overview.`,

  changedSince: 'Somebody else has changed the details in the meantime',
  changedSinceText:
    'This page still shows the older ones, so nothing was agreed to. Load the newest details to see what is there now. They take the place of what you typed here.',
  loadNewest: 'Load the newest details',
  loadingNewest: 'Loading',
  notLoaded: 'The newest details could not be loaded',
  notLoadedText: 'What you typed is still here.',
  alreadyAdded: 'You have added this person already',
  alreadyAddedText: 'There is somebody with the same name and the same email address.',
  openThem: 'Open the set-up of that person',
  damaged: 'These details cannot be read any more',
  damagedText: 'Enter them again to repair this. After that, the owner has to agree again.',

  confirmPlace: 'Is this place right?',
  confirmCountry: (country: string) =>
    `Unlisted does not know “${country}” as a country. The letters state it as it is written.`,
  confirmRegion: (region: string, place: string) =>
    `Unlisted cannot tell whether “${region}” is in ${place}. The letters state it as it is written, and use the law of ${place}.`,
  confirmYes: 'Yes, save it',

  takeBack: 'Take your agreement back?',
  takeBackText:
    'Then nothing more goes to any company. Letters that went cannot be called back. Replies are still read.',
  takeBackYes: 'Take it back',
} as const;
