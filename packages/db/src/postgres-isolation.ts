import type { Logger, ProblemCode } from '@unlisted/core';
import pg from 'pg';
import { wasTurnedDown } from './postgres-errors.js';

/** What the driver says when `query_timeout` is over. */
export const NO_ANSWER = 'Query read timeout';

const REFUSED: ProblemCode = 'DATABASE-01';

/**
 * Sets the level at which a connection sees the changes of others. Without this, the server decides:
 * its settings, or those of the database or the user. With a higher level than the usual one, a change
 * that had to wait for another one of the same row fails (40001). A transaction can still ask for a
 * level of its own.
 *
 * It is not a start-up option, because PgBouncer refuses the whole connection then.
 */
export class IsolationLevel {
  private wasRefused = false;

  constructor(
    private readonly limitMs: number,
    private readonly logger: Logger,
  ) {}

  /** For a connection that has just been made, and has not been given any work. */
  async setOn(client: pg.PoolClient): Promise<void> {
    const query: pg.QueryConfig & { readonly query_timeout: number } = {
      text: `SET default_transaction_isolation = 'read committed'`,
      query_timeout: this.limitMs,
    };
    try {
      await client.query(query);
    } catch (error) {
      if (!(error instanceof pg.DatabaseError && wasTurnedDown(error.code, error.severity))) {
        throw error;
      }
      this.warn(error.code);
    }
  }

  private warn(code: string | undefined): void {
    if (this.wasRefused) return;
    this.wasRefused = true;
    this.logger.warn(
      'Postgres, or a pooler in front of it, refused to set default_transaction_isolation for the ' +
        'connections of Unlisted. The app goes on with the level that the server gives it. If that ' +
        'is not read committed, a change can fail when another one comes at the same moment. Set it ' +
        'to read committed for the database of Unlisted',
      { problemCode: REFUSED, code },
    );
  }
}
