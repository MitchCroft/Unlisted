import type { Logger, ProblemCode } from '@unlisted/core';
import pg from 'pg';
import { markNotConnected, neverConnected, wasTurnedDown } from './postgres-errors.js';

const REFUSED: ProblemCode = 'DATABASE-01';

type Callback = (error?: Error) => void;

/**
 * The connections for a pool. Each one sets the level at which it sees the changes of others, and counts
 * as made only after that. So the pool treats the login and this question as one step: its time limit is
 * for both together, and work that stopped waiting in between never gets the connection. A hook of the
 * pool (`verify`) would come after the pool has looked at the time.
 *
 * Without the question, the server decides on the level: its settings, or those of the database or the
 * user. With a higher level than the usual one, a change that had to wait for another one of the same row
 * fails (40001). A transaction can still ask for a level of its own.
 *
 * It is not a start-up option, because PgBouncer refuses the whole connection then.
 */
export function clientWithOwnLevel(logger: Logger): new (address?: string) => pg.Client {
  let wasRefused = false;
  const warn = (code: string | undefined): void => {
    if (wasRefused) return;
    wasRefused = true;
    logger.warn(
      'Postgres, or a pooler in front of it, refused to set default_transaction_isolation for the ' +
        'connections of Unlisted. The app goes on with the level that the server gives it. If that ' +
        'is not read committed, a change can fail when another one comes at the same moment. Set it ' +
        'to read committed for the database of Unlisted',
      { problemCode: REFUSED, code },
    );
  };

  return class extends pg.Client {
    override connect(): Promise<pg.Client>;
    override connect(callback: Callback): void;
    override connect(callback?: Callback): Promise<pg.Client> | undefined {
      // A loss without a listener would stop the process. The pool listens only once this is over.
      this.on('error', () => undefined);
      const connected = new Promise<pg.Client>((resolve, reject) => {
        super.connect((error: Error | null) => {
          if (error) reject(error);
          else {
            this.setLevel().then(() => {
              resolve(this);
            }, reject);
          }
        });
      }).catch((error: unknown) => {
        // The pool forgets a connection that was not made, and the other side can leave it open.
        void this.end();
        throw markNotConnected(error);
      });
      if (callback === undefined) return connected;
      connected.then(() => {
        callback();
      }, callback);
      return undefined;
    }

    private async setLevel(): Promise<void> {
      try {
        await this.query(`SET default_transaction_isolation = 'read committed'`);
      } catch (error) {
        if (!(error instanceof pg.DatabaseError)) {
          throw neverConnected('the connection to Postgres was lost while it was being made');
        }
        if (!wasTurnedDown(error.code, error.severity)) throw error;
        warn(error.code);
      }
    }
  };
}
