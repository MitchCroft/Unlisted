import { UnreadableSessionError, asAccountId } from '@unlisted/core';
import type { AnswerForSession, NewSession, StoredSession, WaysToSignIn } from '@unlisted/core';
import { sql, type SQL } from 'drizzle-orm';
import type * as schema from '../schema/sqlite.js';

/** The same in both databases; a test keeps their schemas in step. */
interface SessionRow {
  readonly session: typeof schema.session.$inferSelect;
  readonly role: typeof schema.account.$inferSelect.role;
}

type SessionValues = SessionRow['session'];

/**
 * The service has just vouched for somebody who signs in, so that counts as its first answer, also when it gave
 * no refresh token. Sessions from before the app asked for one have no such time.
 */
export const addedSession = (
  { tokenHash, accountId, method, refreshToken, answerAgeMs = 0 }: NewSession,
  now: Date,
): SessionValues => ({
  ...{ tokenHash, accountId, method, startedAt: now, lastSeenAt: now },
  encryptedRefreshToken: refreshToken ?? null,
  answeredAt: method === 'service' ? new Date(now.getTime() - answerAgeMs) : null,
  askedAt: null,
});

/** What an answer changes. A question that got one is none any more. */
export const answeredValues = (
  { refreshToken }: AnswerForSession,
  vouches: boolean,
  now: Date,
): Partial<SessionValues> | undefined =>
  refreshToken === undefined && !vouches
    ? undefined
    : {
        ...(refreshToken === undefined ? {} : { encryptedRefreshToken: refreshToken }),
        ...(vouches ? { answeredAt: now, askedAt: null } : {}),
      };

/**
 * Which sessions of this account have heard from the service since the question was asked, other than the one
 * that it is about. `time` is that of the question as the database has it.
 */
export const heardSince = ({ tokenHash, accountId }: AnswerForSession, time: SQL): SQL =>
  sql`session.account_id = ${accountId} and session.token_hash <> ${tokenHash}
    and session.method = 'service' and coalesce(session.answered_at, session.started_at) >= ${time}`;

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
const isText = (value: unknown): boolean => typeof value === 'string';

/** A damaged time would otherwise be neither before nor after any limit, and the session would never end. */
export function toSession({ session, role }: SessionRow): StoredSession {
  const { tokenHash, accountId, method, startedAt, lastSeenAt, answeredAt, askedAt } = session;
  const { encryptedRefreshToken } = session;
  if (!isTime(startedAt)) throw new UnreadableSessionError('session.started_at');
  if (!isTime(lastSeenAt)) throw new UnreadableSessionError('session.last_seen_at');
  if (answeredAt !== null && !isTime(answeredAt)) {
    throw new UnreadableSessionError('session.answered_at');
  }
  if (askedAt !== null && !isTime(askedAt)) throw new UnreadableSessionError('session.asked_at');
  if (encryptedRefreshToken !== null && !isText(encryptedRefreshToken)) {
    throw new UnreadableSessionError('session.encrypted_refresh_token');
  }
  if (!['local', 'service'].includes(method)) throw new UnreadableSessionError('session.method');
  if (!['admin', 'user'].includes(role)) throw new UnreadableSessionError('account.role');
  return {
    ...{ tokenHash, accountId: asAccountId(accountId), method, role, startedAt, lastSeenAt },
    refreshToken: encryptedRefreshToken ?? undefined,
    answeredAt: answeredAt ?? undefined,
    askedAt: askedAt ?? undefined,
  };
}
