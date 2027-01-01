import type { AccessService, Actor, PersonAction } from '../access/authorise.js';
import { asAuditEntryId, type DetailsOf } from '../audit/audit-entry.js';
import { describeError } from '../errors/describe-error.js';
import type { PersonId, RequestRef } from '../ids.js';
import type { Refused, Unreadable } from '../people/people.js';
import type { AuditRepository } from '../ports/audit-repository.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { Logger } from '../ports/logger.js';
import {
  UnreadableReplyError,
  type ReplyDamage,
  type ReplyList,
  type ReplyRepository,
} from '../ports/reply-repository.js';
import type { ProblemCode } from '../problems/problems.js';
import { TIME_DAMAGED, toStorable } from './reply-keeper.js';
import type {
  Reply,
  ReplyId,
  ReplySummary,
  ReplyTexts,
  ShownReply,
  ShownSummary,
} from './reply.js';
import { isKeptFor, stayUntil, type KeptFor } from './retention.js';
import { withoutPageBreaks, wordsOf } from './same-text.js';

export interface RepliesParts {
  readonly repository: ReplyRepository;
  /** Whether there is one to look into. */
  readonly mailboxes: {
    listMailConnections(personId: PersonId): Promise<readonly unknown[]>;
  };
  readonly access: AccessService;
  readonly audit: Pick<AuditRepository, 'add'>;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
}

export type RepliesResult =
  | ({
      readonly ok: true;
      readonly replies: readonly ShownSummary[];
      /** Whoever asked is the owner of the person. */
      readonly isOwner: boolean;
    } & Pick<ReplyList, 'damaged'>)
  | Refused;

export type ReplyResult =
  | { readonly ok: true; readonly reply: ShownReply }
  | Refused
  | Unreadable
  /** Also when it is somebody else's. */
  | { readonly ok: false; readonly reason: 'no-such-reply' };

export type ReplyTextsResult =
  { readonly ok: true; readonly replyTexts: ReplyTexts } | Refused | Unreadable;

export type KeptForResult = { readonly ok: true; readonly keptFor: KeptFor } | Refused | Unreadable;

export type ChooseTextsResult = { readonly ok: true; readonly replyTexts: ReplyTexts } | NotChosen;
export type ChooseKeptForResult =
  | {
      readonly ok: true;
      readonly keptFor: KeptFor;
      /** So many texts are older than that, and go with one of the next looks. */
      readonly older: number;
      /** Those are still there until then at least. Undefined when there are none, or they can go before. */
      readonly stayUntil: Date | undefined;
    }
  | NotChosen;
type NotChosen =
  | Refused
  /** The texts are what companies wrote to the person, so nobody else decides about them. */
  | { readonly ok: false; readonly reason: 'only-the-owner' }
  /**
   * Nothing was changed: the content of so many replies would go. Say so, and send the same again
   * with this number after a yes.
   */
  | {
      readonly ok: false;
      readonly reason: 'confirm-delete-replies';
      readonly replies: number;
    };

export type PasteTextResult =
  | ReplyResult
  | {
      readonly ok: false;
      readonly reason: 'has-text' | 'text-changed' | 'texts-off' | 'only-the-owner';
    };

/** What the page gets to know, by what the repository did not do. */
const NOT_PASTED = {
  'no-such-reply': 'no-such-reply',
  'has-text': 'has-text',
  changed: 'text-changed',
  'switched-off': 'texts-off',
} as const;

const NO_SUCH_REPLY = { ok: false, reason: 'no-such-reply' } as const;
const NO_SUCH_PERSON: Refused = { ok: false, reason: 'no_such_person' };
/** A text that can be about anything is only for the owner. Helpers see that there is one. */
const shownTo = <Its extends Pick<ReplySummary, 'forOwnerOnly'> & { readonly content: unknown }>(
  isOwner: boolean,
  reply: Its,
): Its | (Omit<Its, 'content'> & { readonly content: 'for-owner-only' }) =>
  reply.forOwnerOnly && !isOwner ? { ...reply, content: 'for-owner-only' } : reply;

/** Anything that is no number of texts counts as no yes. */
const yesTo = (confirmed: { readonly replies: number } | undefined): number =>
  Number.isSafeInteger(confirmed?.replies) ? (confirmed?.replies ?? 0) : 0;

type Noted = {
  readonly [Action in 'reply-storing-switched' | 'reply-texts-time-chosen']: {
    readonly action: Action;
    readonly details: DetailsOf<Action>;
  };
}['reply-storing-switched' | 'reply-texts-time-chosen'];

/** The choice about the texts is damaged. Choosing again repairs it. */
const CHOICE_DAMAGED: ProblemCode = 'JOB-08';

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
    return this.ifAllowed(actor, personId, 'view', async (isOwner) => {
      const list = await this.parts.repository.list(personId, ref);
      this.reportDamaged(personId, ref, list.damaged);
      const known = await this.withoutPromise(personId, list.replies);
      // Only by what whoever asks may see: that two texts are the same says something about both.
      const seen = list.replies.filter(({ forOwnerOnly }) => isOwner || !forOwnerOnly);
      const twice = await this.saidTwice(personId, seen);
      const replies = known.map((reply) => {
        const shown = shownTo(isOwner, reply);
        return twice.has(reply.id) ? { ...shown, mayBeTwice: true as const } : shown;
      });
      return { ok: true, isOwner, ...list, replies };
    });
  }

  /** One reply with all that is stored of it. */
  async find(actor: Actor, personId: PersonId, id: ReplyId): Promise<ReplyResult> {
    return this.ifAllowed(actor, personId, 'view', (isOwner) => this.read(personId, id, isOwner));
  }

  /** Somebody has read it, so it does not wait for anybody else. */
  async markRead(actor: Actor, personId: PersonId, id: ReplyId): Promise<ReplyResult> {
    return this.ifAllowed(actor, personId, 'manage', async (isOwner) => {
      const { repository, clock } = this.parts;
      const isThere = await repository.markRead(personId, id, clock.now());
      return isThere ? this.read(personId, id, isOwner) : NO_SUCH_REPLY;
    });
  }

  /**
   * Words that somebody pastes beside a reply, for the history only. Nothing else gets them. They are kept as
   * long as the texts from the mailbox. They take the place of others that were pasted only if those are
   * `before`, the text that the actor had seen.
   */
  async pasteText(
    actor: Actor,
    personId: PersonId,
    id: ReplyId,
    text: string,
    before?: string,
  ): Promise<PasteTextResult> {
    return this.ifAllowed(actor, personId, 'manage', (isOwner) =>
      this.unlessDamaged(
        personId,
        `the choice of ${personId}`,
        async (): Promise<PasteTextResult> => {
          const { clock, repository } = this.parts;
          const isForOwnerOnly = (await repository.list(personId)).replies.some(
            (reply) => reply.id === id && reply.forOwnerOnly,
          );
          if (isForOwnerOnly && !isOwner) return { ok: false, reason: 'only-the-owner' };
          const content = {
            ...{ sender: '', subject: '', text: withoutPageBreaks(text) },
            ...{ isCut: false, hasAttachments: false },
          };
          const [its, now] = [toStorable(content), clock.now()];
          const result = await repository.pasteText(personId, id, its, now, before);
          return result === 'saved'
            ? this.read(personId, id, isOwner)
            : { ok: false, reason: NOT_PASTED[result] };
        },
        CHOICE_DAMAGED,
      ),
    );
  }

  /** How the text of what companies write gets into the app for this person. */
  async replyTexts(actor: Actor, personId: PersonId): Promise<ReplyTextsResult> {
    return this.ifAllowed(actor, personId, 'view', () =>
      this.unlessDamaged(
        personId,
        `the choice of ${personId}`,
        async () => {
          const replyTexts = await this.parts.repository.replyTexts(personId);
          return replyTexts === undefined ? NO_SUCH_PERSON : { ok: true, replyTexts };
        },
        CHOICE_DAMAGED,
      ),
    );
  }

  /**
   * For what comes from now on. `nothing` also deletes the texts that are there. That cannot be undone, so it
   * needs a yes to how many replies lose theirs. If more have come since, it asks again.
   */
  async chooseReplyTexts(
    actor: Actor,
    personId: PersonId,
    replyTexts: ReplyTexts,
    confirmed?: { readonly replies: number },
  ): Promise<ChooseTextsResult> {
    const no = await this.unlessOwner(actor, personId);
    if (no !== undefined) return no;
    const result = await this.parts.repository.chooseReplyTexts(
      personId,
      replyTexts,
      yesTo(confirmed),
    );
    if (result === undefined) return NO_SUCH_PERSON;
    if (!result.chosen) {
      return { ok: false, reason: 'confirm-delete-replies', replies: result.replies };
    }
    const { before, deleted } = result;
    if (before !== replyTexts || deleted > 0) {
      const details = { texts: replyTexts, deleted };
      await this.note(actor, personId, { action: 'reply-storing-switched', details });
    }
    return { ok: true, replyTexts };
  }

  /** For how long the texts of this person are kept. */
  async keptFor(actor: Actor, personId: PersonId): Promise<KeptForResult> {
    return this.ifAllowed(actor, personId, 'view', () =>
      this.unlessDamaged(
        personId,
        `the time for the texts of ${personId}`,
        async () => {
          const keptFor = await this.parts.repository.keptFor(personId);
          return keptFor === undefined ? NO_SUCH_PERSON : { ok: true, keptFor };
        },
        TIME_DAMAGED,
      ),
    );
  }

  /**
   * It counts for all texts that are there. Those that are older than it go, and that needs a yes to how many
   * they are, as with `chooseReplyTexts`, whatever the time before was. They go with a later look, in 3 days at
   * the earliest: until then a time that is long enough keeps them (docs/architecture/decisions, 0013).
   */
  async chooseKeptFor(
    actor: Actor,
    personId: PersonId,
    keptFor: KeptFor,
    confirmed?: { readonly replies: number },
  ): Promise<ChooseKeptForResult> {
    if (!isKeptFor(keptFor)) throw new RangeError('No text is kept for this number of days');
    const no = await this.unlessOwner(actor, personId);
    if (no !== undefined) return no;
    const { clock, repository } = this.parts;
    const now = clock.now();
    const result = await repository.chooseKeptFor(personId, keptFor, now, yesTo(confirmed));
    if (result === undefined) return NO_SUCH_PERSON;
    if (!result.chosen) {
      return { ok: false, reason: 'confirm-delete-replies', replies: result.replies };
    }
    const { before, old } = result;
    if (before !== keptFor) {
      const time =
        keptFor === 'until-deleted'
          ? ({ keep: 'until-deleted', days: 0 } as const)
          : ({ keep: 'for-days', days: keptFor } as const);
      const details = { ...time, texts: old };
      await this.note(actor, personId, { action: 'reply-texts-time-chosen', details });
    }
    // With the same time as before, what was noted for it counts from then.
    const isFromNow = old > 0 && before !== keptFor;
    return { ok: true, keptFor, older: old, stayUntil: isFromNow ? stayUntil(now) : undefined };
  }

  private async unlessOwner(
    actor: Actor,
    personId: PersonId,
  ): Promise<Refused | { readonly ok: false; readonly reason: 'only-the-owner' } | undefined> {
    const decision = await this.parts.access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return { ok: false, reason: decision.reason };
    return decision.via === 'owner' ? undefined : { ok: false, reason: 'only-the-owner' };
  }

  /**
   * Replies to one request that say the same, unless all of them came by mail. Words that were pasted beside a
   * reply from the mailbox count as pasted, so two of those can be one answer as well.
   */
  private async saidTwice(
    personId: PersonId,
    replies: readonly ReplySummary[],
  ): Promise<ReadonlySet<ReplyId>> {
    const kept = replies.filter(({ content }) => content === 'kept');
    // Most people have no request with a pasted one beside another one, and then no text is read.
    const its = kept.filter(
      ({ ref }) =>
        kept.filter((each) => each.ref === ref).length > 1 &&
        kept.some((each) => each.ref === ref && each.origin === 'pasted'),
    );
    const said = new Map<string, ReplySummary[]>();
    for (const reply of its) {
      const text = await this.textOf(personId, reply.id);
      if (text === undefined) continue;
      const what = `${reply.ref} ${wordsOf(text)}`;
      said.set(what, [...(said.get(what) ?? []), reply]);
    }
    const twice = [...said.values()].filter(
      (same) => same.length > 1 && same.some(({ origin }) => origin === 'pasted'),
    );
    return new Set(twice.flatMap((same) => same.map(({ id }) => id)));
  }

  /** A damaged one is told when somebody opens it. */
  private async textOf(personId: PersonId, id: ReplyId): Promise<string | undefined> {
    try {
      const content = (await this.parts.repository.find(personId, id))?.content;
      return typeof content === 'object' ? content.text : undefined;
    } catch (error) {
      if (error instanceof UnreadableReplyError) return undefined;
      throw error;
    }
  }

  /** What was saved is saved all the same when this fails. The log then has what the entry would have. */
  private async note({ accountId }: Actor, personId: PersonId, what: Noted): Promise<void> {
    const { audit, ids, logger } = this.parts;
    try {
      await audit.add({ id: asAuditEntryId(ids.newId()), personId, accountId, ...what });
    } catch (error) {
      logger.error('A change was saved, and the audit trail has no entry about it', {
        ...{ ...describeError(error), action: what.action, accountId, personId, ...what.details },
      });
    }
  }

  private async ifAllowed<Answer>(
    actor: Actor,
    personId: PersonId,
    action: PersonAction,
    work: (isOwner: boolean) => Promise<Answer>,
  ): Promise<Answer | Refused> {
    const decision = await this.parts.access.authorise(actor, personId, action);
    return decision.allowed
      ? work(decision.via === 'owner')
      : { ok: false, reason: decision.reason };
  }

  private read(personId: PersonId, id: ReplyId, isOwner: boolean): Promise<ReplyResult> {
    return this.unlessDamaged(personId, `the reply ${id} to ${personId}`, async () => {
      const reply = await this.parts.repository.find(personId, id);
      if (reply === undefined) return NO_SUCH_REPLY;
      const [known = reply] = await this.withoutPromise(personId, [reply]);
      return { ok: true, reply: shownTo(isOwner, known) };
    });
  }

  /** `not-yet` says that the next look gets the text. Without a mailbox there is none. */
  private async withoutPromise<Its extends Pick<Reply, 'content'> | Pick<ReplySummary, 'content'>>(
    personId: PersonId,
    replies: readonly Its[],
  ): Promise<readonly Its[]> {
    if (!replies.some(({ content }) => content === 'not-yet')) return replies;
    if ((await this.parts.mailboxes.listMailConnections(personId)).length > 0) return replies;
    return replies.map((reply) =>
      reply.content === 'not-yet' ? { ...reply, content: 'not-fetched' } : reply,
    );
  }

  /**
   * What `read` answers, or that it is damaged. The log gets one entry for that, and the next one only
   * when something else is damaged or after it could be read again: a screen may ask often.
   */
  private async unlessDamaged<Answer>(
    personId: PersonId,
    what: string,
    read: () => Promise<Answer>,
    problemCode?: ProblemCode,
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
          {
            personId,
            ...(problemCode === undefined ? {} : { problemCode }),
            ...describeError(error),
          },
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
