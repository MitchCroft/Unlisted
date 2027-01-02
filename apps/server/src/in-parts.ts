import type { ProblemCode } from '@unlisted/core';

const PAGE = 'https://github.com/MitchCroft/Unlisted/blob/main/docs/wiki/troubleshooting.md';

/** What a command says to somebody in a terminal, with the page that says more. */
export function inParts(parts: readonly string[], problemCode: ProblemCode | undefined): string {
  const page =
    problemCode === undefined ? [] : [`More under ${problemCode} on this page:\n${PAGE}`];
  return [...parts, ...page].join('\n\n');
}
