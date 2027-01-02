import { asAuditEntryId, type NewAuditEntry } from '../audit/audit-entry.js';
import type { CredentialStore } from '../credentials/credential-store.js';
import type { Secret } from '../credentials/secret.js';
import { describeError } from '../errors/describe-error.js';
import { KINDS_SENT_OUTSIDE } from '../events/events.js';
import type { FieldProblem } from '../http/shape.js';
import type { AccountId } from '../ids.js';
import { OneAtATime } from '../limits/one-at-a-time.js';
import type { AuditRepository } from '../ports/audit-repository.js';
import type { ChannelChoice, ChannelRepository } from '../ports/channel-repository.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { Logger } from '../ports/logger.js';
import type { NotifyChannel, PreparedChannel, TypedFields } from '../ports/notify-channel.js';

export interface ChannelsParts {
  readonly repository: ChannelRepository;
  /** Every channel that this version of the app has. */
  readonly plugins: readonly NotifyChannel[];
  readonly store: Pick<CredentialStore, 'saveChannelSecret' | 'changeChannel'>;
  /** Gets an entry for each change that was saved, and never where the messages go. */
  readonly audit: Pick<AuditRepository, 'add'>;
  readonly ids: IdGenerator;
  readonly logger: Logger;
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
 * What an account does with its channels outside the app. Whoever finds a browser that was left open can add one
 * of their own, so each change is in the audit trail, except for which messages go there.
 *
 * Methods throw only the errors of the database.
 */
export class Channels {
  /** So that two at the same moment cannot both be the last one, and one change is one entry. */
  private readonly changing = new OneAtATime<AccountId>();

  constructor(private readonly parts: ChannelsParts) {}

  async add(accountId: AccountId, kind: string, typed: TypedFields): Promise<SavedChannel> {
    const { plugins } = this.parts;
    const plugin = plugins.find((each) => each.kind === kind);
    if (plugin === undefined) return { ok: false, reason: 'no-such-kind' };
    const prepared = plugin.prepare(typed, 'new');
    if (!prepared.ok) return { ok: false, reason: 'problems', problems: prepared.problems };
    return this.changing.run(accountId, () => this.save(accountId, plugin.kind, prepared));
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
    await this.note(accountId, { action: 'channel-added', details: {} });
    return { ok: true, id, made };
  }

  /**
   * Replaces all that was entered, in one step. So another address never gets a secret that was entered for the
   * one before: everything has to be typed again, and what is left out is gone.
   */
  async change(accountId: AccountId, id: string, typed: TypedFields): Promise<SavedChannel> {
    const { plugins, store } = this.parts;
    const channel = await this.find(accountId, id);
    if (channel === undefined) return { ok: false, reason: 'no-such-channel' };
    const plugin = plugins.find(({ kind }) => kind === channel.kind);
    if (plugin === undefined) return { ok: false, reason: 'no-such-kind' };
    const prepared = plugin.prepare(typed, 'change');
    if (!prepared.ok) return { ok: false, reason: 'problems', problems: prepared.problems };
    const { made, secret, settings } = prepared;
    const isThere = await store.changeChannel(accountId, id, { settings, secret });
    if (!isThere) return { ok: false, reason: 'no-such-channel' };
    await this.note(accountId, { action: 'channel-changed', details: {} });
    return { ok: true, id, made };
  }

  /** Changes what is given, and leaves the rest. False when the account has no such channel. */
  choose(accountId: AccountId, id: string, choice: Partial<ChannelChoice>): Promise<boolean> {
    return this.changing.run(accountId, async () => {
      const before = await this.find(accountId, id);
      if (!(await this.parts.repository.choose(accountId, id, choice))) return false;
      const { isEnabled: on = before?.isEnabled } = choice;
      if (on !== undefined && on !== before?.isEnabled) {
        await this.note(accountId, { action: 'channel-switched', details: { on } });
      }
      return true;
    });
  }

  /** Its secret goes with it. False when the account has no such channel. */
  remove(accountId: AccountId, id: string): Promise<boolean> {
    return this.changing.run(accountId, async () => {
      if ((await this.find(accountId, id)) === undefined) return false;
      await this.parts.repository.remove(accountId, id);
      await this.note(accountId, { action: 'channel-removed', details: {} });
      return true;
    });
  }

  private async find(accountId: AccountId, id: string) {
    const { channels } = await this.parts.repository.list(accountId);
    return channels.find((each) => each.id === id);
  }

  /** What was saved is saved all the same when this fails. The log then has what the entry would have. */
  private async note(accountId: AccountId, what: Noted): Promise<void> {
    const { audit, ids, logger } = this.parts;
    try {
      const id = asAuditEntryId(ids.newId());
      await audit.add({ id, personId: undefined, accountId, ...what });
    } catch (error) {
      logger.error('A change was saved, and the audit trail has no entry about it', {
        ...describeError(error),
        ...{ action: what.action, accountId, ...what.details },
      });
    }
  }
}

type Noted = {
  [Entry in NewAuditEntry as Entry['action']]: Pick<Entry, 'action' | 'details'>;
}['channel-added' | 'channel-changed' | 'channel-switched' | 'channel-removed'];

/**
 * The topic that the app has made up for a channel, for the one answer that shows it. It takes only what `add`
 * or `change` has just given back, so nothing that is stored can come out of here.
 */
export const madeTopicOf = ({ made }: SavedChannel & { readonly ok: true }): string | undefined =>
  made['topic']?.reveal();
