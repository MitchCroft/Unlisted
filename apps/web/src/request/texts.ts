import type {
  ForOwnerOnly,
  FormAnswer,
  JobKind,
  NoContentBecause,
  RequestLine,
  SentLetterAnswer,
  SetAsideByMove,
} from '@unlisted/core';

type LetterKind = SentLetterAnswer['kind'];
type Next = NonNullable<RequestLine['next']>['what'];

const plural = (count: number, one: string, many: string) =>
  `${String(count)} ${count === 1 ? one : many}`;

/** What the page of one request and the list of recent jobs say, in one place for a translation. */
export const texts = {
  what: 'this request',
  request: 'One request',
  notThere: 'This request is not there',
  notThereText: 'It may have been taken out, or the address is not right.',

  // What there is to do
  letterReady: {
    'first-letter': 'The first letter is ready',
    answer: 'An answer is ready',
    reminder: 'A reminder is ready',
    'final-notice': 'A final notice is ready',
    other: 'A letter is ready',
  } satisfies Record<LetterKind, string>,
  letterText: 'Nothing goes until it is checked and sent.',
  detailsTitle: 'They want more details',
  detailsText: 'An answer is written. Look at what it says about the person before it goes.',
  wentAlready:
    'The same text went to this company before. If it goes again, they can get it twice.',
  countedAlready:
    'The same text counts as sent to this company already. Nobody knows whether it went. If it goes now, they may get it twice.',
  againReady: 'The letter to their new address is ready',
  goesAgain: (address: string) =>
    `The request went to them before, and they have a new address since. When letters go, this one goes there: ${address}.`,
  goesAgainCounted: (address: string) =>
    `The request to them counts as sent, and nobody knows whether it went. They have a new address since. When letters go, this one goes there: ${address}.`,
  notSentTitle: 'The letter to their new address did not go',
  notSentText: (company: string) =>
    `${company} wrote again before it went. The tool that Unlisted uses counts it as sent since then, so it does not go any more.`,
  notSentCopy:
    'You can copy it, and send it from your own mailbox if you still want to. Unlisted does not notice that.',
  notSentGone: 'Its text is not there any more.',
  setAsideByMove: {
    answer: 'An answer did not go',
    reminder: 'A reminder did not go',
    'final-notice': 'A final notice did not go',
  } satisfies Record<SetAsideByMove['kind'], string>,
  setAsideByMoveText: (company: string, day: string, isOwn: boolean) =>
    `The place in ${isOwn ? 'your' : 'the'} details changed on ${day}. The tool that Unlisted uses does not write to ${company} for the new place, so it set the letter aside.`,
  openMail: 'Open it in your mail program',
  copyLetter: 'Copy the letter',
  address: 'Address',
  letter: 'Letter',
  checkIt: 'Check it and send',
  onlyOwnerSends: (name: string) => `Only whoever added ${name} can send it.`,
  byHandTitle: 'Send this letter yourself',
  byHandText:
    'Unlisted does not write to this address by itself. Look at the company first, and see whether the address is theirs.',
  byHandNoted: (company: string) => `Letter to ${company} sent by you`,
  formTitle: 'Fill in their form',
  formOpenTitle: 'Open their form',
  formDomain: (domain: string) =>
    `They take requests through a form. Its page is on ${domain}. Look first whether that belongs to the company. Unlisted sends nothing there.`,
  openForm: 'Open their form',
  formNoPage:
    'Unlisted knows no page for this form that is safe to open. Look for the form on the page of the company.',
  formCopyTitle: 'Copy what it asks for',
  yourRequest: 'Your request',
  nothingToCopy: 'Unlisted has nothing to copy for this form.',
  leaveOut:
    'Leave out whatever else it asks for. If it wants to know that you are no robot, you do that part yourself.',
  formSayTitle: 'Say how it went',
  formSayText: 'Unlisted cannot see what happens on their page.',
  submitted: 'I submitted it',
  asksId: 'It asks for my ID',
  asksIdOther: 'It asks for an ID',
  asksMore: 'It asks for more than I want to give',
  broken: 'It does not work',
  noting: 'Noting it',
  noIdNeeded: 'You do not have to show an ID. Say so here, and Unlisted looks for another way.',
  idNoted: 'It is noted already that this form asks for ID.',
  toldThem: {
    broken: 'They were told already that this form does not work. Unlisted tells them only once.',
    'asks-for-more':
      'They were told already that this form asks for too much. Unlisted tells them only once.',
  } satisfies Record<FormAnswer['toldThem'][number], string>,
  formNoted: 'It is noted that the form was submitted.',
  formSaid: 'It is noted. This page shows what comes next.',
  formNotNoted: 'It is not noted',
  formNotNotedText: 'The form still waits here. Try it again.',
  formNotKnown: 'Unlisted does not know whether that is noted',
  formNotKnownText:
    'The answer got lost. If the form still waits here, press again: it counts once.',
  formHeld: 'This form is on hold',
  formHeldText:
    'Somebody said that it does not work or asks for too much. Nothing more happens with this company until you try it again.',
  tryForm: 'Try the form again',
  formGone: 'The form cannot be shown right now',
  formGoneText:
    'This company takes requests through a form, and Unlisted does not have it at hand. It looks for it again when it next works for this person.',
  readTitle: 'Read what they wrote',
  readText: (mailbox: string) =>
    `Unlisted cannot tell what they mean. If they want something, answer them from ${mailbox}.`,
  othersReadTitle: 'Somebody else has to read what they wrote',
  othersReadText: (name: string) =>
    `Whoever added ${name} has to read it, because nobody else gets to see what it says.`,
  linkTitle: 'They want a link opened',
  linkText: (mailbox: string) =>
    `Unlisted opens no link. Look first whether its page belongs to the company. Then open it from ${mailbox}, if you want to.`,
  answerTitle: 'They asked for something',
  answerText: (mailbox: string) =>
    `No answer is known to have gone. Read what they want, and answer them from ${mailbox} if you like.`,
  yourMailbox: 'your mailbox',
  theMailbox: 'the mailbox',
  identityTitle: 'They ask for an identity document',
  identityText:
    'You do not have to send one. Their form takes nothing without it, so nothing more goes to them from here. You can complain to the office for your place, if you like.',
  identityAnswer: 'You do not have to send one. An answer that says no is written.',
  settledTitle: 'They say it is settled',
  settledText: 'Unlisted cannot look into their records. There is nothing more for you to do.',
  nothingTitle: 'They say they hold nothing',
  nothingText: (mailbox: string) =>
    `Unlisted cannot check that. If you know that they do, write to them from ${mailbox} and say what you found.`,
  bouncedTitle: 'The letter did not arrive',
  bouncedText:
    'Unlisted knows no other address and no form of this company, so nothing more goes to it. If you know an address, you can write to it from your own mail.',
  complainTitle: 'You can complain, if you like',
  complainWhy: 'They had their time, and gave no result or refused.',
  complainOffice: 'The office for your place can take a complaint. Unlisted sends nothing there.',
  didAnswer: 'They did answer? Add it',
  addAnswer: 'Add an answer',
  complainLater: 'What you need for it is not listed here yet.',
  complainDone: 'Done, or not worth it to you?',
  putThisAway: 'Put this away',
  bringBack: 'Bring it back',
  saving: 'Saving…',
  putAway: (company: string) => `${company} is put away. You find it under “Companies”.`,
  broughtBack: (company: string) => `${company} is among the things to do again.`,
  putAwayTitle: 'The complaint is put away',
  putAwayText:
    'You can still complain. It is not among the things to do, until something new happens here.',
  notPutAway: 'It was not put away',
  notBroughtBack: 'It was not brought back',
  complaintChanged: 'Something has changed here since. This is how it is now.',
  reminderOutTitle: 'You set the reminder aside',
  reminderOutText:
    'No reminder goes to this company. If you undo that, Unlisted writes a new one the next time it looks for what is due. It waits for your check before it goes.',
  undoReminderOut: 'Undo that',
  reminderUnclearTitle: 'No reminder goes to this company',
  reminderUnclearText:
    'Unlisted cannot tell any more whether you set it aside, because what is stored about that is damaged. If you let it go, Unlisted writes a new one the next time it looks for what is due. It waits for your check before it goes.',
  letReminderGo: 'Let the reminder go',
  reminderMayGo: (company: string) =>
    `${company} can get a reminder again. Unlisted writes one the next time it looks for what is due. It waits for your check before it goes.`,
  reminderStillBack: (company: string) =>
    `That is undone. No reminder goes to ${company} all the same, because of what somebody said that their answer means.`,
  reminderStaysOut: 'It is not undone',
  lookTitle: 'Look at this request',
  lookText:
    'It is in a state that this version of Unlisted does not know. Ask your admin whether there is a newer version.',

  // What a company wrote
  wroteOn: (day: string) => `What they wrote on ${day}`,
  reply: 'the reply',
  from: 'From',
  subject: 'Subject',
  onlyInText:
    'Only the text of this mail names the request, so parts of it can be about something else. Nobody but you sees it here.',
  isCut: 'Only the start of the text is here. The whole mail is in the mailbox.',
  attachment: 'There was an attachment. It is only in the mailbox.',
  noText: {
    'not-yet': 'Unlisted has not fetched the text yet. It tries again with the next look.',
    'not-fetched': 'A reply is there. Its text is not in Unlisted. It may still be in the mailbox.',
    'switched-off': 'A reply is there. Its text was not kept, as was chosen for this person.',
    'too-old': 'A reply is there. Its text was taken out after the time for which texts are kept.',
    'for-owner-only': 'A reply is there. Only whoever added this person can read what it says.',
  } satisfies Record<NoContentBecause | ForOwnerOnly, string>,
  linkUncertain: (isOnlyOne: boolean) =>
    `There is ${isOnlyOne ? 'a' : 'another'} link in it, and Unlisted cannot tell for certain where it leads.`,
  linksLeadTo: (domains: string, more: number) =>
    `Links in it lead to: ${domains}${more === 0 ? '' : `, and ${String(more)} more`}. You cannot open them here.`,
  notChecked: 'Nobody has checked who wrote this. It can look different in the mailbox.',
  byHand: 'Somebody added this text by hand.',
  mayBeTwice: 'This may be the same answer as another one here. Then it counts twice.',
  noTextHere: 'A reply is there. Its text is not shown here.',

  // The history
  history: 'Timeline',
  howMuch: 'How much of the timeline',
  short: 'Compact',
  complete: 'Complete',
  earlier: (count: number, since: string) => `${String(count)} earlier, since ${since}`,
  /** With `counted` under it. */
  letterCounted: {
    'first-letter': 'The first letter',
    answer: 'Your answer',
    reminder: 'A reminder',
    'final-notice': 'A final notice',
    other: 'A letter',
  } satisfies Record<LetterKind, string>,
  counted: 'Counted as sent. Nobody knows whether it went.',
  letterWent: {
    'first-letter': 'The first letter went',
    answer: 'Your answer went',
    reminder: 'A reminder went',
    'final-notice': 'A final notice went',
    other: 'A letter went',
  } satisfies Record<LetterKind, string>,
  letterWaits: {
    'first-letter': 'The first letter is written',
    answer: 'An answer is written',
    reminder: 'A reminder is written',
    'final-notice': 'A final notice is written',
    other: 'A letter is written',
  } satisfies Record<LetterKind, string>,
  againWaits: 'The letter to their new address is written',
  againNotSent: 'The letter to their new address did not go',
  waits: 'It has not gone yet.',
  waitsInVain: 'Written. The removal tool does not send it now',
  nothingYet: 'Nothing has gone to this company yet.',
  to: (address: string) => `To ${address}`,
  formSent: 'Their form was filled in',
  reminderLeftOut: 'You set the reminder aside, so none went',
  reminderLeftOutByOwner: 'The reminder was set aside, so none went',
  meaning: {
    bounced: 'The letter could not be delivered',
    click_link: 'They want a link opened',
    done: 'They say it is done',
    moved: 'They gave another address',
    no_record: 'They say they hold nothing',
    received: 'They say that they have the letter',
    refused: 'They refuse',
    suppressed: 'They say it is an opt-out only',
    use_form: 'They want their form to be used',
    wants_details: 'They ask for more details',
    wants_id: 'They ask for an identity document',
  } as Readonly<Record<string, string>>,
  unclear: 'They wrote something that Unlisted cannot place',
  wordsAbove: 'Their words stand above.',
  damaged: (count: number) =>
    count === 1
      ? '1 letter is there and cannot be read'
      : `${String(count)} letters are there and cannot be read`,
  damagedText: 'What is stored of it is damaged. Ask your admin.',
  damagedReplies: (count: number) =>
    count === 1
      ? '1 reply is there and cannot be read'
      : `${String(count)} replies are there and cannot be read`,
  damagedRepliesText: (count: number) =>
    count === 1
      ? 'What is stored of it is damaged. It may still be in the mailbox. Ask your admin.'
      : 'What is stored of them is damaged. They may still be in the mailbox. Ask your admin.',
  noDay: 'No date',
  later: (time: string) => `${time} later`,
  today: 'Today',
  waitsForYou: 'Waits for you',
  waitsForSomebody: 'Waits for somebody',
  sinceThen: (time: string) => `${time} since then`,
  waiting: 'Waiting for them',
  nothingDue: 'Nothing is due',
  next: {
    reminder: 'a reminder is written for you to check, if they have not answered by then',
    'final-notice': 'a final notice is written for you to check, if no result has come by then',
    complain: 'you can complain, if no result has come by then',
  } satisfies Record<Next, string>,
  nextOn: (when: string, day: string, what: string) => `${when}, on ${day}: ${what}.`,
  answeredAfter: (time: string) => `They answered after ${time}.`,
  sinceFirst: (time: string) => `${time} since the first letter.`,
  wentOn: (day: string) => `Went ${day}`,
  sinceCounted: (time: string) => `${time} since the first letter was counted as sent.`,
  countedOn: (day: string) => `Counted as sent ${day}`,

  // Only for experts
  details: 'Details for experts',
  ref: 'Reference',
  state: 'State in the removal tool',
  law: 'Law in the letter',
  theirRef: 'Their reference',
  bouncedTo: 'Address that failed',
  notes: 'Notes of the removal tool',
  notesCounted:
    'The tool notes a letter that only counts as sent in the same words as one that went.',

  // What Unlisted did
  runsTitle: 'What Unlisted did',
  runsWhat: 'what Unlisted did',
  runsLead: 'The newest first. This page shows the last 100.',
  overview: 'Overview',
  noRuns: 'Nothing yet',
  noRunsText: 'What Unlisted does for this person comes here, and how it ended.',
  failed: 'Did not work:',
  now: 'Is on now.',
  queued: 'Waits for its turn.',
  noOutcome: 'It has ended.',
  noOutcomeFailed: 'It did not work.',
  /** Whether a letter was written, or went, is for the outcome to say. */
  job: {
    update_profile: 'Put the details in place',
    prepare: 'Looked for letters to write',
    send_approved: 'Sending letters',
    read_replies: 'Looked for replies',
    chase: 'Looked for what is due',
    act: 'Did what you asked for',
    test_mailbox: 'Tested the mailbox',
  } satisfies Record<JobKind, string>,
  /** The same while it is on, or before. */
  jobNow: {
    update_profile: 'Putting the details in place',
    prepare: 'Writing letters',
    send_approved: 'Sending letters',
    read_replies: 'Looking for replies',
    chase: 'Looking for what is due',
    act: 'Doing what you asked for',
    test_mailbox: 'Testing the mailbox',
  } satisfies Record<JobKind, string>,
  needs: {
    'which-request': (count: number) =>
      `It can belong to ${plural(count, 'request', 'requests')}. Say which one.`,
    'still-waits': 'The letter of this request still waits. Say first whether you sent it.',
    'letters-stayed': (names: string) => `These letters had changed, and stayed: ${names}.`,
    'your-ok': 'The letters are waiting for your OK.',
  },
} as const;
