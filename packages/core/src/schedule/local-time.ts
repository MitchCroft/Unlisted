/** A day of a calendar, such as `2026-12-29`. */
export type Day = string;

/** What a clock on the wall shows. */
export interface LocalTime {
  readonly day: Day;
  /** From 0 to 1439, as the clock shows it. So a day on which the clock changes has some twice, or not at all. */
  readonly minute: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** For an IANA name such as `Europe/London`, from the configuration. Fails when there is no such zone. */
export function localTimeIn(timeZone: string): (time: Date) => LocalTime {
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    ...{ year: 'numeric', month: '2-digit', day: '2-digit' },
    ...{ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  });
  return (time) => {
    const parts = new Map(format.formatToParts(time).map(({ type, value }) => [type, value]));
    const part = (name: Intl.DateTimeFormatPartTypes): string => parts.get(name) ?? '';
    return {
      day: `${part('year')}-${part('month')}-${part('day')}`,
      minute: Number(part('hour')) * 60 + Number(part('minute')),
    };
  };
}

/** What is stored can be damaged. */
export const isDay = (value: unknown): value is Day =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

/** By the calendar, so a day with 23 or 25 hours counts as one. Below 0 when `later` is the earlier one. */
export const daysBetween = (day: Day, later: Day): number =>
  Math.round((Date.parse(`${later}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / DAY_MS);
