import { asAccountId, asRequestRef, type AccountId, type RequestRef } from '../ids.js';
import {
  AUDIT_ACTIONS,
  isOnTheList,
  type AuditAction,
  type AuditEntry,
  type DetailForm,
  type ValueOf,
} from './audit-entry.js';

/** An account in an entry, for a page. It never has an id, and no address. */
export interface ShownAccount {
  /** Whoever reads the page, somebody else, or an account that is not there any more. */
  readonly is: 'you' | 'somebody' | 'deleted';
  /** Of somebody else, where whoever reads it may know it. */
  readonly name?: string | undefined;
}

/** A request in an entry, for a page. */
export interface ShownRequest {
  /** Left out when the request is not there any more, or cannot be read. */
  readonly company?: string | undefined;
}

/** A link that works once, for a page. There is nothing to show of it: what it is for is a detail of its own. */
export type ShownLink = Readonly<Record<string, never>>;

type ShownAs<Form> = Form extends 'app-id'
  ? ShownAccount
  : Form extends 'request-ref'
    ? ShownRequest
    : Form extends 'link-id'
      ? ShownLink
      : ValueOf<Form>;

/** The details of one action, with names in place of ids. */
export type ShownDetails<Action extends AuditAction> = {
  readonly [Name in keyof (typeof AUDIT_ACTIONS)[Action]]: ShownAs<
    (typeof AUDIT_ACTIONS)[Action][Name]
  >;
};

export type ShownEntry = {
  [Action in AuditAction]: { readonly action: Action; readonly details: ShownDetails<Action> };
}[AuditAction];

type Stored = Pick<AuditEntry, 'action' | 'details'>;

/** What the ids in the details become. A new kind of id does not compile until it is here. */
export interface EntryNames {
  readonly account: (id: AccountId) => ShownAccount;
  readonly request: (ref: RequestRef) => ShownRequest;
}

/**
 * The entry for a page, without any id. Undefined when it is not as this version writes it: then it is from
 * another version, and nobody can tell what in it may be shown.
 */
export function showEntry(entry: Stored, names: EntryNames): ShownEntry | undefined {
  const { action, details } = entry;
  if (!isOnTheList(action, details)) return undefined;
  const shown = formsOf(action).map(([name, form]) => {
    const value = details[name];
    if (form === 'app-id') return [name, names.account(asAccountId(String(value)))];
    if (form === 'link-id') return [name, {}];
    if (form === 'request-ref') return [name, names.request(asRequestRef(String(value)))];
    return [name, value];
  });
  // The compiler does not see that what fits the list has the details of its action.
  return { action, details: Object.fromEntries(shown) as unknown } as ShownEntry;
}

/**
 * When it was. Refused sign-ins are written down when the time in which the app counts them is over, which is
 * up to an hour later, so their entry says how many minutes before that the first one was.
 */
export function triedAt({ action, details, occurredAt }: AuditEntry): Date {
  const isRefused = action === 'login-refused' || action === 'login-refused-to-account';
  const minutes = details['minutes'];
  return isRefused && typeof minutes === 'number'
    ? new Date(occurredAt.getTime() - minutes * 60_000)
    : occurredAt;
}

/** Whose names `showEntry` is going to ask for. */
export function namedIn(entry: Stored): {
  readonly accounts: readonly AccountId[];
  readonly requests: readonly RequestRef[];
} {
  const accounts: AccountId[] = [];
  const requests: RequestRef[] = [];
  showEntry(entry, {
    account: (id) => {
      accounts.push(id);
      return { is: 'somebody' };
    },
    request: (ref) => {
      requests.push(ref);
      return {};
    },
  });
  return { accounts, requests };
}

const formsOf = (action: string): readonly (readonly [string, DetailForm])[] =>
  Object.entries<DetailForm>(AUDIT_ACTIONS[action as AuditAction]);
