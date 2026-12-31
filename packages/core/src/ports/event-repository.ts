import type { Actor } from '../access/authorise.js';
import type { AppEvent, EventKind, EventPayload } from '../events/events.js';
import type { AccountId, EventId, JobId, PersonId } from '../ids.js';
import { DatabaseError, UNREADABLE_VALUE } from './database-error.js';

export interface NewEvent extends AppEvent {
  /** Random. The messages about the event have the same one. */
  readonly id: EventId;
  /** Undefined for an event that comes from no job. Such an event is always one of its own. */
  readonly jobId: JobId | undefined;
}

/** An account that something about a person may be for. */
export interface NearAccount extends Actor {
  /** False for one that is disabled. */
  readonly isActive: boolean;
}

export interface AddedEvent {
  /** Of the event that was there already, if this one was added to it. */
  readonly id: EventId;
  readonly isNew: boolean;
}

/** One entry in the message centre of an account. It says what happened, and holds no wording. */
export interface Message {
  readonly id: EventId;
  readonly personId: PersonId;
  readonly kind: EventKind;
  /** The requests that it is about. Empty when nothing is known of them. */
  readonly payload: EventPayload;
  readonly occurredAt: Date;
  /** Of this account alone. It says nothing about whether the thing is done. */
  readonly isRead: boolean;
}

/** A message that cannot be read: where the damage is, and never what is there. */
export interface MessageDamage {
  /** Undefined where that is damaged as well. */
  readonly id: EventId | undefined;
  /** The table and the column, for example `event.payload`. */
  readonly place: string;
}

export interface MessagePage {
  /** Newest first. */
  readonly messages: readonly Message[];
  /** What is not among them because it cannot be read. */
  readonly damaged: readonly MessageDamage[];
  /** All of the account's unread ones, and not only those of this page. A damaged one counts too. */
  readonly unread: number;
  /** Where the next page begins. Undefined when there is nothing older. */
  readonly after: EventId | undefined;
}

export interface PageWanted {
  readonly onlyUnread: boolean;
  /** `MessagePage.after` of the page before. */
  readonly after: EventId | undefined;
  readonly atMost: number;
}

/** What is stored of a message is damaged. Holds no stored value. */
export class UnreadableMessageError extends DatabaseError {
  readonly code = UNREADABLE_VALUE;

  constructor(readonly place: string) {
    super('What is stored about a message cannot be read');
  }
}

/**
 * What happened, and which accounts were told: their messages.
 *
 * It does not check who may see what. `Events` and `Messages` ask `AccessService`, and nothing else uses
 * this. Every method that reads or changes messages names one account, and most also the people whom it
 * may see now. A message about anybody else is treated as one that does not exist. Each method reads one
 * state of the database, and saves all of its change or nothing. Everything about a person goes when the
 * person is deleted. Errors never repeat a stored value.
 */
export interface EventRepository {
  /** The owner, and everybody with whom the person is shared, whatever their right is. */
  accountsNear(personId: PersonId): Promise<readonly NearAccount[]>;
  /**
   * Saves an event together with a message for each of these accounts. An account that is gone by now is
   * left out.
   *
   * A person has only one event of each kind from the same job. When there is one, the requests of this
   * one are added to it. If any of them is new, the message is unread again for everybody, and has the
   * time of this one. The same event twice changes nothing.
   *
   * Fails with an `EventError` for a payload that could hold more than references of requests. Undefined
   * when there is no such person.
   */
  add(event: NewEvent, tell: readonly AccountId[]): Promise<AddedEvent | undefined>;
  /** Whom the messages of this account are about. */
  peopleOf(accountId: AccountId): Promise<readonly PersonId[]>;
  /** Undefined when `after` is not a message of this account about one of these people. */
  list(
    accountId: AccountId,
    people: readonly PersonId[],
    wanted: PageWanted,
  ): Promise<MessagePage | undefined>;
  /** Whom one message of this account is about. Undefined when it has no such message. */
  personOf(accountId: AccountId, id: EventId): Promise<PersonId | undefined>;
  /**
   * Undefined when the account has no such message. Fails with an `UnreadableMessageError` when it is
   * damaged.
   */
  find(accountId: AccountId, id: EventId): Promise<Message | undefined>;
  /** `readAt` undefined makes it unread. False when the account has no such message. */
  mark(accountId: AccountId, id: EventId, readAt: Date | undefined): Promise<boolean>;
  /**
   * The same for `upTo` and everything older about these people. False, with nothing changed, when `upTo`
   * is not a message of this account about one of them.
   */
  markAll(
    accountId: AccountId,
    people: readonly PersonId[],
    upTo: EventId,
    readAt: Date | undefined,
  ): Promise<boolean>;
}
