import type { FieldProblem } from '../http/shape.js';
import type { MailServerInUse } from '../ports/allowed-mail-servers.js';
import { checkMailSettings } from './mail-settings.js';
import { parseServerName } from './server-name.js';
import { LIST_PROBLEMS, PROBLEMS } from './strings.js';

/**
 * No admin can allow these. At the ports of its mail servers, a job may reach only the addresses of those. So
 * with one at 443, upstream could load its lists of brokers from no website any more. Nobody has mail at 80.
 */
export const PORTS_OF_WEBSITES: readonly number[] = [80, 443];

export type AllowableCheck =
  | { readonly ok: true; readonly server: MailServerInUse }
  | { readonly ok: false; readonly problems: readonly FieldProblem[] };

/**
 * Checks a server that an admin wants to allow. Use only what it returns: the name is there in the form in
 * which the name of a mailbox is stored, so that both are the same text. `ownPorts` are those of the app and
 * its database, which no mailbox may use either.
 */
export function checkAllowable(
  { host: typed, port, use }: MailServerInUse,
  ownPorts: readonly number[] = [],
): AllowableCheck {
  const isHidden = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u.test(typed);
  const host = isHidden ? undefined : parseServerName(typed.trim());
  const wrongPort = whatIsWrongWith(port, ownPorts);
  if (host !== undefined && wrongPort === undefined) {
    return { ok: true, server: { host, port, use } };
  }
  const wrongHost = isHidden ? PROBLEMS.controlCharacter : PROBLEMS.host;
  return {
    ok: false,
    problems: [
      ...(host === undefined ? [{ field: 'host', message: wrongHost }] : []),
      ...(wrongPort === undefined ? [] : [{ field: 'port', message: wrongPort }]),
    ],
  };
}

function whatIsWrongWith(port: number, ownPorts: readonly number[]): string | undefined {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return PROBLEMS.port;
  if (PORTS_OF_WEBSITES.includes(port)) return LIST_PROBLEMS.website;
  return ownPorts.includes(port) ? LIST_PROBLEMS.own : undefined;
}

/** What is stored, when it is exactly what `checkAllowable` lets in. Undefined for everything else. */
export function readAllowable(stored: {
  readonly host: unknown;
  readonly port: unknown;
  readonly use: unknown;
}): MailServerInUse | undefined {
  const { host, port, use } = stored;
  if (typeof host !== 'string' || typeof port !== 'number') return undefined;
  if (use !== 'sending' && use !== 'reading') return undefined;
  const checked = checkAllowable({ host, port, use });
  return checked.ok && checked.server.host === host ? checked.server : undefined;
}

export const isSameServer = (one: MailServerInUse, other: MailServerInUse): boolean =>
  one.host === other.host && one.port === other.port && one.use === other.use;

/** Whether a mailbox with these settings, as they are stored, sends or reads at this server. */
export function isUsedBy(settings: unknown, server: MailServerInUse): boolean {
  const checked = checkMailSettings(settings);
  if (!checked.ok) return false;
  const { host, port } = checked.settings[server.use];
  return isSameServer({ host, port, use: server.use }, server);
}
