import { describeError } from '../errors/describe-error.js';
import { isPublicAddress } from '../network/public-address.js';
import type { StopSignal } from '../jobs/job-handler.js';
import type {
  AllowedMailServers,
  MailServerInUse,
  MailUse,
} from '../ports/allowed-mail-servers.js';
import type { Logger } from '../ports/logger.js';
import type { NameLookup } from '../ports/name-lookup.js';
import type { Timers } from '../ports/timers.js';
import { UpstreamError } from '../ports/upstream.js';
import { mailProblemCode } from '../problems/mail-problems.js';
import { readIpv4 } from '../network/ip-address.js';
import { parseServerName } from './server-name.js';
import { SERVER_NOT_USABLE } from './strings.js';

/** The ports that a public mail server can be used at without asking an admin. */
export const USUAL_MAIL_PORTS: Readonly<Record<MailUse, readonly number[]>> = {
  sending: [465, 587],
  reading: [993],
};

/** The system itself gives a name server 5 seconds, and then asks once more or asks the next one. */
export const LOOKUP_LIMIT_MS = 10_000;
/** Large providers have about 20. */
export const MOST_ADDRESSES = 40;

/** The addresses that were looked at, for each server that was asked about. */
export type CheckedAddresses = Readonly<Partial<Record<MailUse, readonly string[]>>>;

export type MailServerAnswer =
  | {
      readonly usable: true;
      /** Connect to these, and to nothing else: the name can lead elsewhere by then. */
      readonly addresses: CheckedAddresses;
    }
  | {
      readonly usable: false;
      /** The first one that cannot be used. */
      readonly use: MailUse;
      /**
       * For the person, and always the same. A second sentence would show which names there are in the
       * network of whoever runs the app. The log says more.
       */
      readonly message: string;
    };

export interface MailServerCheckParts {
  readonly names: NameLookup;
  readonly allowed: AllowedMailServers;
  readonly timers: Timers;
  readonly logger: Logger;
}

/** Nothing is allowed. For the app until an admin can allow a server (#460). */
export const NO_MAIL_SERVER_ALLOWED: AllowedMailServers = {
  isAllowed: () => Promise.resolve(false),
};

/**
 * Decides whether the app may connect to a mail server that somebody typed in, before anything does. It
 * may when the port is a usual one and every address of the name is on the internet, or when an admin
 * allowed exactly this server. It contacts no mail server, so a refusal tells nothing about one.
 *
 * Ask when a mailbox is saved and tested, and again before each job.
 */
export class MailServerCheck {
  constructor(private readonly parts: MailServerCheckParts) {}

  /**
   * Looks at the servers in this order, up to the first that cannot be used. That one is logged here,
   * without its name, so the caller logs nothing. Throws an `UpstreamError` (`not-finished`) after `stop`,
   * and whatever `AllowedMailServers` throws.
   */
  async check(servers: readonly MailServerInUse[], stop?: StopSignal): Promise<MailServerAnswer> {
    const addresses: Partial<Record<MailUse, readonly string[]>> = {};
    for (const server of servers) {
      const { use } = server;
      const found = await this.look(server, stop);
      if ('refused' in found) {
        const { refused, ...error } = found;
        this.parts.logger.warn('A mail server cannot be used, so the app did not connect to it', {
          ...error,
          use,
          reason: refused,
          problemCode: mailProblemCode('server-not-usable'),
        });
        return { usable: false, use, message: SERVER_NOT_USABLE };
      }
      addresses[use] = found.addresses;
    }
    return { usable: true, addresses };
  }

  private async look(
    { host: given, port, use }: MailServerInUse,
    stop: StopSignal | undefined,
  ): Promise<Found> {
    const host = parseServerName(given);
    if (host === undefined) return { refused: 'it is no name and no IP address' };
    const isAllowed = await this.parts.allowed.isAllowed({ host, port, use });
    if (!isAllowed && !USUAL_MAIL_PORTS[use].includes(port)) {
      // Not looked up, because no name could change the answer.
      return { refused: 'the port is not a usual one for mail, and no admin allowed this server' };
    }
    const found = isIpAddress(host) ? { addresses: [host] } : await this.lookUp(host, stop);
    if ('refused' in found || isAllowed || found.addresses.every(isPublicAddress)) return found;
    return { refused: 'an address of it is not on the internet, and no admin allowed this server' };
  }

  private async lookUp(name: string, stop: StopSignal | undefined): Promise<Found> {
    let isSlow = false;
    const limit = new Limit(this.parts.timers, stop);
    try {
      const addresses = await Promise.race([
        this.parts.names.addressesOf(name),
        limit.reached.then((why) => {
          if (why === 'stop') throw toldToStop();
          isSlow = true;
          return [];
        }),
      ]);
      if (isSlow) return { refused: 'looking up its name takes too long' };
      if (addresses.length === 0) return { refused: 'nobody knows its name' };
      if (addresses.length > MOST_ADDRESSES) return { refused: 'its name has too many addresses' };
      return { addresses };
    } catch (error) {
      if (stop?.aborted === true) throw toldToStop();
      // The error's own text can hold the name.
      return { refused: 'its name cannot be looked up', ...describeError(error) };
    } finally {
      limit.end();
    }
  }
}

type Found = { readonly addresses: readonly string[] } | { readonly refused: string };

/** The end of the time for one lookup, or of the whole job. */
class Limit {
  readonly reached: Promise<'time' | 'stop'>;
  readonly end: () => void;

  constructor(timers: Timers, stop: StopSignal | undefined) {
    let reach: (why: 'time' | 'stop') => void = () => undefined;
    this.reached = new Promise((resolve) => {
      reach = resolve;
    });
    const onStop = (): void => {
      reach('stop');
    };
    const cancel = timers.after(LOOKUP_LIMIT_MS, () => {
      reach('time');
    });
    stop?.addEventListener('abort', onStop, { once: true });
    if (stop?.aborted === true) onStop();
    this.end = () => {
      cancel();
      stop?.removeEventListener('abort', onStop);
    };
  }
}

const isIpAddress = (host: string): boolean => host.includes(':') || readIpv4(host) !== undefined;

const toldToStop = (): UpstreamError =>
  new UpstreamError('not-finished', 'The check of a mail server was told to stop');
