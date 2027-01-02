import type { WaysToSignIn } from '../../ports/account-repository.js';
import type { FoundLink } from '../../ports/link-repository.js';

/** The page that every link leads to. The token stands after it, behind a #. */
export const LINK_ADDRESS = '/link';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** How far ahead of the clock a link may have begun. Two computers never agree to the second. */
const CLOCKS_DIFFER_BY_MS = 5 * MINUTE_MS;

/**
 * Who a link comes from: an admin, the owner of an account who is signed in, somebody who has typed only an
 * address, or the command on the computer that runs the app.
 */
export type LinkMaker = 'admin' | 'owner' | 'visitor' | 'command';

interface LinkRule {
  /** What it is for. An address is one that no account has yet. */
  readonly for: 'account' | 'address' | 'account-and-address';
  /** Whether it is only for people who sign in with a password. */
  readonly needsPasswords: boolean;
  /** Whether it is only for an account that has a password already. */
  readonly replacesPassword?: true;
  /** How long one lasts. Nobody but these can make one. */
  readonly lastsMs: Readonly<Partial<Record<LinkMaker, number>>>;
}

/**
 * Everything that a link can be for. All of them go through `Links`, so a rule holds for each, and the tests
 * run over this list. The words are stored, so one that was used once keeps its meaning.
 */
export const LINK_RULES = {
  /** A new account without the admin right. */
  invitation: { for: 'address', needsPasswords: true, lastsMs: { admin: 7 * DAY_MS } },
  /** Another password for an account that has one. */
  'new-password': {
    for: 'account',
    needsPasswords: true,
    replacesPassword: true,
    lastsMs: { admin: DAY_MS, visitor: HOUR_MS, command: HOUR_MS },
  },
  /** For an account that an admin has disconnected from the sign-in service. */
  'first-password': { for: 'account', needsPasswords: true, lastsMs: { admin: DAY_MS } },
  /** Connects an account with the sign-in service that is set now. */
  'other-service': { for: 'account', needsPasswords: false, lastsMs: { admin: DAY_MS } },
  /** Somebody wants an account, and shows that the address is theirs. */
  'sign-up': { for: 'address', needsPasswords: true, lastsMs: { visitor: DAY_MS } },
  /** The owner of an account shows that their new address is theirs. */
  'changed-address': {
    for: 'account-and-address',
    needsPasswords: true,
    lastsMs: { owner: DAY_MS },
  },
} as const satisfies Readonly<Record<string, LinkRule>>;

export type LinkPurpose = keyof typeof LINK_RULES;
export const LINK_PURPOSES = Object.keys(LINK_RULES) as readonly LinkPurpose[];

export const isLinkPurpose = (word: unknown): word is LinkPurpose =>
  typeof word === 'string' && Object.hasOwn(LINK_RULES, word);

export const ruleOf = (purpose: LinkPurpose): LinkRule => LINK_RULES[purpose];

/** The longest that one from an admin, or from nobody who is known, can last. */
function longestMs(purpose: LinkPurpose, isFromAdmin: boolean): number {
  const { admin = 0, ...others } = ruleOf(purpose).lastsMs;
  return isFromAdmin ? admin : Math.max(0, ...Object.values(others));
}

/**
 * Whether the link works at this moment. Most of what ends one deletes it, so this is the second lock on
 * the same door, and the only one for the time.
 */
export function isOpen(
  { link, account, hasPassword, isMakerAdmin }: FoundLink,
  now: Date,
  ways: WaysToSignIn,
): boolean {
  const rule = ruleOf(link.purpose);
  const ageMs = now.getTime() - link.madeAt.getTime();
  return (
    // The clock was wrong then, or is now, so nobody can tell how old it is.
    ageMs >= -CLOCKS_DIFFER_BY_MS &&
    now < link.endsAt &&
    // Whatever is stored as its end, and also for a purpose that nobody but an admin can give.
    ageMs < longestMs(link.purpose, link.madeBy !== undefined) &&
    (link.madeBy === undefined || isMakerAdmin) &&
    (rule.for === 'address' || account?.status === 'active') &&
    (!rule.needsPasswords || ways.password) &&
    (rule.replacesPassword !== true || hasPassword)
  );
}
