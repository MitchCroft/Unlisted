import {
  DatabaseError,
  UNREADABLE_VALUE,
  asAuditEntryId,
  namedIn,
  showEntry,
  triedAt,
  type AccessService,
  type AccountId,
  type Accounts,
  type Actor,
  type AuditEntry,
  type AuditEntryId,
  type AuditLine,
  type AuditRepository,
  type Clock,
  type Logger,
  type PersonId,
  type RefusedSignInsAnswer,
  type RequestRef,
  type RequestRepository,
  type ShownAccount,
  type TrailAnswer,
  type TrailLine,
  type WhoseTrail,
} from '@unlisted/core';

/** So many entries are on one page. */
export const TRAIL_PAGE = 50;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export interface AuditAnswersParts {
  readonly access: Pick<AccessService, 'authorise'>;
  readonly accounts: Pick<Accounts, 'find'>;
  readonly audit: Pick<AuditRepository, 'page' | 'countRefusedSignIns'>;
  readonly requests: Pick<RequestRepository, 'list'>;
  readonly clock: Clock;
  readonly logger: Logger;
  /** `AppConfig.auditKeptForDays` */
  readonly keptForDays: number | undefined;
}

export type TrailResult =
  | { readonly ok: true; readonly answer: TrailAnswer }
  /** `no-such-entry`: nothing in this trail has the id to go on from, whoever else has it. */
  | {
      readonly ok: false;
      readonly reason: 'no-such-person' | 'only-the-owner' | 'no-such-entry';
    };

/** What a name in an entry may say. */
interface Names {
  readonly accounts: ReadonlyMap<AccountId, ShownAccount>;
  readonly companies: ReadonlyMap<RequestRef, string>;
}

/**
 * The audit trail for the pages: the owner of a person sees what was done for the person, and everybody sees
 * what their own account did and what was done to it. Admins get to know how often signing in was refused, and
 * not at whose account.
 */
export class AuditAnswers {
  /** What is in the log already. A page may ask often. */
  private readonly reported = new Set<string>();

  constructor(private readonly parts: AuditAnswersParts) {}

  /** A helper gets nothing of it: who else helps is in there, and what the person allowed each of them. */
  async ofPerson(
    actor: Actor,
    personId: PersonId,
    after: string | undefined,
  ): Promise<TrailResult> {
    const decision = await this.parts.access.authorise(actor, personId, 'view');
    if (!decision.allowed) return { ok: false, reason: 'no-such-person' };
    if (decision.via !== 'owner') return { ok: false, reason: 'only-the-owner' };
    return this.trail(actor, { person: personId }, after);
  }

  ofAccount(actor: Actor, after: string | undefined): Promise<TrailResult> {
    return this.trail(actor, { account: actor.accountId }, after);
  }

  /** Undefined for everybody but an admin. */
  async refusedSignIns(actor: Actor): Promise<RefusedSignInsAnswer | undefined> {
    if (actor.role !== 'admin') return undefined;
    const { audit, clock, keptForDays } = this.parts;
    const all = await audit.countRefusedSignIns();
    const lastWeek = await audit.countRefusedSignIns(new Date(clock.now().getTime() - WEEK_MS));
    return { lastWeek: lastWeek.times, all: all.times, damaged: all.damaged, keptForDays };
  }

  private async trail(
    actor: Actor,
    whose: WhoseTrail,
    after: string | undefined,
  ): Promise<TrailResult> {
    const { audit, keptForDays } = this.parts;
    const from = after === undefined ? undefined : asAuditEntryId(after);
    const page = await audit.page(whose, TRAIL_PAGE, from);
    if (page === undefined) return { ok: false, reason: 'no-such-entry' };
    const names = await this.namesFor(actor, whose, page.lines);
    const lines = page.lines.map((line) => this.toLine(line, names));
    return { ok: true, answer: { lines, next: page.next, keptForDays } };
  }

  /** Field by field, so that nothing stored is sent without somebody deciding that. */
  private toLine(line: AuditLine, names: Names): TrailLine {
    if (line.kind === 'damaged') {
      const { damage, occurredAt } = line;
      this.report('cannot be read', damage.id, damage.place);
      return { at: occurredAt?.toISOString() };
    }
    const { entry } = line;
    const at = entry.occurredAt.toISOString();
    const what = showEntry(entry, {
      account: (id) => names.accounts.get(id) ?? SOMEBODY,
      request: (ref) => ({ company: names.companies.get(ref) }),
    });
    if (what === undefined) {
      this.report('is not as this version of the app writes it', entry.id, 'audit_event.action');
      return { at };
    }
    const by = entry.accountId && (names.accounts.get(entry.accountId) ?? SOMEBODY);
    // Who manages the app is not the same for everybody who uses it, and no helper of the person.
    const isAnAdmin = isByAnAdmin(entry) && by !== undefined && by.is !== 'you';
    return { at: triedAt(entry).toISOString(), what, by: isAnAdmin ? SOMEBODY : by };
  }

  private async namesFor(
    actor: Actor,
    whose: WhoseTrail,
    lines: readonly AuditLine[],
  ): Promise<Names> {
    const entries = lines.flatMap((line) => (line.kind === 'entry' ? [line.entry] : []));
    const named = entries.map(namedIn);
    /** Each account, with the newest entry that names it. */
    const ids = new Map<AccountId, AuditEntryId>();
    for (const [at, { id, accountId }] of entries.entries()) {
      const its = [...(accountId === undefined ? [] : [accountId]), ...(named[at]?.accounts ?? [])];
      for (const account of its) if (!ids.has(account)) ids.set(account, id);
    }
    const accounts = new Map<AccountId, ShownAccount>();
    for (const [id, entryId] of ids) {
      accounts.set(id, await this.account(actor, whose, id, entryId));
    }

    const companies = new Map<RequestRef, string>();
    if ('person' in whose && named.some(({ requests }) => requests.length > 0)) {
      const { requests } = await this.parts.requests.list(whose.person);
      for (const { ref, brokerName } of requests) companies.set(ref, brokerName);
    }
    return { accounts, companies };
  }

  /** The owner of a person knows who helps. Others who use the app are no business of an account. */
  private async account(
    actor: Actor,
    whose: WhoseTrail,
    id: AccountId,
    entryId: AuditEntryId,
  ): Promise<ShownAccount> {
    if (id === actor.accountId) return { is: 'you' };
    try {
      const found = await this.parts.accounts.find(id);
      if (found === undefined) return { is: 'deleted' };
      // A sign-in service that says no name leaves the address in its place.
      const isName = 'person' in whose && !found.displayName.includes('@');
      return isName ? { is: 'somebody', name: found.displayName } : SOMEBODY;
    } catch (error) {
      if (!isDamage(error)) throw error;
      this.report('names an account that cannot be read', entryId, 'account');
      return SOMEBODY;
    }
  }

  private report(what: string, entryId: string | undefined, column: string): void {
    const known = [what, entryId, column].join(' ');
    if (this.reported.has(known)) return;
    this.reported.add(known);
    this.parts.logger.warn(`An entry of the audit trail ${what}. Its page shows that it is there`, {
      entryId,
      column,
    });
  }
}

const SOMEBODY: ShownAccount = { is: 'somebody' };
const isByAnAdmin = ({ action }: AuditEntry): boolean => action === 'used-what-is-there';
/** Something stored that is damaged, and not a database that does not answer. */
const isDamage = (error: unknown): boolean =>
  error instanceof DatabaseError && 'code' in error && error.code === UNREADABLE_VALUE;
