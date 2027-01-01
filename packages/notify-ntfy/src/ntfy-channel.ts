import {
  ChannelError,
  isPublicAddress,
  type ChannelField,
  type DeliveryProblem,
  type EventSeverity,
  type NotifyChannel,
  type NotifyMessage,
  type NotifyTarget,
  type PreparedChannel,
  type StopSignal,
  type TokenGenerator,
  type TypedFields,
} from '@unlisted/core';
import {
  OutboundError,
  askOutside,
  readServerAddress,
  type OutboundAnswer,
  type OutboundParts,
  type OutboundProblem,
  type OutboundQuestion,
} from '@unlisted/outbound';
import { FIELDS, prepare } from './fields.js';
import { readSealed, type Sealed } from './sealed.js';

export interface NtfyChannelParts extends Pick<OutboundParts, 'names' | 'timers' | 'certificates'> {
  /** Makes the topics. */
  readonly tokens: Pick<TokenGenerator, 'newToken'>;
  /** The server that whoever runs the app has set for everybody, as `readServerAddress` gives it. */
  readonly appServer: string | undefined;
  /**
   * The servers that may be at an address that is not on the internet, and may be without https if their
   * address says `http`. Each is one scheme, name and port, as `readServerAddress` gives it.
   */
  readonly allowed: readonly string[];
}

/** As long as a channel has for one try. */
export const ANSWER_LIMIT_MS = 10_000;
/** ntfy repeats the message with a few fields, so this is plenty. */
export const LARGEST_ANSWER_BYTES = 64 * 1024;

/** ntfy has 1 to 5, and 3 is its usual one. */
const PRIORITY: Readonly<Record<EventSeverity, number>> = { info: 3, warning: 4, critical: 5 };
/** Without a title, the app of ntfy shows the topic on the lock screen, which is a secret. */
const TITLE = 'Unlisted';

const PROBLEMS: Readonly<Record<OutboundProblem, DeliveryProblem>> = {
  // The same word as for a name that nobody knows. Another one would tell people which names there are in the
  // network of whoever runs the app. The log says more.
  'address-not-allowed': 'not-reached',
  'not-reached': 'not-reached',
  'no-answer': 'no-answer',
  'answer-too-large': 'other',
  // Most likely http where it should be https, or a page to sign in that is in front of it.
  redirected: 'settings',
  'answer-unusable': 'other',
};

/**
 * Sends messages through an ntfy server, as JSON to the address of the server. So the topic is in no address,
 * which the log of a proxy could have.
 *
 * The settings hold the server and nothing else. The topic and what signs in are sealed together with the
 * address that they were entered for, and go to no other server, whatever is in the settings.
 */
export class NtfyChannel implements NotifyChannel {
  readonly kind = 'ntfy';
  readonly name = 'ntfy';
  readonly fields: readonly ChannelField[] = FIELDS;

  constructor(private readonly parts: NtfyChannelParts) {}

  prepare(typed: TypedFields, purpose: 'new' | 'change'): PreparedChannel {
    const { allowed, appServer, tokens } = this.parts;
    const isUsable = (server: string): boolean => isEncrypted(server) || allowed.includes(server);
    const madeUp = { server: appServer, topic: () => tokens.newToken() };
    return prepare(typed, purpose === 'new' ? madeUp : undefined, isUsable);
  }

  async send(target: NotifyTarget, message: NotifyMessage, stop: StopSignal): Promise<void> {
    const sealed = readSealed(target.secret);
    const { server } = target.settings;
    if (
      sealed === undefined ||
      typeof server !== 'string' ||
      sealed.server !== server ||
      readServerAddress(server) !== server
    ) {
      throw new ChannelError('settings');
    }
    const isAllowed = this.parts.allowed.includes(server);
    if (!isEncrypted(server) && !isAllowed) throw failure('settings', 'HTTP_NOT_ALLOWED');

    const stopped = new AbortController();
    const end = (): void => {
      stopped.abort();
    };
    stop.addEventListener('abort', end);
    if (stop.aborted) end();
    try {
      const { names, timers, certificates } = this.parts;
      const answer = await askOutside(
        {
          ...{ names, timers, certificates },
          // No other host comes in here, because nothing follows to another address.
          mayConnect: ({ address }) => isAllowed || isPublicAddress(address),
        },
        { answerMs: ANSWER_LIMIT_MS, answerBytes: LARGEST_ANSWER_BYTES },
        questionFor(sealed, message, stopped.signal),
      );
      checkAnswer(answer);
    } catch (error) {
      if (!(error instanceof OutboundError)) throw error;
      const { problem } = error;
      const code = error.code ?? problem.toUpperCase().replaceAll('-', '_');
      throw failure(PROBLEMS[problem], code);
    } finally {
      stop.removeEventListener('abort', end);
    }
  }
}

const isEncrypted = (server: string): boolean => server.startsWith('https:');

/** The code is for the log: `describeError` finds it in the cause. */
const failure = (problem: DeliveryProblem, code: string): ChannelError =>
  new ChannelError(problem, { cause: new WithCode(code) });

class WithCode extends Error {
  constructor(readonly code: string) {
    super('See the code');
  }
}

/** By ntfy's documentation: "Publish as JSON". */
function questionFor(
  { server, topic, authorization }: Sealed,
  { text, severity, link }: NotifyMessage,
  signal: AbortSignal,
): OutboundQuestion {
  const priority = PRIORITY[severity];
  return {
    url: `${server}/`,
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(authorization === undefined ? {} : { authorization }),
    },
    body: JSON.stringify({ topic, title: TITLE, message: text, priority, click: link }),
    signal,
  };
}

function checkAnswer({ status, body }: OutboundAnswer): void {
  if (status === 401 || status === 403) throw failure('sign-in-refused', `HTTP_${String(status)}`);
  if (status >= 300) throw failure('refused', `HTTP_${String(status)}`);
  // A page to sign in to a network, or another server at that address, can answer with 200 as well.
  if (!isMessage(body)) throw new OutboundError('answer-unusable');
}

function isMessage(body: Buffer): boolean {
  try {
    const answer: unknown = JSON.parse(body.toString());
    return (
      typeof answer === 'object' &&
      answer !== null &&
      'event' in answer &&
      answer.event === 'message'
    );
  } catch {
    return false;
  }
}
