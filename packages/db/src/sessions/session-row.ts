import { UnreadableSessionError, asAccountId } from '@unlisted/core';
import type { StoredSession, WaysToSignIn } from '@unlisted/core';
import { sql, type SQL } from 'drizzle-orm';
import type * as schema from '../schema/sqlite.js';

/** The same in both databases; a test keeps their schemas in step. */
interface SessionRow {
  readonly session: typeof schema.session.$inferSelect;
  readonly role: typeof schema.account.$inferSelect.role;
}

/**
 * Which sessions began in a way that is not on, or at another service than this one. A session does not say
 * at which service it began, but its account does.
 */
export function beganInAnotherWay({ password, service }: WaysToSignIn): SQL {
  const atThisService =
    service === undefined
      ? sql`1 = 0`
      : sql`exists (select 1 from identity
          where identity.account_id = session.account_id and identity.issuer = ${service})`;
  const ofPassword = password ? sql`1 = 0` : sql`session.method = 'local'`;
  return sql`(${ofPassword} or (session.method = 'service' and not ${atThisService}))`;
}

const isTime = (value: Date): boolean => !Number.isNaN(value.getTime());

/** A damaged time would otherwise be neither before nor after any limit, and the session would never end. */
export function toSession({ session, role }: SessionRow): StoredSession {
  const { tokenHash, accountId, method, startedAt, lastSeenAt } = session;
  if (!isTime(startedAt)) throw new UnreadableSessionError('session.started_at');
  if (!isTime(lastSeenAt)) throw new UnreadableSessionError('session.last_seen_at');
  if (!['local', 'service'].includes(method)) throw new UnreadableSessionError('session.method');
  if (!['admin', 'user'].includes(role)) throw new UnreadableSessionError('account.role');
  return { tokenHash, accountId: asAccountId(accountId), method, role, startedAt, lastSeenAt };
}
