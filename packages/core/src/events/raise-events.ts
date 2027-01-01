import type { AccessService, Actor } from '../access/authorise.js';
import { isDamagedAccess } from '../access/damaged-access.js';
import { describeError } from '../errors/describe-error.js';
import { asEventId, type AccountId, type JobId, type PersonId } from '../ids.js';
import type { OutsideMessages } from '../notify/outside-messages.js';
import type { Clock } from '../ports/clock.js';
import type { EventRepository } from '../ports/event-repository.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { Logger } from '../ports/logger.js';
import {
  checkEvent,
  joinPayloads,
  newEvent,
  type AppEvent,
  type EventKind,
  type EventPayload,
} from './events.js';

export interface EventsParts {
  readonly repository: EventRepository;
  readonly access: AccessService;
  readonly outside: Pick<OutsideMessages, 'send'>;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
}

/** Something that happened, of one of the kinds that there are. `HoldMessages` tells the admins of theirs. */
export type Happened = {
  readonly [Kind in ForPeople]: { readonly kind: Kind; readonly payload: EventPayload<Kind> };
}[ForPeople];
type ForPeople = Exclude<EventKind, 'work_on_hold'>;

interface Told {
  /** Whoever finds the message in the app. */
  readonly inside: readonly AccountId[];
  /** Whoever may get it outside as well. `OutsideMessages` asks again, and leaves out a disabled account. */
  readonly outside: readonly Actor[];
}

/**
 * Where jobs say what happened. Each event becomes a message for the owner of the person and for everybody
 * who may manage them. `AccessService` decides that, here and again whenever a message is shown or sent.
 */
export class Events {
  /** For whom the log says that somebody could not be told. */
  private readonly reported = new Set<PersonId>();

  constructor(private readonly parts: EventsParts) {}

  /**
   * Saves what happened to a person in one job, and lets the channels outside know. It waits only for the
   * database, never for a channel.
   *
   * A person gets one message for each kind of event and job. So bring everything of a job at once: what
   * comes later is added to the message in the app, and gives no other one outside. Raising the same again
   * with the same `jobId` changes nothing, also after a call that failed halfway. Without a `jobId`, each
   * call makes a message of its own.
   *
   * Throws the errors of the database, for the caller to log, and an `EventError` for an event that could
   * hold something personal. Then nothing was saved.
   */
  async raise(
    personId: PersonId,
    jobId: JobId | undefined,
    happened: readonly Happened[],
  ): Promise<void> {
    const { repository, outside, clock, ids, logger } = this.parts;
    const events = groupedByKind(personId, clock.now(), happened);
    if (events.length === 0) return;
    const told = await this.whoIsTold(personId);
    for (const event of events) {
      const added = await repository.add(
        { ...event, id: asEventId(ids.newId()), jobId },
        told.inside,
      );
      if (added === undefined) return;
      if (told.inside.length === 0) {
        logger.error('Something happened to a person, and there is nobody who can be told', {
          personId,
        });
      }
      if (added.isNew) outside.send({ ...event, id: added.id }, told.outside);
    }
  }

  private async whoIsTold(personId: PersonId): Promise<Told> {
    const { repository, access, logger } = this.parts;
    const [inside, outside]: [AccountId[], Actor[]] = [[], []];
    let damage: Error | undefined;
    for (const actor of await repository.accountsNear(personId)) {
      try {
        // A disabled account is told too. It sees that only once an admin has enabled it again.
        const decision = await access.authoriseOnceActive(actor, personId, 'manage');
        if (!decision.allowed) continue;
        inside.push(actor.accountId);
        outside.push(actor);
      } catch (error) {
        if (!isDamagedAccess(error)) throw error;
        damage ??= error;
        // The message shows nothing until it is certain that this account may see the person.
        inside.push(actor.accountId);
      }
    }
    if (damage === undefined) {
      this.reported.delete(personId);
    } else if (!this.reported.has(personId)) {
      this.reported.add(personId);
      logger.error(
        'What is stored about who is told of a person cannot be read. Somebody may see no messages ' +
          'about them until it is repaired. Then all of them are there',
        { personId, ...describeError(damage) },
      );
    }
    return { inside, outside };
  }
}

/** One event for each kind. Fails when one of them could hold something personal. */
function groupedByKind(
  personId: PersonId,
  now: Date,
  happened: readonly Happened[],
): readonly AppEvent[] {
  const payloads = new Map<EventKind, EventPayload>();
  for (const { kind, payload } of happened) {
    checkEvent({ kind, payload });
    payloads.set(kind, joinPayloads(kind, payloads.get(kind) ?? {}, payload).payload);
  }
  return [...payloads].map(([kind, payload]) => newEvent(kind, personId, now, payload));
}
