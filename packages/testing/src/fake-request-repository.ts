import { UnreadableRequestError } from '@unlisted/core';
import type {
  Damage,
  KeptLetter,
  KnownRequest,
  PersonId,
  RequestChanges,
  RequestList,
  RequestRef,
  RequestRepository,
  RequestSummary,
  RequestWithLetters,
  StoredRequests,
  WaitingLetter,
} from '@unlisted/core';

interface Stored<Item> {
  readonly item: Item;
  readonly isDamaged?: boolean;
}

interface FakePerson {
  readonly version: number;
  readonly readAt: Date | undefined;
  readonly fingerprint: string | undefined;
  readonly requests: readonly Stored<KnownRequest>[];
  readonly waiting: readonly Stored<WaitingLetter>[];
  readonly sent: readonly Stored<KeptLetter>[];
}

const NOTHING: FakePerson = {
  version: 0,
  readAt: undefined,
  fingerprint: undefined,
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

  constructor(people?: Iterable<PersonId>) {
    this.people = people === undefined ? undefined : new Set(people);
  }

  /** The person is deleted, and everything stored about them goes with them. */
  deletePerson(personId: PersonId): this {
    this.deleted.add(personId);
    this.stored.delete(personId);
    return this;
  }

  /** From now on this cannot be read, until it is written again. */
  damage(personId: PersonId, what: 'request' | 'waiting' | 'sent', ref: RequestRef): this {
    const person = this.person(personId);
    const spoil = <Item extends { readonly ref: RequestRef }>(
      items: readonly Stored<Item>[],
    ): readonly Stored<Item>[] =>
      items.map((each) => (each.item.ref === ref ? { ...each, isDamaged: true } : each));
    this.stored.set(personId, {
      ...person,
      ...(what === 'request' ? { requests: spoil(person.requests) } : {}),
      ...(what === 'waiting' ? { waiting: spoil(person.waiting) } : {}),
      ...(what === 'sent' ? { sent: spoil(person.sent) } : {}),
    });
    return this;
  }

  list(personId: PersonId): Promise<RequestList> {
    const { readAt, requests } = this.person(personId);
    return answer({
      readAt,
      requests: whole(requests).map(toSummary),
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
      request: found.item,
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
    const { version, readAt, fingerprint, requests, waiting, sent } = this.person(personId);
    return answer({
      version: version === 0 ? '' : String(version),
      readAt,
      fingerprint,
      requests: whole(requests),
      waiting: whole(waiting),
      sent: whole(sent),
      damaged: {
        record: [],
        requests: requests
          .filter(({ isDamaged }) => isDamaged === true)
          .map(({ item: { ref, sentAt } }) => ({
            ref,
            place: REQUEST,
            went: sentAt !== undefined,
          })),
        waiting: damagedIn(waiting, LETTER),
        sent: damagedIn(sent, LETTER),
      },
    });
  }

  async save(personId: PersonId, basedOn: string, given: RequestChanges): Promise<boolean> {
    const { readAt, fingerprint, changed, removed, waiting, sent } = structuredClone(given);
    if ((await this.load(personId))?.version !== basedOn) return false;
    const gone = new Set([...(removed === 'all' ? [] : removed), ...changed.map(({ ref }) => ref)]);
    return this.change(personId, (person) => ({
      readAt,
      fingerprint,
      requests: [
        ...(removed === 'all' ? [] : person.requests.filter(({ item }) => !gone.has(item.ref))),
        ...changed.map((item) => ({ item })),
      ].sort((a, b) => (a.item.ref < b.item.ref ? -1 : 1)),
      waiting: waiting?.map((item) => ({ item })) ?? person.waiting,
      sent: [...person.sent, ...sent.map((item) => ({ item }))],
    }));
  }

  addSent(personId: PersonId, letters: readonly KeptLetter[]): Promise<boolean> {
    const added = structuredClone(letters).map((item) => ({ item }));
    return Promise.resolve(this.change(personId, ({ sent }) => ({ sent: [...sent, ...added] })));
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
const LETTER = 'letter.kind';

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
  theirRef: _theirRef,
  bouncedTo: _bouncedTo,
  formText: _formText,
  ...summary
}: KnownRequest): RequestSummary {
  return summary;
}
