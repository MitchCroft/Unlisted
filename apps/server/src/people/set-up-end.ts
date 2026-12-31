import type {
  Actor,
  AccessService,
  FoundPerson,
  Mailboxes,
  People,
  PersonId,
  PersonRepository,
} from '@unlisted/core';
import type { JobStarts } from '../worker/job-starts.js';
import type { KnownPlaces } from './known-places.js';

export interface SetUpEndParts {
  readonly access: Pick<AccessService, 'authorise'>;
  readonly people: Pick<People, 'find'>;
  readonly repository: Pick<PersonRepository, 'noteSetUpFinished'>;
  readonly mailboxes: Pick<Mailboxes, 'isConnected'>;
  readonly jobStarts: Pick<JobStarts, 'add'>;
  readonly places: KnownPlaces;
}

export type SetUpEndResult =
  | FoundPerson
  | { readonly ok: false; readonly reason: 'insufficient_right' }
  | { readonly ok: false; readonly reason: 'no-consent' | 'set-up-not-finished' }
  | { readonly ok: false; readonly reason: 'too-often'; readonly seconds: number };

/**
 * Ends the set-up of a person: somebody agreed, and the mailbox has passed its test, or every letter is sent
 * by hand. Then the first letters are written. They wait until somebody has looked at them, so nothing goes.
 */
export class SetUpEnd {
  /** One after the other for each person, so that a double press starts one job. */
  private readonly last = new Map<PersonId, Promise<unknown>>();

  constructor(private readonly parts: SetUpEndParts) {}

  async finish(actor: Actor, personId: PersonId, byHand: boolean): Promise<SetUpEndResult> {
    // First, so that nobody else can hold up those who may.
    const decision = await this.parts.access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return { ok: false, reason: decision.reason };
    const before = this.last.get(personId) ?? Promise.resolve();
    const own = before.then(
      () => this.finishAlone(actor, personId, byHand),
      () => this.finishAlone(actor, personId, byHand),
    );
    this.last.set(personId, own);
    try {
      return await own;
    } finally {
      if (this.last.get(personId) === own) this.last.delete(personId);
    }
  }

  private async finishAlone(
    actor: Actor,
    personId: PersonId,
    byHand: boolean,
  ): Promise<SetUpEndResult> {
    const { jobStarts, mailboxes, people, places, repository } = this.parts;
    const found = await people.find(actor, personId);
    if (!found.ok) return found;
    const { consent, isSetUp, profile } = found.person;
    if (consent === undefined) return { ok: false, reason: 'no-consent' };
    if (isSetUp) return found;
    if (!byHand && !(await mailboxes.isConnected(personId))) {
      return { ok: false, reason: 'set-up-not-finished' };
    }
    // Upstream writes nothing for some places, so there is nothing to do for these people yet (#48).
    if (places.of(profile)?.hasLetters === true) {
      // Before it is noted: if the app stops in between, somebody presses once more, and what is there
      // already is not written twice. The other way round, nobody would write the letters.
      const started = await jobStarts.add(actor, personId, 'prepare');
      if (!started.queued) {
        return started.reason === 'too-often'
          ? { ok: false, reason: 'too-often', seconds: started.seconds }
          : { ok: false, reason: started.reason };
      }
    }
    await repository.noteSetUpFinished(personId);
    return people.find(actor, personId);
  }
}
