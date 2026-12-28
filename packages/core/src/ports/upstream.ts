import type { PersonId, RequestRef } from '../ids.js';

/**
 * The only boundary that knows about the upstream tool (fuck-data-brokers). The real implementation
 * lives in packages/upstream-adapter and runs upstream as one subprocess per job, with a scrubbed
 * environment and the person's own folder as FDB_HOME. Nothing outside the adapter may mention
 * upstream's commands, environment variables or state.json shape.
 */
export interface UpstreamGateway {
  /** Create or update the person's upstream profile. */
  setProfile(personId: PersonId, profile: PersonProfile): Promise<void>;
  /** Refresh lists and write the next batch of letters and reminders. Never sends. */
  prepare(personId: PersonId): Promise<PrepareResult>;
  /** Send what is queued. Upstream sends its whole queue; there is no per-request send. */
  sendQueued(personId: PersonId, options: SendOptions): Promise<SendResult>;
  /** Read the mailbox, classify replies, queue answers and notices. */
  readReplies(personId: PersonId): Promise<ReadRepliesResult>;
  /** Current requests for a person, read from upstream's files. */
  listRequests(personId: PersonId): Promise<readonly UpstreamRequest[]>;
}

export interface PersonProfile {
  readonly name: string;
  readonly email: string;
  readonly city?: string;
  readonly region?: string;
  readonly country?: string;
  /** Upstream jurisdiction key, taken from upstream's own list. */
  readonly place: string;
}

export interface SendOptions {
  /** Answers the first-letter warning. Without it upstream holds first letters. */
  readonly acceptFirstLetterWarning: boolean;
  readonly limit?: number;
}

export interface PrepareResult {
  readonly written: number;
}

export interface SendResult {
  readonly sent: number;
  readonly heldForConsent: number;
  readonly refused: number;
}

export interface ReadRepliesResult {
  readonly matched: number;
}

/** A request as read from upstream; `state` is upstream's own state name, not yet mapped. */
export interface UpstreamRequest {
  readonly ref: RequestRef;
  readonly brokerName: string;
  readonly state: string;
  readonly via: 'email' | 'form' | 'unknown';
  readonly sentAt?: Date;
  readonly dueAt?: Date;
}
