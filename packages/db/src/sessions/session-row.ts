import { UnreadableSessionError, asAccountId } from '@unlisted/core';
import type { StoredSession } from '@unlisted/core';
import type * as schema from '../schema/sqlite.js';

/** The same in both databases; a test keeps their schemas in step. */
interface SessionRow {
  readonly session: typeof schema.session.$inferSelect;
  readonly role: typeof schema.account.$inferSelect.role;
}

const isTime = (value: Date): boolean => !Number.isNaN(value.getTime());

/** A damaged time would otherwise be neither before nor after any limit, and the session would never end. */
export function toSession({ session, role }: SessionRow): StoredSession {
  const { tokenHash, accountId, method, startedAt, lastSeenAt } = session;
  if (!isTime(startedAt)) throw new UnreadableSessionError('session.started_at');
  if (!isTime(lastSeenAt)) throw new UnreadableSessionError('session.last_seen_at');
  if (!['password', 'service'].includes(method)) throw new UnreadableSessionError('session.method');
  if (!['admin', 'user'].includes(role)) throw new UnreadableSessionError('account.role');
  return { tokenHash, accountId: asAccountId(accountId), method, role, startedAt, lastSeenAt };
}
