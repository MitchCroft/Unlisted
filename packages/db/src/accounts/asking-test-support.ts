import { RefreshTokens, Secret, ServiceSessions } from '@unlisted/core';
import type {
  ExternalIdentity,
  SecretBox,
  ServiceAccounts,
  SessionRepository,
  Timers,
} from '@unlisted/core';
import { FakeServiceAuthProvider, RecordingLogger, SERVICE } from '@unlisted/testing';
import type { AppDatabase } from '../open-database.js';
import { createSessionRepository } from '../sessions/index.js';
import { createServiceAccountRepository } from './index.js';
import { entry, serviceAccountsOn } from './test-support.js';

/** For tests of two processes that ask the service about the same session. All data is synthetic. */

const clock = { now: () => new Date() };
const timers: Timers = {
  now: () => performance.now(),
  after(milliseconds, run) {
    const timer = setTimeout(run, milliseconds);
    return () => {
      clearTimeout(timer);
    };
  },
};
/** Opens what another process has sealed, and hides nothing. */
const box: SecretBox = {
  seal: (plaintext, context) => JSON.stringify([plaintext, context]),
  open(sealed, context) {
    const [plaintext, sealedFor] = JSON.parse(sealed) as [string, unknown];
    if (JSON.stringify(sealedFor) !== JSON.stringify(context)) throw new Error('For another one');
    return plaintext;
  },
};
const refreshTokens = new RefreshTokens(box, SERVICE);

export const WAYS = { password: true, service: SERVICE } as const;
export const fromService = (subject: string, groups: readonly string[]): ExternalIdentity => ({
  ...new FakeServiceAuthProvider().person,
  ...{ subject, email: `${subject}@example.org`, groups },
});

/** What one use of a session came to. */
export interface Used {
  /** Undefined when nobody gets in with it. */
  readonly role: string | undefined;
  /** The refresh tokens that this process has asked the service with. */
  readonly asked: readonly string[];
  /** The codes in its log. */
  readonly problems: readonly unknown[];
}

interface Process {
  readonly sessions: SessionRepository;
  readonly service: ServiceAccounts;
  readonly use: (tokenHash: string, groups: readonly string[]) => Promise<Used>;
}

/** The app's own parts in one process. The service takes a moment, and says that they are in these groups. */
export function processOn(database: AppDatabase): Process {
  const sessions = createSessionRepository(database, clock);
  const service = serviceAccountsOn(
    createServiceAccountRepository(database, clock),
    { adminGroup: 'admins', userGroup: 'users' },
    WAYS,
  );
  return {
    sessions,
    service,
    use: async (tokenHash, groups) => {
      const asked: string[] = [];
      const logger = new RecordingLogger();
      const asks = new ServiceSessions({
        ...{ repository: sessions, accounts: service, refreshTokens, clock, timers, logger },
        askAgainAfterMs: 15 * 60_000,
        provider: {
          async askAgain(token, subject) {
            asked.push(token.reveal());
            await new Promise((resolve) => setTimeout(resolve, 20));
            const refreshToken = new Secret(`${token.reveal()}-next`);
            return { refreshToken, who: fromService(subject, groups) };
          },
        },
      });
      const session = await sessions.find(tokenHash);
      const after =
        session && (await asks.stillVouchedFor(session, () => sessions.find(tokenHash)));
      const problems = logger.entries.map(({ fields }) => fields['problemCode']);
      return { role: after?.role, asked, problems };
    },
  };
}

/** Adds a session from the service for this person, whose last answer is so old. */
export async function signInAgo(
  database: AppDatabase,
  name: string,
  milliseconds: number,
): Promise<void> {
  const then = new Date(Date.now() - milliseconds);
  const sessions = createSessionRepository(database, { now: () => then });
  const found = await processOn(database).service.accountFor(fromService(name, ['admins']));
  if (!found.ok) throw new Error(found.reason);
  const { accountId } = found;
  const session = { tokenHash: name, accountId };
  const refreshToken = refreshTokens.seal({ token: new Secret(name), subject: name }, session);
  await sessions.add({ ...session, method: 'service', refreshToken }, entry());
}

/** The refresh token that is stored for this session, and when the service last answered. */
export async function storedAbout(
  database: AppDatabase,
  name: string,
): Promise<{ readonly token: string | undefined; readonly isAnswered: boolean }> {
  const session = await createSessionRepository(database, clock).find(name);
  const opened = session?.refreshToken && refreshTokens.open(session.refreshToken, session);
  return {
    token: opened ? opened.token.reveal() : undefined,
    isAnswered:
      session?.askedAt === undefined && Date.now() - (session?.answeredAt?.getTime() ?? 0) < 60_000,
  };
}
