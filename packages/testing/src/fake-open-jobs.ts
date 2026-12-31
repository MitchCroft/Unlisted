import type { JobKind, OpenJobs, PersonId } from '@unlisted/core';

/** Whoever is in `people` has a job that waits or runs. `add` also says of which kind it is. */
export class FakeOpenJobs implements OpenJobs {
  readonly people = new Set<PersonId>();
  private readonly kinds = new Map<PersonId, Set<JobKind>>();

  add(personId: PersonId, kind: JobKind): void {
    this.people.add(personId);
    this.kinds.set(personId, new Set([...(this.kinds.get(personId) ?? []), kind]));
  }

  /** All jobs of this person have ended. */
  end(personId: PersonId): void {
    this.people.delete(personId);
    this.kinds.delete(personId);
  }

  hasOpenJobs(personId: PersonId, kind?: JobKind): Promise<boolean> {
    return Promise.resolve(
      kind === undefined ? this.people.has(personId) : this.kinds.get(personId)?.has(kind) === true,
    );
  }
}
