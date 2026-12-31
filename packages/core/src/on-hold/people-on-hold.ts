import type { Actor } from '../access/authorise.js';
import type { PersonId } from '../ids.js';
import type { EventRepository } from '../ports/event-repository.js';
import type { PersonFolders } from '../ports/person-folders.js';
import type { PersonRepository } from '../ports/person-repository.js';
import type { RecordCheck, RecordProblem, UseResult } from '../record-check/record-check.js';

export interface PeopleOnHoldParts {
  /** The one that guards the jobs. */
  readonly check: Pick<RecordCheck, 'look' | 'useWhatIsThere'>;
  readonly people: Pick<PersonRepository, 'listWithFolder'>;
  readonly folders: Pick<PersonFolders, 'placeOf'>;
  readonly holds: Pick<EventRepository, 'holdOf'>;
}

/** Somebody whose work is on hold. It names no company, and has nothing of a letter or a reply. */
export interface PersonOnHold {
  readonly id: PersonId;
  /** Undefined when it is damaged. */
  readonly name: string | undefined;
  readonly why:
    | RecordProblem
    /** Nothing in the folder can be used. The log says why. */
    | 'cannot-read'
    /** A job from before is not over yet, which takes some minutes at most. Then look again. */
    | 'jobs-left';
  /** When the admins were told. Undefined when nobody was. */
  readonly since: Date | undefined;
  /** The folder in which the copy has to be put back. */
  readonly place: string;
  /** The day of the newest entry in the record that is there, such as `2026-12-01`. */
  readonly lastEntryOn: string | undefined;
  /** Of what is there, for `useWhatIsThere`. Without one, the person begins from nothing. */
  readonly fingerprint: string | undefined;
}

export type PeopleOnHoldResult =
  | { readonly ok: true; readonly people: readonly PersonOnHold[] }
  | { readonly ok: false; readonly reason: 'only-admins' };

/** The page "On hold" of an admin. It looks into the folder of everybody each time that it is asked. */
export class PeopleOnHold {
  constructor(private readonly parts: PeopleOnHoldParts) {}

  /** Throws only the errors of the database. */
  async list(actor: Actor): Promise<PeopleOnHoldResult> {
    if (actor.role !== 'admin') return { ok: false, reason: 'only-admins' };
    const { check, folders, holds, people } = this.parts;
    const found: PersonOnHold[] = [];
    for (const { id, displayName } of await people.listWithFolder()) {
      const seen = await check.look(actor, id);
      if (seen.ok ? seen.problem === undefined : NOT_HERE.has(seen.reason)) continue;
      const hold = await holds.holdOf(id);
      const why = seen.ok ? seen.problem : (seen.reason as 'cannot-read' | 'jobs-left');
      // That alone only means that a job is at work, as for anybody.
      if (why === undefined || (why === 'jobs-left' && hold === undefined)) continue;
      const there = seen.ok && seen.problem !== undefined ? seen : undefined;
      found.push({
        id,
        name: displayName,
        why,
        since: hold?.since,
        place: folders.placeOf(id),
        lastEntryOn: there?.lastEntryOn,
        fingerprint: there?.fingerprint,
      });
    }
    return { ok: true, people: found };
  }

  /** See `RecordCheck.useWhatIsThere`. */
  useWhatIsThere(actor: Actor, personId: PersonId, shown: string | undefined): Promise<UseResult> {
    return this.parts.check.useWhatIsThere(actor, personId, shown);
  }
}

/** Somebody who was deleted in the meantime. */
const NOT_HERE: ReadonlySet<string> = new Set(['no_such_person', 'only-admins']);
