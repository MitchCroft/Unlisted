import type { PersonId } from '@unlisted/core';
import { MailStop, type MailFailure } from './failures.js';
import type { GatewayParts } from './job.js';

const ENDED: MailFailure = {
  stopped: 'no-consent',
  reason: 'the person has no consent, or not the one that this send began with',
};
const UNKNOWN: MailFailure = {
  stopped: 'no-consent',
  reason: 'nobody can tell whether the person still has a consent',
};

/**
 * The consent that one send goes by. When it ends, the send ends, also if somebody agrees again at once:
 * what waits was approved under the one before.
 */
export class ConsentOfSend {
  /** Taking a consent back gives the details another version, so no two that count have the same. */
  private version: number | undefined;

  constructor(
    private readonly personId: PersonId,
    private readonly people: GatewayParts['people'],
  ) {}

  /** Why no letter may go now. Never fails: when the person cannot be read, that is the reason. */
  async whyNot(): Promise<MailStop | undefined> {
    let version: number | undefined;
    try {
      version = (await this.people.find(this.personId))?.consent?.profileVersion;
    } catch (cause) {
      return new MailStop(UNKNOWN, { cause });
    }
    this.version ??= version;
    return version === undefined || version !== this.version ? new MailStop(ENDED) : undefined;
  }
}

/** For when nobody has answered that question in time. */
export const noAnswer = (): MailStop => new MailStop(UNKNOWN);
