import type { EventKind } from '../events/events.js';
import type { AccountId } from '../ids.js';
import type { DeliveryProblem } from './notify-channel.js';

/** What a person chooses for each channel alike. */
export interface ChannelChoice {
  readonly isEnabled: boolean;
  /** What goes there. `KINDS_SENT_OUTSIDE` for a new one, until the person chooses. */
  readonly kinds: readonly EventKind[];
}

export interface DeliveryFailure {
  readonly at: Date;
  readonly problem: DeliveryProblem;
}

/** A channel of an account, without its secret: that is only for `CredentialReader`. */
export interface Channel extends ChannelChoice {
  readonly id: string;
  readonly accountId: AccountId;
  /** `NotifyChannel.kind` */
  readonly kind: string;
  /** Nothing secret. */
  readonly settings: Readonly<Record<string, unknown>>;
  /** Undefined when the last message arrived, or when there was none. */
  readonly failure: DeliveryFailure | undefined;
}

export interface ChannelList {
  /** In the order of their ids. */
  readonly channels: readonly Channel[];
  /** The table and the column of each one that is left out because it cannot be read. */
  readonly damaged: readonly string[];
}

/**
 * The channels outside the app. Every method names the account, and the channel of another one is treated
 * as one that does not exist. Errors never repeat a stored value. The secrets are saved with
 * `CredentialStore` and read with `CredentialReader`.
 */
export interface ChannelRepository {
  list(accountId: AccountId): Promise<ChannelList>;
  /** Fails when the id is taken. */
  add(channel: Omit<Channel, 'failure'>): Promise<void>;
  /** Changes what is given, and leaves the rest. False when the account has no such channel. */
  choose(accountId: AccountId, id: string, choice: Partial<ChannelChoice>): Promise<boolean>;
  /** Its secret goes with it. */
  remove(accountId: AccountId, id: string): Promise<void>;
  /** How the last message went. Undefined when it arrived. Does nothing for a channel that is gone. */
  saveOutcome(
    accountId: AccountId,
    id: string,
    failure: DeliveryFailure | undefined,
  ): Promise<void>;
}
