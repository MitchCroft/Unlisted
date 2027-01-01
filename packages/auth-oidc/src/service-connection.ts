import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { isPublicAddress, ServiceSignInError, type NameLookup, type Timers } from '@unlisted/core';
import type { CustomFetch } from 'openid-client';
import { codeOf } from './problems.js';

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
 * all of them have to be allowed. The service itself names some of the hosts, such as the one for its keys.
 * So a rule that allows a private address should do that for the host in the settings only:
 *
 * ```ts
 * ({ host, address }) => isPublicAddress(address) || (privateIsAllowed && host === hostInSettings)
 * ```
 */
export type ConnectionRule = (target: ConnectionTarget) => boolean;

export const onlyInternetAddresses: ConnectionRule = ({ address }) => isPublicAddress(address);

export interface ServiceConnectionParts {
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

/** From the first lookup of the name to the last byte of the answer. */
export const ANSWER_LIMIT_MS = 10_000;
/** Somebody in 5,000 groups with long names takes about a third of this. */
export const LARGEST_ANSWER_BYTES = 1024 * 1024;

/** Statuses for which an answer has no body, and for which a `Response` must not get one. */
const WITHOUT_BODY: readonly number[] = [204, 205];

/**
 * How the library asks the service for something, in the place of `fetch`. It connects only to addresses
 * that it has looked at, never follows to another address, and ends an answer that is too large or takes
 * too long. What goes wrong here is a `ServiceSignInError`.
 *
 * `fetch` can do none of these without another package: it looks the name up itself, and by then the name
 * can lead to another machine.
 */
export function fetchFromService(parts: ServiceConnectionParts): CustomFetch {
  const { names, timers, mayConnect = onlyInternetAddresses, certificates, until } = parts;

  return async (url, { method, headers, body, signal }) => {
    const { protocol, hostname, port: givenPort, pathname, search } = new URL(url);
    const isEncrypted = protocol === 'https:';
    const host = hostname.replace(/^\[(.*)\]$/, '$1');
    const port = Number(givenPort || (isEncrypted ? 443 : 80));

    const limit = new AbortController();
    const cancel = timers.after(ANSWER_LIMIT_MS, () => {
      limit.abort();
    });
    const stop = AbortSignal.any(
      [limit.signal, signal, until].filter((each): each is AbortSignal => each !== undefined),
    );
    try {
      const addresses = isIP(host) ? [host] : await unlessStopped(names.addressesOf(host), stop);
      if (addresses.length === 0) throw new ServiceSignInError('not-reached', 'ENOTFOUND');
      if (!addresses.every((address) => mayConnect({ host, port, address }))) {
        throw new ServiceSignInError('address-not-allowed');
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
      return await unlessStopped(asked.then(read), stop);
    } catch (error) {
      if (stop.aborted) throw new ServiceSignInError('no-answer');
      throw error instanceof ServiceSignInError ? error : failed(error);
    } finally {
      cancel();
    }
  };
}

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
  body: unknown,
  options: RequestOptions,
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const asked = request(options, resolve);
    asked.on('error', reject);
    asked.end(body instanceof URLSearchParams ? body.toString() : undefined);
  });
}

async function read(answer: IncomingMessage): Promise<Response> {
  const { statusCode: status = 0, headers } = answer;
  if (status >= 300 && status < 400) {
    answer.destroy();
    throw new ServiceSignInError('redirected');
  }
  if (status < 200 || status > 599) {
    answer.destroy();
    throw new ServiceSignInError('answer-unusable');
  }
  const parts: Buffer[] = [];
  let size = 0;
  // Leaving the loop early ends the connection.
  for await (const part of answer as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > LARGEST_ANSWER_BYTES) throw new ServiceSignInError('answer-too-large');
    parts.push(part);
  }
  const kept = new Headers();
  for (const name of ['content-type', 'www-authenticate'] as const) {
    const value = headers[name];
    if (value !== undefined) kept.set(name, value);
  }
  return new Response(WITHOUT_BODY.includes(status) ? null : Buffer.concat(parts), {
    status,
    headers: kept,
  });
}

/** Node names its errors about the form of an answer like this. */
function failed(error: unknown): ServiceSignInError {
  const code = codeOf(error);
  if (code === 'HPE_HEADER_OVERFLOW') return new ServiceSignInError('answer-too-large', code);
  const isAnswer = code?.startsWith('HPE_') === true;
  return new ServiceSignInError(isAnswer ? 'answer-unusable' : 'not-reached', code);
}

/** Rejects as soon as `stop` comes, also if `work` never ends. */
export async function unlessStopped<Result>(
  work: Promise<Result>,
  stop: AbortSignal,
): Promise<Result> {
  let end: () => void = () => undefined;
  const stopped = new Promise<never>((_resolve, reject) => {
    end = () => {
      reject(new ServiceSignInError('no-answer'));
    };
    stop.addEventListener('abort', end, { once: true });
  });
  try {
    return await Promise.race([work, stopped]);
  } finally {
    stop.removeEventListener('abort', end);
  }
}
