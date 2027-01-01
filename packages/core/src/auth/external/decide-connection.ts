import { asAuditEntryId } from '../../audit/audit-entry.js';
import type { ConnectStep, FoundForConnection } from '../../ports/service-account-repository.js';
import { nextRole, type Asked, type NotDone } from './decide-account.js';

/** Why an account is not connected with somebody from the service, although its password was right. */
export type ConnectRefusal =
  /** Another account is connected with this person. Nothing moves from there. */
  | 'person-has-account'
  /** This account is connected with somebody else of the service. */
  | 'account-has-service'
  /** As for everybody from the service, see `ServiceRefusal`. */
  | 'no-access'
  | 'groups-missing'
  /** They are in no group for admins, so the account would not be one any more. They have to say yes first. */
  | 'loses-admin-right';

export interface DecidedConnection {
  readonly why: ConnectRefusal | undefined;
  readonly notDone: readonly NotDone[];
}

export interface AskedToConnect extends Pick<Asked, 'person' | 'access' | 'newId' | 'sessionOf'> {
  /** They know that the account loses the admin right by it. */
  readonly withoutAdminRight: boolean;
}

/**
 * The rules for connecting an account with somebody from the service, when the password of the account was
 * given (#449). As `decideAccount`, only inside the step that does what it says.
 */
export function decideConnection(
  found: FoundForConnection,
  { person, access, withoutAdminRight, newId, sessionOf }: AskedToConnect,
): ConnectStep<DecidedConnection> {
  const { account, connectedWith, isPersonTaken, isOnlyAdmin } = found;
  const refused = (why: ConnectRefusal): ConnectStep<DecidedConnection> => ({
    answer: { why, notDone: [] },
  });
  const isConnected = connectedWith === person.subject;
  if (isPersonTaken) return refused('person-has-account');
  if (connectedWith !== undefined && !isConnected) return refused('account-has-service');
  if (access === undefined) return refused('groups-missing');
  if (!access.mayEnter) return refused('no-access');
  const next = nextRole(account, access, isOnlyAdmin, newId);
  // The service said this before they typed the password. If they were connected by then, it can have said
  // something newer since. So as with an open session, this may take a right away, and not give one.
  const isOlder = isConnected && next.role === 'admin';
  const { role, notDone, entries } = isOlder ? { ...next, role: undefined, entries: [] } : next;
  if (role === 'user' && !withoutAdminRight) return refused('loses-admin-right');

  return {
    answer: { why: undefined, notDone },
    // Pressing twice connects once.
    connect: isConnected ? undefined : { identityId: newId(), address: person.address },
    role,
    entries: isConnected
      ? entries
      : [
          {
            id: asAuditEntryId(newId()),
            personId: undefined,
            // They have just shown that it is theirs.
            accountId: account.id,
            action: 'service-connected',
            details: { account: account.id },
          },
          ...entries,
        ],
    session: sessionOf?.(account.id, role === 'admin'),
  };
}
