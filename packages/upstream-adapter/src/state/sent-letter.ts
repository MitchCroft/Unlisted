import type { SentLetter } from '@unlisted/core';
import type { RequestView } from './state-view.js';

/**
 * The letter that went. Upstream keeps no copy of it: it is in `body` until something else is written
 * there, and `sent_at` stays when that happens. So the history has to tell whether what is there now is
 * what went. Undefined when no letter went, and `unknown` when that cannot be told.
 */
export function sentLetter(request: RequestView): SentLetter | 'unknown' | undefined {
  const { sentAt, via, subject, body, emailBody } = request;
  if (sentAt === undefined) return undefined;
  const history = readHistory(request.log);

  const letter = (text: string): SentLetter =>
    history.subjectWent && subject !== undefined ? { subject, text } : { text };
  // Older versions kept no copy, and put back the text for the form, which is one line.
  const isLetter = (text: string): boolean => !history.bodyWasPutBack || text.includes('\n');
  // Upstream moves the letter to `email_body` when the broker asks for its form.
  if (emailBody !== undefined) {
    return history.emailBodyWent && isLetter(emailBody) ? letter(emailBody) : 'unknown';
  }
  if (via === 'email' && body !== undefined && history.bodyWent && isLetter(body)) {
    return letter(body);
  }
  // A mail that went leaves its Message-ID. Upstream can record a letter that went as a form: when an
  // answer to the same broker bounced just before, in the same send.
  return history.onlyFormWent && request.sentIds.length === 0 ? undefined : 'unknown';
}

/** Each is true only when it is certain. */
interface History {
  /** `body` is a letter that went, unless it is a text for a form. */
  bodyWent: boolean;
  emailBodyWent: boolean;
  subjectWent: boolean;
  bodyWasPutBack: boolean;
  onlyFormWent: boolean;
}

const DAY = /^\S+ {2}/;
const SENT = 'Sent. ';
const FORM_WENT = ['Form submitted. ', 'Reminder form submitted. '];
const REPLY = 'Reply: ';
const FORM_ASKED_FOR = 'Reply: use_form.';
const NEW_ADDRESS = 'Reply: moved.';
/** After these, `body` can be a text for the form, and the letter is not kept. */
const LETTER_LOST = [
  'Reply: bounced.',
  'Bounced: ',
  'Reminder placed on your forms page',
  'The list now gives only their form',
];
const FORM_ANSWER_WENT = /^Answer form \w+ sent\./;

/** Follows what upstream does to the texts of a request, by the lines that it logs for it. */
function readHistory(log: readonly string[]): History {
  const now: History = {
    bodyWent: false,
    emailBodyWent: false,
    subjectWent: false,
    bodyWasPutBack: false,
    onlyFormWent: false,
  };
  let somethingWent = false;
  let mayBeForm = false;
  const events = log.map((line) => line.replace(DAY, ''));
  for (const [index, event] of events.entries()) {
    if (event.startsWith(SENT)) {
      // Upstream also logs this when a reply comes in while a letter waits, just before the reply. For
      // a letter that takes the place of one that went, the reply can be to the earlier one.
      const isGuess =
        somethingWent && !now.bodyWent && events[index + 1]?.startsWith(REPLY) === true;
      now.bodyWent = now.subjectWent = !isGuess;
      now.emailBodyWent = now.bodyWasPutBack = now.onlyFormWent = mayBeForm = false;
      somethingWent = true;
    } else if (FORM_WENT.some((start) => event.startsWith(start))) {
      now.onlyFormWent ||= !somethingWent;
      now.bodyWent = now.emailBodyWent = false;
      somethingWent = mayBeForm = true;
    } else if (event.startsWith(FORM_ASKED_FOR)) {
      now.emailBodyWent = now.bodyWent;
      mayBeForm = true;
    } else if (LETTER_LOST.some((start) => event.startsWith(start))) {
      mayBeForm = true;
    } else if (event.startsWith(NEW_ADDRESS) && mayBeForm) {
      // Upstream writes a new letter, because there is only the text for the form.
      now.bodyWent = now.subjectWent = false;
    } else if (FORM_ANSWER_WENT.test(event) && mayBeForm) {
      now.bodyWent = now.emailBodyWent;
      now.bodyWasPutBack = true;
    }
  }
  return now;
}
