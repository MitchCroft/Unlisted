import type { PersonId, RequestRef } from '../ids.js';
import type {
  Reply,
  ReplyContent,
  ReplyId,
  ReplyOrigin,
  ReplySummary,
  ReplyTexts,
} from '../replies/reply.js';
import type { KeptFor } from '../replies/retention.js';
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
  /**
   * Undefined when the mail could not be read, or when nobody wants its content. `later` when it is fetched
   * after this (`addTexts`).
   */
  readonly content: ReplyContent | 'later' | undefined;
  /**
   * The line of upstream's history that tells of it. Each line has one reply at most: one that is there
   * already is left alone. Undefined for a reply that upstream does not know.
   */
  readonly line?: LineOfReply;
  /**
   * `pasted` when somebody pasted it for the removal tool. Its content is kept unless the person wants none.
   * Left out for one from the mailbox.
   */
  readonly origin?: ReplyOrigin;
}

export interface LineOfReply {
  /** Its place in the history of the request. */
  readonly place: number;
  /** The whole line. Only a hash of it is stored here. */
  readonly text: string;
}

/** What the app knows of a look that has just read the mailbox, and that no later look can know. */
export interface ReadInLook {
  /** When the look began. */
  readonly at: Date;
  /**
   * Mails whose text may be asked for from now on (`notLookedAt`). Of any other mail, nobody knows whether the
   * removal tool doubted it, so remember that as looked at.
   */
  readonly toFetch: readonly string[];
  /**
   * Requests about which it named a mail that it did not act on, for example because the sender is not who
   * they claim to be. It does not say which mail that is. So until no mail is left to ask for, no reply to such
   * a request gets a text, whichever look brings the reply.
   */
  readonly doubted: readonly RequestRef[];
}

/** A reply of which the app knows that it came, and not yet what it says. */
export interface ReplyWithoutText extends Pick<ReplySummary, 'id' | 'ref'> {
  readonly place: number;
}

/** What came of looking for texts. */
export interface FetchedTexts {
  readonly texts: readonly {
    readonly id: ReplyId;
    readonly receivedAt: Date;
    readonly storedAt: Date;
    readonly content: ReplyContent;
    /** As in `ReplySummary`. Everybody who may see the person gets it if this is left out. */
    readonly forOwnerOnly?: boolean;
  }[];
  /** Mails that nobody has to be asked for again. */
  readonly done: readonly string[];
  /** Mails that could not be had, or not be told apart yet. After `MOST_TRIES`, one is done. */
  readonly tried: readonly string[];
  /** All mails that upstream has read. */
  readonly all: readonly string[];
}

/** So often a mail is asked for that the mail server does not give. */
export const MOST_TRIES = 3;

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

/** What came of words that somebody pasted beside a reply. Only after `saved` has anything changed. */
export type PasteResult =
  | 'saved'
  | 'no-such-reply'
  /** The text is from the mailbox. Nobody writes over what the company really wrote. */
  | 'has-text'
  /** Other words are there than those that it was to take the place of. Nobody loses theirs unseen. */
  | 'changed'
  /** The person wants no text to be kept. */
  | 'switched-off';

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

/** What came of a choice how long the texts are kept. */
export type ChosenKeptFor =
  | {
      readonly chosen: true;
      /** What it was before. Undefined when that was damaged. */
      readonly before: KeptFor | undefined;
      /** So many texts are older than that now, and go with one of the next looks. Also when it was so before. */
      readonly old: number;
    }
  /** Nothing was changed: so many texts are older than that, and that are more than somebody agreed to. */
  | { readonly chosen: false; readonly replies: number };

/** What a look for texts that are too old has done. */
export interface RemovedOld {
  /** So many replies lost their content. */
  readonly replies: number;
  /** People of whom nobody can tell how long their texts are kept. None of those was deleted. */
  readonly damaged: readonly PersonId[];
}

/** Where it is stored how long the texts are kept. */
export const KEPT_FOR_PLACE = 'person.reply_texts_kept_for';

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
   * Those of these mails that are not done. First those that nobody has asked for yet, in the same order, so
   * that what does not work never keeps the others from their turn. The app never forgets one, also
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
   * `read` is saved in the same step, with the doubts in it (`listDoubts`). Without it, nothing is known about the mails of which the replies tell.
   *
   * Answers with the ids of the replies that were stored now, or undefined when there is no such person.
   * Fails with an `UnreadableReplyError` when there is content to store, and nobody can tell whether the
   * person wants it to be kept. That a company answered is stored in any case.
   */
  add(
    personId: PersonId,
    mails: readonly SeenMail[],
    read?: ReadInLook,
  ): Promise<readonly ReplyId[] | undefined>;
  /**
   * The requests about which the removal tool named a mail that it did not act on (`ReadInLook.doubted`), with
   * the time of the look that did so first. Unlike for the texts, such a doubt never ends here. Those with a
   * damaged time have that of the year 1970.
   */
  listDoubts(personId: PersonId): Promise<ReadonlyMap<RequestRef, Date>>;
  /** Those that wait for their text (`later`), by request and then by their line. */
  listWithoutText(personId: PersonId): Promise<readonly ReplyWithoutText[]>;
  /**
   * Stores these texts with their replies, and remembers the mails, in one step. Only a reply that waits for
   * its text gets one. Once no mail of `all` is left to ask for, no reply waits any more.
   *
   * Unless the app is to read the texts (`ReplyTexts`), none is stored, and all mails are done. What counts
   * is what the person wants at this moment. Fails with an `UnreadableReplyError` when that is damaged. Then
   * nothing has changed, and the same mails are asked for the next time. False when there is no such person.
   */
  addTexts(personId: PersonId, fetched: FetchedTexts): Promise<boolean>;
  /** All replies of a person, or those to one request, without their content. */
  list(personId: PersonId, ref?: RequestRef): Promise<ReplyList>;
  /**
   * Undefined for the id of somebody else's reply, as for one that never was. Fails with an
   * `UnreadableReplyError` when the reply is damaged.
   */
  find(personId: PersonId, id: ReplyId): Promise<Reply | undefined>;
  /**
   * Stores these words as the text of a reply that has none, or in place of words that were pasted before.
   * They count as pasted, and are kept from `storedAt` on. What counts is what the person wants at this moment:
   * fails with an `UnreadableReplyError` when that is damaged.
   *
   * `before` is the text that whoever wrote them had seen, and left out when there was none. The same words
   * again are saved in any case, because the first answer can have got lost.
   */
  pasteText(
    personId: PersonId,
    id: ReplyId,
    content: ReplyContent,
    storedAt: Date,
    before?: string,
  ): Promise<PasteResult>;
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
   * For how long the content of replies is kept. Undefined when there is no such person. Fails with an
   * `UnreadableReplyError` when that is damaged. Choosing again repairs it.
   */
  keptFor(personId: PersonId): Promise<KeptFor | undefined>;
  /**
   * It counts for all content that is there, and brings nothing back. Some can be older than that (`olderThan`),
   * also when it is longer than the time before: then it changes nothing when those are more than `atMost`. When
   * it is as before, there is nothing to change and nothing to agree to.
   *
   * It deletes nothing itself, because the clock can be wrong. What is too old by now counts as noted at `now`,
   * and every earlier note is gone, so nothing goes before `stayUntil`. Undefined when there is no such person.
   */
  chooseKeptFor(
    personId: PersonId,
    keptFor: KeptFor,
    now: Date,
    atMost: number,
  ): Promise<ChosenKeptFor | undefined>;
  /**
   * Deletes the content that is too old at `now`, of all people, as `retentionStep` says for each with what the
   * person chose at this moment. If nobody can tell what that is, nothing of theirs is deleted.
   */
  removeOld(now: Date): Promise<RemovedOld>;
}
