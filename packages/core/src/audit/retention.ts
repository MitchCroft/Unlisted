import { FIRST_LETTERS, isKeptFor } from '../replies/retention.js';

/** The app is younger than this, so an entry with an earlier time was written with a wrong clock. */
export const FIRST_ENTRIES = FIRST_LETTERS;

const DAY_MS = 24 * 60 * 60 * 1000;
/** So far apart are the clock and the two entries that say how late it is. */
const APART_DAYS = 3;

const daysBefore = (time: Date, days: number): Date => new Date(time.getTime() - days * DAY_MS);

/**
 * The time before which the entries of the audit trail can go, when whoever runs the app has set a limit.
 * Undefined when nobody can tell yet.
 * `newestUntil` gives the time of the newest entry from `FIRST_ENTRIES` on that is not later than the time
 * that it is asked for. `days` are from 7 to 36,500 whole days, as for replies.
 *
 * Deleting cannot be undone, and the clock of a computer can be wrong by years. So the days do not count
 * back from the clock, but from an entry: the newest one that is 3 days older than another one, which is
 * itself 3 days old. A clock that is suddenly years ahead changes nothing about these two, also not when
 * something is written with it. The app believes it only when there are two such entries, 3 days apart,
 * and 3 more days have passed (docs/architecture/decisions/0015-audit-entries-never-change.md).
 *
 * So an entry goes about a week later than its time, and later still when the app is hardly used.
 */
export async function removableBefore(
  days: number,
  now: Date,
  newestUntil: (time: Date) => Promise<Date | undefined>,
): Promise<Date | undefined> {
  if (!isKeptFor(days))
    throw new RangeError('A limit for audit entries is from 7 to 36,500 whole days');
  const written = await newestUntil(daysBefore(now, APART_DAYS));
  const confirmed = written && (await newestUntil(daysBefore(written, APART_DAYS)));
  return confirmed && daysBefore(confirmed, days);
}
