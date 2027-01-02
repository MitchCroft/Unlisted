import type { AccessService, Actor } from '../access/authorise.js';
import type { CredentialReader } from '../credentials/credential-reader.js';
import type { OpenedSecret } from '../credentials/open-secret.js';
import { describeError } from '../errors/describe-error.js';
import { requestsIn, type AppEvent } from '../events/events.js';
import type { AccountId, EventId } from '../ids.js';
import type { AccountRepository } from '../ports/account-repository.js';
import type { Channel, ChannelRepository } from '../ports/channel-repository.js';
import type { Clock } from '../ports/clock.js';
import type { Logger } from '../ports/logger.js';
import {
  ChannelError,
  type DeliveryProblem,
  type NotifyChannel,
  type NotifyMessage,
} from '../ports/notify-channel.js';
import type { Timers } from '../ports/timers.js';
import type { ProblemCode } from '../problems/problems.js';
import { StopSwitch } from './stop-switch.js';
import { TEST_TEXT, outsideText } from './words.js';

export interface OutsideMessagesParts {
  readonly channels: ChannelRepository;
  /** Every channel that this version of the app has. */
  readonly plugins: readonly NotifyChannel[];
  readonly secrets: Pick<CredentialReader, 'openChannelSecret'>;
  readonly access: AccessService;
  readonly accounts: Pick<AccountRepository, 'find'>;
  readonly timers: Timers;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Without a slash at the end. */
  readonly baseUrl: string;
}

export type TestResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'no-such-channel' }
  /** Something else was entered in the meantime, so what came of it says nothing about the channel. */
  | { readonly ok: false; readonly reason: 'changed' }
  /** The app is stopping, so nobody can tell whether the channel works. */
  | { readonly ok: false; readonly reason: 'stopped' }
  | { readonly ok: false; readonly reason: 'failed'; readonly problem: DeliveryProblem };

/** How long to wait before each try. All of them together take less than a minute. */
const WAIT_BEFORE_TRY_MS = [0, 5_000, 15_000] as const;
const LONGEST_TRY_MS = 10_000;

/** Where a message went, as it was entered at that moment. */
interface Target {
  readonly channel: Channel;
  /** Undefined when nothing is stored, and an error when nobody could tell. */
  readonly opened: OpenedSecret | ChannelError | undefined;
}

/** What came of a try. `not-wanted` when it should not go there any more. */
type Outcome =
  'not-wanted' | { readonly target: Target; readonly failure: ChannelError | undefined };

/**
 * Sends messages to the channels outside the app, for all of them alike. Nothing waits for it: a channel
 * that fails or hangs only leaves a note on itself, which the person sees in the settings, and an entry
 * in the log. The message is in the message centre in any case, so nothing here is kept over a restart.
 *
 * It asks before each try whether the account is still active and may still manage the person, or is still
 * an admin for what only admins are told, and whether it still wants the message there. What a channel gets is only `NotifyMessage`.
 */
export class OutsideMessages {
  private readonly running = new Set<Promise<unknown>>();
  private readonly stopping = new StopSwitch();
  private unsent = 0;
  /** Which failure of which channel is in the log. What works again is taken out. */
  private readonly reported = new Map<string, string>();

  constructor(private readonly parts: OutsideMessagesParts) {}

  /** Never throws, and comes back at once. */
  send(event: AppEvent & { readonly id: EventId }, to: readonly Actor[]): void {
    if (this.stopping.aborted) return;
    for (const actor of to) void this.track(this.sendToAccount(event, actor));
  }

  /**
   * One message to try a channel out, also one that is off. Limit how often a person can do this. Throws
   * only the errors of the database.
   *
   * A test that fails always takes `LONGEST_TRY_MS`, and nothing shows it before. Otherwise the time would tell
   * which names and machines there are in the network of whoever runs the app.
   */
  sendTest(accountId: AccountId, channelId: string): Promise<TestResult> {
    return this.track(this.test(accountId, channelId));
  }

  private async test(accountId: AccountId, channelId: string): Promise<TestResult> {
    const { timers } = this.parts;
    const begun = timers.now();
    const channel = await this.find(accountId, channelId);
    if (channel === undefined) return { ok: false, reason: 'no-such-channel' };
    const target = await this.open(channel);
    const link = `${this.parts.baseUrl}/`;
    const failure = await failureOf(this.pass(target, { text: TEST_TEXT, severity: 'info', link }));
    if (failure !== undefined) await this.wait(begun + LONGEST_TRY_MS - timers.now());
    if (failure !== undefined && this.stopping.aborted) return { ok: false, reason: 'stopped' };
    const noted = await this.note(target, failure);
    if (noted !== 'noted') return { ok: false, reason: noted };
    return failure === undefined
      ? { ok: true }
      : { ok: false, reason: 'failed', problem: failure.problem };
  }

  /** So that the app waits for this before it closes the database. */
  private track<T>(work: Promise<T>): Promise<T> {
    const tracked = work.finally(() => this.running.delete(tracked));
    this.running.add(tracked);
    return tracked;
  }

  /** When nothing is on its way. */
  async settled(): Promise<void> {
    while (this.running.size > 0) await Promise.allSettled(this.running);
  }

  /** Gives up what is on its way, and sends nothing more. */
  async stop(): Promise<void> {
    this.stopping.pull();
    await this.settled();
    if (this.unsent === 0) return;
    this.parts.logger.warn(
      'The app stopped before it knew that these messages had reached a channel outside. They are in the ' +
        'app all the same, and are not sent again',
      { messages: this.unsent },
    );
    this.unsent = 0;
  }

  private async sendToAccount(
    event: AppEvent & { readonly id: EventId },
    actor: Actor,
  ): Promise<void> {
    try {
      const { channels, damaged } = await this.parts.channels.list(actor.accountId);
      this.reportDamaged(actor.accountId, damaged);
      this.reported.delete(CHANNELS);
      const wanting = channels.filter((channel) => isWanted(channel, event));
      await Promise.all(wanting.map((channel) => this.sendToChannel(event, actor, channel)));
    } catch (error) {
      this.report(CHANNELS, 'unreadable', () => {
        this.parts.logger.error(
          'Nobody could tell where a message goes outside the app. It is in the app all the same',
          describeError(error),
        );
      });
    }
  }

  private async sendToChannel(
    event: AppEvent & { readonly id: EventId },
    actor: Actor,
    channel: Channel,
  ): Promise<void> {
    let last: Exclude<Outcome, 'not-wanted'> | undefined;
    for (const wait of WAIT_BEFORE_TRY_MS) {
      await this.wait(wait);
      const outcome = await this.tryOnce(event, actor, channel);
      if (outcome === 'not-wanted') return;
      if (this.stopping.aborted && outcome.failure !== undefined) {
        this.unsent += 1;
        return;
      }
      last = outcome;
      if (outcome.failure === undefined) break;
    }
    if (last === undefined) return;
    try {
      await this.note(last.target, last.failure);
      this.reported.delete(OUTCOMES);
    } catch (error) {
      this.report(OUTCOMES, 'unwritable', () => {
        this.parts.logger.error(
          'Whether a channel for messages works could not be saved, so its settings may show ' +
            'something older',
          describeError(error),
        );
      });
    }
  }

  private async tryOnce(
    event: AppEvent & { readonly id: EventId },
    actor: Actor,
    before: Channel,
  ): Promise<Outcome> {
    /** Of a try that did not get as far as the channel. */
    const notTried = (failure: ChannelError) => ({
      target: { channel: before, opened: failure },
      failure,
    });
    if (this.stopping.aborted) return notTried(new ChannelError('other'));
    try {
      const channel = await this.find(actor.accountId, before.id);
      if (channel === undefined || !isWanted(channel, event)) return 'not-wanted';
      const account = await this.parts.accounts.find(actor.accountId);
      if (account?.status !== 'active') return 'not-wanted';
      if (event.kind === 'work_on_hold') {
        if (account.role !== 'admin') return 'not-wanted';
      } else {
        const decision = await this.parts.access.authorise(actor, event.personId, 'manage');
        if (!decision.allowed) return 'not-wanted';
      }
      const message = {
        text: outsideText(event.kind, requestsIn(event.payload).length),
        severity: event.severity,
        link: `${this.parts.baseUrl}/messages/${encodeURIComponent(event.id)}`,
      };
      const target = await this.open(channel);
      return { target, failure: await failureOf(this.pass(target, message)) };
    } catch (error) {
      return notTried(asChannelError(error));
    }
  }

  private async open(channel: Channel): Promise<Target> {
    const opened = await this.parts.secrets
      .openChannelSecret(channel.accountId, channel.id)
      .catch(asChannelError);
    return { channel, opened };
  }

  /** Gives a message to a channel, and waits only so long for it. */
  private async pass({ channel, opened }: Target, message: NotifyMessage): Promise<void> {
    const { plugins, timers } = this.parts;
    const plugin = plugins.find(({ kind }) => kind === channel.kind);
    if (plugin === undefined) throw new ChannelError('settings');
    if (opened instanceof ChannelError) throw opened;
    if (opened?.state === 'reconnect') throw new ChannelError('secret');
    const secret = opened?.state === 'stored' ? opened.secret : undefined;
    // From here to `send` nothing waits, so nothing goes out once the app stops.
    if (this.stopping.aborted) throw new ChannelError('other');
    const stop = new StopSwitch();
    const giveUp = (): void => {
      stop.pull();
    };
    // Whatever the channel does after `stop`, nobody waits for it.
    const tooLong = new Promise<never>((_resolve, reject) => {
      stop.addEventListener('abort', () => {
        reject(new ChannelError('no-answer'));
      });
    });
    const cancel = timers.after(LONGEST_TRY_MS, giveUp);
    this.stopping.addEventListener('abort', giveUp);
    try {
      await Promise.race([
        tooLong,
        plugin.send({ settings: channel.settings, secret }, message, stop),
      ]);
    } finally {
      cancel();
      this.stopping.removeEventListener('abort', giveUp);
    }
  }

  private async find(accountId: AccountId, channelId: string): Promise<Channel | undefined> {
    const { channels } = await this.parts.channels.list(accountId);
    return channels.find(({ id }) => id === channelId);
  }

  /** Ends early when the app stops. */
  private wait(milliseconds: number): Promise<void> {
    if (milliseconds <= 0 || this.stopping.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const goOn = (): void => {
        cancel();
        this.stopping.removeEventListener('abort', goOn);
        resolve();
      };
      const cancel = this.parts.timers.after(milliseconds, goOn);
      this.stopping.addEventListener('abort', goOn);
    });
  }

  /**
   * Saves how the last message went, and puts a failure that is news into the log. It does neither when
   * something else was entered since, because that has not been tried yet.
   */
  private async note(
    target: Target,
    failure: ChannelError | undefined,
  ): Promise<'noted' | 'changed' | 'no-such-channel'> {
    const { channels, clock, logger, plugins } = this.parts;
    const { channel } = target;
    const { id, accountId } = channel;
    const now = await this.find(accountId, id);
    if (now === undefined) return 'no-such-channel';
    if (!isSame(target, await this.open(now))) return 'changed';
    if (failure === undefined) {
      this.reported.delete(id);
      await channels.saveOutcome(accountId, id, undefined);
      return 'noted';
    }
    const { problem } = failure;
    this.report(id, problem, () => {
      logger.warn(
        'Messages do not get through to a channel outside the app. They are in the app all the same, ' +
          'and the person sees in the settings what is wrong',
        {
          channelId: id,
          // From the app itself, because anything can be stored there.
          channel: plugins.find(({ kind }) => kind === channel.kind)?.kind ?? 'unknown',
          problem,
          problemCode: 'MESSAGES-01' satisfies ProblemCode,
          ...describeError(failure),
        },
      );
    });
    await channels.saveOutcome(accountId, id, { at: clock.now(), problem });
    return 'noted';
  }

  private reportDamaged(accountId: AccountId, damaged: readonly string[]): void {
    const what = `the channels of ${accountId}`;
    const column = [...new Set(damaged)].sort().join(', ');
    if (damaged.length === 0) {
      this.reported.delete(what);
      return;
    }
    this.report(what, `${String(damaged.length)} ${column}`, () => {
      this.parts.logger.error(
        'A channel for messages outside the app cannot be read, so nothing goes there. Nobody else is ' +
          'affected',
        { channels: damaged.length, column },
      );
    });
  }

  private report(what: string, state: string, write: () => void): void {
    if (this.reported.get(what) === state) return;
    this.reported.set(what, state);
    write();
  }
}

/** No id of a channel: these are the ones of the app, which are random. */
const CHANNELS = 'reading the channels';
const OUTCOMES = 'saving how it went';

const isWanted = ({ isEnabled, kinds }: Channel, { kind }: AppEvent): boolean =>
  isEnabled && kinds.includes(kind);

/** Whether both were entered alike. Where a secret could not be read, only the rest counts. */
function isSame(one: Target, other: Target): boolean {
  if (JSON.stringify(one.channel.settings) !== JSON.stringify(other.channel.settings)) return false;
  const [before, now] = [one.opened, other.opened];
  if (before instanceof ChannelError || now instanceof ChannelError) return true;
  return secretOf(before) === secretOf(now);
}

/** Compared and never shown. What does not open is no secret, and one that is entered later opens. */
const secretOf = (opened: OpenedSecret | undefined): string | undefined =>
  opened?.state === 'stored' ? opened.secret.reveal() : undefined;

const asChannelError = (error: unknown): ChannelError =>
  error instanceof ChannelError ? error : new ChannelError('other', { cause: error });

const failureOf = (work: Promise<void>): Promise<ChannelError | undefined> =>
  work.then(() => undefined, asChannelError);
