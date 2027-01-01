import type { ListedForm, PersonId, RequestRef, WaitingFormRepository } from '@unlisted/core';

/**
 * Waiting forms in memory, for tests. It passes the same contract suite as the real databases
 * (`packages/db/src/replies`). `people` are those who are in the database; left out, it is anybody.
 */
export class FakeWaitingFormRepository implements WaitingFormRepository {
  private readonly forms = new Map<PersonId, readonly ListedForm[]>();

  constructor(private readonly people?: ReadonlySet<PersonId>) {}

  /** The database deletes them with the person. */
  removePerson(personId: PersonId): void {
    this.forms.delete(personId);
  }

  save(personId: PersonId, forms: readonly ListedForm[]): Promise<boolean> {
    if (this.people?.has(personId) === false) return Promise.resolve(false);
    this.forms.set(personId, structuredClone(forms));
    return Promise.resolve(true);
  }

  find(personId: PersonId, ref: RequestRef): Promise<ListedForm | undefined> {
    const found = this.forms.get(personId)?.find(({ form }) => form.ref === ref);
    return Promise.resolve(structuredClone(found));
  }
}
