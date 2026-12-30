import type { AccessService, Actor, PersonAction } from '../access/authorise.js';
import { describeError } from '../errors/describe-error.js';
import type { PersonId, RequestRef } from '../ids.js';
import type { Refused, Unreadable } from '../people/people.js';
import type { Clock } from '../ports/clock.js';
import type { Logger } from '../ports/logger.js';
import {
  UnreadableReplyError,
  type ReplyDamage,
  type ReplyList,
  type ReplyRepository,
} from '../ports/reply-repository.js';
import type { Reply, ReplyId } from './reply.js';

export interface RepliesParts {
  readonly repository: ReplyRepository;
  readonly access: AccessService;
  readonly clock: Clock;
  readonly logger: Logger;
}

export type RepliesResult = ({ readonly ok: true } & ReplyList) | Refused;

export type ReplyResult =
  | { readonly ok: true; readonly reply: Reply }
  | Refused
  | Unreadable
  /** Also when it is somebody else's. */
  | { readonly ok: false; readonly reason: 'no-such-reply' };

export type KeepingResult = { readonly ok: true; readonly keepsContent: boolean } | Refused;

export type StopKeepingResult =
  | KeepingResult
  /**
   * Nothing was changed: the content of so many replies would be deleted. Say so, and send the same again
   * with this number after a yes.
   */
  | {
      readonly ok: false;
      readonly reason: 'confirm-delete-replies';
      readonly replies: number;
    };

const NO_SUCH_REPLY = { ok: false, reason: 'no-such-reply' } as const;
const NO_SUCH_PERSON: Refused = { ok: false, reason: 'no_such_person' };

/**
 * The stored replies to a person, for whoever may see them. Everything that a request does with a reply
 * goes through here. Each method asks the one access check first (docs/design.md, isolation rule 2), and
 * says nothing else to those it refuses.
 *
 * Methods throw only the errors of the database, which are for the caller to log. Something damaged is in
 * the log already.
 */
export class Replies {
  /** Which damage is in the log. What can be read again is taken out. */
  private readonly reported = new Map<string, string>();

  constructor(private readonly parts: RepliesParts) {}

  /** That companies answered, and when, oldest first: to one request, or to all. */
  async list(actor: Actor, personId: PersonId, ref?: RequestRef): Promise<RepliesResult> {
    return this.ifAllowed(actor, personId, 'view', async () => {
      const list = await this.parts.repository.list(personId, ref);
      this.reportDamaged(personId, ref, list.damaged);
      return { ok: true, ...list };
    });
  }

  /** One reply with all that is stored of it. */
  async find(actor: Actor, personId: PersonId, id: ReplyId): Promise<ReplyResult> {
    return this.ifAllowed(actor, personId, 'view', () => this.read(personId, id));
  }

  /** Somebody has read it, so it does not wait for anybody else. */
  async markRead(actor: Actor, personId: PersonId, id: ReplyId): Promise<ReplyResult> {
    return this.ifAllowed(actor, personId, 'manage', async () => {
      const { repository, clock } = this.parts;
      const isThere = await repository.markRead(personId, id, clock.now());
      return isThere ? this.read(personId, id) : NO_SUCH_REPLY;
    });
  }

  /** Whether the app keeps what companies write to this person. */
  async keepsContent(actor: Actor, personId: PersonId): Promise<KeepingResult | Unreadable> {
    return this.ifAllowed(actor, personId, 'view', () =>
      this.unlessDamaged(personId, `the switch of ${personId}`, async () => {
        const keepsContent = await this.parts.repository.keepsContent(personId);
        return keepsContent === undefined ? NO_SUCH_PERSON : { ok: true, keepsContent };
      }),
    );
  }

  /** Only for replies that come from now on. */
  async startKeeping(actor: Actor, personId: PersonId): Promise<KeepingResult> {
    return this.ifAllowed(actor, personId, 'manage', async () =>
      (await this.parts.repository.startKeeping(personId))
        ? { ok: true, keepsContent: true }
        : NO_SUCH_PERSON,
    );
  }

  /**
   * Keeps nothing more of what companies write, and deletes what there is. That cannot be undone, so it
   * needs a yes to how many replies lose their text. If more have come since, it asks again.
   */
  async stopKeeping(
    actor: Actor,
    personId: PersonId,
    confirmed?: { readonly replies: number },
  ): Promise<StopKeepingResult> {
    return this.ifAllowed(actor, personId, 'manage', async () => {
      const yesTo = confirmed?.replies ?? 0;
      const result = await this.parts.repository.stopKeeping(
        personId,
        Number.isSafeInteger(yesTo) ? yesTo : 0,
      );
      if (result === undefined) return NO_SUCH_PERSON;
      return result.stopped
        ? { ok: true, keepsContent: false }
        : { ok: false, reason: 'confirm-delete-replies', replies: result.replies };
    });
  }

  private async ifAllowed<Answer>(
    actor: Actor,
    personId: PersonId,
    action: PersonAction,
    work: () => Promise<Answer>,
  ): Promise<Answer | Refused> {
    const decision = await this.parts.access.authorise(actor, personId, action);
    return decision.allowed ? work() : { ok: false, reason: decision.reason };
  }

  private read(personId: PersonId, id: ReplyId): Promise<ReplyResult> {
    return this.unlessDamaged(personId, `the reply ${id} to ${personId}`, async () => {
      const reply = await this.parts.repository.find(personId, id);
      return reply === undefined ? NO_SUCH_REPLY : { ok: true, reply };
    });
  }

  /**
   * What `read` answers, or that it is damaged. The log gets one entry for that, and the next one only
   * when something else is damaged or after it could be read again: a screen may ask often.
   */
  private async unlessDamaged<Answer>(
    personId: PersonId,
    what: string,
    read: () => Promise<Answer>,
  ): Promise<Answer | Unreadable> {
    try {
      const answer = await read();
      this.reported.delete(what);
      return answer;
    } catch (error) {
      if (!(error instanceof UnreadableReplyError)) throw error;
      if (this.isNews(what, error.place)) {
        this.parts.logger.error(
          'What is stored about the replies to a person cannot be read. Nobody else is affected',
          { personId, ...describeError(error) },
        );
      }
      return { ok: false, reason: 'unreadable' };
    }
  }

  private reportDamaged(
    personId: PersonId,
    ref: RequestRef | undefined,
    damaged: readonly ReplyDamage[],
  ): void {
    const what = `the replies to ${ref ?? 'all requests'} of ${personId}`;
    const column = [...new Set(damaged.map(({ place }) => place))].sort().join(', ');
    if (damaged.length === 0) {
      this.reported.delete(what);
    } else if (this.isNews(what, `${String(damaged.length)} ${column}`)) {
      this.parts.logger.error(
        'Some replies to a person cannot be read and are left out. Nobody else is affected',
        { personId, replies: damaged.length, column },
      );
    }
  }

  private isNews(what: string, damage: string): boolean {
    const isNews = this.reported.get(what) !== damage;
    this.reported.set(what, damage);
    return isNews;
  }
}
