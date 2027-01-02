import type { OpenLetter, RequestLine, SendStop, WhyNotSend } from '@unlisted/core';
import { texts as letterTexts, type LetterKind } from '../letters/texts.js';

const { letters, companies } = letterTexts;
const wait = (count: number) => `${String(count)} still ${count === 1 ? 'waits' : 'wait'}`;
const these = (count: number) =>
  count === 1 ? 'The letter still waits' : `All ${letters(count)} still wait`;
const NUMBERS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
/** At the start of a title. */
const inWords = (count: number) => NUMBERS[count] ?? String(count);

/** More than one. */
const allOf = (count: number) => (count === 2 ? 'Both' : `All ${String(count)}`);
const goAgain = (count: number) => `${String(count)} ${count === 1 ? 'goes' : 'go'} again`;
const countAsSent = (count: number) =>
  `${String(count)} ${count === 1 ? 'counts' : 'count'} as sent`;
const itsLetter = (name: string, isCounted: boolean) =>
  `the letter to ${name} ${isCounted ? 'counts as sent' : 'went'}`;
/** Of several. `most` comes from the server, and is never too small as far as Unlisted knows. */
const canHaveGone = (most: number, count: number) =>
  most === 0
    ? 'By what Unlisted has noted, none of them can have gone.'
    : most < count
      ? `At most ${String(most)} of them can have gone.`
      : `${allOf(count)} can have gone.`;

/** What helps to find a letter in a mailbox. Left out where it cannot be read. */
type Findable = Pick<OpenLetter, 'to' | 'subject'>;

/** What can be done about it, so that the page can lead there. */
export type Way = 'mailbox' | 'details' | 'all-the-same' | 'take-out' | 'overview';

export interface StopText {
  /** What it was, as a title. */
  readonly title: string;
  readonly text: string;
  readonly way?: Way;
}

const NO_CONSENT: StopText = {
  title: 'The letters are waiting for your OK',
  text: 'The agreement was taken back or given again. Letters that were approved before that do not go by themselves. Agree, then look at them and press Send again.',
  way: 'details',
};
const SOMETHING_CHANGED = 'Look at the letters again, then press Send once more.';

/** What the page to check, send and see what came of it says, in one place so that it can be translated. */
export const texts = {
  tab: 'Check and send',
  what: 'the letters',
  menuLetters: letters,
  menuGoing: (went: number, of: number) => `${String(went)} of ${String(of)}`,
  menuBadge: (went: number, of: number) => `${String(went)}/${String(of)}`,

  // The list
  title: (count: number) => `${letters(count)} to check`,
  lead: 'All of them go together. Set aside the ones that should not.',
  leadSome: 'Not all of them can go today. Set aside the ones that should not go.',
  /** Where none can go now, or each goes alone. */
  leadNone: 'Read them, and set aside the ones that should not go.',
  leadOne: 'Read it, and set it aside if it should not go.',
  leadHelper: (name: string) =>
    `You can read every letter. Only whoever added ${name} can send them.`,
  none: 'No letters to check',
  noneLead: 'New letters wait here before anything goes.',
  noneNext: (day: string, what: string) =>
    `The next ones are written on ${day}: ${what}, if the companies have not answered.`,
  reminders: (count: number) => letterTexts.kind.reminder.count(count),
  finalNotices: (count: number) => letterTexts.kind['final-notice'].count(count),
  noLetters: 'No letters can be written here yet',
  noLettersLead:
    'Unlisted has no letters yet for the place in these details, so there is nothing to check, and nothing goes to any company.',
  noLettersWrong: 'If the place is wrong, change it in the details.',
  toDetails: 'Look at the details',
  isAside: 'Set aside',
  isReworded: 'Set aside, new text',
  isNew: 'New since you looked',
  goesAgain: 'Goes again',
  goesAgainOld: 'Goes again, old details',
  wentBefore: 'Went before',
  countedBefore: 'Counts as sent',
  notTaken: 'Not taken last time',
  byHand: 'You send these yourself',
  byHandHint: 'They are not part of what you send here. Each has its own steps.',
  notCovered: 'These do not go now',
  notCoveredHint:
    'The removal tool has no checked way to reach these companies for this place, or at the address that they gave. If it gets one, they go with the next letters that you send.',
  lastTime: 'What came of the last letters',
  damaged: (count: number) =>
    count === 1
      ? '1 letter cannot be read, so nothing can go'
      : `${letters(count)} cannot be read, so nothing can go`,
  damagedText:
    'What is stored of it is damaged. It is repaired the next time Unlisted reads the requests. Ask your admin if it stays like this.',

  // Below the list
  aside: (count: number) => `${letters(count)} ${count === 1 ? 'is' : 'are'} set aside.`,
  reworded: (count: number) =>
    count === 1
      ? 'It says something else since you set it aside. It still does not go.'
      : `${String(count)} of them say something else since you set them aside. They still do not go.`,
  isRewordedTitle: 'It says something else now',
  isRewordedText:
    'You set it aside before that, so it still does not go. Read it, and decide again.',
  allAside: (count: number) =>
    count === 1 ? 'The only letter is set aside.' : `All ${letters(count)} are set aside.`,
  notKept:
    'So there is nothing to send, and this is not saved yet. One press saves it, and nothing goes to anybody.',
  facts: (name: string, email: string) => `In ${name}’s name, from ${email}.`,
  firstTime: (count: number) =>
    `${companies(count)} ${count === 1 ? 'gets' : 'get'} these details for the first time.`,
  send: (count: number, isAll: boolean) =>
    `Send ${isAll && count > 1 ? 'all ' : ''}${letters(count)}…`,
  askedAgain: 'You are asked once more before they go.',
  heldBack: (goes: number, waits: number, limit: number) =>
    `${letters(goes)} can go today, because ${String(limit)} are the most for one day. ${waits === 1 ? '1 first letter waits' : `${String(waits)} first letters wait`} for another day, and for another press.`,
  followUpsHeldBack: (count: number) =>
    `${count === 1 ? '1 answer or reminder waits' : `${String(count)} answers and reminders wait`} too, because they cannot go before the first letters. Set all first letters aside, and they can go today.`,
  noneToday: (limit: number) =>
    `Nothing more can go today, because ${String(limit)} letters are the most for one day. They wait for another day, and for another press.`,
  why: {
    'only-the-owner': 'Only whoever added this person can send them.',
    'letters-on-their-way': 'Letters are on their way right now.',
    'on-hold': 'The work is on hold, so nothing can go.',
    'no-consent': 'The letters are waiting for your OK.',
    'open-question': 'First say what became of an earlier letter. Until then nothing can go.',
    'still-telling': 'Unlisted is still noting what became of a letter. Until then nothing can go.',
    'no-mailbox': 'No mailbox is connected, so Unlisted cannot send them.',
    'sends-by-hand': 'You send every letter yourself.',
    'mailbox-not-ready': 'The mailbox has to pass its test first, so nothing can go now.',
    unreadable: 'Some letters cannot be read, so nothing can go now.',
    'folder-behind': 'The newest details are not in the letters yet, so nothing can go.',
    'not-chosen':
      'Some of these letters are for companies that are not chosen any more, so nothing can go. Unlisted can take those out.',
  } satisfies Record<WhyNotSend, string>,
  looksAgain: 'This takes a moment. The page looks again by itself.',
  isDoneNow: 'That is done. Look at the letters once more before you send them.',
  notAllDone: 'Something in that did not work. Look at the letters once more before you send them.',
  stillNoting:
    'Unlisted is still noting what became of a letter, such as one that was set aside. This page looks again by itself.',
  hasNoted: 'That is done now. Look at the letters once more, then press Send again.',
  puttingIn: 'Unlisted is putting them in right now. The page looks again by itself.',
  putInText: 'One press puts them in. It can change what the letters say, and sends nothing.',
  putIn: 'Put the newest details in',
  puttingThemIn: 'Putting them in',
  notPutIn: 'The newest details were not put in',
  isPutIn: 'The newest details are in. Read the letters again before you send them.',
  whyUnknown: 'Nothing can go right now. Ask your admin.',
  agree: 'Read it and agree',
  toOverview: 'Go to the overview',
  sayWhat: 'Say what happened',
  see: 'See how far it is',
  connect: 'Connect a mailbox',
  sendYourself: 'Send them yourself',
  toMailbox: 'Look at the mailbox',
  takeOut: 'Take those letters out',
  areTakenOut: 'Unlisted is taking them out right now. The page looks again by itself.',
  takingOut: 'Taking them out',
  notTakenOut: 'The letters were not taken out',
  takenOut: 'They are taken out. Look at what is left.',

  // One about which something did not work
  goesAlong: 'It goes with the others when they are sent.',
  asideNow: 'Set it aside…',
  asideNotOne: 'It was not set aside this time either',
  saidAsideNow: (names: readonly string[]) =>
    names.length === 1
      ? `${names[0] ?? ''} is set aside.`
      : names.length > 3
        ? `${letters(names.length)} are set aside.`
        : `${names.join(', ')} are set aside.`,

  // One letter
  letter: 'The letter',
  toLetters: 'The letters',
  setAside: 'Set this one aside',
  putBack: 'Put it back',
  theyWrote: (day: string) => `What they wrote on ${day}`,
  asideMeans: {
    answer: (name) =>
      `${name} gets no answer. The request stays open, and there is a new answer only if they write again.`,
    reminder: (name) =>
      `${name} gets no reminder until you undo that, on the page of this company.`,
    'final-notice': (name) => `${name} gets no final notice this time.`,
    other: (name) => `${name} does not get this letter.`,
    'first-letter': (name) =>
      `Unlisted does not write to ${name} from then on. The company keeps whatever details it holds.`,
  } as Record<LetterKind, (name: string) => string>,
  asideShort: {
    answer: (name) => `${name} gets no answer.`,
    reminder: (name) => `${name} gets no reminder until you undo that.`,
    'final-notice': (name) => `${name} gets no final notice this time.`,
    other: (name) => `${name} does not get this letter.`,
    'first-letter': (name) => `Unlisted does not write to ${name} from now on.`,
  } as Record<LetterKind, (name: string) => string>,
  asideTitle: (what: string) => `Set aside ${what}?`,
  notFinal: 'Nothing is final yet: you can put it back until you press Send.',
  yesAside: 'Set aside',
  saidAside: (name: string, left: number) =>
    `${name} is set aside. ${letters(left)} ${left === 1 ? 'goes' : 'go'}.`,
  saidBack: (name: string, left: number) =>
    `${name} is back in. ${letters(left)} ${left === 1 ? 'goes' : 'go'}.`,

  // The last question before they go
  sendTitle: (count: number, name: string) => `Send ${letters(count)} in ${name}’s name?`,
  whatGoes: 'What goes',
  goes: (kinds: string, count: number, email: string) =>
    `${kinds}, to ${companies(count)}, from ${email}.`,
  and: ' and ',
  whoLearns: 'Who learns something new',
  firstTimeMore: (count: number) =>
    `${count === 1 ? 'It' : 'Some of them'} may have had no details until now.`,
  whatAside: 'What you set aside',
  moreAside: (count: number) =>
    `${letters(count)} more ${count === 1 ? 'is' : 'are'} set aside too.`,
  toNewAddress: (name: string, address: string) =>
    `The request went to ${name} before. This letter goes to their new address, ${address}.`,
  moreNewAddresses: (count: number) =>
    `${letters(count)} more ${count === 1 ? 'goes' : 'go'} to the new address of a company to which the request went before.`,
  perhapsTwice: 'Perhaps twice',
  twice: (name: string, day: string | undefined) =>
    `The same text went to ${name} ${day === undefined ? 'before' : `on ${day}`}.`,
  twiceCounted: (name: string, day: string | undefined) =>
    `The same text counts as sent to ${name} ${day === undefined ? 'already' : `since ${day}`}, and nobody knows whether it went.`,
  sentByHand: (name: string) =>
    `Somebody said that they sent the letter to ${name} themselves. You are asked about it once more.`,
  notAside: 'What was not set aside',
  goesAnyway: (name: string) =>
    `${name} was to be set aside, and that did not work. If you send now, the letter goes.`,
  moreNotAside: (count: number) => `The same is true for ${letters(count)} more.`,
  haveAnswered: 'Who has answered',
  hasAnswered: (name: string, day: string) => `${name} did answer, on ${day}.`,
  moreAnswered: (count: number) => `So did ${String(count)} more.`,
  stillFits: (count: number) =>
    count === 1
      ? 'Read the answer, and check whether the reminder is still right.'
      : 'Read the answers, and check whether the reminders are still right.',
  waits: 'What waits',
  notCoveredToo: (count: number) =>
    count === 1
      ? '1 more letter waits for a company that the removal tool has no checked way to reach. You approve it too, for this send only: it goes if the tool gets a way before then. If not, it stays here, and does not go later without another approval.'
      : `${String(count)} more letters wait for companies that the removal tool has no checked way to reach. You approve them too, for this send only: they go if it gets a way before then. If not, they stay here, and none goes later without another approval.`,
  noWayBack: 'No way back',
  noWayBackText: 'Once sending starts, nobody can stop it, and no letter can be called back.',
  yesSend: (count: number, to: number) => `Send ${letters(count)} to ${companies(to)}`,

  allTheSame: 'Send all the same…',
  allTheSameTitle: 'Send all the same?',
  cost: 'What it can cost',
  costAll: (followUps: number, hasFirst: boolean) => {
    if (hasFirst && followUps === 0) {
      return 'If the mail server refuses everybody, one first letter is lost for good.';
    }
    const what =
      followUps === 1
        ? 'the 1 answer or reminder that waits'
        : `up to ${String(followUps)} answers and reminders that wait`;
    return hasFirst
      ? `If the mail server refuses everybody, one first letter and ${what} can be lost for good.`
      : `If the mail server refuses everybody, ${what} can be lost for good.`;
  },
  costFirst:
    'If only the first companies are really gone, one of those letters is lost, and sending stops again. Then you can press once more.',
  onlyNow: 'This is for this one time. The next time the mail server is asked first again.',

  // One that somebody said went
  arriveTwice: (what: string) => `Send ${what} again?`,
  arriveTwiceText: (name: string) =>
    `Somebody has said that this letter went. If it goes now, ${name} may get it twice.`,
  arriveTwiceCounted: (name: string) =>
    `This letter counts as sent already, and nobody knows whether it went. If it goes now, ${name} may get it twice.`,
  arriveTwiceByHand: (name: string) =>
    `Somebody has said that they sent this letter themselves. If it goes now, ${name} may get it twice.`,
  ifYouSentIt: 'If you sent it, go back, open it, and press “I sent it” beside the letter.',
  arriveTwiceNo: 'If you leave it out:',
  thenOthers: (count: number) =>
    `This is the last question. As soon as you answer it, the other ${count === 1 ? 'letter goes' : `${String(count)} letters go`}.`,
  noTwiceOthers: (count: number) =>
    `Leave it out, and send the other ${count === 1 ? 'one' : String(count)}`,
  yesTwice: 'Send it, even if it arrives twice',
  noTwice: 'Leave it out',
  ofSeveral: (at: number, count: number) => `Question ${String(at)} of ${String(count)}.`,

  // When it did not go
  nothingSent: 'Nothing was sent',
  isOnItsWay:
    'Your press is on its way already, so letters can go. This page shows what comes of it.',
  notKnownSent: 'Unlisted does not know whether sending has begun',
  notKnownSentText: 'Open this page again in a moment before you press anything.',
  loadAgain: 'Look again',
  changedTitle: 'Nothing was sent, because something changed',
  changedOne: (what: string) =>
    `A new letter was written while you were looking, or it says something else now: ${what}. Read it, then press Send again.`,
  changedSome: (count: number) =>
    `${letters(count)} are new or say something else now. They are marked in the list. Read them, then press Send again.`,
  changedUndone: (what: string) =>
    `This letter was set aside or sent by somebody, and that did not work: ${what}. So it still waits. Look at it, then press Send again.`,
  changedSomeUndone: (count: number) =>
    `${letters(count)} still wait, because setting them aside or noting that somebody sent them did not work. They are marked in the list. Look at them, then press Send again.`,
  changedAside: (what: string) =>
    `One that you set aside says something else now: ${what}. It is still set aside.`,
  changedSomeAside: (count: number) =>
    `${letters(count)} that you set aside say something else now. They are still set aside.`,
  thenAgain: 'Look at what is here, then press Send again.',
  changedElse:
    'A letter is not there any more, or the details, the agreement or the mailbox are not the same. This page shows it as it is now. Look at it, then press Send again.',

  // While they go
  wasOnItsWay:
    'These letters were on their way already when you pressed Send, so your press sent nothing. Somebody pressed before you, perhaps in another window, and these can be others than the ones you chose.',
  sending: (count: number) => `Sending ${letters(count)}`,
  /** They were approved too, and could not go because of the limit of the day. */
  forAnotherDay: (count: number) =>
    `${letters(count)} ${count === 1 ? 'waits' : 'wait'} for another day, and for another press on Send, because only so many can go in one day.`,
  progress: 'Letters that have gone',
  haveGone: (went: number, of: number) => `${String(went)} of ${String(of)} have gone`,
  went: 'Went',
  notYet: 'Not yet',
  leave: 'You can leave this page',
  takes: (seconds: number) =>
    `The rest takes about ${seconds > 90 ? `${String(Math.round(seconds / 60))} minutes` : seconds > 45 ? 'a minute' : `${String(seconds)} seconds`}.`,
  goOn: 'They go on when you close the page. Nobody can stop them now.',
  ifWrong:
    'If something goes wrong, sending stops, and nothing is tried again before you have decided.',
  noConnection:
    'Unlisted does not answer right now. The letters may still be going, and this page looks again.',
  /** Without an answer, nobody knows whether they still go. */
  leaveNoConnection: 'Closing the page changes nothing, and nobody can stop the letters now.',
  aboutSending: 'About the sending',

  // What came of them
  each: 'What happened to each',
  whatHappened: 'What happened, and what now',
  allWent: (count: number) => (count === 1 ? 'The letter went' : `All ${letters(count)} went`),
  /** Beside "3 of 12", the other 9 would sound as if they had not gone. */
  wentAndOpen: (went: number, open: number) =>
    `${letters(went)} went, and nobody knows about ${String(open)}`,
  someWent: (went: number, of: number) => `${String(went)} of ${letters(of)} went`,
  onlyWent: (count: number) => `${letters(count)} went`,
  noneWent: 'No letter went',
  notSaid: 'Nobody knows whether they went',
  /** While the folder cannot be read. Some of them may have gone for certain, so nobody may call them unknown. */
  notReadable: 'What went cannot be read right now',
  wentAndNotReadable: (went: number, others: number) =>
    `${letters(went)} went, and about ${String(others)} it cannot be read right now`,
  group: {
    open: 'Nobody knows',
    notReadable: 'Cannot be read right now',
    toTell: 'Being noted, as somebody said',
    notDelivered: 'Not delivered',
    refused: 'Not taken, still waits',
    stillWait: 'Still wait',
    counted: 'Counted as sent',
    went: 'Went',
    setAside: 'Set aside',
  },
  wentTitle: (count: number) => (count === 1 ? 'It went' : 'All of them went'),
  wentLead: (count: number) =>
    count === 1
      ? 'The mail server took the letter. Now the company has time to answer.'
      : 'The mail server took every letter. Now the companies have time to answer.',
  next: 'What comes next',
  nextText: {
    reminder: 'a reminder is written for you to check, if they have not answered by then.',
    'final-notice': 'a final notice is written for you to check, if no result has come by then.',
    complain: 'you can complain, if no result has come by then.',
  } satisfies Record<NonNullable<RequestLine['next']>['what'], string>,
  forCompanies: (count: number, what: string) => `${companies(count)}: ${what}`,
  didNotGo: (count: number) => `${inWords(count)} ${count === 1 ? 'letter' : 'letters'} did not go`,
  othersWent: (count: number) =>
    count === 0
      ? 'Nothing is sent again by itself.'
      : `The other ${count === 1 ? 'one' : String(count)} went. Nothing is sent again by itself.`,
  /** `isSure`: each letter of which nobody knows that it went is known not to have gone. */
  theseWent: (count: number, isSure: boolean) =>
    [
      ...(count === 0 && !isSure ? [] : [`${count === 0 ? 'No letter' : letters(count)} went.`]),
      'Nothing is sent again by itself.',
    ].join(' '),
  asSaid: (count: number) =>
    `Of ${letters(count)}, somebody said that ${count === 1 ? 'it' : 'they'} went.`,
  /** The limit of that day is not stored, so this does not say that it was the reason. */
  hadNoTurn: (count: number) =>
    `${letters(count)} ${count === 1 ? 'was not sent yet and still waits' : 'were not sent yet and still wait'}, for another press on Send. Only so many can go in one day.`,
  onlyCounted: (count: number) =>
    count === 1
      ? '1 counts as sent, because somebody said so, and the company may never have got it.'
      : `${String(count)} count as sent, because somebody said so, and the companies may never have got them.`,
  beingNoted: (count: number) =>
    `What somebody said about ${count === 1 ? 'one' : String(count)} is still being noted.`,
  elsewhere: (count: number) =>
    count === 1
      ? '1 letter did not go with these, and does not wait any more: it was sent by hand, set aside or taken out.'
      : `${letters(count)} did not go with these, and do not wait any more: they were sent by hand, set aside or taken out.`,
  notNamed: (count: number) =>
    `Not in this list: ${letters(count)} that did not go and ${count === 1 ? 'does' : 'do'} not wait any more.`,
  someWait: (count: number) => `${wait(count)}.`,
  notAgain: 'Nothing is sent again by itself.',
  soNone: 'So nothing went.',
  halfway: 'Sending stopped halfway',
  /** `isSure` as for `theseWent`. `isReadable`: whether the folder of the person can be read. */
  sums: (went: number, waits: number, open: number, isSure: boolean, isReadable: boolean) =>
    went === 0 && !isSure
      ? [
          ...(open === 0
            ? []
            : [
                isReadable
                  ? `Nobody knows whether ${letters(open)} went.`
                  : `Whether ${letters(open)} went cannot be read right now.`,
              ]),
          ...(waits === 0 ? [] : [`${wait(waits)}.`]),
        ].join(' ')
      : [
          `${went === 0 ? 'No letter' : letters(went)} went${waits === 0 ? '.' : ` and ${wait(waits)}.`}`,
          ...(open === 0
            ? []
            : [
                isReadable
                  ? `For ${open === 1 ? 'one' : String(open)}, nobody knows.`
                  : `For ${open === 1 ? 'one' : String(open)}, it cannot be read right now.`,
              ]),
        ].join(' '),
  nothingWent: 'Nothing went, and every letter still waits',
  soNothing: (count: number) => `So nothing went. ${these(count)}.`,
  nothingLead: (count: number) => `${these(count)}. Nothing is sent again by itself.`,
  aboutStop: 'What to do',

  notDeliveredTitle: (name: string) => `${name}: the address does not work`,
  notDeliveredText:
    'The mail server refused it, so the letter was not delivered. Unlisted does not write to this address again. Maybe the company has a form.',
  doubtfulTitle: (name: string) => `${name}: the letter was not delivered`,
  doubtfulText:
    'The mail server refused it. The address may well be right all the same, because the mail server refused others too. Look at your mailbox before you send the rest.',
  seeCompany: 'See the company',
  refusedTitle: (name: string) => `${name}: the mail server did not take the letter`,
  refusedText:
    'It still waits, and is tried last the next time you send. If this happens each time, send it yourself or set it aside.',
  refusedMany: (count: number) => `The mail server did not take ${letters(count)}`,
  refusedManyText:
    'They still wait, and stand in the list under “Not taken, still waits”. If this happens each time, send them yourself or set them aside.',
  askedMany: (count: number) =>
    count === 1
      ? 'The mail server refuses 1 company'
      : `The mail server refuses ${String(count)} companies`,
  askedManyText:
    'It was asked about them before anything went. Their letters still wait. If these companies are really gone, set their letters aside, and the others can go. Unlisted leaves these companies out then.',
  someGoAgain: (names: string, count: number) =>
    `The ${count === 1 ? 'letter' : 'letters'} to ${names} ${count === 1 ? 'goes' : 'go'} again to a new address, and cannot be set aside.`,
  seeLetter: 'See the letter',
  asideAll: (count: number) => (count === 1 ? 'Set it aside…' : `Set all ${String(count)} aside…`),
  asideAllTitle: (count: number) => `Set aside ${letters(count)}?`,
  asideAllText: 'This is done at once, and cannot be taken back here.',
  asideAllYes: (count: number) => `Set aside ${letters(count)}`,
  settingAside: 'Setting them aside',
  settingOneAside: 'Setting it aside',
  asideAllDone: 'They are set aside.',
  asideStayed: (names: string) =>
    `These say something else now, so they were not set aside: ${names}. Look at them once more.`,
  asideNotOneYet: 'It was not set aside',
  asideNot: 'They were not set aside',
  tryLater: 'Try again in a moment.',

  didItGo: (what: string) => `Did ${what} go?`,
  didItGoText: (count: number) =>
    `Sending stopped before Unlisted could note whether ${count === 1 ? 'it' : 'they'} went.`,
  didItGoNoAnswer: 'The mail server stopped answering in the middle of it.',
  lookIntoSent: 'Look into the folder “Sent” of your mailbox.',
  ifThere:
    'If the letter is there, it went. If you send it again although it went, the company gets it twice.',
  /** `at`: when sending began. */
  itWasToGo: ({ to, subject }: Findable, at: string | undefined) =>
    [
      to === undefined
        ? 'Its address cannot be read any more.'
        : `It was to go to ${to}${subject === undefined ? '' : ` with the subject “${subject}”`}.`,
      ...(at === undefined ? [] : [`Sending began ${at}.`]),
    ].join(' '),
  itCannot: 'By what Unlisted has noted, it cannot have gone.',
  itWentAfterAll: 'Did it go all the same?',
  itWent: 'It went',
  itDidNot: 'It did not go',
  cannotTell: 'I cannot tell',
  thenWhat: 'You cannot tell whether it went, so choose what counts. Nothing goes before that.',
  sendAgain: 'Send it again',
  sendAgainText: 'It waits with the others, and the company may get it twice.',
  countAsSent: 'Count it as sent',
  countAsSentText: 'It does not go again, and the company may never have got it.',
  noted: {
    went: (name: string) => `Noted: the letter to ${name} went.`,
    'did-not-go': (name: string) =>
      `Noted: the letter to ${name} did not go. It waits with the others.`,
    'cannot-tell': (name: string) => `Noted: nobody can tell about the letter to ${name}.`,
    'send-again': (name: string) =>
      `Noted: the letter to ${name} waits with the others, and may arrive twice.`,
    'count-as-sent': (name: string) => `Noted: the letter to ${name} counts as sent.`,
    'close-anyway': (name: string) =>
      `Noted: the question about ${name} is closed. The letter comes up again to check.`,
  },
  notNoted: 'Your answer was not noted',
  maybeNoted: 'Unlisted did not say whether your answer was noted',
  maybeNotedNow: 'What you see now is up to date, so look at it before you answer once more.',
  maybeNotedLater: 'Answer once more when there is a connection again. No answer counts twice.',
  onlyOwnerSays: 'Only whoever added this person can say so.',

  // Several at once
  whichWent: 'Which of these are in the folder “Sent” of your mailbox?',
  /** For somebody who cannot answer. */
  didTheyGo: (count: number) => `Did these ${String(count)} letters go?`,
  /** `most`: undefined when nobody can tell. */
  atMost: (most: number | undefined, count: number) =>
    most === undefined
      ? 'Unlisted cannot tell how many of them can have gone.'
      : `${canHaveGone(most, count)}${most === 0 ? ' Look all the same.' : ''}`,
  tickThose: (since: string | undefined) =>
    `Look there${since === undefined ? '' : ` at the letters from ${since} or later`}, and tick each one that you find. With one press, Unlisted notes that those went and the others did not.`,
  inOrder:
    'They stand here in the order in which they were to go. Most mailboxes show the newest first, so there it is the other way round.',
  /** `company` got a letter for certain with the same send. */
  noCopies: (company: string | undefined, count: number) =>
    [
      `Some mail providers keep no copy there of letters that a program sends, so ${count === 1 ? 'it' : 'one'} can have gone although it is not there.`,
      company === undefined
        ? 'If no letter from Unlisted is there at all, the folder cannot tell you.'
        : `If the letter to ${company}, which went for certain, is not there either, the folder cannot tell you.`,
      count === 1 ? 'Then say that you cannot tell.' : 'Then say that you are not sure.',
    ].join(' '),
  findIt: (kind: string, { to, subject }: Findable) =>
    to === undefined && subject === undefined
      ? `${kind}. Its address and subject cannot be read any more.`
      : [
          `${kind}${to === undefined ? '' : ` to ${to}`}.`,
          ...(subject === undefined ? [] : [`Subject: ${subject}`]),
        ].join(' '),
  someUnsure: 'I am not sure about some of them',
  othersUnsure: 'I am not sure about the others',
  notSureAbout: (company: string) => `Not sure about ${company}`,
  whenUnsure:
    'A letter that you are not sure about goes nowhere by itself. You choose next what counts for it, and no other letter goes before that.',
  noneWentAsk: 'None of them went…',
  noteThem: (went: number, not: number, unsure: number) =>
    `Note: ${[
      ...(went === 0 ? [] : [`${String(went)} went`]),
      ...(not === 0 ? [] : [`${String(not)} did not go`]),
      ...(unsure === 0 ? [] : [`${String(unsure)} not sure`]),
    ].join(', ')}`,
  notedThem: (went: number, not: number, unsure: number) => {
    const waits = not === 1 ? 'did not go and waits' : 'did not go and wait';
    const all = [
      ...(went === 0 ? [] : [`${letters(went)} went`]),
      ...(not === 0 ? [] : [`${went === 0 ? letters(not) : String(not)} ${waits} with the others`]),
      ...(unsure === 0 ? [] : [`you are not sure about ${String(unsure)}`]),
    ];
    return `Noted: ${[all.slice(0, -1).join(', '), ...all.slice(-1)].filter((part) => part !== '').join(', and ')}.`;
  },
  lookAgain: 'Look again',
  noneWentTitle: (isUnsure: boolean) =>
    isUnsure ? 'None of the others went?' : 'None of them went?',
  noneWentYes: (isUnsure: boolean) => (isUnsure ? 'None of the others went' : 'None of them went'),
  noneWentText: (count: number) =>
    count === 1
      ? 'It waits with the others, and goes when somebody presses Send the next time and says yes. If it went after all, the company gets it twice.'
      : 'They wait with the others, and go when somebody presses Send the next time and says yes. If one of them went after all, the company gets it twice.',
  /** `company` as for `noCopies`. */
  noneWentNoCopies: (company: string | undefined) =>
    `If ${company === undefined ? 'there is no letter from Unlisted in the folder “Sent” at all' : `the letter to ${company}, which went for certain, is not in the folder “Sent” either`}, look again and say that you are not sure. Your mail provider may keep no copies there.`,
  moreThanCan: (count: number) => `Did ${String(count)} of them go?`,
  moreThanCanText: (most: number) =>
    most === 0
      ? 'By what Unlisted has noted, none of them can have gone.'
      : `By what Unlisted has noted, at most ${String(most)} of them can have gone.`,
  maybeEarlier:
    'You may see an earlier letter to the same company, so look at the day and the time. If you are sure, your answer counts.',

  // Several of which somebody cannot tell
  whichAgain: 'Which of these should go again?',
  /** For somebody who cannot answer. */
  shouldGoAgain: (count: number) => `Should these ${String(count)} letters go again?`,
  nobodyCanTell: (count: number) =>
    `Nobody can tell whether these ${String(count)} letters went, so somebody has to choose what counts.`,
  canHaveGone,
  tickAgain:
    'Tick those that should go again. They wait for the next send, which needs a yes as always, and may arrive twice. The others count as sent: they do not go again, and the companies may never have got them.',
  mostLikelyFirst:
    'They stand here in the order in which they were to go, so the first ones are the most likely to have gone.',
  canLeave:
    'You can leave this page without an answer. Until there is one, no letter goes for this person.',
  noneUntilSaid: 'Until there is an answer, no letter goes for this person.',
  tickAll: 'Tick all',
  untickAll: 'Untick all',
  /** On the button that asks, and after "Note: " on the one that says yes. */
  againAndCounted: (again: number, counted: number) =>
    again === 0
      ? `${allOf(counted)} count as sent`
      : counted === 0
        ? `${allOf(again)} go again`
        : `${goAgain(again)}, ${countAsSent(counted)}`,
  noteIt: (what: string) => `Note: ${what.charAt(0).toLowerCase()}${what.slice(1)}`,
  againTitle: (again: number, counted: number) =>
    again === 0
      ? 'None of them goes again?'
      : counted === 0
        ? `${allOf(again)} go again?`
        : `${goAgain(again)}, and ${String(counted)} ${counted === 1 ? 'does' : 'do'} not?`,
  theseAgain: (again: number, isAll: boolean) =>
    again === 0
      ? 'No letter goes again, so none arrives twice.'
      : again === 1
        ? '1 letter waits with the others. It goes when somebody presses Send the next time and says yes, and it may arrive twice.'
        : `${isAll ? `${allOf(again)} letters` : letters(again)} wait with the others. They go when somebody presses Send the next time and says yes, and they may arrive twice.`,
  theseCount: (counted: number, isAll: boolean) =>
    counted === 0
      ? 'No letter counts as sent.'
      : counted === 1
        ? '1 letter counts as sent. It does not go again, and the company may never have got it.'
        : `${isAll ? `${allOf(counted)} letters` : letters(counted)} count as sent. They do not go again, and the companies may never have got them.`,
  /** So many of those that count as sent cannot have gone. Only when that is known, and more than none. */
  neverWent: (least: number, counted: number) =>
    counted === 1
      ? 'By what Unlisted has noted, it never went.'
      : least === counted
        ? `By what Unlisted has noted, none of these ${String(counted)} ever went.`
        : `By what Unlisted has noted, at least ${String(least)} of these ${String(counted)} never went.`,
  nothingNow: 'Nothing goes now. This answer cannot be taken back here.',
  chooseAgain: 'Choose again',
  notedAgain: (again: number, counted: number) => {
    const waits = `${letters(again)} ${again === 1 ? 'waits' : 'wait'} with the others`;
    if (counted === 0) return `Noted: ${waits}, and may arrive twice.`;
    if (again === 0) {
      return `Noted: ${letters(counted)} ${counted === 1 ? 'counts' : 'count'} as sent, and none goes again.`;
    }
    return `Noted: ${waits} and may arrive twice, and ${countAsSent(counted)}.`;
  },

  // The folder of the person cannot be read
  cannotRead: 'The folder of this person cannot be read right now',
  cannotReadText: (count: number) =>
    count === 1
      ? 'This letter may have gone for certain, and only that folder says so. So Unlisted does not ask about it, and takes no answer, until the folder can be read again.'
      : `Some of these ${String(count)} letters may have gone for certain, and only that folder says which. So Unlisted does not ask about them, and takes no answer, until the folder can be read again.`,
  cannotReadWait:
    'This page looks again by itself. Until then, no letter goes for this person. If it stays like this, ask your admin.',

  telling: (name: string, isCounted: boolean) => `Noting that ${itsLetter(name, isCounted)}`,
  tellingMany: (went: number, counted: number) =>
    counted === 0
      ? `Noting that ${letters(went)} went`
      : went === 0
        ? `Noting that ${letters(counted)} count as sent`
        : `Noting that ${letters(went)} went, and ${countAsSent(counted)}`,
  tellingText: 'This takes a moment. Nothing else goes before it is done.',
  notTold: (name: string, isCounted: boolean) =>
    `Unlisted could not note that ${itsLetter(name, isCounted)}`,
  notToldText:
    'Nothing else goes before that. Try it again. If it fails each time, you can close the question: the letter then comes up again to check, and could arrive twice.',
  tryAgain: 'Try again',
  closeAnyway: 'Close the question',

  restWaits: (count: number, isAll: boolean) =>
    count === 1 ? '1 letter waits' : `${isAll ? 'All' : 'The other'} ${String(count)} wait`,
  restText: 'Nothing is sent again by itself.',
  restLater:
    'Nothing is sent again by itself. Try again when your mail works, in an hour for example.',
  restNoTurn: (count: number) => `Nothing happened to ${count === 1 ? 'it' : 'them'}.`,
  /** For who can send them: by what is left of the day on which somebody reads this. */
  restNotToday: 'No more can go today, so look again on another day.',
  restNow: 'Look again, then press Send once more.',
  toWaiting: (count: number) =>
    `Check the ${count === 1 ? '1 letter that waits' : `${String(count)} letters that wait`}`,
  passwordAgain: 'Enter the password again',
  backToLetters: 'Back to the letters',
  nextThing: (what: string) => `Next: ${what}`,

  // Why it stopped
  stop: {
    'wrong-password': {
      title: 'Your mailbox did not accept the password',
      text: 'This happens when the password was changed, or when an app password was taken back. Enter a new one, test it, and send again.',
      way: 'mailbox',
    },
    'sender-refused': {
      title: 'The mail server does not let you send',
      text: 'It refuses you, or this address of yours, and not the companies. It stays like that until something changes at your mail provider. Ask there, or look at the settings of the mailbox. You can also send all the same.',
      way: 'all-the-same',
    },
    'sender-not-checked': {
      title: 'Unlisted cannot tell whether the mail server takes your letters',
      text: 'It was asked before anything went, and gave no clear answer. That is no refusal. Try again later, or send all the same.',
      way: 'all-the-same',
    },
    'addresses-refused': {
      title: 'The mail server refused one company after the other',
      text: 'More often than not, it does not accept your own address, or refuses everyone. It can also be that these companies are really gone. Look into your mailbox first. You can also send all the same.',
      way: 'all-the-same',
    },
    'server-unreachable': {
      title: 'The mail server stopped answering',
      text: 'It may be down, or the connection is gone. Try again when your mail works, in an hour for example.',
      way: 'mailbox',
    },
    'server-not-usable': {
      title: 'Unlisted cannot use this mail server',
      text: 'If it worked before, try again later. If this stays so, its name is not known, or an admin has to allow it: look at the settings of the mailbox, or ask your admin.',
      way: 'mailbox',
    },
    'bad-certificate': {
      title: 'The mail server could not prove that it is the right one',
      text: 'So nothing more was given to it. Look at the settings of the mailbox, or ask your admin.',
      way: 'mailbox',
    },
    'sending-limit': {
      title: 'Your mail provider takes no more letters for now',
      text: 'Most providers have a limit for each day. Send the rest tomorrow.',
    },
    'refused-for-now': {
      title: 'The mail server does not take letters for now',
      text: 'It named no reason that Unlisted knows. Try again in some hours. If it stops at the same letter again, set that one aside or send it yourself.',
    },
    'address-not-supported': {
      title: 'The mail server cannot send to an address like this',
      text: 'It does not know the special signs in it. If it is the address of a company, set that letter aside or send it yourself. If it is your own, use another address.',
    },
    busy: {
      title: 'Unlisted was at work for this person already',
      text: 'So nothing more was tried. Try again in some minutes.',
    },
    'disk-full': {
      title: 'There is no room left to note what goes',
      text: 'Without that, a letter could go twice, so nothing more was tried. Tell your admin.',
    },
    'letters-changed': {
      title: 'The letters were not the ones that you approved',
      text: SOMETHING_CHANGED,
    },
    'record-put-back': {
      title: 'The requests could not be read after the look into the mailbox',
      text: 'They are as they were before. Tell your admin.',
    },
    'no-consent': NO_CONSENT,
    'consent-changed': NO_CONSENT,
    'not-chosen': {
      title: 'A letter is for a company that is not chosen any more',
      text: 'Unlisted cannot say which one it is, and can take such letters out. It writes no new ones then. Look at what is left before you send.',
      way: 'take-out',
    },
    'mailbox-not-read': {
      title: 'The mailbox could not be read to the end',
      text: 'Try again later.',
    },
    interrupted: {
      title: 'Sending was interrupted',
      text: 'The mail server refused several letters in a row, or something else stopped it. The letters that had no turn get theirs when you send again.',
    },
    'used-up': {
      title: 'This approval was used already',
      text: SOMETHING_CHANGED,
    },
    damaged: {
      title: 'What was stored of your approval cannot be read',
      text: SOMETHING_CHANGED,
    },
    'no-such-person': {
      title: 'This person is not there any more',
      text: 'Go back to the start page.',
    },
    'not-allowed': {
      title: 'Whoever approved the letters was not allowed to send any more at that moment',
      text: 'Whoever added this person has to approve them again.',
    },
    'details-changed': {
      title: 'The details changed after the letters were approved',
      text: SOMETHING_CHANGED,
    },
    'folder-behind': {
      title: 'The newest details are not in the letters yet',
      text: 'Go back to the letters. The page says whether Unlisted is putting them in, or has a button for it. Then read the letters again, and press Send once more.',
    },
    'mailbox-changed': {
      title: 'The mailbox changed after the letters were approved',
      text: SOMETHING_CHANGED,
    },
    'list-changed': {
      title: 'The list of letters changed after they were approved',
      text: SOMETHING_CHANGED,
    },
    'letters-differ': {
      title: 'A letter is another one now than when it was approved',
      text: SOMETHING_CHANGED,
    },
    'open-question': {
      title: 'Nobody has said yet what became of an earlier letter',
      text: 'Say first whether it went. Then look at the letters again, and press Send once more.',
    },
    'look-failed': {
      title: 'The last look for replies has not got to its end',
      text: 'So a company may have answered, and a reminder would be wrong. Set the reminders aside, and the other letters can go.',
    },
    'unknown-place': {
      title: 'This version of Unlisted does not know the place in the details',
      text: 'So nothing went. Ask whoever runs Unlisted to run the newer version again, or choose another place in the details.',
    },
    'unknown-law': {
      title: 'A letter was written with a newer version of Unlisted',
      text: 'This version does not know the law in it, so nothing went: that letter could have gone twice. Ask whoever runs Unlisted to run the newer version again. Choosing another place in the details does not help.',
    },
    'not-set-aside': {
      title: 'A letter could not be set aside',
      text: 'So nothing went, because it could have gone with the others. Try again. If this happens each time, tell your admin.',
    },
    'answer-said': {
      title: 'Somebody has said what an answer of one of these companies means',
      text: 'They did that after the letters were approved. Look at the letters again, then press Send once more.',
    },
    'daily-limit': {
      title: 'The most for one day has gone already',
      text: 'The letters wait for another day, and for another press on Send.',
    },
    'time-limit': {
      title: 'There were too many letters for one time',
      text: 'The time for one send was over. Press Send again for the rest.',
    },
    'cut-off': {
      title: 'Unlisted was stopped in the middle of its work',
      text: 'For example, it was restarted or the power was cut.',
    },
  } satisfies Record<SendStop, StopText>,
  /** In place of `addresses-refused`. */
  tookAnother: {
    title: 'The mail server refused one company after the other',
    text: 'It took another company when it was asked, so your own address is most likely right. These companies may really be gone. You can also send all the same.',
    way: 'all-the-same',
  } satisfies StopText as StopText,
  stopUnknown: {
    title: 'Sending stopped',
    text: 'This page does not know the reason. Load it again, or ask your admin.',
  },
} as const;

/** A newer server can have a reason that this page does not know. */
export const whyNot = (why: WhyNotSend): string => {
  const known: Readonly<Record<string, string>> = texts.why;
  return known[why] ?? texts.whyUnknown;
};
