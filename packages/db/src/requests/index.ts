import type { RequestRepository } from '@unlisted/core';
import type { AppDatabase } from '../open-database.js';

/** What is stored about people's requests in an open database. For the composition root only. */
export function createRequestRepository(_database: AppDatabase): RequestRepository {
  throw new Error('Not written yet');
}
