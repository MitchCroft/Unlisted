import { relative } from 'node:path';
import { BaseSequencer, type Reporter, type TestSpecification, type Vitest } from 'vitest/node';

/**
 * How `.github/workflows/ci.yml` shares out the test files. Each part runs on a machine of its own, so
 * a pull request waits for the slowest one. Every file runs in exactly one part: one that is on no list
 * runs in the last. So a new test file needs no entry here.
 *
 * Only files that take more than about 15 seconds are worth a place. A part starts its files in this
 * order, so put the longest first, or the others wait for it at the end. Behind each file is about how
 * many seconds it took on 2 January 2027, as the mean of seven runs, because one machine of GitHub can be
 * half as fast again as another. The log of a run shows what it takes now, and has a note when a file
 * that is on no list has become slow. The last part has a little less to do, because it gets what is new.
 */
export const TEST_PARTS: readonly (readonly string[])[] = [
  [
    'packages/testing/src/server-process/letters-live-upstream.test.ts', // 155
    'packages/upstream-adapter/src/gateway/decisions-live-upstream.test.ts', // 126
    'packages/upstream-adapter/src/gateway/contract-stopped-send-live-upstream.test.ts', // 115
    'packages/upstream-adapter/src/gateway/contract-companies-live-upstream.test.ts', // 106
    'packages/testing/src/server-process/answers-live-upstream.test.ts', // 105
    'packages/upstream-adapter/src/jurisdictions/counted-live-upstream.test.ts', // 100
    'packages/upstream-adapter/src/gateway/contract-decisions-live-upstream.test.ts', // 95
    'packages/upstream-adapter/src/gateway/contract-forms-live-upstream.test.ts', // 82
    'packages/testing/src/server-process/replies-live-upstream.test.ts', // 78
    'packages/testing/src/server-process/crash.test.ts', // 70
    'apps/server/src/journeys/first-answer-live-upstream.test.ts', // 67
    'packages/upstream-adapter/src/gateway/contract-record-live-upstream.test.ts', // 61
    'packages/upstream-adapter/src/gateway/contract-prepare-live-upstream.test.ts', // 56
    'packages/upstream-adapter/src/state/older-copy-live-upstream.test.ts', // 34
    'packages/db/src/database-version.test.ts', // 28
    'packages/repo-automation/src/subprocess-imports.test.ts', // 26
    'packages/db/src/audit/stored-audit.test.ts', // 25
    'packages/upstream-adapter/src/mailbox/numbers-live-upstream.test.ts', // 24
    'packages/db/src/accounts/stored-accounts.test.ts', // 24
    'apps/server/src/http/isolation/matrix.test.ts', // 22
    'packages/testing/src/server-process/journey-killed-live-upstream.test.ts', // 21
    'packages/db/src/postgres-errors.test.ts', // 19
  ],
  [
    'packages/testing/src/server-process/sending-live-upstream.test.ts', // 325
    'packages/upstream-adapter/src/gateway/mail-refused-live-upstream.test.ts', // 135
    'packages/upstream-adapter/src/mailbox/live-upstream.test.ts', // 85
    'packages/upstream-adapter/src/gateway/contract-mail-live-upstream.test.ts', // 73
    'packages/upstream-adapter/src/gateway/mail-live-upstream.test.ts', // 70
    'packages/upstream-adapter/src/send-path/live-upstream.test.ts', // 67
    'packages/upstream-adapter/src/reply-text/subprocess-reply-text-reader.test.ts', // 67
    'packages/db/src/people/taken-back-consents.test.ts', // 61
    'packages/testing/src/server-process/jobs.test.ts', // 60
    'packages/upstream-adapter/src/state/older-record-live-upstream.test.ts', // 52
    'packages/upstream-adapter/src/state/live-upstream.test.ts', // 49
    'packages/upstream-adapter/src/reminders/live-upstream.test.ts', // 45
    'packages/upstream-adapter/src/gateway/live-upstream.test.ts', // 45
    'packages/upstream-adapter/src/jurisdictions/live-upstream.test.ts', // 43
    'packages/upstream-adapter/src/gateway/mail-reading-live-upstream.test.ts', // 41
    'packages/testing/src/server-process/mailbox.test.ts', // 39
    'packages/upstream-adapter/src/mcp/live-upstream.test.ts', // 35
    'packages/db/src/sendings/sending-repository.test.ts', // 31
    'packages/db/src/replies/reply-repository.test.ts', // 30
    'packages/jobs/src/runner/every-fault.test.ts', // 28
    'packages/db/src/replies/stored-replies.test.ts', // 28
    'apps/server/src/http/isolation/notices.test.ts', // 28
    'packages/upstream-adapter/src/reply-rules/live-upstream.test.ts', // 26
    'apps/web/src/review/review.test.tsx', // 26
    'packages/upstream-adapter/src/state/new-place-live-upstream.test.ts', // 25
    'packages/db/src/people/person-repository.test.ts', // 25
    'packages/db/src/requests/stored-requests.test.ts', // 24
    'packages/upstream-adapter/src/mail-check/subprocess-mail-check.test.ts', // 23
    'apps/server/src/http/errors.test.ts', // 20
    'packages/upstream-adapter/src/reply-text/reply-text-live-upstream.test.ts', // 19
    'packages/db/src/requests/request-repository.test.ts', // 19
    'packages/upstream-adapter/src/profile/work-contacts-live-upstream.test.ts', // 18
    'packages/db/src/audit/audit-repository.test.ts', // 18
  ],
  [
    // And every file that is not named above. This one starts beside small files on purpose: beside the
    // big ones of the other parts it took twice as long, and came near its time limit.
    'packages/testing/src/server-process/killed-while-sending.test.ts', // 212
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

/** Well above the files that are left out of the lists, also on a slow machine. */
const SLOW_SECONDS = 60;

/** One line that GitHub shows on the page of the run, or nothing when there is nothing to do. */
export function noteOnSlowFiles(
  files: readonly { readonly name: string; readonly seconds: number }[],
  parts: readonly (readonly string[])[] = TEST_PARTS,
): string | undefined {
  const listed = parts.flat();
  const slow = files
    .filter(({ name, seconds }) => seconds >= SLOW_SECONDS && !listed.includes(name))
    .sort((a, b) => b.seconds - a.seconds)
    .map(({ name, seconds }) => `${name} (${seconds.toFixed(0)} s)`);
  if (slow.length === 0) return undefined;
  return `::notice title=Slow test files::These are on no list in packages/repo-automation/src/ci/test-parts.ts, so they all run in the last part. Give them a place in the part that ends first: ${slow.join(', ')}`;
}

/** Prints that note at the end of a run in parts. It fails nothing. */
export class SlowFileNote implements Reporter {
  private vitest: Vitest | undefined;

  constructor(private readonly print: (line: string) => void = console.log) {}

  onInit(vitest: Vitest): void {
    this.vitest = vitest;
  }

  onTestRunEnd(
    files: readonly {
      readonly moduleId: string;
      readonly diagnostic: () => { readonly duration: number };
    }[],
  ): void {
    if (this.vitest?.config.shard === undefined) return;
    const { root } = this.vitest.config;
    const note = noteOnSlowFiles(
      files.map((file) => ({
        name: nameIn(root, file.moduleId),
        seconds: file.diagnostic().duration / 1000,
      })),
    );
    if (note !== undefined) this.print(note);
  }
}

function nameIn(root: string, file: string): string {
  return relative(root, file).replaceAll('\\', '/');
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
    return nameIn(this.ctx.config.root, file.moduleId);
  }
}
