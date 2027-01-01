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

/**
 * Where a message stood in the list when it was read there. It has the time as well as the id, because
 * the message moves to the top when something is added to it.
 */
export interface MessagePlace {
  readonly id: EventId;
  readonly occurredAt: Date;
}

const [EARLIEST, LATEST] = [0, Date.UTC(10_000, 0) - 1];
/** The latest time that a message can have. A later one is damage. */
export const LATEST_MESSAGE_TIME = new Date(LATEST);
/** Whether a message can have this time. False for an invalid date too. */
export const isMessageTime = (time: Date): boolean =>
  time.getTime() >= EARLIEST && time.getTime() <= LATEST;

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
  /** The first of this page, for `markAll`. Undefined when there is none with a time that can be read. */
  readonly newest: MessagePlace | undefined;
  /** Where the next page begins. Undefined when there is nothing older. */
  readonly after: PageEnd | undefined;
}

/** The last message of a page. */
export interface PageEnd extends Pick<MessagePlace, 'id'> {
  /** Undefined when it cannot be read. The next page then begins where the message is now. */
  readonly occurredAt: Date | undefined;
}

export interface PageWanted {
  readonly onlyUnread: boolean;
  /** `MessagePage.after` of the page before. */
  readonly after: PageEnd | undefined;
  readonly atMost: number;
  /** With what is for admins only, whomever it is about. Left out, none of that is there. */
  readonly forAdmins?: boolean;
}

/** Whom a message is about, and who may see it. */
export interface MessageAbout {
  readonly personId: PersonId;
  /** Only admins may, and for them the person does not matter. */
  readonly isForAdmins: boolean;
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
  accountsNear(personId: PersonId): Promise<readonly Actor[]>;
  /** Every admin whose account is active. */
  admins(): Promise<readonly Actor[]>;
  /**
   * Since when the work for this person is on hold, as the last event `work_on_hold` says. Undefined when
   * that is over, or when no account has a message about it: then nobody was told.
   */
  holdOf(personId: PersonId): Promise<{ readonly since: Date } | undefined>;
  /** Marks every event `work_on_hold` of this person as over. Nobody's message becomes unread again. */
  endHold(personId: PersonId): Promise<void>;
  /**
   * Saves an event together with a message for each of these accounts. An account that is gone by now is
   * left out.
   *
   * A person has only one event of each kind from the same job. When there is one, the requests of this
   * one are added to it. If any of them is new, the message has the time of this one, and is unread again
   * for these accounts, but not for one that was told only before. The same event twice changes nothing.
   *
   * Fails with an `EventError` for a payload that `checkEvent` refuses, so that it holds no text. Undefined
   * when there is no such person.
   */
  add(event: NewEvent, tell: readonly AccountId[]): Promise<AddedEvent | undefined>;
  /**
   * What each of these jobs brought for the person, from its event of this kind, whoever was told of it. A
   * job without one is left out, and so is one whose event is damaged.
   */
  broughtBy(
    personId: PersonId,
    kind: EventKind,
    jobIds: readonly JobId[],
  ): Promise<ReadonlyMap<JobId, EventPayload>>;
  /** Whom the messages of this account are about. */
  peopleOf(accountId: AccountId): Promise<readonly PersonId[]>;
  /** Undefined when `after` is not a message of this account about one of these people. */
  list(
    accountId: AccountId,
    people: readonly PersonId[],
    wanted: PageWanted,
  ): Promise<MessagePage | undefined>;
  /** Undefined when this account has no such message. */
  aboutOf(accountId: AccountId, id: EventId): Promise<MessageAbout | undefined>;
  /**
   * Undefined when the account has no such message. Fails with an `UnreadableMessageError` when it is
   * damaged.
   */
  find(accountId: AccountId, id: EventId): Promise<Message | undefined>;
  /** `readAt` undefined makes it unread. False when the account has no such message. */
  mark(accountId: AccountId, id: EventId, readAt: Date | undefined): Promise<boolean>;
  /**
   * The same for everything about these people that stands at `upTo` now or is older, and for what has a
   * time that cannot be read. False, with nothing changed, when `upTo` is not a message of this account
   * about one of them. `forAdmins` is as in `PageWanted`.
   */
  markAll(
    accountId: AccountId,
    people: readonly PersonId[],
    upTo: MessagePlace,
    readAt: Date | undefined,
    forAdmins?: boolean,
  ): Promise<boolean>;
}
