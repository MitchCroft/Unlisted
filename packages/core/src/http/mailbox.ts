import type { MailSettings } from '../mail/mail-settings.js';
import type { ProblemCode } from '../problems/problems.js';
import type { MailProblem } from '../ports/upstream.js';
import { REPLY_TEXTS, type ReplyTexts } from '../replies/reply.js';
import { FEWEST_KEPT_FOR_DAYS, MOST_KEPT_FOR_DAYS, type KeptFor } from '../replies/retention.js';
import { route, type IsoTime } from './route.js';
import { list, object, oneOf, optional, text, wholeNumber, yesOrNo, type Shape } from './shape.js';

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
  /** Only with `none`: the owner chose to send every letter by hand, so do not ask for a mailbox. */
  readonly sendsByHand?: true;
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

export interface KeptForAnswer {
  readonly textsKeptFor: KeptFor;
  /** So many texts are older than that, and go with one of the next looks. */
  readonly older: number;
  /** Those are still there until then at least. Undefined when there are none, or they can go before. */
  readonly stayUntil: IsoTime | undefined;
}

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
  /**
   * To send every letter by hand from now on, or no longer. Nothing changes while there is a mailbox, and the
   * answer shows that one: saving a mailbox ends the choice, and taking the mailbox away makes it.
   */
  chooseByHand: route<MailboxAnswer>()({
    method: 'PUT',
    url: '/api/people/:personId/mailbox/by-hand',
    access: { person: 'manage' },
    ownerOnly: true,
    body: object({ byHand: yesOrNo }),
  }),
  /** `deletes` is the yes to `confirm-delete-replies`, with the number that was on the screen. */
  chooseReplyTexts: route<{ readonly replyTexts: ReplyTexts }>()({
    method: 'PUT',
    url: '/api/people/:personId/reply-texts',
    access: { person: 'manage' },
    ownerOnly: true,
    body: object({
      replyTexts: oneOf(...REPLY_TEXTS),
      deletes: optional(wholeNumber(0, 1_000_000)),
    }),
  }),
  /**
   * For how long the texts are kept. `for-days` needs `days`, so that a number that got lost is never taken for
   * something else. `deletes` is as above: the texts that are older than that, which go with one of the next looks.
   */
  chooseTextsKeptFor: route<KeptForAnswer>()({
    method: 'PUT',
    url: '/api/people/:personId/reply-texts/kept-for',
    access: { person: 'manage' },
    ownerOnly: true,
    body: object({
      keep: oneOf('for-days', 'until-deleted'),
      days: optional(wholeNumber(FEWEST_KEPT_FOR_DAYS, MOST_KEPT_FOR_DAYS)),
      deletes: optional(wholeNumber(0, 1_000_000)),
    }),
  }),
} as const;
