import type { JobId, PersonId } from '../ids.js';
import type { Clock } from '../ports/clock.js';

const KEPT_MS = 24 * 60 * 60_000;
const MOST_SUBJECTS = 100;
const MOST_LETTERS = 300;

interface Kept {
  readonly jobId: JobId;
  readonly at: number;
  readonly subjects: readonly string[];
}

/**
 * The subjects of mail that changed nothing, so that the person finds it in their mailbox. It can be about
 * anything, so they are only here, in the memory of this process, until the next look or for a day, and only
 * the owner of the person gets them. The database has how many there are. A process that did not look itself
 * knows only that.
 */
export class UnclearMail {
  private readonly kept = new Map<PersonId, Kept>();

  constructor(private readonly clock: Clock) {}

  keep(personId: PersonId, jobId: JobId, subjects: readonly string[]): void {
    this.removeOld();
    const its = subjects.slice(0, MOST_SUBJECTS).map((subject) => subject.slice(0, MOST_LETTERS));
    this.kept.set(personId, { jobId, at: this.clock.now().getTime(), subjects: its });
  }

  forget(personId: PersonId): void {
    this.kept.delete(personId);
  }

  /** Those of this look. Undefined when this process does not know them. */
  of(personId: PersonId, jobId: JobId): readonly string[] | undefined {
    this.removeOld();
    const its = this.kept.get(personId);
    return its?.jobId === jobId ? its.subjects : undefined;
  }

  private removeOld(): void {
    const now = this.clock.now().getTime();
    for (const [personId, { at }] of this.kept) {
      if (Math.abs(now - at) >= KEPT_MS) this.kept.delete(personId);
    }
  }
}
