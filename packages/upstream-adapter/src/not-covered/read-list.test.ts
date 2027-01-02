import { UpstreamError } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { readList } from './read-list.js';

const HEAD =
  '  reference     sent        where it stands                                         their number  company';
const NOT_COVERED =
  '  req-0000000a  not sent    outside current regional coverage, no further requests                company 1';
const OTHERS = [
  '  req-0000000b  2026-12-29  sent, waiting                                           on record     company 2',
  '  req-0000000c  2026-12-29  off the list, no further requests                                     company 3',
];
const ANOTHER =
  '  req-0000000d  2026-12-29  outside current regional coverage, no further requests  on record     company 4';
const printed = (...lines: readonly string[]): string => `${lines.join('\n')}\n`;

describe('[read-state-defensively] the list of requests that upstream prints', () => {
  it('names those that it has no checked way for, and how many pages there are', () => {
    expect(readList(printed(HEAD, NOT_COVERED, ...OTHERS, ANOTHER, '4 requests.'))).toEqual({
      ...{ page: 1, pages: 1 },
      notCovered: ['req-0000000a', 'req-0000000d'],
    });
    const second = 'Page 2 of 3. Next: list --page 3.';
    expect(readList(printed(HEAD, ANOTHER, `101 requests. ${second}`))).toEqual({
      ...{ page: 2, pages: 3, notCovered: ['req-0000000d'] },
    });
    expect(readList(printed(HEAD, ANOTHER, '1 request.'))).toMatchObject({ page: 1, pages: 1 });
  });

  it.each([
    ['nothing', ''],
    ['that there are none', 'No requests yet. Run "letters" to write the first ones.\n'],
    ['no heading', printed(NOT_COVERED, '1 request.')],
    ['a heading in other words', printed(HEAD.replace('sent', 'when'), ANOTHER, '1 request.')],
    ['no number at the end', printed(HEAD, ANOTHER)],
    ['a line that is no request', printed(HEAD, '  Alpha Synthetic', '1 request.')],
    ['a company by its name', printed(HEAD, ANOTHER.replace('company 4', 'Alpha'), '1 request.')],
  ])('is not taken for one when it has %s, and the error repeats nothing of it', (_case, text) => {
    const read = (): unknown => readList(text);
    expect(read).toThrow(UpstreamError);
    expect(read).toThrow("Upstream's answer to list is not the expected one");
  });
});
