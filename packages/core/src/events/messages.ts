import type { AccessService, Actor } from '../access/authorise.js';
import { isDamagedAccess } from '../access/damaged-access.js';
import { describeError } from '../errors/describe-error.js';
import type { EventId, PersonId } from '../ids.js';
import type { Clock } from '../ports/clock.js';
import {
  UnreadableMessageError,
  isMessageTime,
  type EventRepository,
  type Message,
  type MessagePage,
  type MessagePlace,
  type PageEnd,
} from '../ports/event-repository.js';
import type { Logger } from '../ports/logger.js';

export interface MessagesParts {
  readonly repository: EventRepository;
  readonly access: AccessService;
  readonly clock: Clock;
  readonly logger: Logger;
}

export interface ListWanted {
  readonly onlyUnread?: boolean;
  /** `MessagePage.after` of the page before. */
  readonly after?: PageEnd;
}

/** Also when it is somebody else's, or about a person whom the account may not see any more. */
export interface NoSuchMessage {
  readonly ok: false;
  readonly reason: 'no-such-message';
}
export type MarkResult = { readonly ok: true } | NoSuchMessage;
export type MessageResult =
  | { readonly ok: true; readonly message: Message }
  | NoSuchMessage
  | { readonly ok: false; readonly reason: 'unreadable' };

/** How many messages a page has, as in the approved mock-ups. */
const PAGE = 20;
const isAdmin = ({ role }: Actor): boolean => role === 'admin';
const NO_SUCH_MESSAGE: NoSuchMessage = { ok: false, reason: 'no-such-message' };

/**
 * The message centre of an account. Everything that a request does with a message goes through here. Each
 * method asks the one access check about the people whom the messages are about (docs/design.md, isolation
 * rule 2). So a message is gone as soon as the account may not see the person any more. What is for admins
 * goes by the role alone.
 *
 * Reading a message says nothing about the thing that it is about, and finishes nothing.
 *
 * Methods throw only the errors of the database, which are for the caller to log. Something damaged is in
 * the log already.
 */
export class Messages {
  /** Which damage is in the log. What can be read again is taken out. */
  private readonly reported = new Map<string, string>();

  constructor(private readonly parts: MessagesParts) {}

  /**
   * A page of messages, newest first. Undefined when `after` is no message of this account: then begin
   * again at the top.
   */
  async list(
    actor: Actor,
    { onlyUnread = false, after }: ListWanted = {},
  ): Promise<MessagePage | undefined> {
    if (after?.occurredAt !== undefined && !isMessageTime(after.occurredAt)) return undefined;
    const page = await this.parts.repository.list(
      actor.accountId,
      await this.peopleWhomItSees(actor),
      { onlyUnread, after, atMost: PAGE, forAdmins: isAdmin(actor) },
    );
    if (page === undefined) return undefined;
    const { damaged } = page;
    const column = [...new Set(damaged.map(({ place }) => place))].sort().join(', ');
    this.report(
      `the messages of ${actor.accountId}`,
      damaged.length === 0 ? undefined : `${String(damaged.length)} ${column}`,
      () => {
        this.parts.logger.error(
          'Some messages in the app cannot be read and are left out. All others are there',
          { messages: damaged.length, column },
        );
      },
    );
    return page;
  }

  /** How many it has not read, for the frame of each page. */
  async unread(actor: Actor): Promise<number> {
    const page = await this.parts.repository.list(
      actor.accountId,
      await this.peopleWhomItSees(actor),
      { onlyUnread: true, after: undefined, atMost: 1, forAdmins: isAdmin(actor) },
    );
    return page?.unread ?? 0;
  }

  /** Opening a message marks it as read. */
  async open(actor: Actor, id: EventId): Promise<MessageResult> {
    const { repository, clock } = this.parts;
    if (!(await this.sees(actor, id))) return NO_SUCH_MESSAGE;
    const what = `the message ${id} to ${actor.accountId}`;
    try {
      const isThere = await repository.mark(actor.accountId, id, clock.now());
      const message = isThere ? await repository.find(actor.accountId, id) : undefined;
      this.reported.delete(what);
      return message === undefined ? NO_SUCH_MESSAGE : { ok: true, message };
    } catch (error) {
      if (!(error instanceof UnreadableMessageError)) throw error;
      this.report(what, error.place, () => {
        this.parts.logger.error(
          'A message in the app cannot be read. No other one is affected',
          describeError(error),
        );
      });
      return { ok: false, reason: 'unreadable' };
    }
  }

  /** Changes one message without opening it. */
  async mark(actor: Actor, id: EventId, as: 'read' | 'unread'): Promise<MarkResult> {
    const isMarked =
      (await this.sees(actor, id)) &&
      (await this.parts.repository.mark(actor.accountId, id, this.readAt(as)));
    return isMarked ? { ok: true } : NO_SUCH_MESSAGE;
  }

  /**
   * Changes all messages. `newest` is `MessagePage.newest` of the first page that was on the screen, as it
   * was then. What came after it stays as it is, because nobody has seen it yet, and so does a message to
   * which something was added since.
   */
  async markAll(actor: Actor, as: 'read' | 'unread', newest: MessagePlace): Promise<MarkResult> {
    if (!isMessageTime(newest.occurredAt)) return NO_SUCH_MESSAGE;
    const isMarked = await this.parts.repository.markAll(
      actor.accountId,
      await this.peopleWhomItSees(actor),
      newest,
      this.readAt(as),
      isAdmin(actor),
    );
    return isMarked ? { ok: true } : NO_SUCH_MESSAGE;
  }

  private readAt(as: 'read' | 'unread'): Date | undefined {
    return as === 'read' ? this.parts.clock.now() : undefined;
  }

  private async sees(actor: Actor, id: EventId): Promise<boolean> {
    const about = await this.parts.repository.aboutOf(actor.accountId, id);
    if (about === undefined) return false;
    if (about.isForAdmins) return isAdmin(actor);
    return (await this.whomItSees(actor, [about.personId])).length > 0;
  }

  private async peopleWhomItSees(actor: Actor): Promise<readonly PersonId[]> {
    return this.whomItSees(actor, await this.parts.repository.peopleOf(actor.accountId));
  }

  /** Those of these people whom the account may see. Whoever nobody can tell that about is left out. */
  private async whomItSees(
    actor: Actor,
    people: readonly PersonId[],
  ): Promise<readonly PersonId[]> {
    const seen: PersonId[] = [];
    for (const personId of people) {
      const what = `${actor.accountId} and ${personId}`;
      try {
        const { allowed } = await this.parts.access.authorise(actor, personId, 'view');
        if (allowed) seen.push(personId);
        this.reported.delete(what);
      } catch (error) {
        if (!isDamagedAccess(error)) throw error;
        const fields = describeError(error);
        this.report(what, fields.column ?? '', () => {
          this.parts.logger.error(
            'What is stored about who may see a person cannot be read, so the messages about them are ' +
              'left out for an account. All others are there',
            { personId, ...fields },
          );
        });
      }
    }
    return seen;
  }

  /** Writes an entry when the state is another one than the last time. Undefined when all is well. */
  private report(what: string, state: string | undefined, write: () => void): void {
    if (this.reported.get(what) === state) return;
    if (state === undefined) {
      this.reported.delete(what);
    } else {
      this.reported.set(what, state);
      write();
    }
  }
}
