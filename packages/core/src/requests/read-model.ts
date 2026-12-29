import type { PersonId } from '../ids.js';
import type { Clock } from '../ports/clock.js';
import type { Logger } from '../ports/logger.js';
import type { RequestRepository, StoredRequests } from '../ports/request-repository.js';
import type { UpstreamGateway } from '../ports/upstream.js';

export interface RequestReadModelParts {
  readonly gateway: Pick<UpstreamGateway, 'readRecord'>;
  readonly repository: RequestRepository;
  readonly clock: Clock;
  readonly logger: Logger;
}
export type RebuildProblem = 'cannot-read' | 'lost' | 'older' | 'busy';
export type RebuildResult =
  | {
      readonly ok: true;
      readonly before: StoredRequests | undefined;
      readonly after: Pick<StoredRequests, 'readAt' | 'requests' | 'waiting'>;
    }
  | { readonly ok: false; readonly problem: RebuildProblem };
export class RequestReadModel {
  constructor(private readonly parts: RequestReadModelParts) {}
  rebuild(
    personId: PersonId,
    options: { readonly acceptOlder?: boolean } = {},
  ): Promise<RebuildResult> {
    throw new Error('Not written yet');
  }
}
