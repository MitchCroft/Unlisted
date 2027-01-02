import { asRequestRef, type RequestRef } from '@unlisted/core';
import { unexpected } from '../gateway/decisions-refusal.js';

/** What upstream says of a request to a broker that it has no checked way for, in its list and in its totals. */
export const NOT_COVERED = 'outside current regional coverage, no further requests';

const HEADING = /^ +reference +sent +where it stands +their number +company$/;
const ROW =
  /^ {2}(?<ref>req-[0-9a-f]{8}) {2,}(?:not sent|\d{4}-\d{2}-\d{2}) {2,}(?<stands>\S.*?) {2,}(?:on record +)?company \d+$/;
const END = /^\d+ requests?\.(?: Page (?<page>\d+) of (?<pages>\d+)\..*)?$/;

export interface ListPage {
  readonly page: number;
  readonly pages: number;
  /** Those on this page that upstream has no checked way for. */
  readonly notCovered: readonly RequestRef[];
}

/**
 * Reads one page of what `list --hide` prints, which has numbers in place of the names of companies. It is for
 * people to read, so anything that is not exactly as expected is taken for no answer at all: a request that is
 * missed would go on asking somebody for a letter that never goes.
 */
export function readList(text: string): ListPage {
  const [heading = '', ...lines] = text.trimEnd().split('\n');
  const end = END.exec(lines.pop() ?? '');
  const rows = lines.map((line) => ROW.exec(line)?.groups);
  if (!HEADING.test(heading) || end === null || rows.length === 0) throw unexpected('list');
  return {
    page: Number(end.groups?.['page'] ?? 1),
    pages: Number(end.groups?.['pages'] ?? 1),
    notCovered: rows.flatMap((row) => {
      if (row === undefined) throw unexpected('list');
      return row['stands'] === NOT_COVERED ? [asRequestRef(row['ref'] ?? '')] : [];
    }),
  };
}
