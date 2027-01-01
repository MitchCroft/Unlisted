import { relative } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

/**
 * How `.github/workflows/ci.yml` shares out the test files. Each part runs on a machine of its own, so
 * a pull request waits for the slowest one. Every file runs in exactly one part: one that is on no list
 * runs in the last. So a new test file needs no entry here.
 *
 * Only files that take more than about 15 seconds are worth a place. A part starts its files in this
 * order, so put the longest first, or the others wait for it at the end. Behind each file is about how
 * many seconds it took on 31 December 2026. The log of a run shows what it takes now.
 */
export const TEST_PARTS: readonly (readonly string[])[] = [
  [
    'packages/upstream-adapter/src/gateway/decisions-live-upstream.test.ts', // 158
    'packages/upstream-adapter/src/gateway/contract-stopped-send-live-upstream.test.ts', // 142
    'packages/upstream-adapter/src/jurisdictions/counted-live-upstream.test.ts', // 93
    'packages/upstream-adapter/src/gateway/contract-companies-live-upstream.test.ts', // 108
    'packages/upstream-adapter/src/gateway/contract-decisions-live-upstream.test.ts', // 105
    'packages/upstream-adapter/src/gateway/contract-forms-live-upstream.test.ts', // 90
    'packages/upstream-adapter/src/gateway/contract-record-live-upstream.test.ts', // 84
    'apps/server/src/journeys/first-answer-live-upstream.test.ts', // 48
    'packages/upstream-adapter/src/gateway/contract-prepare-live-upstream.test.ts', // 44
    'packages/testing/src/server-process/journey-killed-live-upstream.test.ts', // 23
  ],
  [
    'packages/testing/src/server-process/sending-live-upstream.test.ts', // 130
    'packages/upstream-adapter/src/gateway/mail-refused-live-upstream.test.ts', // 122
    'packages/upstream-adapter/src/mailbox/live-upstream.test.ts', // 87
    'packages/upstream-adapter/src/send-path/live-upstream.test.ts', // 84
    'packages/upstream-adapter/src/gateway/mail-live-upstream.test.ts', // 84
    'packages/upstream-adapter/src/gateway/contract-mail-live-upstream.test.ts', // 80
    'packages/upstream-adapter/src/reminders/live-upstream.test.ts', // 74
    'packages/upstream-adapter/src/gateway/live-upstream.test.ts', // 50
    'packages/upstream-adapter/src/jurisdictions/live-upstream.test.ts', // 36
    'packages/upstream-adapter/src/gateway/mail-reading-live-upstream.test.ts', // 35
    'packages/upstream-adapter/src/state/live-upstream.test.ts', // 21
  ],
  [
    // And every file that is not named above.
    'packages/testing/src/server-process/killed-while-sending.test.ts', // 95
    'packages/testing/src/server-process/letters-live-upstream.test.ts', // 47
    'packages/db/src/people/taken-back-consents.test.ts', // 44
    'packages/upstream-adapter/src/mcp/live-upstream.test.ts', // 39
    'packages/testing/src/server-process/crash.test.ts', // 30
    'packages/upstream-adapter/src/state/older-copy-live-upstream.test.ts', // 22
    'packages/upstream-adapter/src/mail-check/subprocess-mail-check.test.ts', // 14
    'packages/upstream-adapter/src/reply-rules/live-upstream.test.ts', // 13
    'packages/upstream-adapter/src/profile/work-contacts-live-upstream.test.ts', // 10
  ],
];

/** The part that a file runs in, counted from 1 as in `--shard`. */
export function partOf(file: string, parts: readonly (readonly string[])[] = TEST_PARTS): number {
  const index = parts.findIndex((listed) => listed.includes(file));
  return index === -1 ? parts.length : index + 1;
}

/** The files on a list first, in the order of the list, and then the others as they were. */
export function inOrderOfPart<File>(
  files: readonly File[],
  nameOf: (file: File) => string,
  parts: readonly (readonly string[])[] = TEST_PARTS,
): File[] {
  const listed = parts.flat();
  const place = (file: File): number => {
    const index = listed.indexOf(nameOf(file));
    return index === -1 ? listed.length : index;
  };
  return [...files].sort((a, b) => place(a) - place(b));
}

/** Makes `vitest run --shard=1/3` run the first of the parts above, instead of any third of the files. */
export class PartSequencer extends BaseSequencer {
  override shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard ?? { index: 0, count: 0 };
    if (count !== TEST_PARTS.length) {
      return Promise.reject(
        new Error(
          `The tests are in ${String(TEST_PARTS.length)} parts, not ${String(count)}: see ${import.meta.filename}`,
        ),
      );
    }
    return Promise.resolve(files.filter((file) => partOf(this.nameOf(file)) === index));
  }

  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const sorted = await super.sort(files);
    return this.ctx.config.shard === undefined
      ? sorted
      : inOrderOfPart(sorted, (file) => this.nameOf(file));
  }

  private nameOf(file: TestSpecification): string {
    return relative(this.ctx.config.root, file.moduleId).replaceAll('\\', '/');
  }
}
