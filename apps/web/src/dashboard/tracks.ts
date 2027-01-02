import type { IsoTime, RequestLine } from '@unlisted/core';
import { startOfDay } from '../time/dates.js';
import type { TrackProps, TrackSign } from '../ui/index.js';

/** The time that the lines are drawn over, so that all of them share one scale. */
export interface Span {
  readonly from: number;
  readonly to: number;
}

const timesOf = ({ sentAt, answeredAt, remindedAt, next }: RequestLine): readonly number[] =>
  [sentAt, answeredAt, remindedAt, next?.at]
    .filter((at) => at !== undefined)
    .map((at) => Date.parse(at));

/** From the first letter to the last date, with today in it. */
export function spanOf(lines: readonly RequestLine[], now: Date): Span {
  let from = now.getTime();
  let to = from;
  for (const line of lines) {
    for (const time of timesOf(line)) {
      from = Math.min(from, time);
      to = Math.max(to, time);
    }
  }
  return { from, to };
}

/** Where a time is, as a percentage of the width. */
export const placeIn = ({ from, to }: Span, time: number): number =>
  to === from ? 0 : ((time - from) / (to - from)) * 100;

/** The first day of each month within, as a percentage. */
export function monthsIn(span: Span): readonly { readonly at: number; readonly first: Date }[] {
  const months = [];
  const start = new Date(span.from);
  let first = new Date(start.getFullYear(), start.getMonth() + 1, 1);
  while (first.getTime() < span.to) {
    months.push({ at: placeIn(span, first.getTime()), first });
    first = new Date(first.getFullYear(), first.getMonth() + 1, 1);
  }
  return months;
}

const signOf = (next: RequestLine['next']): TrackSign =>
  next?.what === 'complain' ? 'complain' : 'reminder';

/** The line of some requests that share their dates. Undefined where no letter has gone. */
export function trackOf(
  lines: readonly [RequestLine, ...RequestLine[]],
  span: Span,
  now: Date,
): TrackProps | undefined {
  // The lines can differ in what is known of their letters. Then one that went says when that was.
  const shown = lines.find(({ countedAsSent }) => countedAsSent !== true) ?? lines[0];
  const { sentAt, remindedAt, next, status } = shown;
  if (sentAt === undefined) return undefined;
  const place = (at: IsoTime) => placeIn(span, Date.parse(at));
  // Several can have answered on one day, and one sign says that.
  const answers = new Map(
    lines.flatMap(({ answeredAt }) =>
      answeredAt === undefined ? [] : [[startOfDay(answeredAt), answeredAt] as const],
    ),
  );
  const ended = status.kind === 'mapped' && ['they_say_resolved', 'closed'].includes(status.bucket);
  const today = placeIn(span, now.getTime());
  const signs = [
    { sign: shown.countedAsSent === true ? 'counted' : 'went', at: place(sentAt) } as const,
    ...[...answers.values()].map((at) => ({ sign: 'wrote', at: place(at) }) as const),
    ...(remindedAt === undefined
      ? []
      : [
          {
            sign: shown.reminderCountedAsSent === true ? 'counted' : 'reminded',
            at: place(remindedAt),
          } as const,
        ]),
  ];
  const until = ended ? Math.max(...signs.map(({ at }) => at)) : today;
  const due = next === undefined ? undefined : Math.max(today, place(next.at));
  return {
    from: place(sentAt),
    to: until,
    ahead: due,
    signs: due === undefined ? signs : [...signs, { sign: signOf(next), at: due }],
  };
}

/** What makes two requests share one line: they went, were reminded and are due on the same days. */
export function trackKey(line: RequestLine): string {
  const { countedAsSent, next, remindedAt, reminderCountedAsSent, sentAt, status, toDo } = line;
  const label = status.kind === 'mapped' && next === undefined ? status.label : '';
  return [
    label,
    toDo,
    next?.what,
    countedAsSent,
    reminderCountedAsSent,
    ...[sentAt, remindedAt, next?.at].map((at) => (at === undefined ? '' : startOfDay(at))),
  ].join('|');
}

/** Puts those with the same key together, in the order in which the first of each comes. */
export function together(
  lines: readonly RequestLine[],
  keyOf: (line: RequestLine) => string,
): readonly { readonly key: string; readonly lines: readonly [RequestLine, ...RequestLine[]] }[] {
  const groups = new Map<string, [RequestLine, ...RequestLine[]]>();
  for (const line of lines) {
    const key = keyOf(line);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [line]);
    else group.push(line);
  }
  return [...groups].map(([key, those]) => ({ key, lines: those }));
}
