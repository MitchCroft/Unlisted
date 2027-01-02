import { ChannelError, Secret } from '@unlisted/core';
import type {
  ChannelField,
  DeliveryProblem,
  NotifyChannel,
  NotifyMessage,
  NotifyTarget,
  PreparedChannel,
  StopSignal,
  TypedFields,
} from '@unlisted/core';

export interface SentMessage {
  readonly target: NotifyTarget;
  readonly message: NotifyMessage;
}

/** A channel that keeps what it is given. It can fail and hang, as one outside the app does. */
export class FakeNotifyChannel implements NotifyChannel {
  readonly kind = 'fake';
  readonly name = 'Fake channel';
  readonly fields: readonly ChannelField[] = [
    { name: 'address', label: 'Address', isSecret: false, isOptional: false },
    { name: 'token', label: 'Token', isSecret: true, isOptional: true },
  ];

  readonly sent: SentMessage[] = [];
  /** How often it was called, whatever came of it. */
  tries = 0;
  /** How often it was told to stop while it was hanging. */
  stopped = 0;
  private failure: unknown;
  private failuresLeft = 0;
  private isHanging = false;

  /** The next messages, or all of them, fail like this. */
  fail(how: DeliveryProblem | Error, times = Infinity): void {
    this.failure = how instanceof Error ? how : new ChannelError(how);
    this.failuresLeft = times;
  }

  /** From now on it never answers. */
  hang(): void {
    this.isHanging = true;
  }

  /** For a new channel it makes up a token. */
  prepare({ address, token }: TypedFields, purpose: 'new' | 'change'): PreparedChannel {
    if (address === undefined) {
      return { ok: false, problems: [{ field: 'address', message: 'is missing' }] };
    }
    const made = token === undefined && purpose === 'new' ? { token: new Secret('made-up') } : {};
    const secret = token === undefined ? made.token : new Secret(token);
    return { ok: true, settings: { address }, secret, made };
  }

  async send(target: NotifyTarget, message: NotifyMessage, stop: StopSignal): Promise<void> {
    this.tries += 1;
    if (this.isHanging) {
      await new Promise<void>((resolve) => {
        stop.addEventListener('abort', () => {
          this.stopped += 1;
          resolve();
        });
      });
      throw new ChannelError('no-answer');
    }
    if (typeof target.settings['address'] !== 'string') throw new ChannelError('settings');
    if (this.failuresLeft > 0) {
      this.failuresLeft -= 1;
      throw this.failure;
    }
    this.sent.push({ target, message });
  }
}
