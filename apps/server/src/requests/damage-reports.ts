import type { Damage, Logger, PersonId } from '@unlisted/core';

/** Says in the log what is stored of requests and letters and cannot be read. Nothing of it is in there. */
export class DamageReports {
  /** Which damage is in the log. What can be read again is taken out. */
  private readonly reported = new Map<string, string>();

  constructor(private readonly logger: Logger) {}

  /** One entry for each damage, and the next one when it is another. A page may ask often. */
  report(what: string, personId: PersonId, damaged: readonly Damage[]): void {
    if (damaged.length === 0) {
      this.reported.delete(what);
      return;
    }
    const column = [...new Set(damaged.map(({ place }) => place))].sort().join(', ');
    const known = `${String(damaged.length)} ${column}`;
    if (this.reported.get(what) === known) return;
    this.reported.set(what, known);
    this.logger.error(
      'Something stored about the requests of a person cannot be read and is left out. The next ' +
        'job of the person that reads their folder writes requests again, but not letters that went',
      { personId, damaged: damaged.length, column },
    );
  }
}
