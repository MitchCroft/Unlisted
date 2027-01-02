import type { StopSignal } from '../jobs/job-handler.js';
import type { MailboxLogin, MailProblem } from './upstream.js';

/**
 * Asks a person's mail server whether it takes letters from them, before one goes. It signs in, names the
 * sender and a few addresses, takes that back and leaves. It sends nothing to anybody.
 *
 * Upstream takes a refused address for a missing one, unless the mail server says something else, and then
 * never tries that letter again. A mail server that refuses everyone could use up the letters that way.
 */
export interface MailCheck {
  /**
   * Throws an `UpstreamError` when no server was asked: the settings cannot be used (`refused`), the job
   * was told to stop (`not-finished`), or it cannot run on this machine (`no-sandbox`, `disk`).
   */
  ask(
    mailbox: MailboxLogin,
    question: MailCheckQuestion,
    stop: StopSignal,
  ): Promise<MailCheckAnswer>;
}

export interface MailCheckQuestion {
  /** The address that letters go from. */
  readonly from: string;
  /**
   * Whom letters go to, in the order that they go. Only the first few are asked about, each once, until
   * the mail server takes one. One that not every mail server can take, for example with an "ö" in it, is
   * left out: the answer would say nothing about the person.
   */
  readonly to: readonly string[];
}

export type MailCheckAnswer =
  /**
   * The mail server takes the sender, and one of the addresses if it was asked about any. This is no
   * promise: it can refuse the next letter, or take one and send it back later.
   */
  | {
      readonly outcome: 'taken';
      /** Those that it refused as an address before it took one. Otherwise as `refused` below. */
      readonly refused: readonly string[];
      /** How many addresses were left out. */
      readonly leftOut: number;
    }
  /** The mail server was not asked, for a reason that says nothing against it. In the app's words. */
  | { readonly outcome: 'not-asked'; readonly reason: string }
  /** Sending would not work, or nobody can tell: that is `sender-not-checked`. */
  | {
      readonly outcome: 'stopped';
      readonly problem: MailProblem;
      /** In the app's words, never in those of the mail server. */
      readonly reason: string;
      /** The mail server's reply code, the number of a system error, or the name of an error. */
      readonly code?: number | string;
      /**
       * If it took none for good: those that it refused as an address. One whose mailbox is full is not
       * among them, and neither is one that it refused by its rules or because of the sender.
       */
      readonly refused: readonly string[];
      readonly leftOut: number;
    };
