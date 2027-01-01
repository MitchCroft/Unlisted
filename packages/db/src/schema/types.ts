import type { KnownDetails, LetterNotSent } from '@unlisted/core';

/** Column types shared by the SQLite and Postgres schemas. */

export type AuthProviderKind = 'local' | 'oidc';

/** Non-secret settings of a plug-in. Each plug-in validates its own shape when it reads them. */
export type Settings = Readonly<Record<string, unknown>>;

export type { AuditDetails } from '@unlisted/core';

/** `LetterNotSent` in JSON, which has no dates. */
export interface StoredNotSent extends Omit<LetterNotSent, 'at'> {
  readonly at: string;
}

/** `KnownDetails` in JSON. */
export interface StoredDetails extends Omit<KnownDetails, 'setAside'> {
  readonly setAside?: Omit<NonNullable<KnownDetails['setAside']>, 'at'> & { readonly at: string };
}
