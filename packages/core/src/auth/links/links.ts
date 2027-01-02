import type { Actor } from '../../access/authorise.js';
import { asAuditEntryId, type NewAuditEntry } from '../../audit/audit-entry.js';
import { Secret } from '../../credentials/secret.js';
import { describeError } from '../../errors/describe-error.js';
import type { AccountId } from '../../ids.js';
import type { Account, WaysToSignIn } from '../../ports/account-repository.js';
import type { Clock } from '../../ports/clock.js';
import type { IdGenerator } from '../../ports/id-generator.js';
import {
  asLinkId,
  type DamagedLink,
  type FoundForNewLink,
  type FoundLink,
  type LinkId,
  type LinkRepository,
  type StoredLink,
} from '../../ports/link-repository.js';
import type { Logger } from '../../ports/logger.js';
import type { Timers } from '../../ports/timers.js';
import type { TokenGenerator } from '../../ports/token-generator.js';
import { problemCodeOf } from '../../problems/problems.js';
import { loginNameOf } from '../login-name.js';
import { OnceAnHour } from '../once-an-hour.js';
import { isDamage } from '../sessions.js';
import type { ChangeOfAccountByLink, LinkChange, LinkRefusal } from './link-changes.js';
import { LinkLimits, type MayAsk } from './link-limits.js';
import { LINK_ADDRESS, LINK_PURPOSES, isOpen, ruleOf, type LinkPurpose } from './link-rules.js';

/** An admin who makes a link. They see it only when they pass it on by hand. */
export interface ByAdmin {
  readonly admin: Actor;
  readonly sendsMail: boolean;
}

/** A link to make: for what, for whom, and who wants it. */
export type LinkToMake =
  | { readonly purpose: 'invitation'; readonly email: string; readonly by: ByAdmin }
  | {
      readonly purpose: 'new-password';
      readonly accountId: AccountId;
      /**
       * Whoever asks for one by mail, or for the command, has to choose which account that is. The command makes
       * one only for an admin: an admin helps everybody else.
       */
      readonly by: ByAdmin | 'visitor' | 'command';
    }
  | {
      readonly purpose: 'first-password' | 'other-service';
      readonly accountId: AccountId;
      readonly by: ByAdmin;
    }
  | { readonly purpose: 'sign-up'; readonly email: string; readonly by: 'visitor' }
  | {
      readonly purpose: 'changed-address';
      readonly accountId: AccountId;
      /** The new one. */
      readonly email: string;
      readonly by: 'owner';
    };

export type NoLinkMade =
  /** Only an admin may do that. */
  | 'not-allowed'
  /** Nobody signs in with a password here. */
  | 'passwords-off'
  /** What was typed is no address. */
  | 'no-address'
  | 'address-has-account'
  | 'no-such-account'
  | 'account-not-active'
  /** The account signs in only with the service, so there is nothing to replace. Only for an admin to know. */
  | 'no-password'
  /** The command is only for admins, and that account is none. */
  | 'no-admin'
  /** Nobody vouches for the address of the account, so a mail there could let in somebody else. */
  | 'address-not-known';

export type MakeLinkResult =
  | {
      readonly ok: true;
      readonly id: LinkId;
      /** The whole address to open, with the token in it. Nobody can look it up again. */
      readonly link: Secret;
      readonly endsAt: Date;
    }
  | { readonly ok: false; readonly reason: NoLinkMade };

/** What a page may know about a link that works. */
export interface OpenLink {
  readonly purpose: LinkPurpose;
  /** The one that it is for. Undefined when it is for somebody who has none yet. */
  readonly account: Account | undefined;
  /** The address that it is for. Undefined when it is for an account as it is. */
  readonly email: string | undefined;
  /** Whoever has it has read the mailbox that it went to. */
  readonly isSentByMail: boolean;
  readonly endsAt: Date;
}

/** One answer for a link that was used, is over, was withdrawn or never was there. */
interface LinkOver {
  readonly ok: false;
  readonly reason: 'link-over';
}
interface Wait {
  readonly ok: false;
  readonly reason: 'wait';
  readonly seconds: number;
}
export type LookAtLinkResult = { readonly ok: true; readonly link: OpenLink } | LinkOver | Wait;
export type UseLinkResult<Refusal> =
  | { readonly ok: true; readonly accountId: AccountId }
  | LinkOver
  | Wait
  /** The change could not be made. Nothing was changed, and the link still works. */
  | { readonly ok: false; readonly reason: 'refused'; readonly why: Refusal };

export interface TypedToken {
  readonly token: Secret;
  /** The IP address of the visitor. */
  readonly from: string | undefined;
}

/** A link on the list for admins. */
export interface ListedLink extends StoredLink {
  /** False when it does not work any more, for whatever reason. */
  readonly isOpen: boolean;
}

export type ListLinksResult =
  | {
      readonly ok: true;
      readonly links: readonly ListedLink[];
      readonly damaged: readonly DamagedLink[];
    }
  | { readonly ok: false; readonly reason: 'not-allowed' };

export type WithdrawLinkResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: 'not-allowed' | 'no-such-link' };

export interface LinksParts<Change, Refusal extends string> {
  readonly repository: LinkRepository<Change, Refusal>;
  readonly tokens: TokenGenerator;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly timers: Pick<Timers, 'now'>;
  readonly logger: Logger;
  readonly ways: WaysToSignIn;
  /** From the settings. A link is never built from what a request says about the host. */
  readonly baseUrl: string;
}

const OVER: LinkOver = { ok: false, reason: 'link-over' };
const NOT_ALLOWED = { ok: false, reason: 'not-allowed' } as const;
/** An admin sees for so long that an invitation ran out. */
const KEPT_AFTER_MS = 7 * 24 * 60 * 60_000;

/**
 * Links that work once. Each has a random token, and the database only a hash of it, so nobody gets in with a
 * copy of that. The token is given out once, in the result of `make`, and never again.
 *
 * Opening one changes nothing (`look`), because mail programs and virus checks open links by themselves. `use`
 * uses it up, in one step with what it does. It signs nobody in: only `Sessions` gives out sessions.
 *
 * Which ways a link ends is in docs/architecture/decisions/0037-links-that-work-once.md.
 */
export class Links<
  Change extends ChangeOfAccountByLink = LinkChange,
  Refusal extends string = LinkRefusal,
> {
  private readonly limits: LinkLimits;
  private readonly wrongToken: OnceAnHour;
  private readonly damage: OnceAnHour;

  constructor(private readonly parts: LinksParts<Change, Refusal>) {
    this.limits = new LinkLimits(parts.timers);
    this.wrongToken = new OnceAnHour(parts.timers);
    this.damage = new OnceAnHour(parts.timers);
  }

  /** Call it before a link is made for an address that somebody has only typed. It looks nothing up. */
  mayAsk(typed: string, from: string | undefined): MayAsk {
    return this.limits.mayAsk(typed, from);
  }

  /**
   * Makes a link and ends the earlier ones for the same. For an admin it looks again in the step whether they
   * still are one. Whoever has typed only an address must not learn what this answers.
   */
  async make(asked: LinkToMake): Promise<MakeLinkResult> {
    const { repository, tokens, ids, clock, ways, baseUrl } = this.parts;
    const { purpose, by } = asked;
    const rule = ruleOf(purpose);
    const admin = typeof by === 'string' ? undefined : by.admin;
    if (admin !== undefined && admin.role !== 'admin') return NOT_ALLOWED;
    if (rule.needsPasswords && !ways.password) return { ok: false, reason: 'passwords-off' };
    const email = 'email' in asked ? asked.email.trim() : undefined;
    if (email !== undefined && loginNameOf(email) === undefined) {
      return { ok: false, reason: 'no-address' };
    }
    const lastsMs = rule.lastsMs[typeof by === 'string' ? by : 'admin'];
    // The types allow no other one, so this is a mistake in the app.
    if (lastsMs === undefined) throw new Error('Nobody can make such a link in this way');
    const token = tokens.newToken();
    const madeAt = clock.now();
    const link: StoredLink = {
      id: asLinkId(ids.newId()),
      purpose,
      accountId: 'accountId' in asked ? asked.accountId : undefined,
      email,
      isSentByMail: typeof by === 'string' ? by !== 'command' : by.sendsMail,
      madeBy: admin?.accountId,
      madeAt,
      endsAt: new Date(madeAt.getTime() + lastsMs),
    };
    const reason = await repository.add(
      { ...link, tokenHash: tokens.hashOf(token) },
      this.entryForMade(asked, link),
      (found) => whyNotMade(link, by, found),
    );
    if (reason !== undefined) return { ok: false, reason };
    // What stands after # is not sent to a server, so it gets into no log of one.
    const whole = new Secret(`${baseUrl.replace(/\/+$/, '')}${LINK_ADDRESS}#${token.reveal()}`);
    return { ok: true, id: link.id, link: whole, endsAt: link.endsAt };
  }

  /** What a link is for. Changes nothing, so it can be asked again and again. */
  look({ token, from }: TypedToken): Promise<LookAtLinkResult> {
    return this.tried(from, async () => {
      const found = await this.find(token);
      return found === undefined ? OVER : { ok: true, link: openLink(found) };
    });
  }

  /**
   * Uses a link up, only for this purpose, and makes the change that `changeOf` gives, in one step. Of two at
   * the same moment one gets through, and the other one reads that the link is over.
   *
   * The account of the change is the one that the audit trail names. A link for an account is never about
   * another one. `changeOf` can be called without anything being changed afterwards, so it must not do anything
   * itself. What takes long, such as the hash of a password, comes before this, and after `look`.
   */
  use(
    { token, from, purpose }: TypedToken & { readonly purpose: LinkPurpose },
    changeOf: (link: OpenLink) => Change,
  ): Promise<UseLinkResult<Refusal>> {
    return this.tried(from, async (): Promise<UseLinkResult<Refusal>> => {
      const { repository, tokens, clock, ways } = this.parts;
      // First without a step, so that strangers with made-up tokens keep nobody waiting who changes something.
      if ((await this.find(token))?.link.purpose !== purpose) return OVER;
      let concerned: AccountId | undefined;
      // The link could be read a moment ago. So whatever is damaged here is something else, and a failure.
      const used = await repository.use(tokens.hashOf(token), (found) => {
        const { link } = found;
        if (link.purpose !== purpose || !isOpen(found, clock.now(), ways)) return undefined;
        const change = changeOf(openLink(found));
        const { accountId } = change;
        if (link.accountId !== undefined && link.accountId !== accountId) {
          throw new Error('This link is for another account');
        }
        concerned = accountId;
        return { change, entry: this.entryForUsed(link, accountId) };
      });
      if (used === 'over' || concerned === undefined) return OVER;
      return used === 'used'
        ? { ok: true, accountId: concerned }
        : { ok: false, reason: 'refused', why: used.refused };
    });
  }

  /** All links, also those that ran out in the last 7 days, and those that cannot be read. */
  async list(by: Actor): Promise<ListLinksResult> {
    if (by.role !== 'admin') return NOT_ALLOWED;
    const { repository, clock, ways } = this.parts;
    const { links, damaged } = await repository.list();
    const now = clock.now();
    return {
      ok: true,
      links: links.map((found) => ({ ...found.link, isOpen: isOpen(found, now, ways) })),
      damaged,
    };
  }

  /** Ends a link for good, and takes it from the list. */
  async withdraw(by: Actor, id: LinkId): Promise<WithdrawLinkResult> {
    if (by.role !== 'admin') return NOT_ALLOWED;
    const entry = this.entryBy(by.accountId);
    const answer = await this.parts.repository.withdraw(id, by.accountId, (link) =>
      entryForWithdrawn(entry, id, link),
    );
    return answer === 'withdrawn' ? { ok: true } : { ok: false, reason: answer };
  }

  /**
   * Deletes the links that ran out 7 days ago, and while nobody signs in with a password all those that need
   * one, so that they are not back when that is on again. For each start of the app, and once a day.
   */
  removeOver(): Promise<number> {
    const { repository, clock, ways } = this.parts;
    return repository.removeOver({
      endedBefore: new Date(clock.now().getTime() - KEPT_AFTER_MS),
      purposes: LINK_PURPOSES.filter((purpose) => ruleOf(purpose).needsPasswords && !ways.password),
    });
  }

  /**
   * With the limit for tokens that do not work. One that works counts too when its change is refused, because
   * that took work, and whoever has it could ask for it again and again.
   */
  private async tried<Answer extends { readonly ok: boolean; readonly reason?: string }>(
    from: string | undefined,
    work: () => Promise<Answer>,
  ): Promise<Answer | Wait> {
    const attempt = this.limits.tryToken(from);
    if (!attempt.ok) return attempt;
    let answer: Answer;
    try {
      answer = await work();
    } catch (error) {
      // The database failed, or the app has a mistake. That is nobody's wrong token.
      attempt.giveBack();
      throw error;
    }
    if (answer.reason === 'link-over') {
      this.wrongToken.run(() => {
        this.parts.logger.info(
          'Somebody opened a link that does not work, or not any more. This is logged once an hour at most',
          { problemCode: 'SIGNIN-18' },
        );
      });
    } else if (answer.reason !== 'refused') attempt.giveBack();
    return answer;
  }

  /** Only when it works at this moment. */
  private async find(token: Secret): Promise<FoundLink | undefined> {
    const { repository, tokens, clock, ways } = this.parts;
    const found = await this.unlessDamaged(() => repository.find(tokens.hashOf(token)));
    return found !== undefined && isOpen(found, clock.now(), ways) ? found : undefined;
  }

  /** A link that cannot be read does not work. It stays, so that an admin sees it on the list. */
  private async unlessDamaged<Answer>(work: () => Promise<Answer>): Promise<Answer | undefined> {
    try {
      return await work();
    } catch (error) {
      if (!isDamage(error)) throw error;
      this.damage.run(() => {
        this.parts.logger.error(
          'A link cannot be read, so it does not work. This is logged once an hour at most',
          { problemCode: problemCodeOf(error), ...describeError(error) },
        );
      });
      return undefined;
    }
  }

  /** What all entries of this service have in common. */
  private entryBy(accountId: AccountId | undefined): EntryStart {
    return { id: asAuditEntryId(this.parts.ids.newId()), personId: undefined, accountId };
  }

  private entryForMade(asked: LinkToMake, { id: link, isSentByMail }: StoredLink): NewAuditEntry {
    const { by } = asked;
    const how = by === 'command' ? 'by-command' : isSentByMail ? 'by-mail' : 'by-hand';
    if (!('accountId' in asked)) {
      const entry = this.entryBy(typeof by === 'string' ? undefined : by.admin.accountId);
      // The command makes none of these.
      const byWhat = how === 'by-command' ? 'by-hand' : how;
      const details = { link, purpose: asked.purpose, how: byWhat } as const;
      return { ...entry, action: 'link-made', details };
    }
    const { accountId: account, purpose } = asked;
    const owner = by === 'owner' ? account : undefined;
    return {
      ...this.entryBy(typeof by === 'string' ? owner : by.admin.accountId),
      action: 'link-made-for-account',
      details: { link, account, purpose, how },
    };
  }

  private entryForUsed({ id: link, purpose }: StoredLink, account: AccountId): NewAuditEntry {
    // Whoever had it. Nobody knows who that was.
    return {
      ...this.entryBy(undefined),
      action: 'link-used',
      details: { link, account, purpose },
    };
  }
}

type EntryStart = Pick<NewAuditEntry, 'id' | 'personId' | 'accountId'>;

function entryForWithdrawn(
  entry: EntryStart,
  link: LinkId,
  {
    purpose,
    accountId: account,
  }: Parameters<Parameters<LinkRepository<never, never>['withdraw']>[2]>[0],
): NewAuditEntry {
  if (account === undefined) {
    const isForAddress = purpose === 'invitation' || purpose === 'sign-up';
    const word = isForAddress ? purpose : 'unknown';
    return { ...entry, action: 'link-withdrawn', details: { link, purpose: word } };
  }
  const isForAccount = purpose !== undefined && purpose !== 'invitation' && purpose !== 'sign-up';
  return {
    ...entry,
    action: 'link-withdrawn-from-account',
    details: { link, account, purpose: isForAccount ? purpose : 'unknown' },
  };
}

function whyNotMade(
  { purpose, accountId, email, isSentByMail, madeBy }: StoredLink,
  by: LinkToMake['by'],
  { account, hasPassword, isMakerAdmin, isAddressTaken }: FoundForNewLink,
): NoLinkMade | undefined {
  if (madeBy !== undefined && !isMakerAdmin) return 'not-allowed';
  if (accountId !== undefined) {
    if (account === undefined) return 'no-such-account';
    if (account.status !== 'active') return 'account-not-active';
    if (by === 'command' && account.role !== 'admin') return 'no-admin';
    if (ruleOf(purpose).replacesPassword === true && !hasPassword) return 'no-password';
    // One for a new address goes there, and not to the one that the account has.
    const goesToAccount = isSentByMail && email === undefined;
    if (goesToAccount && account.addressKnownBy === 'nobody') return 'address-not-known';
  }
  return isAddressTaken ? 'address-has-account' : undefined;
}

const openLink = ({ link, account }: FoundLink): OpenLink => ({
  purpose: link.purpose,
  account,
  email: link.email,
  isSentByMail: link.isSentByMail,
  endsAt: link.endsAt,
});
