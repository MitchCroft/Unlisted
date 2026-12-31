import type { FastifyInstance } from 'fastify';
import type { Logger, ProblemCode } from '@unlisted/core';
import { isInRanges, parseAddress, type IpAddress } from './config-addresses.js';
import type { AppConfig } from './config.js';

declare module 'fastify' {
  interface FastifyRequest {
    /**
     * The IP address that a request comes from, for example to count failed sign-ins. Always use this
     * one: behind a reverse proxy, `request.ip` is the address of the proxy.
     *
     * Undefined only if the connection was lost before the app could look. Count all of those
     * together, so that nobody gets around a limit by hanging up. It is personal data and never goes
     * into the log.
     */
    visitorAddress: string | undefined;
  }
}

export interface VisitorAddressDependencies {
  readonly config: Pick<AppConfig, 'trustedProxies'>;
  readonly logger: Logger;
}

/** Headers with which a proxy tells whom a request is from and what was asked for. */
const FORWARDED = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded'];

const NOT_TRUSTED =
  'A request has headers of a reverse proxy, but does not come from an address in TRUSTED_PROXIES, ' +
  'so they were ignored. If you use a reverse proxy, name its address there: until then all of its ' +
  'visitors count as one. If you do not, somebody sent such a header, and there is nothing to do. ' +
  'This is logged only once per start';

/** Worded so that it is also true for a request that no visitor sent, which looks the same. */
const MISSING =
  'A request came from an address in TRUSTED_PROXIES, but without the address of a visitor in ' +
  'X-Forwarded-For. If a visitor sent it, the reverse proxy does not pass addresses on, or the ' +
  'visitor did not come through the proxy. In the first case, set the proxy to add them: until then ' +
  'its visitors count as one, and they may be able to make up an address. If the proxy itself or a ' +
  'program on this machine sent it, such as a check, there is nothing to do. This is logged only ' +
  'once per start';

const UNREADABLE =
  'A reverse proxy in TRUSTED_PROXIES did not give the address of a visitor in X-Forwarded-For as an ' +
  'IP address without a port, so visitors may count as one. Check the settings of the proxy. This is ' +
  'logged only once per start';

/**
 * The one place that decides which address a request comes from (docs/design.md, Network and reverse
 * proxy). Install it before anything that uses the address.
 *
 * Fastify can do this itself with `trustProxy`, but then it also believes what the proxy says about
 * the host and the protocol, which only `BASE_URL` decides here. It also gives back a header entry
 * that is not an address, and skips empty ones, so that an entry which the visitor wrote can count
 * (seen in version 5.12).
 */
export function installVisitorAddress(
  app: FastifyInstance,
  { config, logger }: VisitorAddressDependencies,
): void {
  const { trustedProxies } = config;
  const warnOnce = (message: string, problemCode: ProblemCode) =>
    once(() => {
      logger.warn(message, { problemCode });
    });
  const warnAboutUntrusted = warnOnce(NOT_TRUSTED, 'PROXY-01');
  const warnAboutMissing = warnOnce(MISSING, 'PROXY-02');
  const warnAboutUnreadable = warnOnce(UNREADABLE, 'PROXY-03');
  app.decorateRequest('visitorAddress');
  // No limit on the number of header lines. Older versions of Node 22, such as 22.12, leave out those
  // after about the first 1,000 and say nothing. The last one, which the proxy wrote, would then be
  // missing, and one that the visitor wrote would count. The limit of 16 KB for all of them stays.
  app.server.maxHeadersCount = 0;

  const isTrusted = (address: IpAddress) => isInRanges(address, trustedProxies);

  /**
   * Every proxy adds the address that it sees at the end. So from there, an entry can be believed as
   * long as the one who wrote it is a trusted proxy. What is in front of the first other address can
   * be made up by anybody. If the proxy adds nothing, the app cannot tell: then the last entry is one
   * that the visitor wrote.
   */
  const behind = (proxy: IpAddress, forwardedFor: string): IpAddress => {
    let known = proxy;
    for (const entry of forwardedFor.split(',').reverse()) {
      const next = parseAddress(entry.trim());
      if (next === undefined) {
        warnAboutUnreadable();
        return known;
      }
      if (!isTrusted(next)) return next;
      known = next;
    }
    return known;
  };

  app.addHook('onRequest', (request, _reply, done) => {
    const { headers } = request;
    const connection = parseAddress(request.raw.socket.remoteAddress ?? '');
    if (connection !== undefined) {
      if (isTrusted(connection)) {
        const forwardedFor = String(headers['x-forwarded-for'] ?? '');
        if (forwardedFor.trim() !== '') {
          request.visitorAddress = behind(connection, forwardedFor).text;
        } else {
          // Proxies and containers often ask this one by themselves.
          if (request.routeOptions.url !== '/healthz') warnAboutMissing();
          request.visitorAddress = connection.text;
        }
      } else {
        if (FORWARDED.some((name) => headers[name] !== undefined)) warnAboutUntrusted();
        request.visitorAddress = connection.text;
      }
    }
    done();
  });
}

function once(action: () => void): () => void {
  let isDone = false;
  return () => {
    if (isDone) return;
    isDone = true;
    action();
  };
}
