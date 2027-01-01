import type { Actor } from '../access/authorise.js';
import { asAuditEntryId, type DetailsOf } from '../audit/audit-entry.js';
import { describeError } from '../errors/describe-error.js';
import type { FieldProblem } from '../http/shape.js';
import type { AuditRepository } from '../ports/audit-repository.js';
import type {
  MailServerInUse,
  MailServerList,
  MailServerListRepository,
} from '../ports/allowed-mail-servers.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { Logger } from '../ports/logger.js';
import { checkAllowable } from './allowable-server.js';
import { LIST_PROBLEMS } from './strings.js';

export interface MailServersForAdminsParts {
  readonly repository: Pick<MailServerListRepository, 'list' | 'add' | 'takeBack'>;
  readonly audit: Pick<AuditRepository, 'add'>;
  readonly ids: IdGenerator;
  readonly logger: Logger;
  /** Those of the app and its database. */
  readonly ownPorts: readonly number[];
}

interface OnlyAdmins {
  readonly ok: false;
  readonly reason: 'only-admins';
}

export type MailServerListResult = ({ readonly ok: true } & MailServerList) | OnlyAdmins;

export type AllowResult =
  | { readonly ok: true }
  | OnlyAdmins
  | {
      readonly ok: false;
      readonly reason: 'invalid';
      readonly problems: readonly FieldProblem[];
    };

export type TakeBackResult =
  | { readonly ok: true }
  | OnlyAdmins
  | { readonly ok: false; readonly reason: 'gone' }
  /** Nothing was taken back. So many mailboxes use it now. */
  | { readonly ok: false; readonly reason: 'confirm-take-back'; readonly mailboxes: number };

/**
 * The mail servers that an admin allowed, for the requests of an admin. What is allowed here counts from the
 * next time that somebody saves a mailbox or a job begins: `MailServerCheck` asks the same database then.
 *
 * The audit trail and the log get the number of an entry, and never what was typed.
 */
export class MailServersForAdmins {
  constructor(private readonly parts: MailServersForAdminsParts) {}

  async list(actor: Actor): Promise<MailServerListResult> {
    if (actor.role !== 'admin') return ONLY_ADMINS;
    const found = await this.parts.repository.list();
    if (found.unreadable.length > 0) {
      this.parts.logger.warn(
        'Some allowed mail servers cannot be read, so they allow nothing. Take them back on the page "Servers"',
        { servers: found.unreadable },
      );
    }
    return { ok: true, ...found };
  }

  async allow(actor: Actor, given: MailServerInUse): Promise<AllowResult> {
    if (actor.role !== 'admin') return ONLY_ADMINS;
    const checked = checkAllowable(given, this.parts.ownPorts);
    if (!checked.ok) return { ok: false, reason: 'invalid', problems: checked.problems };
    const server = await this.parts.repository.add(checked.server);
    if (server === undefined) {
      const problems = [{ field: 'host', message: LIST_PROBLEMS.alreadyThere }];
      return { ok: false, reason: 'invalid', problems };
    }
    await this.note(actor, { action: 'mail-server-allowed', details: { server } });
    return { ok: true };
  }

  /** `mailboxes` is how many use it, as it was on the page. Their next job does not connect any more. */
  async takeBack(actor: Actor, server: number, mailboxes: number): Promise<TakeBackResult> {
    if (actor.role !== 'admin') return ONLY_ADMINS;
    const result = await this.parts.repository.takeBack(server, mailboxes);
    if (result === undefined) return { ok: false, reason: 'gone' };
    if (!result.taken) {
      return { ok: false, reason: 'confirm-take-back', mailboxes: result.mailboxes };
    }
    await this.note(actor, { action: 'mail-server-taken-back', details: { server, mailboxes } });
    return { ok: true };
  }

  /** What was saved is saved all the same when this fails. The log then has what the entry would have. */
  private async note({ accountId }: Actor, what: Noted): Promise<void> {
    const { audit, ids, logger } = this.parts;
    try {
      await audit.add({
        id: asAuditEntryId(ids.newId()),
        personId: undefined,
        accountId,
        ...what,
      });
    } catch (error) {
      logger.error('A change was saved, and the audit trail has no entry about it', {
        ...describeError(error),
        action: what.action,
        accountId,
        ...what.details,
      });
    }
  }
}

type Noted = {
  [Action in 'mail-server-allowed' | 'mail-server-taken-back']: {
    readonly action: Action;
    readonly details: DetailsOf<Action>;
  };
}['mail-server-allowed' | 'mail-server-taken-back'];

const ONLY_ADMINS = { ok: false, reason: 'only-admins' } as const;
