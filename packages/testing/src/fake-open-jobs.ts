import type { OpenJobs, PersonId } from '@unlisted/core';

/** Whoever is in `people` has a job that waits or runs. */
export class FakeOpenJobs implements OpenJobs {
  readonly people = new Set<PersonId>();

  hasOpenJobs(personId: PersonId): Promise<boolean> {
    return Promise.resolve(this.people.has(personId));
  }
}
