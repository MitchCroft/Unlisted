import type { CredentialStore } from '../credentials/credential-store.js';
import type { Secret } from '../credentials/secret.js';
import { KINDS_SENT_OUTSIDE } from '../events/events.js';
import type { FieldProblem } from '../http/shape.js';
import type { AccountId } from '../ids.js';
import { OneAtATime } from '../limits/one-at-a-time.js';
import type { ChannelRepository } from '../ports/channel-repository.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { NotifyChannel, PreparedChannel, TypedFields } from '../ports/notify-channel.js';

export interface ChannelsParts {
  readonly repository: ChannelRepository;
  /** Every channel that this version of the app has. */
  readonly plugins: readonly NotifyChannel[];
  readonly store: Pick<CredentialStore, 'saveChannelSecret' | 'changeChannel'>;
  readonly ids: IdGenerator;
}

/** More than anybody needs. Each one is asked for every message, so nobody can have any number of them. */
export const MOST_CHANNELS = 5;

export type SavedChannel =
  | {
      readonly ok: true;
      readonly id: string;
      /** Secrets that the app has made up, by their fields. Nobody can read them again after this. */
      readonly made: Readonly<Record<string, Secret>>;
    }
  | { readonly ok: false; readonly reason: 'problems'; readonly problems: readonly FieldProblem[] }
  /** This version of the app has no such channel. */
  | { readonly ok: false; readonly reason: 'no-such-kind' }
  /** One has to go before another one can come. */
  | { readonly ok: false; readonly reason: 'too-many'; readonly most: number }
  /** Also when it is somebody else's. */
  | { readonly ok: false; readonly reason: 'no-such-channel' };

/**
 * What an account enters for its channels outside the app. Turning one off, choosing what goes there and
 * removing it are in `ChannelRepository`, because they need nothing of the kind of channel.
 *
 * Methods throw only the errors of the database.
 */
export class Channels {
  /** So that two at the same moment cannot both be the last one. */
  private readonly adding = new OneAtATime<AccountId>();

  constructor(private readonly parts: ChannelsParts) {}

  async add(accountId: AccountId, kind: string, typed: TypedFields): Promise<SavedChannel> {
    const { plugins } = this.parts;
    const plugin = plugins.find((each) => each.kind === kind);
    if (plugin === undefined) return { ok: false, reason: 'no-such-kind' };
    const prepared = plugin.prepare(typed, 'new');
    if (!prepared.ok) return { ok: false, reason: 'problems', problems: prepared.problems };
    return this.adding.run(accountId, () => this.save(accountId, plugin.kind, prepared));
  }

  private async save(
    accountId: AccountId,
    kind: string,
    { made, secret, settings }: PreparedChannel & { readonly ok: true },
  ): Promise<SavedChannel> {
    const { ids, repository, store } = this.parts;
    // One that cannot be read does not count, because nobody can remove it.
    const { channels } = await repository.list(accountId);
    if (channels.length >= MOST_CHANNELS) {
      return { ok: false, reason: 'too-many', most: MOST_CHANNELS };
    }
    const id = ids.newId();
    const choice = { isEnabled: true, kinds: KINDS_SENT_OUTSIDE };
    await repository.add({ id, accountId, kind, settings, ...choice });
    try {
      if (secret !== undefined) await store.saveChannelSecret(accountId, id, secret);
    } catch (error) {
      await repository.remove(accountId, id);
      throw error;
    }
    return { ok: true, id, made };
  }

  /**
   * Replaces all that was entered, in one step. So another address never gets a secret that was entered for the
   * one before: everything has to be typed again, and what is left out is gone.
   */
  async change(accountId: AccountId, id: string, typed: TypedFields): Promise<SavedChannel> {
    const { plugins, repository, store } = this.parts;
    const { channels } = await repository.list(accountId);
    const channel = channels.find((each) => each.id === id);
    if (channel === undefined) return { ok: false, reason: 'no-such-channel' };
    const plugin = plugins.find(({ kind }) => kind === channel.kind);
    if (plugin === undefined) return { ok: false, reason: 'no-such-kind' };
    const prepared = plugin.prepare(typed, 'change');
    if (!prepared.ok) return { ok: false, reason: 'problems', problems: prepared.problems };
    const { made, secret, settings } = prepared;
    const isThere = await store.changeChannel(accountId, id, { settings, secret });
    return isThere ? { ok: true, id, made } : { ok: false, reason: 'no-such-channel' };
  }
}

/**
 * The topic that the app has made up for a channel, for the one answer that shows it. It takes only what `add`
 * or `change` has just given back, so nothing that is stored can come out of here.
 */
export const madeTopicOf = ({ made }: SavedChannel & { readonly ok: true }): string | undefined =>
  made['topic']?.reveal();
