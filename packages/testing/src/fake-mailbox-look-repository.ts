import { mustRemindersWait } from '@unlisted/core';
import type { JobId, LastLook, MailboxLookRepository, PersonId } from '@unlisted/core';

/**
 * In-memory looks for tests. It passes the same contract suite as the real databases
 * (`packages/db/src/reading`). `people` are those who are in the database; left out, it is anybody.
 */
export class FakeMailboxLookRepository implements MailboxLookRepository {
  private readonly looks = new Map<PersonId, LastLook>();
  private readonly people: Set<PersonId> | undefined;

  constructor(people?: Iterable<PersonId>) {
    this.people = people === undefined ? undefined : new Set(people);
  }

  deletePerson(personId: PersonId): this {
    this.people?.delete(personId);
    this.looks.delete(personId);
    return this;
  }

  find(personId: PersonId): Promise<LastLook | undefined> {
    return Promise.resolve(structuredClone(this.looks.get(personId)));
  }

  save(personId: PersonId, look: Omit<LastLook, 'lookedMyselfAt'>): Promise<boolean> {
    if (this.people?.has(personId) === false) return Promise.resolve(false);
    this.looks.set(personId, { ...structuredClone(look), lookedMyselfAt: undefined });
    return Promise.resolve(true);
  }

  lookedMyself(personId: PersonId, jobId: JobId, at: Date): Promise<boolean> {
    const look = this.looks.get(personId);
    if (look?.jobId !== jobId || !mustRemindersWait(look)) return Promise.resolve(false);
    this.looks.set(personId, { ...look, lookedMyselfAt: at });
    return Promise.resolve(true);
  }
}
