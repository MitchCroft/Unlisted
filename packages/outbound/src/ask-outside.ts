import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { isPublicAddress, type NameLookup, type Timers } from '@unlisted/core';

/** What the app is about to connect to. */
export interface ConnectionTarget {
  /** The name in the address, in small letters, or an IP address. */
  readonly host: string;
  readonly port: number;
  /** An IP address that the name leads to right now. The app connects to this one and no other. */
  readonly address: string;
}

/**
 * Whether the app may connect there. It is asked before each connection, for every address of the name, and
 * all of them have to be allowed. A server can name further hosts, as a sign-in service does with the one for
 * its keys. So a rule that allows a private address should do that for the host in the settings only:
 *
 * ```ts
 * ({ host, address }) => isPublicAddress(address) || (privateIsAllowed && host === hostInSettings)
 * ```
 */
export type ConnectionRule = (target: ConnectionTarget) => boolean;

export const onlyInternetAddresses: ConnectionRule = ({ address }) => isPublicAddress(address);

export interface OutboundParts {
  readonly names: NameLookup;
  readonly timers: Pick<Timers, 'after'>;
  /** `onlyInternetAddresses` unless it is set. */
  readonly mayConnect?: ConnectionRule | undefined;
  /**
   * The certificates to trust, in PEM. Those that Node trusts unless it is set, which whoever runs the app
   * can add to with `NODE_EXTRA_CA_CERTS`.
   */
  readonly certificates?: string | undefined;
  /** Ends every question as soon as it comes, in addition to the limit of each. */
  readonly until?: AbortSignal | undefined;
}

export interface OutboundLimits {
  /** From the first lookup of the name to the last byte of the answer. */
  readonly answerMs: number;
  readonly answerBytes: number;
}

export interface OutboundQuestion {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface OutboundAnswer {
  /** From 200 to 299, or from 400 to 599. */
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: Buffer;
}

export type OutboundProblem =
  | 'address-not-allowed'
  | 'not-reached'
  /** It was reached, and did not answer in time. Also when the app stopped waiting for another reason. */
  | 'no-answer'
  | 'answer-too-large'
  /** It sent the app on to another address, which the app never follows. */
  | 'redirected'
  | 'answer-unusable';

/** It has no `cause` and no text from outside, and never repeats the address. */
export class OutboundError extends Error {
  override readonly name = 'OutboundError';

  constructor(
    readonly problem: OutboundProblem,
    /** More for the log, such as `ECONNREFUSED`. One of a fixed list. */
    readonly code?: string,
  ) {
    super(`The app got no answer that it can use (${problem})`);
  }
}

/**
 * How the app asks a server whose address somebody has set or another server has named. It connects only to
 * addresses that it has looked at, never follows to another one, and ends an answer that is too large or takes
 * too long. What goes wrong is an `OutboundError`.
 *
 * `fetch` can do none of these without another package: it looks the name up itself, and by then the name can
 * lead to another machine.
 */
export async function askOutside(
  parts: OutboundParts,
  limits: OutboundLimits,
  { url, method, headers, body, signal }: OutboundQuestion,
): Promise<OutboundAnswer> {
  const { names, timers, mayConnect = onlyInternetAddresses, certificates, until } = parts;
  const { protocol, hostname, port: givenPort, pathname, search } = new URL(url);
  const isEncrypted = protocol === 'https:';
  const host = hostname.replace(/^\[(.*)\]$/, '$1');
  const port = Number(givenPort || (isEncrypted ? 443 : 80));

  const limit = new AbortController();
  const cancel = timers.after(limits.answerMs, () => {
    limit.abort();
  });
  const stop = AbortSignal.any(
    [limit.signal, signal, until].filter((each): each is AbortSignal => each !== undefined),
  );
  try {
    const addresses = isIP(host)
      ? [host]
      : await unlessStopped(names.addressesOf(host), stop, late);
    if (addresses.length === 0) throw new OutboundError('not-reached', 'ENOTFOUND');
    if (!addresses.every((address) => mayConnect({ host, port, address }))) {
      throw new OutboundError('address-not-allowed');
    }
    const asked = ask(isEncrypted ? httpsRequest : httpRequest, body, {
      method,
      host,
      port,
      path: `${pathname}${search}`,
      // A small packed answer can become a very large one, so the app asks for none and unpacks none.
      headers: { ...headers, 'accept-encoding': 'identity' },
      lookup: only(addresses),
      // A connection of its own, past any proxy, and closed afterwards.
      agent: false,
      signal: stop,
      // Also if `NODE_TLS_REJECT_UNAUTHORIZED` switches it off for everything else.
      rejectUnauthorized: true,
      ca: certificates,
    });
    // The signal alone is not enough: for some answers, such as a change to another protocol, Node ends the
    // connection and never says so.
    const answer = asked.then((its) => read(its, limits.answerBytes));
    return await unlessStopped(answer, stop, late);
  } catch (error) {
    if (stop.aborted) throw late();
    throw error instanceof OutboundError ? error : failed(error);
  } finally {
    cancel();
  }
}

const late = (): OutboundError => new OutboundError('no-answer');

/** In the place of the system's own lookup: it knows only the addresses that the app has looked at. */
function only(addresses: readonly string[]): LookupFunction {
  const all = addresses.map((address) => ({ address, family: isIP(address) }));
  return (_name, options, callback) => {
    const [first] = all;
    if (options.all === true) callback(null, all);
    else callback(null, first?.address ?? '', first?.family);
  };
}

function ask(
  request: typeof httpRequest,
  body: string | undefined,
  options: RequestOptions,
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const asked = request(options, resolve);
    asked.on('error', reject);
    asked.end(body);
  });
}

async function read(answer: IncomingMessage, mostBytes: number): Promise<OutboundAnswer> {
  const { statusCode: status = 0, headers } = answer;
  if (status >= 300 && status < 400) {
    answer.destroy();
    throw new OutboundError('redirected');
  }
  if (status < 200 || status > 599) {
    answer.destroy();
    throw new OutboundError('answer-unusable');
  }
  const parts: Buffer[] = [];
  let size = 0;
  // Leaving the loop early ends the connection.
  for await (const part of answer as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > mostBytes) throw new OutboundError('answer-too-large');
    parts.push(part);
  }
  return { status, headers, body: Buffer.concat(parts) };
}

/** Node names its errors about the form of an answer like this. */
function failed(error: unknown): OutboundError {
  const code = codeOf(error);
  if (code === 'HPE_HEADER_OVERFLOW') return new OutboundError('answer-too-large', code);
  const isAnswer = code?.startsWith('HPE_') === true;
  return new OutboundError(isAnswer ? 'answer-unusable' : 'not-reached', code);
}

/** A code of Node or of a library. Those are fixed, so no text from outside gets through here. */
export function codeOf(error: unknown): string | undefined {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? code : undefined;
}

/** Rejects with `because` as soon as `stop` comes, also if `work` never ends. */
export async function unlessStopped<Result>(
  work: Promise<Result>,
  stop: AbortSignal,
  because: () => Error,
): Promise<Result> {
  let end: () => void = () => undefined;
  const stopped = new Promise<never>((_resolve, reject) => {
    end = () => {
      reject(because());
    };
    stop.addEventListener('abort', end, { once: true });
  });
  try {
    return await Promise.race([work, stopped]);
  } finally {
    stop.removeEventListener('abort', end);
  }
}
