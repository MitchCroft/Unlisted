import type { PersonId } from '../ids.js';
import { describeError } from '../errors/describe-error.js';
import type { Clock } from '../ports/clock.js';
import type { Logger } from '../ports/logger.js';
import type { Damage, RequestRepository, StoredRequests } from '../ports/request-repository.js';
import type { SendingRepository } from '../ports/sending-repository.js';
import type { UpstreamGateway, UpstreamRecord } from '../ports/upstream.js';
import { settledBy } from '../sending/changes.js';
import { changesFrom, whyNotNewest } from './changes.js';
import { fromRecord } from './from-record.js';

export interface RequestReadModelParts {
  readonly gateway: Pick<UpstreamGateway, 'readRecord'>;
  readonly repository: Pick<RequestRepository, 'load' | 'save'>;
  readonly sendings: Pick<SendingRepository, 'listInDoubt' | 'settle'>;
  readonly clock: Clock;
  readonly logger: Logger;
}

export type RebuildProblem =
  /** The person's folder or the record in it cannot be read. */
  | 'cannot-read'
  /** There is no record any more, although there was one. */
  | 'lost'
  /** The record is not as new as what is stored: something that the app saw there is not in it. */
  | 'older'
  /** There is no such person any more. */
  | 'gone'
  /** Other rebuilds of the same person were faster each time. What they saved is there. */
  | 'busy';

export type RebuildResult =
  | {
      readonly ok: true;
      /**
       * What was stored until now, and what is stored since. Each change is in the result of exactly one
       * rebuild. `before` is undefined the first time, when everything is new to the app.
       */
      readonly before: StoredRequests | undefined;
      readonly after: Pick<StoredRequests, 'readAt' | 'requests' | 'waiting'>;
    }
  /** Nothing was changed, and the log says why. */
  | { readonly ok: false; readonly problem: RebuildProblem };

/**
 * One is enough while the person is locked, and a second one after a letter in doubt was settled. More can
 * only come from a process that lost its lock.
 */
const TRIES = 5;

const MESSAGES: Readonly<Record<RebuildProblem, string>> = {
  'cannot-read':
    'The requests of a person could not be read from their folder. The app goes on showing what it ' +
    'read before',
  lost:
    'The record of the requests of a person is gone from their folder. Restore the folder from a ' +
    'backup. The app goes on showing what it read before',
  older:
    'The record of the requests of a person is older than what the app read before. Either an earlier ' +
    'copy was put back in their folder, or the last save there was lost in a power cut, or what the ' +
    'database holds about them is damaged. The app goes on showing what it read before',
  gone:
    'The requests of a person were not brought up to date, because the person is not in the app any ' +
    'more',
  busy:
    'The requests of a person were not brought up to date, because something else changed them at the ' +
    'same time again and again',
};

/**
 * Keeps the requests and letters that the app shows in step with upstream's record. It reads the record
 * once and changes what differs, in one step. Whatever goes wrong with the record leaves the rows as
 * they are: a list that is out of date says when it was read, and an empty one would look like nothing
 * was ever sent.
 *
 * Methods throw only the errors of the database, which are for the caller to log.
 */
export class RequestReadModel {
  /** What is in the log about each person, so that it is there once and not after every job. */
  private readonly problems = new Map<PersonId, string>();
  private readonly lostLetters = new Map<PersonId, string>();

  constructor(private readonly parts: RequestReadModelParts) {}

  /**
   * Brings the stored rows of one person up to date. Everybody else's stay as they are.
   *
   * `acceptOlder` is for an operator who has restored an older copy on purpose. Requests that are not in
   * it go from the list. Letters that went stay.
   */
  async rebuild(
    personId: PersonId,
    { acceptOlder = false }: { readonly acceptOlder?: boolean } = {},
  ): Promise<RebuildResult> {
    const { clock, gateway, repository } = this.parts;
    for (let tries = 0; tries < TRIES; tries += 1) {
      // First what is stored, then the file. So the file is at least as new as what is stored, and
      // `save` refuses if anything was stored since.
      const before = await repository.load(personId);
      if (before === undefined) return this.failed(personId, 'gone');
      const readAt = clock.now();
      let record: UpstreamRecord;
      try {
        record = await gateway.readRecord(personId);
      } catch (error) {
        return this.failed(personId, 'cannot-read', error);
      }
      const read = fromRecord(record);
      const problem = acceptOlder ? undefined : whyNotNewest(before, record, read);
      if (problem !== undefined) return this.failed(personId, problem);
      // First what the record tells about letters in doubt: only the app knows their address. What was
      // read before that is out of date then.
      if (await this.settle(personId, record)) continue;
      const changes = {
        readAt,
        ...changesFrom(before, read),
        ...(acceptOlder ? { isOtherCopy: true } : {}),
      };
      if (await repository.save(personId, before.version, changes)) {
        this.problems.delete(personId);
        this.logDamage(personId, before.damaged);
        const { requests, waiting } = read;
        return {
          ok: true,
          before: before.readAt === undefined ? undefined : before,
          after: { readAt, requests, waiting },
        };
      }
    }
    return this.failed(personId, 'busy');
  }

  /** Whether that changed what is stored. */
  private async settle(personId: PersonId, record: UpstreamRecord): Promise<boolean> {
    const { sendings } = this.parts;
    const settled = settledBy(record, await sendings.listInDoubt(personId));
    return settled.length > 0 && sendings.settle(personId, settled);
  }

  private failed(personId: PersonId, problem: RebuildProblem, error?: unknown): RebuildResult {
    const fields = error === undefined ? {} : describeError(error);
    const entry = JSON.stringify([problem, fields]);
    if (this.problems.get(personId) !== entry) {
      this.problems.set(personId, entry);
      // Somebody deleted the person while a job went on. Nothing is wrong then.
      const level = problem === 'gone' ? 'warn' : 'error';
      this.parts.logger[level](MESSAGES[problem], { personId, ...fields });
    }
    return { ok: false, problem };
  }

  private logDamage(
    personId: PersonId,
    { record, requests, waiting, sent }: StoredRequests['damaged'],
  ): void {
    const { logger } = this.parts;
    const repaired = placesOf([...record, ...requests, ...waiting]);
    if (repaired.length > 0) {
      logger.warn(
        'Some of what is stored about the requests of a person was damaged. It was written again from ' +
          'their folder',
        { personId, places: repaired },
      );
    }
    const places = placesOf(sent);
    const entry = JSON.stringify([places, sent.length]);
    if (places.length === 0) this.lostLetters.delete(personId);
    else if (this.lostLetters.get(personId) !== entry) {
      this.lostLetters.set(personId, entry);
      logger.error(
        'Letters that went for a person are damaged in the database and cannot be read. A backup of ' +
          'the database may still have them',
        { personId, places },
      );
    }
  }
}

const placesOf = (damaged: readonly Damage[]): readonly string[] => [
  ...new Set(damaged.map(({ place }) => place)),
];
