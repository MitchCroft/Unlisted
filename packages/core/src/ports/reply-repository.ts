import type { PersonId, RequestRef } from '../ids.js';
import type { Reply, ReplyContent, ReplyId, ReplySummary, ReplyTexts } from '../replies/reply.js';
import type { RetentionLook } from '../replies/retention.js';
import { DatabaseError, UNREADABLE_VALUE } from './database-error.js';

/** A mail that was looked at. */
export interface SeenMail {
  /**
   * Its Message-ID, or what upstream's record has in place of one. Undefined for a text that is in no
   * mailbox, which nobody can tell from another one like it: it is stored each time.
   */
  readonly mailId: string | undefined;
  /** Undefined for a mail that is no reply. Then only that somebody looked at it is remembered. */
  readonly reply: NewReply | undefined;
}

export interface NewReply {
  readonly id: ReplyId;
  readonly ref: RequestRef;
  readonly receivedAt: Date;
  /** The time for which the content is kept begins here. */
  readonly storedAt: Date;
  readonly kind: string;
  /** Undefined when the mail could not be read, or when nobody wants its content. */
  readonly content: ReplyContent | undefined;
}

/** A stored reply that cannot be read: where the damage is, and never what is there. */
export interface ReplyDamage {
  /** Undefined where these are damaged as well. */
  readonly id: ReplyId | undefined;
  readonly ref: RequestRef | undefined;
  /** The table and the column, for example `reply.received_at`. */
  readonly place: string;
  /** Somebody has read it, so it waits for nobody. Left out when that is not known. */
  readonly isRead?: true;
}

export interface ReplyList {
  /** Oldest first. Those of the same moment are in the order in which they were stored. */
  readonly replies: readonly ReplySummary[];
  /** What is not among them because it cannot be read. */
  readonly damaged: readonly ReplyDamage[];
}

/** Something stored about the replies to a person is damaged. Holds no stored value. */
export class UnreadableReplyError extends DatabaseError {
  readonly code = UNREADABLE_VALUE;

  constructor(
    readonly personId: PersonId,
    readonly place: string,
  ) {
    super('What is stored about a reply cannot be read');
  }
}

/** What came of a choice about the text of replies. */
export type ChosenReplyTexts =
  | {
      readonly chosen: true;
      /** What it was before. Undefined when that was damaged. */
      readonly before: ReplyTexts | undefined;
      /** So many replies lost their content. */
      readonly deleted: number;
    }
  /** Nothing was changed: so many replies have content, and that are more than somebody agreed to. */
  | { readonly chosen: false; readonly replies: number };

/**
 * The replies of companies, and which mails were looked at.
 *
 * It does not check who may see what: ask `AccessService` first. Except for `removeOld`, every method
 * names one person, and nothing of another one is ever read or changed, also not with the id of their
 * reply. Each method reads one state of the database, and saves all of its change or nothing. Everything
 * here goes when the person is deleted. Errors never repeat a stored value.
 */
export interface ReplyRepository {
  /**
   * Those of these mails that nobody has looked at yet, in the same order. The app never forgets one, also
   * not after the content of its reply was deleted, because upstream never forgets one either.
   */
  notLookedAt(personId: PersonId, mailIds: readonly string[]): Promise<readonly string[]>;
  /**
   * Remembers these mails and stores their replies. A mail that was looked at before is left alone, so
   * several processes can bring the same one at the same moment. The content of a mail is left out unless
   * the app is to read it (`ReplyTexts`). The reply says so when the person wants none to be kept, also when
   * there was none.
   *
   * Two of these mails with the same id are one mail if they say the same, as when it is in two folders.
   * Otherwise the sender gave two mails the same id, and both replies are stored.
   *
   * Answers with the ids of the replies that were stored now, or undefined when there is no such person.
   * Fails with an `UnreadableReplyError` when there is content to store, and nobody can tell whether the
   * person wants it to be kept. That a company answered is stored in any case.
   */
  add(personId: PersonId, mails: readonly SeenMail[]): Promise<readonly ReplyId[] | undefined>;
  /** All replies of a person, or those to one request, without their content. */
  list(personId: PersonId, ref?: RequestRef): Promise<ReplyList>;
  /**
   * Undefined for the id of somebody else's reply, as for one that never was. Fails with an
   * `UnreadableReplyError` when the reply is damaged.
   */
  find(personId: PersonId, id: ReplyId): Promise<Reply | undefined>;
  /** The first time stays. False when the person has no such reply. */
  markRead(personId: PersonId, id: ReplyId, readAt: Date): Promise<boolean>;
  /**
   * How the content of new replies gets here. Undefined when there is no such person. Fails with an
   * `UnreadableReplyError` when that is damaged. Choosing again repairs it.
   */
  replyTexts(personId: PersonId): Promise<ReplyTexts | undefined>;
  /**
   * For what comes from now on: nothing brings back what was deleted. `nothing` also deletes the content that
   * is there, in the same step, and changes nothing when more than `atMost` replies have some. The other two
   * delete none. Undefined when there is no such person.
   */
  chooseReplyTexts(
    personId: PersonId,
    texts: ReplyTexts,
    atMost: number,
  ): Promise<ChosenReplyTexts | undefined>;
  /**
   * Deletes the content that is too old, of all people, as `retentionStep` says for each. Answers with
   * how many replies lost theirs.
   */
  removeOld(look: RetentionLook): Promise<number>;
}
