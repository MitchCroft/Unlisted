import {
  DEFAULT_KEPT_FOR_DAYS,
  KEPT_FOR_PLACE,
  MOST_TRIES,
  UnreadableReplyError,
  isLastSaid,
  lookAt,
  olderThan,
  retentionStep,
} from '@unlisted/core';
import type {
  AnswerInTurn,
  ChosenKeptFor,
  ChosenReplyTexts,
  FetchedTexts,
  KeptFor,
  MeaningToSave,
  MeaningWord,
  NewReply,
  NoContentBecause,
  PasteResult,
  PersonId,
  ReadInLook,
  RemovedOld,
  Reply,
  ReplyContent,
  ReplyDamage,
  ReplyId,
  ReplyList,
  ReplyRepository,
  ReplySummary,
  ReplyTexts,
  ReplyWithoutText,
  RequestRef,
  SeenMail,
} from '@unlisted/core';

interface Stored {
  readonly personId: PersonId;
  readonly reply: Reply;
  readonly storedAt: Date;
  readonly notedAt: Date | undefined;
  readonly isDamaged: boolean;
  readonly line: NewReply['line'];
}

interface Asked {
  readonly tries: number;
  readonly isDone: boolean;
}

/**
 * In-memory replies for tests. It passes the same contract suite as the real databases
 * (`packages/db/src/replies`). `people` are those who are in the database; left out, it is anybody.
 */
export class FakeReplyRepository implements ReplyRepository {
  /** In the order in which they were stored. */
  private readonly stored = new Map<ReplyId, Stored>();
  private readonly lookedAt = new Map<PersonId, ReadonlyMap<string, Asked>>();
  private readonly doubted = new Map<PersonId, ReadonlySet<RequestRef>>();
  /** As `request_doubt`, where a doubt stays. */
  private readonly doubts = new Map<PersonId, Map<RequestRef, Date>>();
  private readonly texts = new Map<PersonId, ReplyTexts | 'damaged'>();
  private readonly times = new Map<PersonId, KeptFor | 'damaged'>();
  private readonly people: ReadonlySet<PersonId> | undefined;
  private readonly deleted = new Set<PersonId>();

  constructor(people?: Iterable<PersonId>) {
    this.people = people === undefined ? undefined : new Set(people);
  }

  /** The person is deleted, and everything stored about them goes with them. */
  deletePerson(personId: PersonId): this {
    this.deleted.add(personId);
    this.lookedAt.delete(personId);
    this.doubted.delete(personId);
    this.doubts.delete(personId);
    for (const [id] of this.of(personId)) this.stored.delete(id);
    return this;
  }

  /** From now on nobody can tell what the person chose about the texts, until somebody chooses again. */
  damageChoice(personId: PersonId): this {
    this.texts.set(personId, 'damaged');
    return this;
  }

  /** From now on nobody can tell how long the texts of the person are kept, until somebody chooses again. */
  damageKeptFor(personId: PersonId): this {
    this.times.set(personId, 'damaged');
    return this;
  }

  /** As one whose text can be about anything (#474). */
  makeForOwnerOnly(id: ReplyId): this {
    const stored = this.stored.get(id);
    if (stored === undefined) throw new Error('There is no such reply');
    this.stored.set(id, { ...stored, reply: { ...stored.reply, forOwnerOnly: true } });
    return this;
  }

  /** From now on this reply cannot be read, until its content is deleted. */
  damage(id: ReplyId): this {
    const stored = this.stored.get(id);
    if (stored === undefined) throw new Error('There is no such reply');
    this.stored.set(id, { ...stored, isDamaged: true });
    return this;
  }

  /** From now on nobody can tell what somebody said that this reply means. */
  damageMeaning(id: ReplyId): this {
    const stored = this.stored.get(id);
    if (stored === undefined) throw new Error('There is no such reply');
    this.stored.set(id, { ...stored, reply: { ...stored.reply, said: 'damaged' } });
    return this;
  }

  /** In the order in which they were stored. Only for the fakes that stand for the same database. */
  answersInTurn(personId: PersonId, ref?: RequestRef): readonly AnswerInTurn[] {
    return this.of(personId)
      .map(([, { isDamaged, reply }], number) => ({
        ...{ id: reply.id, ref: reply.ref, number, said: reply.said },
        kind: isDamaged ? undefined : reply.kind,
      }))
      .filter((each) => ref === undefined || each.ref === ref);
  }

  textOf(id: ReplyId): string | undefined {
    const content = this.stored.get(id)?.reply.content;
    return typeof content === 'object' ? content.text : undefined;
  }

  saveMeaning({ at, by, meaning, replyId }: MeaningToSave): void {
    const stored = this.stored.get(replyId);
    if (stored === undefined) throw new Error('There is no such reply');
    const reply = {
      ...stored.reply,
      said: { meaning, by, at },
      readAt: stored.reply.readAt ?? at,
    };
    this.stored.set(replyId, { ...stored, reply });
  }

  /** Once somebody undoes that the reminder of this request is kept back. */
  forgetDamagedMeanings(personId: PersonId, ref: RequestRef): boolean {
    let isAny = false;
    for (const [id, stored] of this.of(personId)) {
      if (stored.reply.ref !== ref || stored.reply.said !== 'damaged') continue;
      const { said: _said, ...reply } = stored.reply;
      this.stored.set(id, { ...stored, reply });
      isAny = true;
    }
    return isAny;
  }

  isStillSaid(personId: PersonId, id: ReplyId, meaning: MeaningWord): boolean {
    return isLastSaid(this.answersInTurn(personId), id, meaning);
  }

  notLookedAt(personId: PersonId, mailIds: readonly string[]): Promise<readonly string[]> {
    const lookedAt = this.lookedAt.get(personId);
    const triesOf = (mailId: string): number => lookedAt?.get(mailId)?.tries ?? 0;
    return Promise.resolve(
      mailIds
        .filter((mailId) => lookedAt?.get(mailId)?.isDone !== true)
        .sort((a, b) => triesOf(a) - triesOf(b)),
    );
  }

  // Async, so that a refused id is a rejection as with the real ones.
  async add(
    personId: PersonId,
    mails: readonly SeenMail[],
    read?: ReadInLook,
  ): Promise<readonly ReplyId[] | undefined> {
    await Promise.resolve();
    if (!this.isThere(personId)) return undefined;
    const before = this.lookedAt.get(personId);
    const lookedAt = new Map(before);
    const said = new Set<string>();
    const added = new Map<ReplyId, Stored>();
    for (const { mailId, reply } of structuredClone(mails)) {
      if (mailId !== undefined) {
        const what = JSON.stringify([mailId, reply?.ref, reply?.kind, reply?.content]);
        if (before?.has(mailId) === true || said.has(what)) continue;
        said.add(what);
        lookedAt.set(mailId, { tries: 0, isDone: true });
      }
      if (reply === undefined) continue;
      const { storedAt, content, line, ...rest } = reply;
      if (this.stored.has(rest.id) || added.has(rest.id)) throw new Error('This id is taken');
      const isStored = [...this.of(personId).map(([, its]) => its), ...added.values()].some(
        (its) => line !== undefined && its.reply.ref === rest.ref && isSame(its.line, line),
      );
      if (isStored) continue;
      const texts = this.texts.get(personId) ?? 'read-by-the-app';
      if (texts === 'damaged' && typeof content === 'object') throw choiceDamaged(personId);
      added.set(rest.id, {
        personId,
        reply: {
          ...rest,
          ...{ readAt: undefined, origin: rest.origin ?? 'mailbox', forOwnerOnly: false },
          content: contentToKeep(texts, content, rest.origin),
        },
        line,
        storedAt,
        notedAt: undefined,
        isDamaged: false,
      });
    }
    for (const mailId of read?.toFetch ?? []) {
      if (!lookedAt.has(mailId)) lookedAt.set(mailId, { tries: 0, isDone: false });
    }
    this.lookedAt.set(personId, lookedAt);
    for (const [id, stored] of added) this.stored.set(id, stored);
    const doubted = new Set([...(this.doubted.get(personId) ?? []), ...(read?.doubted ?? [])]);
    this.doubted.set(personId, doubted);
    const doubts = this.doubts.get(personId) ?? new Map<RequestRef, Date>();
    if (read !== undefined) {
      for (const ref of read.doubted) if (!doubts.has(ref)) doubts.set(ref, read.at);
    }
    this.doubts.set(personId, doubts);
    const why = this.texts.get(personId) === 'nothing' ? OFF : 'not-fetched';
    for (const its of this.waiting(personId)) {
      if (doubted.has(its.reply.ref)) this.stored.set(its.reply.id, without(its, why));
    }
    return [...added.keys()];
  }

  listDoubts(personId: PersonId): Promise<ReadonlyMap<RequestRef, Date>> {
    return Promise.resolve(new Map(this.doubts.get(personId)));
  }

  listWithoutText(personId: PersonId): Promise<readonly ReplyWithoutText[]> {
    return answer(
      this.waiting(personId)
        .map(({ reply, line }) => ({ id: reply.id, ref: reply.ref, place: line?.place ?? 0 }))
        .sort((a, b) => (a.ref === b.ref ? a.place - b.place : a.ref < b.ref ? -1 : 1)),
    );
  }

  async addTexts(personId: PersonId, fetched: FetchedTexts): Promise<boolean> {
    const texts = await this.replyTexts(personId);
    if (texts === undefined) return false;
    const isWanted = texts === 'read-by-the-app';
    for (const { id, receivedAt, storedAt, content, forOwnerOnly = false } of isWanted
      ? fetched.texts
      : []) {
      const its = this.waiting(personId).find(({ reply }) => reply.id === id);
      if (its === undefined) continue;
      const reply = { ...its.reply, receivedAt, forOwnerOnly, content: structuredClone(content) };
      this.stored.set(id, { ...its, storedAt, reply });
    }
    const lookedAt = new Map(this.lookedAt.get(personId));
    for (const mailId of isWanted ? fetched.tried : []) {
      const { tries, isDone } = lookedAt.get(mailId) ?? { tries: 0, isDone: false };
      lookedAt.set(mailId, { tries: tries + 1, isDone: isDone || tries + 1 >= MOST_TRIES });
    }
    for (const mailId of isWanted ? fetched.done : fetched.all) {
      lookedAt.set(mailId, { tries: lookedAt.get(mailId)?.tries ?? 0, isDone: true });
    }
    this.lookedAt.set(personId, lookedAt);
    if (fetched.all.every((mailId) => lookedAt.get(mailId)?.isDone === true)) {
      const why = texts === 'nothing' ? OFF : 'not-fetched';
      for (const its of this.waiting(personId)) this.stored.set(its.reply.id, without(its, why));
      this.doubted.delete(personId);
    }
    return true;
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

  async pasteText(
    personId: PersonId,
    id: ReplyId,
    content: ReplyContent,
    storedAt: Date,
    before?: string,
  ): Promise<PasteResult> {
    const chosen = await this.replyTexts(personId);
    // From here on nothing waits, as in one step of a database.
    const stored = this.stored.get(id);
    if (stored?.personId !== personId) return 'no-such-reply';
    if (chosen === 'nothing') return 'switched-off';
    const { reply } = stored;
    if (isContent(reply) && reply.origin === 'mailbox') return 'has-text';
    if (isContent(reply) && ![before, content.text].includes(reply.content.text)) return 'changed';
    const pasted = { ...reply, origin: 'pasted', content: structuredClone(content) } as const;
    this.stored.set(id, { ...stored, storedAt, notedAt: undefined, reply: pasted });
    return 'saved';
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

  keptFor(personId: PersonId): Promise<KeptFor | undefined> {
    if (!this.isThere(personId)) return Promise.resolve(undefined);
    const keptFor = this.timeOf(personId);
    return keptFor === undefined
      ? Promise.reject(new UnreadableReplyError(personId, KEPT_FOR_PLACE))
      : Promise.resolve(keptFor);
  }

  chooseKeptFor(
    personId: PersonId,
    keptFor: KeptFor,
    now: Date,
    atMost: number,
  ): Promise<ChosenKeptFor | undefined> {
    if (!this.isThere(personId)) return Promise.resolve(undefined);
    const before = this.timeOf(personId);
    const old = new Set(
      this.of(personId).flatMap(([id, { reply, storedAt }]) => {
        if (keptFor === 'until-deleted') return [];
        const its = olderThan(keptFor, now);
        return isContent(reply) && storedAt >= its.from && storedAt < its.before ? [id] : [];
      }),
    );
    if (before === keptFor) return Promise.resolve({ chosen: true, before, old: old.size });
    if (old.size > atMost) return Promise.resolve({ chosen: false, replies: old.size });
    this.times.set(personId, keptFor);
    for (const [id, stored] of this.of(personId)) {
      this.stored.set(id, { ...stored, notedAt: old.has(id) ? now : undefined });
    }
    return Promise.resolve({ chosen: true, before, old: old.size });
  }

  removeOld(now: Date): Promise<RemovedOld> {
    let removed = 0;
    for (const [id, stored] of this.stored) {
      if (!isContent(stored.reply)) continue;
      const look = lookAt(now, this.timeOf(stored.personId) ?? 'until-deleted');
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
    const damaged = [...this.times].flatMap(([personId, time]) =>
      time === 'damaged' && this.isThere(personId) ? [personId] : [],
    );
    return Promise.resolve({ replies: removed, damaged });
  }

  /** Undefined when nobody can tell. */
  private timeOf(personId: PersonId): KeptFor | undefined {
    const time = this.times.get(personId) ?? DEFAULT_KEPT_FOR_DAYS;
    return time === 'damaged' ? undefined : time;
  }

  private isThere(personId: PersonId): boolean {
    return !this.deleted.has(personId) && this.people?.has(personId) !== false;
  }

  private waiting(personId: PersonId): Stored[] {
    return this.of(personId)
      .map(([, its]) => its)
      .filter(({ reply }) => reply.content === 'not-yet');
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

const isSame = (one: NewReply['line'], other: NewReply['line']): boolean =>
  one?.place === other?.place && one?.text === other?.text;

function contentToKeep(
  texts: ReplyTexts | 'damaged',
  content: NewReply['content'],
  origin: NewReply['origin'],
): ReplyContent | NoContentBecause {
  if (texts === 'nothing') return OFF;
  if (texts === 'pasted' && origin !== 'pasted') return 'not-fetched';
  return content === 'later' ? 'not-yet' : (content ?? 'not-fetched');
}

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
