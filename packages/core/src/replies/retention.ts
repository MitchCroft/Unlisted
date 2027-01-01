/** 12 months, as docs/design.md says. Each person can choose another time. */
export const DEFAULT_KEPT_FOR_DAYS = 365;

/** For how many days the texts of replies are kept, or for as long as nobody deletes them. */
export type KeptFor = number | 'until-deleted';

/** Upstream is younger than this, so nobody answered one of its letters before. */
export const FIRST_LETTERS = new Date('2026-01-01T00:00:00Z');

const DAY_MS = 24 * 60 * 60 * 1000;
/** Content is noted this long before its time is over, so that a look once a week still notes it. */
const NOTED_BEFORE_DAYS = 8;
/** Content goes only when this much time lies between the look that noted it and a later one. */
const NOTED_FOR_DAYS = 3;
/** No shorter, or the time between the two looks would decide and not the setting. */
export const FEWEST_KEPT_FOR_DAYS = 7;
export const MOST_KEPT_FOR_DAYS = 36_500;

/** One look for content that is too old. */
export interface RetentionLook {
  readonly now: Date;
  /** When something is too old. Undefined when nothing ever is. */
  readonly old:
    | {
        /** What was stored before this is too old. */
        readonly before: Date;
        /** What was stored before this is too old soon. */
        readonly soonBefore: Date;
      }
    | undefined;
  /** What was noted no later than this can go. */
  readonly notedUntil: Date;
}

const daysBefore = (time: Date, days: number): Date => new Date(time.getTime() - days * DAY_MS);

/** Whether this is a time that somebody can choose, and not something damaged. */
export const isKeptFor = (value: unknown): value is KeptFor =>
  value === 'until-deleted' ||
  (Number.isSafeInteger(value) &&
    Number(value) >= FEWEST_KEPT_FOR_DAYS &&
    Number(value) <= MOST_KEPT_FOR_DAYS);

/** Texts can go with this time that stayed with the one before. Undefined when nobody can tell what that was. */
export const isShorter = (keptFor: KeptFor, before: KeptFor | undefined): boolean =>
  keptFor !== 'until-deleted' && (typeof before !== 'number' || keptFor < before);

export const lookAt = (now: Date, keptFor: KeptFor): RetentionLook => ({
  now,
  old:
    keptFor === 'until-deleted'
      ? undefined
      : {
          before: daysBefore(now, keptFor),
          soonBefore: daysBefore(now, keptFor - NOTED_BEFORE_DAYS),
        },
  notedUntil: daysBefore(now, NOTED_FOR_DAYS),
});

/**
 * Which texts somebody is asked about who chooses a shorter time: those stored from `from` on and before
 * `before`. What is older than `from` was stored by a wrong clock, and its time begins again.
 */
export const olderThan = (
  days: number,
  now: Date,
): { readonly from: Date; readonly before: Date } => ({
  from: FIRST_LETTERS,
  before: daysBefore(now, days),
});

/** The two times by which a look decides. Undefined where there is none, or what is stored is no time. */
export interface ContentAge {
  readonly storedAt: Date | undefined;
  readonly notedAt: Date | undefined;
}

/**
 * What a look does with a reply that has content.
 *
 * Deleting cannot be undone, and the clock of a computer can be wrong by years, for example after its
 * battery was empty. So one look alone deletes nothing: an earlier one has to have noted that the time is
 * nearly over. A clock that is wrong for a few hours notes too much, and the next look with the right time
 * takes that back. Only in the last days, when the note is right, can one wrong look delete too early.
 *
 * What was stored while the clock was behind looks older than it is. That is noticed only if the clock was
 * at a time before there were letters, as after a start without a battery.
 */
export function retentionStep(
  { storedAt, notedAt }: ContentAge,
  { now, old, notedUntil }: RetentionLook,
):
  | 'delete'
  /** Write down that its time is nearly over. */
  | 'note'
  /** Take that back. */
  | 'forget-note'
  /** Nobody can tell how old it is. Its time begins again, so that it goes at some point. */
  | 'start-again'
  | 'leave' {
  if (storedAt === undefined) return 'start-again';
  // Not while the clock is still there: the time would begin again at each look, and never end.
  if (storedAt < FIRST_LETTERS && now >= FIRST_LETTERS) return 'start-again';
  // This look cannot tell how old it is. Some computers start with such a clock each time: if that took the
  // note back, there would never be 3 days between a note and a later look, and nothing would ever go.
  if (storedAt > now) return 'leave';
  if (old === undefined || storedAt >= old.soonBefore) {
    return notedAt === undefined ? 'leave' : 'forget-note';
  }
  if (notedAt === undefined || notedAt > now) return 'note';
  return storedAt < old.before && notedAt <= notedUntil ? 'delete' : 'leave';
}
