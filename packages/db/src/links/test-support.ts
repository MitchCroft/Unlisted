import { randomUUID } from 'node:crypto';
import {
  Links,
  PasswordLinks,
  Secret,
  asLinkId,
  type Actor,
  type LinkPurpose,
  type WaysToSignIn,
} from '@unlisted/core';
import type {
  AccountId,
  Clock,
  LinkChange,
  LinkRefusal,
  LinkUsed,
  NewLink,
  LinkRepository,
  LinkToMake,
  LinkId,
  UseLinkResult,
} from '@unlisted/core';
import { FakeTimers, RecordingLogger, SERVICE } from '@unlisted/testing';
// By path, not by name: this package does not depend on it, only this test does.
import { RandomTokenGenerator } from '../../../auth-local/src/index.js';
import { ann, ben, entry } from '../accounts/test-support.js';
import { APP } from '../test-support.js';
import type { TestChange, TestRefusal } from './test-change.js';

/** Helpers for the tests of links. All data is synthetic. */

export const BOTH: WaysToSignIn = { password: true, service: SERVICE };
export const OVER = { ok: false, reason: 'link-over' } as const;
/** Ann is the admin who makes the links. */
export const admin: Actor = { accountId: ann, role: 'admin' };

export const tokens = new RandomTokenGenerator();

type Service = Links<TestChange, TestRefusal>;
interface LinksForTest {
  readonly links: Service;
  readonly logger: RecordingLogger;
  /** Fails when none was made. */
  readonly make: (asked: LinkToMake) => Promise<MadeForTest>;
  /** Each time from somebody else, so that nobody has to wait. */
  readonly look: (token: Secret) => ReturnType<Service['look']>;
  /** Gives Ben this name. */
  readonly use: (
    purpose: LinkPurpose,
    token: Secret,
    displayName?: string,
    then?: TestChange['then'],
  ) => Promise<UseLinkResult<TestRefusal>>;
}
interface MadeForTest {
  readonly id: LinkId;
  readonly link: Secret;
  readonly endsAt: Date;
  readonly token: Secret;
}

/** The app's own rules and tokens on any links, with only the time and the log made up. */
export function linksOn(
  repository: LinkRepository<TestChange, TestRefusal>,
  clock: Clock,
  ways: WaysToSignIn = BOTH,
): LinksForTest {
  const logger = new RecordingLogger();
  const links = new Links<TestChange, TestRefusal>({
    ...{ repository, clock, logger, ways, timers: new FakeTimers() },
    tokens,
    ids: { newId: () => randomUUID() },
    baseUrl: 'https://unlisted.example.org',
  });
  return {
    links,
    logger,
    async make(asked: LinkToMake) {
      const made = await links.make(asked);
      if (!made.ok) throw new Error(`No link was made: ${made.reason}`);
      return { ...made, token: new Secret(made.link.reveal().split('#')[1] ?? '') };
    },
    look: (token: Secret) => links.look({ token, from: nextVisitor() }),
    use: (
      purpose: LinkPurpose,
      token: Secret,
      displayName = 'Changed',
      then: TestChange['then'] = 'works',
    ): Promise<UseLinkResult<TestRefusal>> =>
      links.use({ token, purpose, from: nextVisitor() }, () => ({
        ...{ accountId: ben, displayName, then },
      })),
  };
}

/** The hash of a password in these tests. Real ones take long, and nothing here is about them. */
export const hashIn = (password: string): string => `hash-of ${password}`;

/** The app's own links for a new password, which Ann makes. */
export function passwordLinksOn(
  repository: LinkRepository<LinkChange, LinkRefusal>,
  clock: Clock,
): PasswordLinksForTest {
  const links = new Links({
    ...{ repository, clock, tokens, ways: BOTH, logger: new RecordingLogger() },
    ...{ timers: new FakeTimers(), ids: { newId: () => randomUUID() } },
    baseUrl: 'https://unlisted.example.org',
  });
  const hasher = {
    hash: (password: Secret) => Promise.resolve(hashIn(password.reveal())),
    verify: () => Promise.reject(new Error('Nobody signs in here')),
  };
  const passwordLinks = new PasswordLinks({ links, hasher, ways: BOTH });
  return {
    async make(accountId = ben, by = admin) {
      const made = await passwordLinks.make(by, accountId);
      if (!made.ok) throw new Error(`No link was made: ${made.reason}`);
      return made.link.reveal().split('#')[1] ?? '';
    },
    async use(token, password) {
      const typed = { token: new Secret(token), password: new Secret(password) };
      const used = await passwordLinks.choose({ ...typed, from: nextVisitor() });
      return used.ok ? 'used' : used.reason;
    },
  };
}
interface PasswordLinksForTest {
  /** Gives the token. */
  readonly make: (accountId?: AccountId, by?: Actor) => Promise<string>;
  /** `used`, or why it does not work. */
  readonly use: (token: string, password: string) => Promise<string>;
}

let visitors = 0;
function nextVisitor(): string {
  visitors += 1;
  return `10.${String((visitors >> 16) & 255)}.${String((visitors >> 8) & 255)}.${String(visitors & 255)}`;
}

/** One whose token has this hash, for Ben. Another one each time. */
export const newLink = (tokenHash: string, more: Partial<NewLink> = {}): NewLink => ({
  ...{ id: asLinkId(randomUUID()), tokenHash, purpose: 'new-password', accountId: ben },
  ...{ email: undefined, isSentByMail: false, madeBy: ann },
  ...{ madeAt: APP.clock.now(), endsAt: new Date(APP.clock.now().getTime() + 86_400_000) },
  ...more,
});

/** Uses the link whose token has this hash, and gives Ben this name, if an admin made it who still is one. */
export const usesOnce = (
  links: LinkRepository<TestChange, TestRefusal>,
  tokenHash: string,
  displayName: string,
): Promise<LinkUsed<TestRefusal>> =>
  links.use(tokenHash, ({ link, isMakerAdmin }) =>
    isMakerAdmin
      ? {
          change: { accountId: ben, displayName, then: 'works' },
          entry: entry(undefined, {
            action: 'link-used',
            details: { link: link.id, account: ben, purpose: 'new-password' },
          }),
        }
      : undefined,
  );
