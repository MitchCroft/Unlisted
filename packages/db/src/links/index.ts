import type { Clock, LinkChange, LinkRefusal, LinkRepository } from '@unlisted/core';
import type { AppDatabase } from '../open-database.js';
import { LINK_CHANGES, type LinkChanges } from './link-changes.js';
import { PostgresLinkRepository } from './postgres-link-repository.js';
import { SqliteLinkRepository } from './sqlite-link-repository.js';

/** The links in an open database, with everything that they can do. For the composition root only. */
export const createLinkRepository = (
  database: AppDatabase,
  clock: Clock,
): LinkRepository<LinkChange, LinkRefusal> => linkRepositoryWith(database, clock, LINK_CHANGES);

/** The same with other changes. Only for `createLinkRepository` and for tests. */
export function linkRepositoryWith<Change, Refusal extends string>(
  database: AppDatabase,
  clock: Clock,
  changes: LinkChanges<Change, Refusal>,
): LinkRepository<Change, Refusal> {
  return database.dialect === 'sqlite'
    ? new SqliteLinkRepository(database.db, clock, changes.sqlite)
    : new PostgresLinkRepository(database.db, clock, changes.postgres);
}
