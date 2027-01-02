import {
  isDecline,
  type CanSayMeaning,
  type MeaningWord,
  type NamedLetter,
  type RequestAnswer,
  type SaidAnswer,
  type WhyNoAnswer,
} from '@unlisted/core';
import { longDay } from '../time/dates.js';

type LetterKind = NamedLetter['kind'];

/** What somebody is told before they say what an answer means, and after it. */
export const texts = {
  title: 'What do they mean?',
  lead: 'Unlisted cannot tell. Read it, and press what fits. It counts for this answer only, and you can change it.',
  leadWithoutText: (day: string, mailbox: string) =>
    `Unlisted cannot tell, and has no text of it. Look for their answer of ${day} in ${mailbox}, and press what fits that one. It counts for that answer only, and you can change it.`,
  word: {
    deleted: () => 'They say it is deleted',
    nothing: (whom) => `They say they have nothing about ${whom}`,
    details: () => 'They want an ID or more details',
    refused: () => 'They refuse',
    'not-sure': () => 'I am not sure',
  } satisfies Record<MeaningWord, (whom: string) => string>,
  me: 'me',
  /** After "You said:". */
  said: {
    deleted: 'they say it is deleted',
    nothing: 'they say they have nothing',
    details: 'they want an ID or more details',
    refused: 'they refuse',
    'not-sure': 'nobody can be sure what they mean',
  } satisfies Record<MeaningWord, string>,
  saidOn: (who: string, day: string | undefined, what: string) =>
    `${who} said${day === undefined ? '' : ` on ${day}`}: ${what}`,
  saidRefused: (who: string) => `${who} said that they refuse.`,
  who: { you: 'You', somebody: 'Somebody', deleted: 'Somebody' } satisfies Record<
    SaidAnswer['by']['is'],
    string
  >,
  notTheirWord: 'It is not the word of the company, and Unlisted cannot check it.',

  // What each button does
  takenOut: (letters: string, count: number) =>
    count === 1
      ? `${letters} that waits is taken out, and does not come back by itself.`
      : `${letters} that wait are taken out, and do not come back by themselves.`,
  nothingMore: 'No reminder and no other letter goes to them, unless they write again.',
  noReminder: 'No reminder goes to them.',
  canComplain: 'You can complain, if you like.',
  writes: (check: string) =>
    `Unlisted writes one answer that declines. It waits for ${check} before it goes.`,
  insteadOfReminder: (check: string) =>
    `The reminder that waits is taken out for it. Another one can come later, and waits for ${check} too.`,
  isWritten: (check: string) =>
    `An answer that declines is written. It waits for ${check} before it goes.`,
  notWritten: 'No answer that declines is written.',
  noAnswer: {
    'nothing-goes': (mailbox) =>
      `The removal tool writes nothing more to this company, so Unlisted writes no answer, and this is only noted. You can answer them from ${mailbox}.`,
    'went-before': () =>
      'An answer that declines went to them already, or counts as sent. Unlisted writes it only once, so this is only noted.',
    'another-waits': (_, letters, count) =>
      `${letters} that ${count === 1 ? 'waits has' : 'wait have'} to go or be set aside, before Unlisted can write an answer that declines. So this is only noted.`,
    'not-by-mail': (mailbox) =>
      `This request did not go by mail, so Unlisted writes no answer, and this is only noted. You can answer them from ${mailbox}.`,
    'no-address': (mailbox) =>
      `Unlisted knows no address of theirs that works, so it writes no answer, and this is only noted. You can answer them from ${mailbox}.`,
  } satisfies Record<WhyNoAnswer, (mailbox: string, letters: string, count: number) => string>,
  declineOut: 'The answer that declines is taken out, and does not come back by itself.',
  cannotCallBack: 'What went to them cannot be taken back.',
  takenBack: 'What you said is taken back.',
  takenBackOther: (who: string) => `What ${who} said is taken back.`,
  forElse: (mailbox: string, staysOpen: boolean) =>
    `For anything else, such as a receipt. ${staysOpen ? 'The request stays open. ' : ''}If they want something, answer them from ${mailbox}.`,
  reminder: {
    usual: 'The reminder comes as usual.',
    stays: (check: string) => `The reminder that waits stays here, and goes only after ${check}.`,
    again: (check: string) =>
      `The next reminder that is due comes again, and waits for ${check} before it goes.`,
    wasOne: 'No other reminder comes, because there was one.',
    leftOut: 'No reminder goes, because it was set aside.',
    damaged: 'No reminder goes, because what is stored about that is damaged.',
    nothingGoes: 'No reminder goes, because the removal tool writes nothing more to this company.',
    earlier: 'No reminder goes, because of what was said about an earlier answer.',
  },
  yourCheck: 'your check',
  checkOf: (name: string) => `the check of whoever added ${name}`,
  letter: {
    'first-letter': 'the first letter',
    answer: 'the answer',
    reminder: 'the reminder',
    'final-notice': 'the final notice',
    other: 'the letter',
  } satisfies Record<LetterKind, string>,
  and: (some: string, last: string) => `${some} and ${last}`,

  // Once it is said
  change: 'Change that',
  leave: 'Leave it as it is',
  write: 'Have it written',
  noting: 'Noting it…',
  noted: 'Your word is noted',
  seeingTo: 'It is noted. Unlisted is seeing to the letter.',
  tooEarly: 'Your second press came too early, and was not sent.',
  tooEarlyText: 'If you want to say something else than the first time, press again.',
  looking:
    'Unlisted is looking whether somebody has said what it means since you opened this page. Until it knows, nobody can say it here.',

  // Who can
  onlyOwner: (letters: string, count: number, name: string) =>
    `${letters} to this company ${count === 1 ? 'waits. While it does' : 'wait. While they do'}, only whoever added ${name} can say what this answer means.`,

  // What did not work
  notNoted: 'It is not noted',
  refused: {
    'changed-since': () =>
      'Something has changed here: they wrote again, somebody else said something, or a letter is another one. This page shows how it is now. Read it again, and press once more if it still fits.',
    'only-the-owner': (name) =>
      `Only whoever added ${name} can say it now, because a letter to this company waits or because nobody else gets to read the answer. Ask them to do it.`,
    'letters-on-their-way': () =>
      'Letters are being sent at this moment, and one of them can be for this company. Try again when they are through.',
    'open-question': (name, isOwner) =>
      `Nobody has said yet whether some letters went. ${isOwner ? 'Answer that first, and then say this again.' : `Only whoever added ${name} can answer that. Try again after it.`}`,
    'still-telling': () =>
      'Unlisted is still at work on something that was said about a letter. Try again in a minute.',
  } as Readonly<Record<string, (name: string, isOwner: boolean) => string>>,
  wait: (minutes: string) => `That was very often. Try again in ${minutes}. Nothing is lost.`,
  toQuestion: 'Say what became of them',
  notKnown: 'Unlisted does not know whether that is noted',
  notKnownText: 'The answer got lost. If this page does not show it, press again: it counts once.',
  noAnswerWritten: 'What you said is noted, and no answer is written',
  letterStays: 'What you said is noted, and a letter still waits',
  letterStaysText: (isOwner: boolean, name: string) =>
    `It goes only if ${isOwner ? 'you approve it. You can set it aside yourself' : `whoever added ${name} approves it. They can set it aside`}.`,
  reminderStays:
    'A reminder that could not be taken out does not go: Unlisted takes it out before it sends anything.',
  workNotKnown: 'What you said is noted. Nobody knows yet whether the letter was seen to',
  workNotKnownText: 'Load this page again after a while, and look which letters wait.',
  stillWaits:
    'The removal tool does not know what somebody here said that an answer means. So its state can still be the one of a request that waits for the company.',
} as const;

const capital = (words: string): string => `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`;

/** "The answer and the reminder". */
export function namesOf(letters: readonly Pick<NamedLetter, 'kind'>[]): string {
  const names = letters.map(({ kind }) => texts.letter[kind]);
  const last = names.at(-1) ?? texts.letter.other;
  const some = names.slice(0, -1).join(', ');
  return capital(some === '' ? last : texts.and(some, last));
}

/** "You", a name, or "Somebody" where nobody tells. */
export const whoSaid = ({ by }: Pick<SaidAnswer, 'by'>): string =>
  by.is === 'somebody' ? (by.name ?? texts.who.somebody) : texts.who[by.is];

/** "You said on 31 December: they refuse". Never without who said it, so that nobody takes it for their word. */
export const saidText = (said: SaidAnswer): string =>
  texts.saidOn(
    whoSaid(said),
    said.at === undefined ? undefined : longDay(said.at),
    texts.said[said.meaning],
  );

/** Everything that the words about a button depend on. */
export interface About {
  readonly can: Pick<CanSayMeaning, 'takesOut' | 'noAnswerBecause' | 'noLongerHandled'>;
  readonly request: Pick<
    RequestAnswer,
    'remindedAt' | 'reminderKeptBack' | 'said' | 'via' | 'waiting'
  >;
  /** "your check", or that of somebody else. */
  readonly check: string;
  /** "your mailbox", or "the mailbox". */
  readonly mailbox: string;
}

/** What a button does, in full, before anybody presses it. */
export function whatItDoes(meaning: MeaningWord, about: About): string {
  const { can, check, request } = about;
  const { takesOut, noAnswerBecause } = can;
  const out =
    takesOut.length === 0 ? undefined : texts.takenOut(namesOf(takesOut), takesOut.length);
  switch (meaning) {
    case 'deleted':
    case 'nothing':
      return out === undefined ? texts.nothingMore : `${out} ${texts.nothingMore}`;
    case 'refused':
      return `${whatItDoes('deleted', about)} ${texts.canComplain}`;
    case 'details':
      if (takesOut.some(isDecline) || noAnswerBecause !== undefined) {
        return `${answerOf(about)} ${reminderAfter(about)}`;
      }
      return takesOut.some(({ kind }) => kind === 'reminder')
        ? `${texts.writes(check)} ${texts.insteadOfReminder(check)}`
        : `${texts.writes(check)} ${reminderAfter(about)}`;
    case 'not-sure': {
      const { said } = request;
      return [
        ...(takesOut.some(isDecline) ? [texts.declineOut] : []),
        ...(said?.meaning === 'details' && noAnswerBecause === 'went-before'
          ? [texts.cannotCallBack]
          : []),
        said === undefined || said.by.is === 'you'
          ? texts.takenBack
          : texts.takenBackOther(said.by.name ?? 'somebody'),
        reminderAfter(about),
      ].join(' ');
    }
  }
}

/** What "Mark as read" does: everything stays as it is. */
export const whatReadingDoes = (about: About): string =>
  `${texts.forElse(about.mailbox, about.can.noLongerHandled === undefined)} ${
    about.request.reminderKeptBack === 'said' ? texts.reminder.earlier : reminderAfter(about)
  }`;

/** How it is with the answer that declines, once somebody said that they want more. */
export function answerOf({ can, check, mailbox }: About): string {
  const { noAnswerBecause, takesOut } = can;
  // One that is written does not go then.
  if (noAnswerBecause !== 'nothing-goes' && takesOut.some(isDecline)) return texts.isWritten(check);
  if (noAnswerBecause === undefined) return texts.notWritten;
  // A reminder is no reason: the tool takes it out by itself.
  const others = takesOut.filter(({ kind }) => kind !== 'reminder');
  return texts.noAnswer[noAnswerBecause](mailbox, namesOf(others), others.length);
}

/** What comes after a choice that does not end it. One reason can stay after another is gone. */
export function reminderAfter({ can, request, check }: About): string {
  const { remindedAt, reminderKeptBack } = request;
  const { reminder } = texts;
  const { noLongerHandled } = can;
  // What waits for a company that is left out still goes.
  if (noLongerHandled !== undefined && noLongerHandled !== 'left-out') return reminder.nothingGoes;
  if (can.takesOut.some(({ kind }) => kind === 'reminder')) return reminder.stays(check);
  if (remindedAt !== undefined) return reminder.wasOne;
  if (noLongerHandled !== undefined) return reminder.nothingGoes;
  if (reminderKeptBack === 'left-out') return reminder.leftOut;
  if (reminderKeptBack === 'unclear') return reminder.damaged;
  return reminderKeptBack === 'said' ? reminder.again(check) : reminder.usual;
}
