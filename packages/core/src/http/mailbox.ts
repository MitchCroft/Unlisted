import type { MailSettings } from '../mail/mail-settings.js';
import type { ProblemCode } from '../problems/problems.js';
import type { MailProblem } from '../ports/upstream.js';
import { route, type IsoTime } from './route.js';
import { list, object, oneOf, optional, text, wholeNumber, type Shape } from './shape.js';

/** How the text of replies gets into the history. */
export type ReplyTexts = 'read-by-the-app' | 'pasted' | 'nothing';

export type MailboxTest =
  | { readonly state: 'never' }
  | { readonly state: 'running' }
  | { readonly state: 'passed'; readonly at: IsoTime }
  | {
      readonly state: 'failed';
      readonly at: IsoTime;
      readonly about: 'sending' | 'reading';
      readonly problem: MailProblem;
      readonly problemCode: ProblemCode;
      /** Those of `settings.mailboxes` that are not there. Left out when that is not what is wrong. */
      readonly mailboxesNotFound?: readonly string[];
    };

export interface MailboxAnswer {
  /**
   * `none`: there is no mailbox. `reconnect`: what was typed cannot be opened any more, or was refused
   * twice, so it has to be typed again.
   */
  readonly state: 'none' | 'saved' | 'reconnect';
  readonly settings: MailSettings | undefined;
  /**
   * Of what is saved now. A test from before a change is gone. `never` also after a test that broke off,
   * for example because the app stopped: ask for another one.
   */
  readonly test: MailboxTest;
}

/** Room for what somebody types. `checkMailSettings` has the real limits, and the words for them. */
const typed = text(1000, 0);
const server = object({
  host: typed,
  port: wholeNumber(0, 1_000_000),
  security: oneOf('ssl', 'starttls'),
});
const mailboxes = list(typed, 100);
const settings: Shape<MailSettings> = object({
  username: typed,
  sending: server,
  reading: server,
  mailboxes: optional(mailboxes),
});

const url = '/api/people/:personId/mailbox';

export const mailboxRoutes = {
  mailbox: route<MailboxAnswer>()({ method: 'GET', url, access: { person: 'manage' } }),
  /** Saves it and starts a test. The password only ever goes in. */
  saveMailbox: route<MailboxAnswer>()({
    method: 'PUT',
    url,
    access: { person: 'manage' },
    ownerOnly: true,
    // More than `checkMailPassword` takes, so that it can say what is wrong.
    body: object({ settings, password: text(5000, 0) }),
  }),
  /** Which mailboxes are read. That is all that can change without the password. */
  saveMailboxesToRead: route<MailboxAnswer>()({
    method: 'PUT',
    url: '/api/people/:personId/mailbox/mailboxes',
    access: { person: 'manage' },
    ownerOnly: true,
    body: object({ mailboxes: optional(mailboxes) }),
  }),
  testMailbox: route<MailboxAnswer>()({
    method: 'POST',
    url: '/api/people/:personId/mailbox/test',
    access: { person: 'manage' },
    ownerOnly: true,
  }),
  removeMailbox: route<undefined>()({
    method: 'DELETE',
    url,
    access: { person: 'manage' },
    ownerOnly: true,
  }),
  /** `deletes` is the yes to `confirm-delete-replies`, with the number that was on the screen. */
  chooseReplyTexts: route<{ readonly replyTexts: ReplyTexts }>()({
    method: 'PUT',
    url: '/api/people/:personId/reply-texts',
    access: { person: 'manage' },
    ownerOnly: true,
    body: object({
      replyTexts: oneOf('read-by-the-app', 'pasted', 'nothing'),
      deletes: optional(wholeNumber(0, 1_000_000)),
    }),
  }),
} as const;
