import type { MeaningWord, Overview, RequestLine, WhatToDo } from '@unlisted/core';
import type { Known } from '../navigation/places.js';
import { CHECK_LETTERS, COMPLAIN, GROUPS, type Group } from '../navigation/people.js';

/** One thing to do. Letters to check are one thing, and so are complaints, however many they are. */
export interface Thing {
  readonly what: WhatToDo;
  /** The last part of its address beside the overview. */
  readonly open: string;
  /** At least one. */
  readonly lines: readonly [RequestLine, ...RequestLine[]];
}

/** Those that one press can do together, and where they are open together. */
const TOGETHER: Partial<Record<WhatToDo, string>> = {
  'check-letter': CHECK_LETTERS,
  complain: COMPLAIN,
};

/** Nobody has to do these: the company had its chance, and what comes after it is up to the person. */
const IF_YOU_LIKE: ReadonlySet<WhatToDo> = new Set(['complain', 'identity']);

/** What there is to do, in the order that the requests come in, which is the most urgent first. */
export function thingsToDo(lines: readonly RequestLine[]): {
  readonly things: readonly Thing[];
  readonly ifYouLike: readonly Thing[];
} {
  const all: Thing[] = [];
  for (const line of lines) {
    const { toDo: what, ref } = line;
    if (what === undefined) continue;
    const at = what in TOGETHER ? all.findIndex((thing) => thing.what === what) : -1;
    const before = all[at];
    if (before === undefined) all.push({ what, open: ref, lines: [line] });
    else all[at] = { what, open: TOGETHER[what] ?? ref, lines: [...before.lines, line] };
  }
  return {
    things: all.filter(({ what }) => !IF_YOU_LIKE.has(what)),
    ifYouLike: all.filter(({ what }) => IF_YOU_LIKE.has(what)),
  };
}

export const groupOf = ({ status }: RequestLine): Group =>
  status.kind === 'mapped' ? status.bucket : 'unknown';

/** Where each choice puts a request. With `details` the company is asked on, and it stands where it would anyway. */
const PUTS_IN = {
  deleted: 'they_say_resolved',
  nothing: 'they_say_resolved',
  refused: 'needs_escalation',
  details: undefined,
} as const satisfies Record<Exclude<MeaningWord, 'not-sure'>, Group | undefined>;

/** What somebody here said, only if the request is in its group because of that. */
export const saidForGroup = (line: RequestLine): RequestLine['said'] =>
  line.said !== undefined && PUTS_IN[line.said.meaning] === groupOf(line) ? line.said : undefined;

export const countCompanies = (things: readonly Thing[]): number =>
  things.reduce((sum, { lines }) => sum + lines.length, 0);

/** For the menu, from the overview. */
export function knownFromOverview({ toDo, counts, unknown }: Overview): Known {
  return { things: thingsToDo(toDo).things.length, counts: { ...counts, unknown } };
}

/** For the menu, from the list of all requests. */
export function knownFromRequests(requests: readonly RequestLine[]): Known {
  const counts = Object.fromEntries(GROUPS.map((group) => [group, 0])) as Record<Group, number>;
  for (const line of requests) counts[groupOf(line)] += 1;
  return { things: thingsToDo(requests).things.length, counts };
}
