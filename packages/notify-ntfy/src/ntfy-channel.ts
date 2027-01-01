import {
  ChannelError,
  type ChannelField,
  type NotifyChannel,
  type PreparedChannel,
  type TokenGenerator,
} from '@unlisted/core';
import type { OutboundParts } from '@unlisted/outbound';

export const ANSWER_LIMIT_MS = 10_000;
export const LARGEST_ANSWER_BYTES = 64 * 1024;

export interface NtfyChannelParts extends Pick<OutboundParts, 'names' | 'timers' | 'certificates'> {
  readonly tokens: Pick<TokenGenerator, 'newToken'>;
  readonly appServer: string | undefined;
  readonly allowed: readonly string[];
}

export class NtfyChannel implements NotifyChannel {
  readonly kind = 'ntfy';
  readonly name = 'ntfy';
  readonly fields: readonly ChannelField[] = [];

  constructor(private readonly parts: NtfyChannelParts) {}

  prepare(): PreparedChannel {
    return { ok: false, problems: [] };
  }

  send(): Promise<void> {
    void this.parts;
    return Promise.reject(new ChannelError('other'));
  }
}
