import type { AccountId, PersonId } from '../ids.js';
import type {
  AccessRepository,
  AccountRole,
  PersonPermission,
  PersonRight,
} from '../ports/access-repository.js';
import { DatabaseError, UNREADABLE_VALUE } from '../ports/database-error.js';

export interface Actor {
  readonly accountId: AccountId;
  readonly role: AccountRole;
}

export type AccessDecision =
  | { readonly allowed: true; readonly via: 'owner' | 'grant' }
  | {
      readonly allowed: false;
      readonly reason: 'no_such_person' | 'no_access' | 'insufficient_right';
    };

/** What somebody wants to do with a person. The owner may do all of it. */
export type PersonAction = PersonRight | PersonPermission;

/**
 * What each right on a shared person allows. Whatever is not in here is refused: a stored right that the
 * app does not know, and something new to ask for until it is decided who may do it.
 */
const ALLOWS: ReadonlyMap<PersonRight | undefined, readonly PersonAction[]> = new Map([
  ['view', ['view']],
  ['manage', ['view', 'manage']],
]);

/**
 * What no right includes. A helper may do it only when the owner of the person gave them the permission
 * of that name. No permission gives anything else, whatever name is stored.
 */
const NEEDS_PERMISSION: ReadonlySet<PersonAction> = new Set<PersonPermission>([
  'take-back-consent',
]);

/**
 * What is stored about who may see a person is damaged, so nobody can tell whether this account may.
 * Whoever answers it must not say more than for a person who does not exist. The damage is the `cause`,
 * for the log.
 */
export class UnreadableAccessError extends Error {
  constructor(damage: DatabaseError) {
    super('Nobody can tell whether the account may see the person', { cause: damage });
  }
}

/**
 * The one authorisation function for every read and write of a person's data
 * (docs/design.md, Isolation rules, rule 2). Handlers and workers must call this and nothing else.
 *
 * Admins get no automatic access to other people's data: the design says an admin cannot read
 * other people's letters, replies or credentials by default.
 *
 * An account that an admin disabled is a stranger to everybody, also to its own people. Its helpers keep
 * what they have, because that belongs to the person and not to the login (isolation rule 3).
 */
export class AccessService {
  constructor(private readonly repository: AccessRepository) {}

  /**
   * Fails when a lookup does. If that is because a stored value is damaged, it is an
   * `UnreadableAccessError`, except for somebody who may see the person all the same: for them the damage
   * is passed on as it is.
   */
  async authorise(
    actor: Actor,
    personId: PersonId,
    required: PersonAction,
  ): Promise<AccessDecision> {
    return this.decide(actor, personId, required, false);
  }

  /**
   * Whether a message about the person is stored for this account: if it may manage them, or could if it
   * were not disabled. So somebody whose account is enabled again finds what happened meanwhile.
   *
   * **A yes allows nobody to see, start or send anything.** For that, and before the message is shown,
   * `authorise` is asked. Only `raise-events.ts` may ask this, and a test in `packages/repo-automation`
   * fails when another file does. Fails like `authorise`.
   */
  async isMessageKeptFor(actor: Actor, personId: PersonId): Promise<boolean> {
    return (await this.decide(actor, personId, 'manage', true)).allowed;
  }

  private async decide(
    actor: Actor,
    personId: PersonId,
    required: PersonAction,
    isAlsoForDisabled: boolean,
  ): Promise<AccessDecision> {
    // Always make all lookups before deciding. Stopping early for a missing person would let a
    // stranger tell it apart, by timing, from a person that belongs to someone else. The same goes for
    // a person whose owner cannot be read, and for an account that is disabled or gone.
    const owner = await orDamage(this.repository.findOwner(personId));
    const grant = await orDamage(this.repository.findGrant(personId, actor.accountId));
    const isActive = (await this.repository.isActive(actor.accountId)) || isAlsoForDisabled;
    const isOwner = isActive && owner === actor.accountId;

    if (owner instanceof DatabaseError) {
      const isHelper = isActive && !(grant instanceof DatabaseError) && ALLOWS.has(grant?.right);
      throw isHelper ? owner : new UnreadableAccessError(owner);
    }
    if (grant instanceof DatabaseError) {
      throw isOwner ? grant : new UnreadableAccessError(grant);
    }

    if (owner === undefined) return { allowed: false, reason: 'no_such_person' };
    if (isOwner) return { allowed: true, via: 'owner' };
    const allowed = ALLOWS.get(grant?.right);
    if (!isActive || grant === undefined || allowed === undefined) {
      return { allowed: false, reason: 'no_access' };
    }
    const isAllowed = NEEDS_PERMISSION.has(required)
      ? grant.permissions.includes(required)
      : allowed.includes(required);
    return isAllowed
      ? { allowed: true, via: 'grant' }
      : { allowed: false, reason: 'insufficient_right' };
  }
}

/** What the lookup finds, or the error that says that the stored value is damaged. Any other is thrown. */
async function orDamage<Found>(lookup: Promise<Found>): Promise<Found | DatabaseError> {
  try {
    return await lookup;
  } catch (error) {
    if (error instanceof DatabaseError && 'code' in error && error.code === UNREADABLE_VALUE) {
      return error;
    }
    throw error;
  }
}
