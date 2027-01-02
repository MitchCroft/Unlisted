import type { JobKind, RecordProblem, RequestLine, Stuck, WhatToDo } from '@unlisted/core';

const companies = (count: number) => (count === 1 ? '1 company' : `${String(count)} companies`);
const requests = (count: number) => (count === 1 ? '1 request' : `${String(count)} requests`);

type Next = NonNullable<RequestLine['next']>['what'];

/** What the overview and the list of companies say, in one place so that it can be translated. */
export const texts = {
  companies,
  tabCompany: 'A company',

  // The title of the overview
  overview: 'Overview',
  what: 'the overview',
  things: (count: number) => (count === 1 ? '1 thing to do' : `${String(count)} things to do`),
  nothing: 'Nothing to do',
  requestsOf: (name: string) => `The requests of ${name}`,
  leadThings: (busy: number, all: number) => {
    if (busy === all)
      return all === 1 ? 'For the only company here.' : `For all ${companies(all)}.`;
    const others = all - busy === 1 ? 'one needs' : `${String(all - busy)} need`;
    return `For ${String(busy)} of the ${companies(all)}. The other ${others} nothing now.`;
  },
  leadNothing: (all: number) =>
    `Nothing is waiting for you at ${all === 1 ? 'the company' : `the ${companies(all)}`}.`,
  nextDate: (day: string, until: string) => `The next date is ${day}, ${until}.`,
  onlyLook: 'You can look at everything, and change nothing.',
  lastUpdated: (when: string) => `Last updated ${when}.`,
  history: 'What Unlisted did',
  details: 'Details and agreement',
  toDo: 'To do',
  showAll: (count: number) => `Show all ${String(count)}`,
  chosen: 'What you chose',

  // Each thing to do: alone, and several together
  thing: {
    'check-letter': (company: string) => `Check the letter to ${company}`,
    'send-by-hand': (company: string) => `Send a letter yourself, to ${company}`,
    'fill-in-form': (company: string) => `Fill in the form of ${company}`,
    identity: (company: string) => `${company} asks for an identity document`,
    details: (company: string) => `See which details ${company} wants`,
    'read-reply': (company: string) => `Read a reply from ${company}`,
    'reply-damaged': (company: string) => `A reply from ${company} cannot be read`,
    'answer-missing': (company: string) => `Read a reply from ${company}`,
    complain: (company: string) => `Complain about ${company}`,
    look: (company: string) => `Look at ${company}`,
  } satisfies Record<WhatToDo, (company: string) => string>,
  why: {
    'check-letter': 'Nothing goes until you have looked.',
    'send-by-hand': 'This one does not go by itself.',
    'fill-in-form': 'They take requests only there.',
    identity: 'You do not have to send one.',
    details: 'An answer is ready for you to check.',
    'read-reply': 'Unlisted cannot tell what they mean.',
    'reply-damaged': 'Look for it in the mailbox.',
    'answer-missing': 'They asked for something. No answer is known to have gone.',
    complain: 'They had their time, and gave no result.',
    look: 'Unlisted does not know this state yet.',
  } satisfies Record<WhatToDo, string>,
  /** Where somebody here said that an answer means no. It is never the word of the company. */
  whySaid: (who: string) => `${who} said that they refuse.`,
  whySomeSaid: 'They gave no result, or somebody here said that they refuse.',
  checkLetters: (count: number) => `Check the letters to ${companies(count)}`,
  complainAbout: (count: number) => `Complain about ${companies(count)}`,
  ifYouLike: 'If you like',

  // The rest
  nothingFor: (count: number) => `Nothing to do for ${companies(count)}`,
  whereAllStand: 'Where the companies stand',
  waitForSomebody: (count: number) =>
    count === 1 ? '1 waits for somebody' : `${String(count)} wait for somebody`,
  canComplain: (count: number) => `For ${String(count)} somebody can complain`,
  haveTime: (count: number) =>
    count === 1
      ? '1 has the letter and has time to answer.'
      : `${String(count)} have the letter and have time to answer.`,
  /** For some of them nobody knows whether the letter went. */
  waitWithCounted: (count: number) =>
    count === 1 ? '1 has time to answer.' : `${String(count)} have time to answer.`,
  countedOf: (counted: number, count: number) =>
    counted === count
      ? count === 1
        ? 'The letter to it only counts as sent. Nobody knows whether it went.'
        : 'The letters to them only count as sent. Nobody knows whether they went.'
      : counted === 1
        ? 'The letter to 1 of them only counts as sent. Nobody knows whether it went.'
        : `The letters to ${String(counted)} of them only count as sent. Nobody knows whether they went.`,
  settled: (count: number) =>
    count === 1 ? '1 says it is settled.' : `${String(count)} say it is settled.`,
  /** Where somebody here said it of some of them, so not every company did. */
  countsAsSettled: (count: number) =>
    count === 1 ? '1 counts as settled.' : `${String(count)} count as settled.`,
  cannotCheck: 'Unlisted cannot check that.',
  /** So many of them are there because of what somebody said that an answer means. */
  saidHere: (said: number, all: number) =>
    said >= all
      ? 'Somebody here said that the answer means it.'
      : `For ${String(said)} of them, somebody here said that the answer means it.`,
  closed: (count: number) =>
    count === 1
      ? '1 is closed: the letter could not be delivered.'
      : `${String(count)} are closed: the letters could not be delivered.`,
  unknown: (count: number) =>
    count === 1
      ? '1 is in a state that Unlisted does not know yet.'
      : `${String(count)} are in a state that Unlisted does not know yet.`,
  then: {
    reminder: 'Then a reminder is due',
    'final-notice': 'Then a final notice is due',
    complain: 'Then you can complain',
  } satisfies Record<Next, string>,
  showAllDates: (count: number) => `Show all ${String(count)} dates`,
  otherPeople: 'Other people',
  needsYou: (count: number) => `${companies(count)} ${count === 1 ? 'needs' : 'need'} you`,
  damaged: (count: number) => `${requests(count)} cannot be read`,
  damagedText:
    'What is stored of them is damaged, so they are in none of the numbers. Ask your admin.',
  damagedReplies: (count: number) =>
    count === 1 ? '1 reply cannot be read' : `${String(count)} replies cannot be read`,
  damagedRepliesText: (count: number) =>
    count === 1
      ? 'What is stored of it is damaged. It may still be in the mailbox. Ask your admin.'
      : 'What is stored of them is damaged. They may still be in the mailbox. Ask your admin.',

  historyLarge: 'The history of these requests is getting very large',
  historyLargeText:
    'Nothing has stopped because of it, but one day it can. Tell your admin soon, and give them the code.',

  // Beside the overview
  noneGone: 'Nothing goes until you have checked them.',
  onlyOwnerSends: (name: string) => `Only whoever added ${name} can send them.`,
  readAndSend: 'Read and send them',
  pile: (count: number, label: string) => `${String(count)}: ${label}`,
  complainLead:
    'They had their time, and gave no result or refused. You can take it further with the office for your place. You do not have to.',
  chooseCompany: 'Choose a company to see more',
  untilThen: (day: string) => `Until ${day} nothing happens here`,
  nothingChosen: 'Nothing waits for you',
  closePage: 'You can close this page.',
  goneFromHere: 'There is nothing left here',

  // Before the first letter
  noLetters: 'No letters yet',
  noLettersLead: 'Nothing is written, and nothing has gone to any company.',
  writing: 'The first letters are being written',
  writingLead:
    'This takes a few minutes, and you can leave this page. Nothing goes until the letters are checked.',
  whatThen: 'What happens then',
  steps: [
    {
      first: 'You check the letters.',
      rest: 'They wait here, and you send them when you are ready.',
    },
    {
      first: 'The companies answer.',
      rest: 'Many take weeks. Unlisted reads the replies and tells you if one needs you.',
    },
    {
      first: 'If a company says nothing,',
      rest: 'a reminder is written after some weeks. You check that too.',
    },
  ],

  // Without a mailbox, because somebody chose that
  byHand: {
    owner:
      'You send every letter yourself, so Unlisted reads no replies. When a company answers, add the answer to its request. Otherwise Unlisted writes a reminder after some weeks, which you send too.',
    others:
      'Every letter is sent by hand here, so Unlisted reads no replies. It writes a reminder when no answer was added after some weeks.',
    onlyOwner: (name: string) => `Only whoever added ${name} can change that.`,
    change: 'Change how letters go',
  },
  stepsByHand: [
    {
      first: 'You check the letters.',
      rest: 'They wait here. You send them from your own mail, and say here when they went.',
    },
    {
      first: 'The companies answer.',
      rest: 'Many take weeks. The answers come to your mail, and you add each of them to its request.',
    },
    {
      first: 'If a company says nothing,',
      rest: 'a reminder is written after some weeks. You check it, and send it too.',
    },
  ],

  // How the work goes
  soon: 'Unlisted is about to work on these requests',
  running: {
    update_profile: 'Unlisted is putting the new details in place',
    prepare: 'Unlisted is writing letters',
    send_approved: 'Unlisted is sending the letters',
    read_replies: 'Unlisted is looking for replies',
    chase: 'Unlisted is looking for what is due',
    act: 'Unlisted is working on a request',
    test_mailbox: 'Unlisted is testing the mailbox',
  } satisfies Record<JobKind, string>,
  runningText: 'This page shows what is new as soon as it is there.',
  /** Without a total, because nobody knows it before the last one is written. */
  lettersWritten: (count: number) =>
    count === 1 ? '1 letter is written so far' : `${String(count)} letters are written so far`,
  notAgain: 'Unlisted could not look again just now. What you see may be a little older.',
  stuck: {
    'no-details': {
      title: 'The details are missing',
      text: 'Without them no letter can be written.',
      fix: 'Enter the details',
    },
    'no-consent': {
      title: 'The agreement is missing',
      text: 'Nothing goes to any company until it is given for the details as they are now.',
      fix: 'Read it and agree',
    },
    'no-letters-here': {
      title: 'Unlisted has no letters yet for where these details say',
      text: 'So nothing can be written for now. If the place is wrong, change it in the details.',
      fix: undefined,
    },
    'no-mailbox': {
      title: 'No mailbox is connected',
      text: 'Letters can be written. They cannot go, and replies cannot be read.',
      fix: 'Connect a mailbox',
    },
    'mailbox-refused': {
      title: 'The mailbox no longer accepts the password',
      text: 'No letter goes and no replies are read until it has a new one.',
      fix: 'Enter a new password',
    },
    'reconnect-mailbox': {
      title: 'The mailbox has to be connected again',
      text: 'What was stored to open it cannot be used any more.',
      fix: 'Connect it again',
    },
    'mailbox-not-ready': {
      title: 'The mailbox does not work yet',
      text: 'No letter goes and no replies are read until its test has passed.',
      fix: 'Look at the mailbox',
    },
    'open-question': {
      title: 'Did these letters go?',
      text: 'Sending stopped in the middle, and Unlisted cannot tell. Nothing else goes until somebody says so.',
      fix: 'Look at the letters',
    },
    'mailbox-stops-reading': {
      title: 'A mail in the mailbox stops the look for replies',
      text: 'Letters still go. Ask your admin and give them the code.',
      fix: undefined,
    },
  } satisfies Record<Exclude<Stuck, 'on-hold'>, StuckText>,
  setUpNotFinished: 'The set-up is not finished yet',
  goOnSetUp: 'Go on with the set-up',
  onlyOwnerAgrees: (name: string) => `Only whoever added ${name} can agree.`,
  onlyOwnerFixes: (name: string) => `Only whoever added ${name} can change that.`,
  onHold: 'The work for these requests is on hold',
  onHoldSince: (when: string) => `The work for these requests is on hold since ${when}`,
  whyHeld: {
    'cut-off':
      'Unlisted was interrupted in the middle of its work, for example by a power cut, and something may be missing.',
    older:
      'An earlier version of the requests was put back, so the newest letters and replies may be missing.',
    lost: 'The requests cannot be found right now. What you see here is the last that Unlisted has read.',
    other: 'The requests are not as Unlisted left them.',
    unknown: 'The requests are not as Unlisted left them.',
    damaged: 'The requests are not as Unlisted left them.',
  } satisfies Record<RecordProblem, string>,
  untilSettled:
    'Until this is settled, no letter goes and no replies are read. Letters that wait have to be checked again afterwards.',
  adminTold: 'Your admin has been told.',
  tellAdmin: 'Please tell your admin.',

  // The list of companies
  companiesTitle: 'Companies',
  companiesWhat: 'the companies',
  noCompanies: 'No companies yet',
  noCompaniesLead: 'They come here with the first letters.',
  find: 'Find a company',
  show: 'Show',
  allOf: (count: number) => `All ${String(count)}`,
  groupOption: (name: string, count: number) => `${name} ${String(count)}`,
  howShown: 'How the companies are shown',
  list: 'List',
  timeline: 'Timeline',
  found: (count: number) => `${companies(count)} found`,
  noneFound: 'No company here has that name.',
  showEvery: 'Show all companies',
  noneInGroup: 'No company is here now.',
  groupHint: {
    needsYou:
      'These companies wait for you: a letter to check, a form to fill in or a reply to read.',
    canComplain:
      'The company refused twice, or gave no result in time. You can take it further, if you like.',
    waiting:
      'The letter has gone. Companies often take weeks to answer. There is nothing for you to do.',
    waitingWithCounted:
      'The letter has gone, or counts as sent where nobody knows whether it went. Companies often take weeks to answer. There is nothing for you to do.',
    canComplainSaid:
      'The company refused twice, or gave no result in time, or somebody here said that its answer means no. You can take it further, if you like.',
    settled: 'The company says so. Unlisted cannot look into its records.',
    settledSaid:
      'The company says so, or somebody here said that its answer means it. Unlisted cannot look into its records.',
    closed: 'The letter could not be delivered, and there is no form to use in its place.',
    unknown: 'A newer version of Unlisted may know what these mean. Ask your admin.',
  },
  due: {
    reminder: (day: string) => `Reminder on ${day}`,
    'final-notice': (day: string) => `Final notice on ${day}`,
    complain: (day: string) => `You can complain from ${day}`,
  } satisfies Record<Next, (day: string) => string>,
  noDate: 'No date yet',
  went: (day: string) => `went ${day}`,
  counted: (day: string) => `counted as sent ${day}`,
  answered: (day: string) => `answered ${day}`,
  unknownState: 'Unlisted does not know this state yet',
  chosenCompany: 'The company you chose',
  chooseOne: 'Choose a company',
  chooseOneText: 'What happened with it is shown here.',

  // The lines of time
  signs: 'What the signs on the lines mean',
  sign: {
    went: 'Letter went',
    counted: 'Counted as sent, nobody knows whether it went',
    wrote: 'They wrote',
    reminded: 'Reminder went',
    reminder: 'Reminder is due',
    complain: 'You can complain',
  },
  lettersWent: (day: string) => `letters went ${day}`,
  lettersCounted: (day: string) => `letters counted as sent ${day}`,
  remindersWent: (day: string) => `reminders went ${day}`,
  remindersCounted: (day: string) => `reminders counted as sent ${day}`,
  today: 'Today',
  notSent: 'not sent yet',
  yourTurn: 'your turn',
} as const;

export interface StuckText {
  readonly title: string;
  readonly text: string;
  /** What the button says that leads to where it can be repaired. */
  readonly fix: string | undefined;
}
