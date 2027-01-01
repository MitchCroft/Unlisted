import type { Secret } from '../credentials/secret.js';
import type { EventSeverity } from '../events/events.js';
import type { FieldProblem } from '../http/shape.js';
import type { StopSignal } from '../jobs/job-handler.js';

/** Something that a person has to fill in to use a channel, such as the address of a server. */
export interface ChannelField {
  /** Its name in `NotifyTarget.settings`, unless it is secret. */
  readonly name: string;
  readonly label: string;
  readonly hint?: string;
  /** Whoever knows it can read or send messages. It is stored encrypted and never shown again. */
  readonly isSecret: boolean;
  readonly isOptional: boolean;
}

/** Where the messages of one account go. */
export interface NotifyTarget {
  /** Whatever is stored. The channel checks it, and nothing in it is secret. */
  readonly settings: Readonly<Record<string, unknown>>;
  /** One text with all of the channel's secret fields, in a form that only the channel knows. */
  readonly secret: Secret | undefined;
}

/** Everything that leaves the app. A channel is given nothing of the event itself. */
export interface NotifyMessage {
  /** Fixed words for the kind of event, with a number at most. */
  readonly text: string;
  readonly severity: EventSeverity;
  /** Opens the message in the app, after signing in. It tells nobody what the message is about. */
  readonly link: string;
}

/**
 * Why a message did not arrive. These words are stored and shown, so there is nothing personal in them.
 * One that was used once keeps its meaning.
 */
export const DELIVERY_PROBLEMS = [
  /** The stored settings are incomplete or cannot be used. */
  'settings',
  /** The stored secret does not open with this key. */
  'secret',
  'not-reached',
  /** It was reached, and did not answer in time. */
  'no-answer',
  /** It did not accept the token or the password. */
  'sign-in-refused',
  'refused',
  'other',
] as const;
export type DeliveryProblem = (typeof DELIVERY_PROBLEMS)[number];

/** What a channel throws. The message is fixed, and never has text from outside or from the settings. */
export class ChannelError extends Error {
  constructor(
    readonly problem: DeliveryProblem,
    options?: ErrorOptions,
  ) {
    super(`A message could not be sent (${problem})`, options);
  }
}

/** What a person typed, by the names of the fields. */
export type TypedFields = Readonly<Record<string, string | undefined>>;

export type PreparedChannel =
  | {
      readonly ok: true;
      /** For `NotifyTarget`. Nothing in it is secret. */
      readonly settings: Readonly<Record<string, unknown>>;
      readonly secret: Secret | undefined;
      /**
       * Secrets that the app has made up, by their fields. Show them once, when they are saved: the person needs
       * them, and nobody can read them again afterwards.
       */
      readonly made: Readonly<Record<string, Secret>>;
    }
  | { readonly ok: false; readonly problems: readonly FieldProblem[] };

/**
 * A way for messages to reach a person outside the app, such as ntfy. It knows how to send one message,
 * and nothing about people, events or who gets what: `OutsideMessages` decides that for all channels
 * alike. So a new one needs only this, and its name in the list of channels.
 *
 * The message centre in the app is not one of these. It is saved together with the event, so nobody can
 * switch it off, and nothing outside can keep a message from it.
 */
export interface NotifyChannel {
  /** Its name in the database. It never changes. */
  readonly kind: string;
  /** What people call it. */
  readonly name: string;
  readonly fields: readonly ChannelField[];
  /**
   * Makes what is stored of what somebody typed, and asks nobody. For a `new` channel it may fill in what is
   * missing. For a `change` it must not: everything is typed again, so that no secret goes along to another
   * server (`Channels.change`).
   */
  prepare(typed: TypedFields, purpose: 'new' | 'change'): PreparedChannel;
  /**
   * Settles when the other side has taken the message. Throws a `ChannelError` otherwise. Ends soon after
   * `stop`, which comes when it takes too long and when the app stops. The caller tries again.
   */
  send(target: NotifyTarget, message: NotifyMessage, stop: StopSignal): Promise<void>;
}
