import { isDeepStrictEqual } from 'node:util';
import {
  UnreadableRequestError,
  checkAuditEntry,
  checkEvent,
  keepOnce,
  standingOf,
} from '@unlisted/core';
import type {
  Damage,
  KeptBack,
  KeptBackReason,
  KeptBackReminder,
  KeptLetter,
  LastAnswer,
  KnownRequest,
  NewAuditEntry,
  News,
  PersonId,
  RecordMark,
  RequestChanges,
  RequestList,
  RequestRef,
  RequestRepository,
  RequestSummary,
  RequestWithLetters,
  StoredMark,
  StoredRequests,
  UntoldNews,
  WaitingLetter,
} from '@unlisted/core';
import type { FakeReplyRepository } from './fake-reply-repository.js';

interface Stored<Item> {
  readonly item: Item;
  readonly isDamaged?: boolean;
  /** The damage may be in what an older copy is told by. */
  readonly isUnsure?: boolean;
}

interface FakeKeptBack {
  readonly ref: RequestRef;
  /** Also one that only a later version knows. */
  readonly reason: string;
  readonly since: Date | undefined;
}

interface FakePerson {
  readonly version: number;
  readonly lettersVersion: string;
  readonly readAt: Date | undefined;
  readonly readFrom: string | undefined;
  readonly mark: StoredMark;
  readonly requests: readonly Stored<KnownRequest>[];
  readonly waiting: readonly Stored<WaitingLetter>[];
  readonly sent: readonly Stored<KeptLetter>[];
}

const NOTHING: FakePerson = {
  version: 0,
  lettersVersion: '',
  readAt: undefined,
  readFrom: undefined,
  mark: { kind: 'none' },
  requests: [],
  waiting: [],
  sent: [],
};

/**
 * In-memory requests for tests. It passes the same contract suite as the real databases
 * (`packages/db/src/requests`). `people` are those who are in the database; left out, it is anybody.
 */
export class FakeRequestRepository implements RequestRepository {
  private readonly stored = new Map<PersonId, FakePerson>();
  private readonly people: ReadonlySet<PersonId> | undefined;
  private readonly deleted = new Set<PersonId>();
  private news: readonly UntoldNews[] = [];
  private readonly notCovered = new Map<PersonId, ReadonlySet<RequestRef>>();
  private readonly putAways = new Map<PersonId, ReadonlyMap<RequestRef, string>>();
  private readonly keptBack = new Map<PersonId, readonly Stored<FakeKeptBack>[]>();
  private numbers = 0;
  private lists = 0;

  /** `replies` are those of the same database. Only for a test in which somebody says what one means. */
  constructor(
    people?: Iterable<PersonId>,
    private replies?: FakeReplyRepository,
  ) {
    this.people = people === undefined ? undefined : new Set(people);
  }

  /** As the second argument of the constructor. */
  withReplies(replies: FakeReplyRepository): this {
    this.replies = replies;
    return this;
  }

  /** The person is deleted, and everything stored about them goes with them. */
  deletePerson(personId: PersonId): this {
    this.deleted.add(personId);
    this.stored.delete(personId);
    this.notCovered.delete(personId);
    this.putAways.delete(personId);
    this.keptBack.delete(personId);
    this.news = this.news.filter((each) => each.personId !== personId);
    return this;
  }

  /** From now on this cannot be read, until it is written again. */
  damage(
    personId: PersonId,
    what: 'request' | 'checksum' | 'waiting' | 'sent',
    ref: RequestRef,
  ): this {
    const person = this.person(personId);
    const damage = { isDamaged: true, isUnsure: what === 'checksum' };
    const spoil = <Item extends { readonly ref: RequestRef }>(
      items: readonly Stored<Item>[],
    ): readonly Stored<Item>[] =>
      items.map((each) => (each.item.ref === ref ? { ...each, ...damage } : each));
    this.stored.set(personId, {
      ...person,
      ...(what === 'request' || what === 'checksum' ? { requests: spoil(person.requests) } : {}),
      ...(what === 'waiting' ? { waiting: spoil(person.waiting) } : {}),
      ...(what === 'sent' ? { sent: spoil(person.sent) } : {}),
    });
    return this;
  }

  damageMark(personId: PersonId): this {
    this.stored.set(personId, { ...this.person(personId), mark: { kind: 'damaged' } });
    return this;
  }

  /** From now on this news cannot be read. */
  damageNews(id: number): this {
    this.news = this.news.map((each) => (each.id === id ? { ...each, news: undefined } : each));
    return this;
  }

  list(personId: PersonId): Promise<RequestList> {
    const { readAt, requests, waiting } = this.person(personId);
    return answer({
      readAt,
      requests: whole(requests).map((request) => this.marked(personId, toSummary(request))),
      waiting: whole(waiting).map(({ ref, followUp, kind, byHandOnly }) => ({
        ref,
        ...(followUp === undefined ? {} : { followUp }),
        kind,
        byHandOnly,
      })),
      damaged: damagedIn(requests, REQUEST),
    });
  }

  find(personId: PersonId, ref: RequestRef): Promise<RequestWithLetters | undefined> {
    const person = this.person(personId);
    const [found] = ofRequest(person.requests, ref);
    const [waiting, sent] = [ofRequest(person.waiting, ref), ofRequest(person.sent, ref)];
    if (found === undefined) return Promise.resolve(undefined);
    if (found.isDamaged === true) return unreadable(personId, { ref, place: REQUEST });
    return answer({
      request: this.marked(personId, found.item),
      waiting: whole(waiting),
      sent: sent.map(({ item, isDamaged }) => (isDamaged === true ? 'unreadable' : item)),
      damaged: [...damagedIn(waiting, LETTER), ...damagedIn(sent, LETTER)],
    });
  }

  listWaiting(personId: PersonId): Promise<readonly WaitingLetter[]> {
    const { waiting } = this.person(personId);
    const [damage] = damagedIn(waiting, LETTER);
    return damage === undefined ? answer(whole(waiting)) : unreadable(personId, damage);
  }

  load(personId: PersonId): Promise<StoredRequests | undefined> {
    if (!this.isThere(personId)) return Promise.resolve(undefined);
    const person = this.person(personId);
    const { lettersVersion, readAt, readFrom, mark, requests, waiting, sent } = person;
    const notCovered = this.notCovered.get(personId);
    return answer({
      version: versionOf(person),
      lettersVersion,
      readAt,
      readFrom,
      mark,
      requests: whole(requests),
      waiting: whole(waiting),
      sent: whole(sent),
      ...(notCovered === undefined ? {} : { notCovered }),
      damaged: {
        record: [],
        requests: requests
          .filter(({ isDamaged }) => isDamaged === true)
          .map(({ item: { ref, sentAt, log }, isUnsure }) => ({
            ref,
            place: isUnsure === true ? CHECKSUM : REQUEST,
            went: sentAt !== undefined,
            ...(isUnsure === true
              ? {}
              : { saved: { log, ...(sentAt === undefined ? {} : { sentAt }) } }),
          })),
        waiting: damagedIn(waiting, LETTER),
        sent: damagedIn(sent, LETTER),
      },
    });
  }

  // Async, so that refused news is a rejection as with the real ones. It never waits after the check.
  async save(personId: PersonId, basedOn: string, given: RequestChanges): Promise<boolean> {
    await Promise.resolve();
    const { readAt, readFrom, changed, removed, waiting, sent, news, isOtherCopy } =
      structuredClone(given);
    news?.happened.forEach(checkEvent);
    if (!this.isThere(personId) || versionOf(this.person(personId)) !== basedOn) return false;
    const gone = new Set([...(removed === 'all' ? [] : removed), ...changed.map(({ ref }) => ref)]);
    if (news !== undefined) this.keepNews(personId, news);
    return this.change(personId, (person) => ({
      readAt,
      readFrom,
      requests: [
        ...(removed === 'all' ? [] : person.requests.filter(({ item }) => !gone.has(item.ref))),
        ...changed.map((item) => ({ item })),
      ].sort((a, b) => (a.item.ref < b.item.ref ? -1 : 1)),
      waiting: waiting?.map((item) => ({ item })) ?? person.waiting,
      sent: [...person.sent, ...sent.map((item) => ({ item }))],
      ...(waiting === undefined && isOtherCopy !== true && person.lettersVersion !== ''
        ? {}
        : { lettersVersion: this.nextList() }),
    }));
  }

  saveNotCovered(personId: PersonId, refs: readonly RequestRef[]): Promise<boolean> {
    if (!this.isThere(personId)) return Promise.resolve(false);
    if (refs.length === 0) this.notCovered.delete(personId);
    else this.notCovered.set(personId, new Set(refs));
    return Promise.resolve(true);
  }

  private marked<Request extends RequestSummary>(personId: PersonId, request: Request): Request {
    const isNotCovered = this.notCovered.get(personId)?.has(request.ref) === true;
    return isNotCovered ? { ...request, notCovered: true } : request;
  }

  /** What `replaceMark` wrote down. */
  readonly audited: NewAuditEntry[] = [];

  // Async, so that a refused entry is a rejection as with the real ones.
  async replaceMark(
    personId: PersonId,
    was: StoredMark,
    now: RecordMark,
    audited?: Parameters<RequestRepository['replaceMark']>[3],
  ): Promise<boolean> {
    await Promise.resolve();
    if (!this.isThere(personId)) return false;
    const person = this.person(personId);
    const isSame = isDeepStrictEqual(person.mark, was);
    if (isSame) {
      if (audited !== undefined) {
        checkAuditEntry(audited.entry);
        this.audited.push(audited.entry);
      }
      this.stored.set(personId, { ...person, mark: structuredClone(now) });
    }
    return isSame;
  }

  addSent(personId: PersonId, letters: readonly KeptLetter[]): Promise<boolean> {
    const added = structuredClone(letters).map((item) => ({ item }));
    return Promise.resolve(
      this.change(personId, ({ sent }) => ({
        sent: [...sent, ...added],
        lettersVersion: this.nextList(),
      })),
    );
  }

  /** For `FakeSendingRepository`: how many letters are kept. */
  countSent(personId: PersonId): number {
    return this.person(personId).sent.length;
  }

  /** For `FakeSendingRepository`: something came of a send. `since` is how many were kept when it began. */
  afterSend(personId: PersonId, since: number, letters: readonly KeptLetter[]): void {
    this.change(personId, ({ sent }) => {
      const kept = sent.slice(since).map(({ item }) => item);
      const { added, completed } = keepOnce(kept, structuredClone(letters));
      const filledIn = new Map(completed.map(({ row, letter }) => [row, letter]));
      return {
        sent: [
          ...sent.map((each) => ({ ...each, item: filledIn.get(each.item) ?? each.item })),
          ...added.map((item) => ({ item })),
        ],
        lettersVersion: this.nextList(),
      };
    });
  }

  /** For `FakeSendingRepository`: a letter of this request waits. */
  isLetterWaiting(personId: PersonId, ref: RequestRef): boolean {
    return ofRequest(this.person(personId).waiting, ref).length > 0;
  }

  /** For `FakeSendingRepository`: somebody said what an answer means. */
  afterMeaning(personId: PersonId, isAnotherList: boolean): void {
    this.change(personId, ({ lettersVersion }) =>
      isAnotherList || lettersVersion === '' ? { lettersVersion: this.nextList() } : {},
    );
  }

  private nextList(): string {
    this.lists += 1;
    return `list-${String(this.lists)}`;
  }

  listBehind(): Promise<readonly PersonId[]> {
    return answer(
      [...this.stored]
        .filter(([, { mark, readFrom }]) => mark.kind === 'left' && mark.fingerprint !== readFrom)
        .map(([personId]) => personId)
        .sort(),
    );
  }

  // Async, so that refused news is a rejection as with the real ones.
  async addNews(personId: PersonId, news: News): Promise<boolean> {
    await Promise.resolve();
    news.happened.forEach(checkEvent);
    if (!this.isThere(personId)) return false;
    this.keepNews(personId, news);
    return true;
  }

  listNews(personId?: PersonId): Promise<readonly UntoldNews[]> {
    return answer(this.news.filter((each) => personId === undefined || each.personId === personId));
  }

  removeNews(ids: readonly number[]): Promise<void> {
    this.news = this.news.filter(({ id }) => !ids.includes(id));
    return Promise.resolve();
  }

  isAnyWithoutTime(personId: PersonId): Promise<boolean> {
    return answer(
      this.person(personId).sent.some(
        ({ item: { sentAt, to } }) => sentAt === undefined && to !== undefined,
      ),
    );
  }

  listPutAway(personId: PersonId): Promise<ReadonlyMap<RequestRef, string>> {
    return answer(this.putAways.get(personId) ?? new Map<RequestRef, string>());
  }

  putAway(personId: PersonId, ref: RequestRef, about: string): Promise<boolean> {
    if (!this.isThere(personId)) return Promise.resolve(false);
    this.putAways.set(personId, new Map(this.putAways.get(personId)).set(ref, about));
    return Promise.resolve(true);
  }

  bringBack(personId: PersonId, ref: RequestRef): Promise<void> {
    const left = new Map(this.putAways.get(personId));
    left.delete(ref);
    this.putAways.set(personId, left);
    return Promise.resolve();
  }

  /** For `FakeSendingRepository`, and for a test that begins with it: no reminder goes to these from now on. */
  keepBack(
    personId: PersonId,
    refs: readonly RequestRef[],
    since: Date,
    reason: KeptBackReason | 'of-a-later-version' = 'left-out',
  ): this {
    const before = this.keptBack.get(personId) ?? [];
    const isThere = (ref: RequestRef) =>
      before.some(({ item }) => item.ref === ref && item.reason === reason);
    const added = refs.filter((ref) => !isThere(ref));
    this.keptBack.set(personId, [
      ...before,
      ...added.map((ref) => ({ item: { ref, reason, since } })),
    ]);
    return this;
  }

  /** From now on nobody can read this part of what keeps the reminder of this request back. */
  damageKeptBack(
    personId: PersonId,
    ref: RequestRef,
    what: 'reference' | 'checksum' | 'reason' = 'checksum',
  ): this {
    const spoil = (each: Stored<FakeKeptBack>): Stored<FakeKeptBack> =>
      what === 'reason'
        ? { item: { ...each.item, reason: 'unclear' } }
        : { ...each, isDamaged: true };
    this.keptBack.set(
      personId,
      (this.keptBack.get(personId) ?? []).map((each) =>
        each.item.ref === ref ? spoil(each) : each,
      ),
    );
    return this;
  }

  listKeptBack(personId: PersonId): Promise<KeptBack> {
    const stored = this.keptBack.get(personId) ?? [];
    const requests = new Map<RequestRef, KeptBackReminder>();
    for (const { ref, reason, since } of whole(stored)) {
      if (reason === 'left-out') requests.set(ref, { reason, since });
      else if (!requests.has(ref)) requests.set(ref, { reason: 'unclear', since });
    }
    const all = this.replies?.answersInTurn(personId) ?? [];
    const answers = new Map<RequestRef, LastAnswer>();
    for (const ref of new Set(all.map((each) => each.ref))) {
      const { keptBack, last } = standingOf(all.filter((each) => each.ref === ref));
      if (last !== undefined) answers.set(ref, last);
      if (keptBack !== undefined && requests.get(ref)?.reason !== 'left-out') {
        requests.set(ref, keptBack);
      }
    }
    return answer({
      ...(answers.size === 0 ? {} : { answers }),
      requests,
      damaged: stored.some(({ isDamaged }) => isDamaged) ? ['reminder_kept_back.request_ref'] : [],
    });
  }

  /** Each request and reason that is stored, in their order. */
  keptBackRows(personId: PersonId): readonly string[] {
    return (this.keptBack.get(personId) ?? [])
      .map(({ item }) => `${item.ref} ${item.reason}`)
      .sort();
  }

  // Async, so that a refused entry is a rejection as with the real ones.
  async letReminderGo(
    personId: PersonId,
    ref: RequestRef,
    others: readonly RequestRef[],
    { at, entry }: Parameters<RequestRepository['letReminderGo']>[3],
  ): Promise<boolean> {
    const { damaged, requests } = await this.listKeptBack(personId);
    const stored = (this.keptBack.get(personId) ?? []).filter(({ isDamaged }) => !isDamaged);
    const left = stored.filter(
      ({ item }) => item.ref !== ref || (item.reason !== 'left-out' && item.reason !== 'unclear'),
    );
    checkAuditEntry(entry);
    const isForgotten = this.replies?.forgetDamagedMeanings(personId, ref) === true;
    if (damaged.length === 0 && !isForgotten && left.length === stored.length) return false;
    this.audited.push(entry);
    this.keptBack.set(personId, left);
    const unknown = others.filter((other) => !requests.has(other));
    if (damaged.length > 0) this.keepBack(personId, unknown, at, 'unclear');
    return true;
  }

  private keepNews(personId: PersonId, news: News): void {
    this.numbers += 1;
    this.news = [...this.news, { id: this.numbers, personId, news: structuredClone(news) }];
  }

  private isThere(personId: PersonId): boolean {
    return !this.deleted.has(personId) && this.people?.has(personId) !== false;
  }

  private person(personId: PersonId): FakePerson {
    return this.stored.get(personId) ?? NOTHING;
  }

  private change(
    personId: PersonId,
    changed: (person: FakePerson) => Partial<FakePerson>,
  ): boolean {
    if (!this.isThere(personId)) return false;
    const person = this.person(personId);
    this.stored.set(personId, { ...person, ...changed(person), version: person.version + 1 });
    return true;
  }
}

/** Where the real databases find it when their tests damage something. */
const REQUEST = 'request_view.reminder';
const CHECKSUM = 'request_view.checksum';
const LETTER = 'letter.kind';

const versionOf = ({ version }: FakePerson): string => (version === 0 ? '' : String(version));

const answer = <Answer>(value: Answer): Promise<Answer> => Promise.resolve(structuredClone(value));
const unreadable = (personId: PersonId, damage: Damage): Promise<never> =>
  Promise.reject(new UnreadableRequestError(personId, damage));

const whole = <Item>(stored: readonly Stored<Item>[]): Item[] =>
  stored.filter(({ isDamaged }) => isDamaged !== true).map(({ item }) => item);

const damagedIn = (
  stored: readonly Stored<{ readonly ref: RequestRef }>[],
  place: string,
): readonly Damage[] =>
  stored
    .filter(({ isDamaged }) => isDamaged === true)
    .map(({ item }) => ({ ref: item.ref, place }));

const ofRequest = <Item extends { readonly ref: RequestRef }>(
  stored: readonly Stored<Item>[],
  ref: RequestRef,
): readonly Stored<Item>[] => stored.filter(({ item }) => item.ref === ref);

function toSummary({
  log: _log,
  lastLetterId: _lastLetterId,
  theirRef: _theirRef,
  bouncedTo: _bouncedTo,
  formText: _formText,
  notSent: _notSent,
  ...summary
}: KnownRequest): RequestSummary {
  return summary;
}
