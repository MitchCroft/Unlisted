import { FIRST_ENTRIES, checkAuditEntry, removableBefore } from '@unlisted/core';
import type {
  AuditEntry,
  AuditEntryId,
  AuditPage,
  AuditRepository,
  AuditTrail,
  Clock,
  NewAuditEntry,
  PersonId,
  RefusedSignIns,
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

  list(personId: PersonId): Promise<AuditTrail> {
    const its = [...this.entries.values()]
      .filter((entry) => entry.personId === personId)
      .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || (a.id < b.id ? 1 : -1));
    const isDamaged = ({ id }: AuditEntry): boolean => this.damaged.has(id);
    return Promise.resolve({
      entries: structuredClone(its.filter((entry) => !isDamaged(entry))),
      damaged: its.filter(isDamaged).map(({ id }) => ({ id, place: 'audit_event.details' })),
    });
  }

  page(): Promise<AuditPage | undefined> {
    return Promise.resolve({ lines: [], next: undefined });
  }

  countRefusedSignIns(): Promise<RefusedSignIns> {
    return Promise.resolve({ times: 0, damaged: 0 });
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
