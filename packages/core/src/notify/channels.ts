import type { CredentialStore } from '../credentials/credential-store.js';
import type { Secret } from '../credentials/secret.js';
import { KINDS_SENT_OUTSIDE } from '../events/events.js';
import type { FieldProblem } from '../http/shape.js';
import type { AccountId } from '../ids.js';
import type { ChannelRepository } from '../ports/channel-repository.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { NotifyChannel, TypedFields } from '../ports/notify-channel.js';

export interface ChannelsParts {
  readonly repository: ChannelRepository;
  /** Every channel that this version of the app has. */
  readonly plugins: readonly NotifyChannel[];
  readonly store: Pick<CredentialStore, 'saveChannelSecret' | 'changeChannel'>;
  readonly ids: IdGenerator;
}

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
  /** Also when it is somebody else's. */
  | { readonly ok: false; readonly reason: 'no-such-channel' };

/**
 * What an account enters for its channels outside the app. Turning one off, choosing what goes there and
 * removing it are in `ChannelRepository`, because they need nothing of the kind of channel.
 *
 * Methods throw only the errors of the database.
 */
export class Channels {
  constructor(private readonly parts: ChannelsParts) {}

  async add(accountId: AccountId, kind: string, typed: TypedFields): Promise<SavedChannel> {
    const { ids, plugins, repository, store } = this.parts;
    const plugin = plugins.find((each) => each.kind === kind);
    if (plugin === undefined) return { ok: false, reason: 'no-such-kind' };
    const prepared = plugin.prepare(typed, 'new');
    if (!prepared.ok) return { ok: false, reason: 'problems', problems: prepared.problems };
    const { made, secret, settings } = prepared;
    const id = ids.newId();
    const choice = { isEnabled: true, kinds: KINDS_SENT_OUTSIDE };
    await repository.add({ id, accountId, kind: plugin.kind, settings, ...choice });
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
