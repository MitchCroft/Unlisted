import type { AccountId, PersonId } from '../ids.js';
import type { AccessRepository, AccountRole, PersonRight } from '../ports/access-repository.js';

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
    required: PersonRight,
  ): Promise<AccessDecision> {
    // Always make both lookups before deciding. Stopping early for a missing person would let a
    // stranger tell it apart, by timing, from a person that belongs to someone else.
    const owner = await this.repository.findOwner(personId);
    const grant = await this.repository.findGrant(personId, actor.accountId);

    if (owner === undefined) return { allowed: false, reason: 'no_such_person' };
    if (owner === actor.accountId) return { allowed: true, via: 'owner' };
    if (grant === undefined) return { allowed: false, reason: 'no_access' };
    if (required === 'manage' && grant === 'view') {
      return { allowed: false, reason: 'insufficient_right' };
    }
    return { allowed: true, via: 'grant' };
  }
}
