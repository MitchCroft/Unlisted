import {
  madeTopicOf,
  type AccountId,
  type Channel,
  type ChannelAnswer,
  type ChannelChoice,
  type ChannelRepository,
  type Channels,
  type ChannelsAnswer,
  type SavedChannel,
  type TypedFields,
} from '@unlisted/core';

export interface ChannelAnswersParts {
  readonly repository: ChannelRepository;
  readonly channels: Channels;
  /** The one that whoever runs the app has set for everybody. */
  readonly appServer: string | undefined;
}

type Refused = Extract<SavedChannel, { readonly ok: false }>;
const NO_SUCH_CHANNEL = { ok: false, reason: 'no-such-channel' } as const;

/** What was typed, without what was left out. */
export type Typed = Readonly<Record<string, string | undefined>>;

export type ChannelResult =
  | {
      readonly ok: true;
      readonly channel: ChannelAnswer;
      /** Made up by the app. Nobody can read it again after this. */
      readonly madeTopic: string | undefined;
    }
  | Refused;

/** The channels of an account, as its settings see them. Every method is about this account alone. */
export class ChannelAnswers {
  constructor(private readonly parts: ChannelAnswersParts) {}

  async list(accountId: AccountId): Promise<ChannelsAnswer> {
    const { channels, damaged } = await this.parts.repository.list(accountId);
    const known = channels.flatMap((channel) => toAnswer(channel) ?? []);
    return {
      channels: known,
      appServer: this.parts.appServer,
      damaged: damaged.length + channels.length - known.length,
    };
  }

  async add(accountId: AccountId, kind: string, typed: Typed): Promise<ChannelResult> {
    return this.saved(accountId, await this.parts.channels.add(accountId, kind, given(typed)));
  }

  async change(accountId: AccountId, id: string, typed: Typed): Promise<ChannelResult> {
    return this.saved(accountId, await this.parts.channels.change(accountId, id, given(typed)));
  }

  async choose(
    accountId: AccountId,
    id: string,
    { isEnabled, kinds }: Partial<ChannelChoice>,
  ): Promise<ChannelAnswer | undefined> {
    const isThere = await this.parts.repository.choose(accountId, id, {
      ...(isEnabled === undefined ? {} : { isEnabled }),
      ...(kinds === undefined ? {} : { kinds: [...new Set(kinds)] }),
    });
    return isThere ? this.find(accountId, id) : undefined;
  }

  /** False when the account has no such channel. */
  async remove(accountId: AccountId, id: string): Promise<boolean> {
    if ((await this.find(accountId, id)) === undefined) return false;
    await this.parts.repository.remove(accountId, id);
    return true;
  }

  private async saved(accountId: AccountId, result: SavedChannel): Promise<ChannelResult> {
    if (!result.ok) return result;
    const channel = await this.find(accountId, result.id);
    if (channel === undefined) return NO_SUCH_CHANNEL;
    return { ok: true, channel, madeTopic: madeTopicOf(result) };
  }

  private async find(accountId: AccountId, id: string): Promise<ChannelAnswer | undefined> {
    const { channels } = await this.list(accountId);
    return channels.find((each) => each.id === id);
  }
}

/** Undefined for a kind that only another version of the app knows. */
function toAnswer({
  id,
  kind,
  isEnabled,
  kinds,
  settings,
  failure,
}: Channel): ChannelAnswer | undefined {
  if (kind !== 'ntfy') return undefined;
  const { server } = settings;
  return {
    ...{ id, kind, isEnabled, kinds },
    // Nothing else of the settings, whatever is in there.
    server: typeof server === 'string' ? server : undefined,
    failure: failure && { at: toTheMinute(failure.at), problem: failure.problem },
  };
}

/** How long a try took says something about the network of whoever runs the app, so no second is told. */
const toTheMinute = (at: Date): string =>
  new Date(Math.floor(at.getTime() / 60_000) * 60_000).toISOString();

const given = (typed: Typed): TypedFields =>
  Object.fromEntries(
    Object.entries(typed).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]])),
  );
