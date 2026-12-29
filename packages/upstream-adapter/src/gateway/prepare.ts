import type { PrepareOptions, PrepareResult } from '@unlisted/core';
import type { PersonJob } from './job.js';
import { NotImplementedError } from './not-implemented.js';

// For #165.
export function prepare(_job: PersonJob, _options: PrepareOptions): Promise<PrepareResult> {
  return Promise.reject(new NotImplementedError('prepare'));
}
