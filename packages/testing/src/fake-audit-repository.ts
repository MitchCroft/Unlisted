import { FIRST_ENTRIES, checkAuditEntry, removableBefore } from '@unlisted/core';
import type {
  AuditEntry,
  AuditEntryId,
  AuditLine,
  AuditPage,
  AuditRepository,
  AuditTrail,
  Clock,
  NewAuditEntry,
  PersonId,
  RefusedSignIns,
  WhoseTrail,
} from '@unlisted/core';

/**
 * In-memory audit trail for tests. It passes the same contract suite as the real databases
 * (`packages/db/src/audit`).
 */
export class FakeAuditRepository implements AuditRepository {
  private readonly entries = new Map<AuditEntryId, AuditEntry>();
  private readonly damaged = new Set<AuditEntryId>();

  constructor(private readonly clock: Clock) {}

  /** From now on this entry cannot be read. */
  damage(id: AuditEntryId): this {
    if (!this.entries.has(id)) throw new Error('There is no such entry');
    this.damaged.add(id);
    return this;
  }

  // Async, so that a refused entry is a rejection as with the real ones.
  async add(entry: NewAuditEntry): Promise<void> {
    await Promise.resolve();
    checkAuditEntry(entry);
    if (this.entries.has(entry.id)) throw new Error('This id is taken');
    this.entries.set(entry.id, structuredClone({ ...entry, occurredAt: this.clock.now() }));
  }

  async list(personId: PersonId): Promise<AuditTrail> {
    await Promise.resolve();
    const lines = this.linesOf({ person: personId });
    return {
      entries: lines.flatMap((line) => (line.kind === 'entry' ? [line.entry] : [])),
      damaged: lines.flatMap((line) => (line.kind === 'damaged' ? [line.damage] : [])),
    };
  }

  async page(
    whose: WhoseTrail,
    limit: number,
    after?: AuditEntryId,
  ): Promise<AuditPage | undefined> {
    await Promise.resolve();
    const lines = this.linesOf(whose);
    const begin = after === undefined ? 0 : lines.findIndex((line) => idOf(line) === after) + 1;
    if (after !== undefined && begin === 0) return undefined;
    const shown = lines.slice(begin, begin + limit);
    const last = shown.at(-1);
    const hasMore = lines.length > begin + limit;
    return { lines: shown, next: hasMore && last !== undefined ? idOf(last) : undefined };
  }

  async countRefusedSignIns(since?: Date): Promise<RefusedSignIns> {
    await Promise.resolve();
    const refused = [...this.entries.values()].filter(
      ({ action, occurredAt }) =>
        (action === 'login-refused' || action === 'login-refused-to-account') &&
        (since === undefined || occurredAt >= since),
    );
    const read = refused.filter(({ id }) => !this.damaged.has(id));
    return {
      times: read.reduce((sum, { details }) => sum + Number(details['times']), 0),
      damaged: refused.length - read.length,
    };
  }

  /** As the real ones order and read them. Only the details can be damaged here. */
  private linesOf(whose: WhoseTrail): readonly AuditLine[] {
    return [...this.entries.values()]
      .filter((entry) =>
        'person' in whose
          ? entry.personId === whose.person
          : entry.personId === undefined &&
            (entry.accountId === whose.account ||
              (!this.damaged.has(entry.id) && accountIn(entry) === whose.account)),
      )
      .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || (a.id < b.id ? 1 : -1))
      .map((entry): AuditLine => {
        const { id, occurredAt } = entry;
        const damage = { id, place: 'audit_event.details' };
        return structuredClone(
          this.damaged.has(id) ? { kind: 'damaged', damage, occurredAt } : { kind: 'entry', entry },
        );
      });
  }

  async removeOlderThan(days: number): Promise<number> {
    const believed = [...this.entries.values()].filter(
      ({ occurredAt }) => occurredAt >= FIRST_ENTRIES,
    );
    const before = await removableBefore(days, this.clock.now(), (until) => {
      const times = believed.map(({ occurredAt }) => occurredAt).filter((time) => time <= until);
      return Promise.resolve(times.sort((a, b) => b.getTime() - a.getTime())[0]);
    });
    if (before === undefined) return 0;
    const old = believed.filter(({ occurredAt }) => occurredAt < before);
    for (const { id } of old) this.entries.delete(id);
    return old.length;
  }
}

const idOf = (line: AuditLine): AuditEntryId | undefined =>
  line.kind === 'entry' ? line.entry.id : line.damage.id;
const accountIn = ({ details }: AuditEntry): unknown => details['account'];
