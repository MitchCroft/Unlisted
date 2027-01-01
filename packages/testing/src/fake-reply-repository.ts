import { UnreadableReplyError, retentionStep } from '@unlisted/core';
import type {
  ChosenReplyTexts,
  NoContentBecause,
  PersonId,
  Reply,
  ReplyContent,
  ReplyDamage,
  ReplyId,
  ReplyList,
  ReplyRepository,
  ReplySummary,
  ReplyTexts,
  RequestRef,
  RetentionLook,
  SeenMail,
} from '@unlisted/core';

interface Stored {
  readonly personId: PersonId;
  readonly reply: Reply;
  readonly storedAt: Date;
  readonly notedAt: Date | undefined;
  readonly isDamaged: boolean;
}

/**
 * In-memory replies for tests. It passes the same contract suite as the real databases
 * (`packages/db/src/replies`). `people` are those who are in the database; left out, it is anybody.
 */
export class FakeReplyRepository implements ReplyRepository {
  /** In the order in which they were stored. */
  private readonly stored = new Map<ReplyId, Stored>();
  private readonly lookedAt = new Map<PersonId, ReadonlySet<string>>();
  private readonly texts = new Map<PersonId, ReplyTexts | 'damaged'>();
  private readonly people: ReadonlySet<PersonId> | undefined;
  private readonly deleted = new Set<PersonId>();

  constructor(people?: Iterable<PersonId>) {
    this.people = people === undefined ? undefined : new Set(people);
  }

  /** The person is deleted, and everything stored about them goes with them. */
  deletePerson(personId: PersonId): this {
    this.deleted.add(personId);
    this.lookedAt.delete(personId);
    for (const [id] of this.of(personId)) this.stored.delete(id);
    return this;
  }

  /** From now on nobody can tell what the person chose about the texts, until somebody chooses again. */
  damageChoice(personId: PersonId): this {
    this.texts.set(personId, 'damaged');
    return this;
  }

  /** From now on this reply cannot be read, until its content is deleted. */
  damage(id: ReplyId): this {
    const stored = this.stored.get(id);
    if (stored === undefined) throw new Error('There is no such reply');
    this.stored.set(id, { ...stored, isDamaged: true });
    return this;
  }

  notLookedAt(personId: PersonId, mailIds: readonly string[]): Promise<readonly string[]> {
    const lookedAt = this.lookedAt.get(personId);
    return Promise.resolve(mailIds.filter((mailId) => lookedAt?.has(mailId) !== true));
  }

  // Async, so that a refused id is a rejection as with the real ones.
  async add(
    personId: PersonId,
    mails: readonly SeenMail[],
  ): Promise<readonly ReplyId[] | undefined> {
    await Promise.resolve();
    if (!this.isThere(personId)) return undefined;
    const before = this.lookedAt.get(personId);
    const lookedAt = new Set(before);
    const said = new Set<string>();
    const added = new Map<ReplyId, Stored>();
    for (const { mailId, reply } of structuredClone(mails)) {
      if (mailId !== undefined) {
        const what = JSON.stringify([mailId, reply?.ref, reply?.kind, reply?.content]);
        if (before?.has(mailId) === true || said.has(what)) continue;
        said.add(what);
        lookedAt.add(mailId);
      }
      if (reply === undefined) continue;
      const { storedAt, content, ...rest } = reply;
      if (this.stored.has(rest.id) || added.has(rest.id)) throw new Error('This id is taken');
      const texts = this.texts.get(personId) ?? 'read-by-the-app';
      if (texts === 'damaged' && content !== undefined) throw choiceDamaged(personId);
      const kept =
        texts === 'nothing'
          ? OFF
          : ((texts === 'read-by-the-app' ? content : undefined) ?? 'not-fetched');
      added.set(rest.id, {
        personId,
        reply: { ...rest, readAt: undefined, content: kept },
        storedAt,
        notedAt: undefined,
        isDamaged: false,
      });
    }
    this.lookedAt.set(personId, lookedAt);
    for (const [id, stored] of added) this.stored.set(id, stored);
    return [...added.keys()];
  }

  list(personId: PersonId, ref?: RequestRef): Promise<ReplyList> {
    const its = this.of(personId)
      .map(([, stored]) => stored)
      .filter(({ reply }) => ref === undefined || reply.ref === ref);
    return answer({
      replies: its
        .filter(({ isDamaged }) => !isDamaged)
        .map(({ reply }) => toSummary(reply))
        // Those of the same moment stay in the order in which they were stored.
        .sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime()),
      damaged: its
        .filter(({ isDamaged }) => isDamaged)
        .map(({ reply }): ReplyDamage => ({
          id: reply.id,
          ref: reply.ref,
          place: PLACE,
          ...(reply.readAt === undefined ? {} : { isRead: true }),
        })),
    });
  }

  find(personId: PersonId, id: ReplyId): Promise<Reply | undefined> {
    const stored = this.stored.get(id);
    if (stored?.personId !== personId) return Promise.resolve(undefined);
    return stored.isDamaged
      ? Promise.reject(new UnreadableReplyError(personId, PLACE))
      : answer(stored.reply);
  }

  markRead(personId: PersonId, id: ReplyId, readAt: Date): Promise<boolean> {
    const stored = this.stored.get(id);
    if (stored?.personId !== personId) return Promise.resolve(false);
    const { reply } = stored;
    this.stored.set(id, { ...stored, reply: { ...reply, readAt: reply.readAt ?? readAt } });
    return Promise.resolve(true);
  }

  replyTexts(personId: PersonId): Promise<ReplyTexts | undefined> {
    if (!this.isThere(personId)) return Promise.resolve(undefined);
    const texts = this.texts.get(personId) ?? 'read-by-the-app';
    return texts === 'damaged' ? Promise.reject(choiceDamaged(personId)) : Promise.resolve(texts);
  }

  chooseReplyTexts(
    personId: PersonId,
    texts: ReplyTexts,
    atMost: number,
  ): Promise<ChosenReplyTexts | undefined> {
    if (!this.isThere(personId)) return Promise.resolve(undefined);
    const its =
      texts === 'nothing' ? this.of(personId).filter(([, { reply }]) => isContent(reply)) : [];
    if (its.length > atMost) return Promise.resolve({ chosen: false, replies: its.length });
    const was = this.texts.get(personId) ?? 'read-by-the-app';
    this.texts.set(personId, texts);
    for (const [id, stored] of its) this.stored.set(id, without(stored, OFF));
    const before = was === 'damaged' ? undefined : was;
    return Promise.resolve({ chosen: true, before, deleted: its.length });
  }

  removeOld(look: RetentionLook): Promise<number> {
    let removed = 0;
    for (const [id, stored] of this.stored) {
      if (!isContent(stored.reply)) continue;
      switch (retentionStep(stored, look)) {
        case 'delete':
          this.stored.set(id, without(stored, 'too-old'));
          removed += 1;
          break;
        case 'note':
          this.stored.set(id, { ...stored, notedAt: look.now });
          break;
        case 'forget-note':
          this.stored.set(id, { ...stored, notedAt: undefined });
          break;
        case 'start-again':
          this.stored.set(id, { ...stored, storedAt: look.now, notedAt: undefined });
          break;
      }
    }
    return Promise.resolve(removed);
  }

  private isThere(personId: PersonId): boolean {
    return !this.deleted.has(personId) && this.people?.has(personId) !== false;
  }

  private of(personId: PersonId): (readonly [ReplyId, Stored])[] {
    return [...this.stored].filter(([, stored]) => stored.personId === personId);
  }
}

/** Where the real databases find it when their tests damage something. */
const PLACE = 'reply.no_content_because';
const OFF: NoContentBecause = 'switched-off';
const choiceDamaged = (personId: PersonId): UnreadableReplyError =>
  new UnreadableReplyError(personId, 'person.reply_texts');

const isContent = (reply: Reply): reply is Reply & { readonly content: ReplyContent } =>
  typeof reply.content !== 'string';

const toSummary = ({ content, ...rest }: Reply): ReplySummary => ({
  ...rest,
  content: typeof content === 'string' ? content : 'kept',
});

const without = (stored: Stored, content: NoContentBecause): Stored => ({
  ...stored,
  reply: { ...stored.reply, content },
  notedAt: undefined,
  isDamaged: false,
});

const answer = <Answer>(value: Answer): Promise<Answer> => Promise.resolve(structuredClone(value));
