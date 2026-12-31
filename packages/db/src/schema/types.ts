/** Column types shared by the SQLite and Postgres schemas. */

export type AuthProviderKind = 'local' | 'oidc';

/** Non-secret settings of a plug-in. Each plug-in validates its own shape when it reads them. */
export type Settings = Readonly<Record<string, unknown>>;

export type { AuditDetails } from '@unlisted/core';
