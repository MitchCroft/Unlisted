import { asJobId, asPersonId, checkEvent, isMessageTime, type News } from '@unlisted/core';
import type { Happened, PersonId, UntoldNews } from '@unlisted/core';

/** Fails with an `EventError` for news that could hold something personal. */
export function newsRow(
  personId: PersonId,
  { jobId, startedAt, happened }: News,
): Omit<News, 'startedAt'> & { readonly personId: PersonId; readonly startedAt: Date | null } {
  happened.forEach(checkEvent);
  return { personId, jobId, startedAt: startedAt ?? null, happened };
}

/** Whatever is in the columns. The time is a date, and what happened is no text any more. */
export interface NewsValues {
  readonly id: number;
  readonly personId: string;
  readonly jobId: unknown;
  readonly startedAt: unknown;
  readonly happened: unknown;
}

/** What the app cannot have written makes the news of this row undefined. */
export function toUntoldNews(row: NewsValues): UntoldNews {
  const { jobId, startedAt, happened } = row;
  const isWhole =
    typeof jobId === 'string' &&
    (startedAt === null || (startedAt instanceof Date && isMessageTime(startedAt))) &&
    isHappened(happened);
  return {
    id: row.id,
    personId: asPersonId(row.personId),
    news: isWhole
      ? { jobId: asJobId(jobId), ...(startedAt === null ? {} : { startedAt }), happened }
      : undefined,
  };
}

function isHappened(value: unknown): value is readonly Happened[] {
  if (!Array.isArray(value)) return false;
  try {
    (value as Happened[]).forEach(checkEvent);
    return true;
  } catch {
    return false;
  }
}
