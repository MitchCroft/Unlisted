import { PersonFolderError } from '../ports/person-folders.js';
import { UpstreamError } from '../ports/upstream.js';
import { RecordReplacedError } from '../record-check/run-records.js';

/**
 * Why a job failed. The record of the job and the message about it hold one of these words and nothing
 * else, so no text of an error can get there. The log has more.
 *
 * What counts is whether anything may have happened. `not-started` is only for a job of which it is
 * certain that its handler never ran. After every other start, a letter may have gone that nobody noted.
 */
export const JOB_FAILURES = [
  /** It never began, for a reason that may be over the next time. */
  'not-started',
  /**
   * Nor did this one: at that moment, whoever asked for it might not manage the person, was switched off, or
   * was gone.
   */
  'not-allowed',
  /** Nobody has filled in the details of the person. Only for a job that has not used upstream yet. */
  'no-details',
  /** Nobody has said yet whether some letters went. Only for a job that has not changed anything. */
  'letters-in-doubt',
  /** This version does not know where the person lives, so it did nothing for them (JOB-09). */
  'unknown-place',
  /** Nor the law of one of their requests, so no mail was sent or read (JOB-09). */
  'unknown-law',
  /** The person's folder is gone or cannot be used, or it is not the one that the last job left. */
  'folder',
  /** The machine refused: its disk is full, or it cannot limit what the job can do. */
  'system',
  /** Its process is gone, or lost the database or the job. Nobody knows how far it came. */
  'cut-off',
  'took-too-long',
  'app-stopped',
  /** The mail server refused the login. */
  'wrong-password',
  /** Only for a look for replies: there is no mailbox that has passed its test. None was opened. */
  'no-mailbox',
  /**
   * Only for a look for replies: the name of a mail server could not be looked up or nobody knows it, or no
   * admin has allowed it. Which of these it was is only in the log, so the words have to fit all of them.
   */
  'server-not-usable',
  /** Only for a look for replies, which did not get to its end. */
  'mailbox-not-read',
  /**
   * Only for a look for replies: some mail makes upstream leave a record that cannot be used, so the one from
   * before is there again. It is so each time, until that mail is gone (RECORD-01).
   */
  'mailbox-stops-reading',
  /**
   * Only for a send, and only when it is certain that no letter went or was tried. The send itself says why
   * (`SendEnded.stopped`).
   */
  'nothing-sent',
  /** Some letters or forms are not as they were shown any more, so nothing was done with those. */
  'letters-changed',
  /**
   * Only for an answer that somebody pasted, and only when it is certain that the removal tool recorded
   * nothing: it names other requests than the one that it was pasted beside.
   */
  'which-request',
  /** The same: the letter of the request still waits, so the tool would count that as sent. */
  'still-waits',
  /** The same: the tool got these words for this request before. */
  'same-answer',
  /**
   * Only for an answer that declines to give more details, and only when it is certain that the removal tool
   * wrote none: it knows no address, leaves the company out, or has sent that answer before.
   */
  'no-answer-written',
  /** A send that ended early. What came of each letter is with the send, also of those in doubt. */
  'sending-stopped',
  /** Upstream did not do its work. */
  'upstream',
  /** Nobody said, or something that has no word here. */
  'other',
] as const;
export type JobFailure = (typeof JOB_FAILURES)[number];

/** Anything as a reason. What is none, such as a damaged value or a text, becomes `other`. */
export const asJobFailure = (value: unknown): JobFailure =>
  JOB_FAILURES.find((each) => each === value) ?? 'other';

const ONE_LETTER = 'If it was sending letters, one may arrive twice.';
const IF_AGAIN = 'If it fails again, ask whoever runs Unlisted.';

const WHY: Readonly<Record<JobFailure, string>> = {
  'not-started': 'This did not start, so nothing was sent. Start it again.',
  'not-allowed':
    'This did not start: whoever asked for it was not allowed to do that for this person at that ' +
    'moment. If it is still needed, start it yourself.',
  'no-details': 'The details are not complete yet. Fill them in first.',
  'letters-in-doubt':
    'This did not start: nobody has said yet whether some letters were sent. Answer that first, and ' +
    'then start it again.',
  'unknown-place':
    'This version of Unlisted does not know the place in the details, so it did nothing. Ask whoever runs ' +
    'Unlisted to run the newer version again, or choose another place in the details.',
  'unknown-law':
    'Some requests were made with a newer version of Unlisted, and this version does not know the law in ' +
    'them. So it sent nothing and read nothing. Ask whoever runs Unlisted to run the newer version again, ' +
    'and then start this again. Choosing another place in the details does not help.',
  folder:
    'Unlisted cannot use the folder of this person as it is. Starting this again does not help. Ask ' +
    `whoever runs Unlisted. ${ONE_LETTER}`,
  system:
    'The computer that Unlisted runs on did not let it do this. Ask whoever runs Unlisted, and then ' +
    `start it again. ${ONE_LETTER}`,
  // After a crash the next job can fail with `folder`, until an admin has looked (decision 0012).
  'cut-off': `This was cut off. Start it again. ${ONE_LETTER} ${IF_AGAIN}`,
  'took-too-long': `This took too long, so Unlisted stopped it. Start it again. ${ONE_LETTER}`,
  'app-stopped': `Unlisted was stopped while it did this. Start it again. ${ONE_LETTER}`,
  'wrong-password':
    'The mailbox did not accept the password. Connect the mailbox again, and then start this again. ' +
    ONE_LETTER,
  'no-mailbox':
    'Unlisted did not look for replies, because no mailbox is connected that has passed its test. Connect ' +
    'the mailbox, or test it again.',
  'server-not-usable':
    'Unlisted cannot use the mail server of this mailbox, so there may be replies that it does not know of. ' +
    'If it worked before, look again later. If this stays so, the name of the server is not known, or an ' +
    'admin has to allow it: look at the settings of the mailbox, or ask your admin.',
  'mailbox-not-read':
    'Unlisted could not read the mailbox to the end, so there may be replies that it does not know of. ' +
    'Look again later. If this stays so, let Unlisted read fewer folders of the mailbox.',
  'mailbox-stops-reading':
    'Some mail in the mailbox stops the look for replies, so Unlisted does not know of new replies. Ask ' +
    'whoever runs Unlisted. Until then, look into the mailbox yourself.',
  'nothing-sent':
    'No letter was sent. The page with the letters says why. Look at them there, and approve them again.',
  'letters-changed':
    'Something had changed since you looked, so some of it stayed as it was. Look at it again.',
  'which-request':
    'The text names another request than the one it was added to, so nothing was noted. Add it to the ' +
    'request that it answers.',
  'still-waits':
    'The letter to this company still waits here, so the answer was not noted. If you sent the letter ' +
    'yourself, say so, and then add the answer again.',
  'same-answer':
    'Unlisted has this answer already, so it was not noted a second time. A second one could make a ' +
    'company look as if it had asked twice.',
  'no-answer-written':
    'The removal tool wrote no answer to this company, so none waits here. What you said about their answer is ' +
    'noted. If you want to answer them, do it from your own mailbox.',
  'sending-stopped':
    'Sending stopped before it was done. The page with the letters says what came of each one. Unlisted ' +
    'does not go on by itself.',
  upstream: `The removal tool did not finish this. Start it again. ${ONE_LETTER} ${IF_AGAIN}`,
  other: `Something went wrong, and Unlisted cannot say what. Start it again. ${ONE_LETTER} ${IF_AGAIN}`,
};

/**
 * What the app says about a failed job: why, and what to do next. A job from before the app noted reasons
 * has none.
 */
export const whyJobFailed = (reason: JobFailure | undefined): string => WHY[reason ?? 'other'];

const WITH_THE_NEXT = 'Unlisted tries again with its next daily round.';
const IF_IT_STAYS = 'If this stays so, ask whoever runs Unlisted.';
const NO_NEW_REPLIES =
  'Until then it writes no reminders, because there may be replies that it does not know of.';

/**
 * What is said of a job of the daily round in place of `WHY`. Nobody started it, so nobody has to start it again,
 * and it sends nothing.
 */
const WHY_BY_ITSELF: Readonly<Partial<Record<JobFailure, string>>> = {
  'not-started': `The daily round did not start. ${WITH_THE_NEXT}`,
  'not-allowed':
    'The daily round did not start: the owner of this person may not use Unlisted at the moment.',
  'letters-in-doubt':
    'The daily round did not start: nobody has said yet whether some letters were sent. Answer that, and ' +
    'the rounds go on.',
  'unknown-law':
    'Some requests were made with a newer version of Unlisted, and this version does not know the law in ' +
    'them. So it read no replies. Ask whoever runs Unlisted to run the newer version again. Choosing another ' +
    'place in the details does not help.',
  folder:
    'Unlisted cannot use the folder of this person as it is, so there are no daily rounds for now. Ask ' +
    'whoever runs Unlisted.',
  system:
    'The computer that Unlisted runs on did not let it finish its daily round. Ask whoever runs Unlisted. ' +
    WITH_THE_NEXT,
  'cut-off': `The daily round was cut off. Nothing was sent. ${WITH_THE_NEXT} ${IF_IT_STAYS}`,
  'took-too-long': `The daily round took too long, so Unlisted stopped it. ${WITH_THE_NEXT} ${IF_IT_STAYS}`,
  'app-stopped': `Unlisted was stopped during its daily round. ${WITH_THE_NEXT}`,
  'wrong-password':
    'The mailbox did not accept the password, so Unlisted looks for no replies and writes no reminders. ' +
    'Connect the mailbox again, and the daily rounds go on.',
  'server-not-usable':
    'Unlisted could not use the mail server of this mailbox in its daily round. ' +
    `${NO_NEW_REPLIES} ${WITH_THE_NEXT} If this stays so, the name of the server is not known, or an admin has ` +
    'to allow it: look at the settings of the mailbox, or ask your admin.',
  'mailbox-not-read':
    `Unlisted could not read the mailbox to the end in its daily round. ${NO_NEW_REPLIES} ${WITH_THE_NEXT} ` +
    'If this stays so, let Unlisted read fewer folders of the mailbox.',
  upstream: `The removal tool did not finish its part of the daily round. ${WITH_THE_NEXT} ${IF_IT_STAYS}`,
  other:
    `Something went wrong in the daily round, and Unlisted cannot say what. ${WITH_THE_NEXT} ` +
    IF_IT_STAYS,
};

/** As `whyJobFailed`, for a job that the app began by itself. */
export const whyRoundFailed = (reason: JobFailure | undefined): string =>
  WHY_BY_ITSELF[reason ?? 'other'] ?? whyJobFailed(reason);

/** After these, it is certain that the removal tool did not get the answer that somebody pasted. */
const NOT_GIVEN: readonly (JobFailure | undefined)[] = [
  'not-started',
  'not-allowed',
  'letters-in-doubt',
  'letters-changed',
  'which-request',
  'still-waits',
  'same-answer',
];

/** The same for an answer that somebody pasted. Nothing of it is ever done again by itself. */
export function whyAnswerFailed(reason: JobFailure | undefined): string {
  switch (reason) {
    case 'not-started':
      return 'This did not start, so the answer was not noted. Add it again.';
    case 'unknown-place':
      return (
        'This version of Unlisted does not know the place in the details, so the answer was not noted. Ask ' +
        'whoever runs Unlisted to run the newer version again, or choose another place in the details. Then ' +
        'add the answer again.'
      );
    case 'letters-changed':
      return 'Something had changed since you looked, so the answer was not noted. Look at it again.';
    default:
      return NOT_GIVEN.includes(reason)
        ? whyJobFailed(reason)
        : 'This did not get to its end, and Unlisted does not try again by itself. Look at the history of ' +
            'this request: if the answer is not there, add it again. Nothing is noted twice.';
  }
}

/**
 * The reason for a job whose handler threw this. `folder` does not mean that nothing was sent: the record
 * can also be found unreadable after letters have gone.
 */
export function jobFailureOf(thrown: unknown): JobFailure {
  if (thrown instanceof RecordReplacedError) return 'folder';
  if (thrown instanceof PersonFolderError) return thrown.problem === 'disk' ? 'system' : 'folder';
  if (!(thrown instanceof UpstreamError)) return 'other';
  switch (thrown.problem) {
    case 'unreadable-record':
    case 'other-mail-settings':
      return 'folder';
    case 'unknown-place':
    case 'unknown-law':
      return thrown.problem;
    case 'disk':
    case 'no-sandbox':
      return 'system';
    default:
      return 'upstream';
  }
}
