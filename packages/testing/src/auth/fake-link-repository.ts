import { UnreadableLinkError, checkAuditEntry, isLinkPurpose, loginNameOf } from '@unlisted/core';
import type {
  AccountId,
  DamagedLink,
  FoundForNewLink,
  FoundLink,
  LinkChange,
  LinkId,
  LinkList,
  LinkRefusal,
  LinkRepository,
  LinksOver,
  LinkStep,
  LinkUsed,
  NewAuditEntry,
  NewLink,
  StoredLink,
} from '@unlisted/core';
import type { FakeAccountData } from './fake-account-repository.js';

/** What the app's own links do, as `LINK_CHANGES` in `packages/db` does it. */
export function changeAccounts(data: FakeAccountData, change: LinkChange): LinkRefusal | undefined {
  if (change.kind === 'set-password') {
    return data.setPassword(change.accountId, change.passwordHash) ? undefined : 'no-password';
  }
  const { kind: _, accountId, ...more } = change;
  if (data.whyNotAdded(more) !== undefined) return 'address-has-account';
  data.addAccount({ ...more, id: accountId, role: 'user' });
  return undefined;
}

/**
 * Links in memory, on the accounts that the other fakes share. It passes the same suite as the real ones
 * (`packages/db/src/links`). `change` makes a change, or gives the reason why not and leaves all as it is.
 */
export class FakeLinkRepository<
  Change = never,
  Refusal extends string = never,
> implements LinkRepository<Change, Refusal> {
  constructor(
    private readonly data: FakeAccountData,
    private readonly change: (data: FakeAccountData, change: Change) => Refusal | undefined,
  ) {}

  add<Reason>(
    link: NewLink,
    entry: NewAuditEntry,
    whyNot: (found: FoundForNewLink) => Reason | undefined,
  ): Promise<Reason | undefined> {
    return later(() => {
      const { accounts, links, logins } = this.data;
      const { accountId, email } = link;
      const loginName = loginNameOf(email ?? '');
      const reason = whyNot({
        account: accounts.get(accountId ?? NOBODY),
        hasPassword: this.data.hasPassword(accountId ?? NOBODY),
        isMakerAdmin: this.isAdmin(link.madeBy),
        isAddressTaken:
          loginName !== undefined &&
          [
            ...[...accounts.values()].filter(({ email }) => loginNameOf(email) === loginName),
            ...[logins.get(loginName)].flatMap((login) => (login ? [{ id: login.accountId }] : [])),
          ].some(({ id }) => id !== accountId),
      });
      if (reason !== undefined) return reason;
      this.data.record(entry);
      for (const [tokenHash, other] of links) {
        const isSame =
          accountId === undefined
            ? other.accountId === undefined && loginNameOf(other.email ?? '') === loginName
            : other.accountId === accountId;
        if (other.purpose === link.purpose && isSame) links.delete(tokenHash);
      }
      links.set(link.tokenHash, link);
      return undefined;
    });
  }

  find(tokenHash: string): Promise<FoundLink | undefined> {
    return later(() => {
      const link = this.data.links.get(tokenHash);
      return link && this.found(link);
    });
  }

  use(
    tokenHash: string,
    decide: (found: FoundLink) => LinkStep<Change> | undefined,
  ): Promise<LinkUsed<Refusal>> {
    return later(() => {
      const { links } = this.data;
      const link = links.get(tokenHash);
      const step = link && decide(this.found(link));
      if (step === undefined) return 'over';
      checkAuditEntry(step.entry);
      const refused = this.change(this.data, step.change);
      if (refused !== undefined) return { refused };
      links.delete(tokenHash);
      this.data.record(step.entry);
      return 'used';
    });
  }

  withdraw(
    id: LinkId,
    by: AccountId,
    entryOf: Parameters<LinkRepository<Change, Refusal>['withdraw']>[2],
  ): Promise<'withdrawn' | 'no-such-link' | 'not-allowed'> {
    return later(() => {
      if (!this.isAdmin(by)) return 'not-allowed';
      const [tokenHash, link] = [...this.data.links].find(([, each]) => each.id === id) ?? [];
      if (tokenHash === undefined || link === undefined) return 'no-such-link';
      const purpose = isLinkPurpose(link.purpose) ? link.purpose : undefined;
      this.data.record(entryOf({ purpose, accountId: link.accountId }));
      this.data.links.delete(tokenHash);
      return 'withdrawn';
    });
  }

  list(): Promise<LinkList> {
    return later(() => {
      const all = [...this.data.links.values()].sort(
        (a, b) => b.madeAt.getTime() - a.madeAt.getTime() || (a.id < b.id ? 1 : -1),
      );
      const damaged = all.flatMap(({ id, purpose }): DamagedLink[] =>
        isLinkPurpose(purpose) ? [] : [{ id, place: PLACE }],
      );
      const links = all.filter(({ purpose }) => isLinkPurpose(purpose));
      return { links: links.map((link) => this.found(link)), damaged };
    });
  }

  removeOver({ endedBefore, purposes }: LinksOver): Promise<number> {
    return later(() => {
      const { links } = this.data;
      const over = [...links.values()].filter(
        ({ endsAt, purpose }) => endsAt <= endedBefore || purposes.includes(purpose),
      );
      for (const { tokenHash } of over) links.delete(tokenHash);
      return over.length;
    });
  }

  private isAdmin(id: AccountId | undefined): boolean {
    const account = this.data.accounts.get(id ?? NOBODY);
    return account?.role === 'admin' && account.status === 'active';
  }

  private found(stored: NewLink): FoundLink {
    // As the real ones, it shows that to nobody.
    const { tokenHash: _hash, ...link } = stored;
    if (!isLinkPurpose(link.purpose)) throw new UnreadableLinkError(PLACE);
    return {
      link: link satisfies StoredLink,
      account: this.data.accounts.get(link.accountId ?? NOBODY),
      hasPassword: this.data.hasPassword(link.accountId ?? NOBODY),
      isMakerAdmin: this.isAdmin(link.madeBy),
    };
  }
}

const PLACE = 'account_link.purpose';
const NOBODY = '' as AccountId;

/** Runs the work later, and turns what it throws into a rejection, as a database does. */
const later = async <Result>(work: () => Result): Promise<Result> => {
  await Promise.resolve();
  return work();
};
