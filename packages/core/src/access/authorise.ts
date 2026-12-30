import type { AccountId, PersonId } from '../ids.js';
import type {
  AccessRepository,
  AccountRole,
  PersonPermission,
  PersonRight,
} from '../ports/access-repository.js';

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
 * The one authorisation function for every read and write of a person's data
 * (docs/design.md, Isolation rules, rule 2). Handlers and workers must call this and nothing else.
 *
 * Admins get no automatic access to other people's data: the design says an admin cannot read
 * other people's letters, replies or credentials by default.
 */
export class AccessService {
  constructor(private readonly repository: AccessRepository) {}

  async authorise(
    actor: Actor,
    personId: PersonId,
    required: PersonAction,
  ): Promise<AccessDecision> {
    // Always make both lookups before deciding. Stopping early for a missing person would let a
    // stranger tell it apart, by timing, from a person that belongs to someone else.
    const owner = await this.repository.findOwner(personId);
    const grant = await this.repository.findGrant(personId, actor.accountId);

    if (owner === undefined) return { allowed: false, reason: 'no_such_person' };
    if (owner === actor.accountId) return { allowed: true, via: 'owner' };
    const allowed = ALLOWS.get(grant?.right);
    if (grant === undefined || allowed === undefined) {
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
