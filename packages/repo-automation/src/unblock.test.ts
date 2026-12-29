import { describe, expect, it } from 'vitest';
import { unblockReadyIssues, type IssueSummary, type IssueTracker } from './unblock.js';

class FakeTracker implements IssueTracker {
  readonly marked: { issue: number; dependencies: readonly number[] }[] = [];
  readonly lookups: number[] = [];

  constructor(
    private readonly open: readonly IssueSummary[],
    private readonly closed: ReadonlySet<number>,
  ) {}

  listOpenIssues(): Promise<readonly IssueSummary[]> {
    return Promise.resolve(this.open);
  }

  isClosed(issueNumber: number): Promise<boolean> {
    this.lookups.push(issueNumber);
    return Promise.resolve(this.closed.has(issueNumber));
  }

  markReady(issueNumber: number, closedDependencies: readonly number[]): Promise<void> {
    this.marked.push({ issue: issueNumber, dependencies: closedDependencies });
    return Promise.resolve();
  }
}

const issue = (
  number: number,
  dependsOn: string,
  labels: readonly string[] = [],
): IssueSummary => ({
  number,
  labels,
  body: `### Depends on\n\n${dependsOn}\n\n### Acceptance tests\n\nx`,
});

describe('[repo-automation] unblockReadyIssues', () => {
  it('marks an issue ready when every dependency is closed', async () => {
    const tracker = new FakeTracker([issue(20, '#3, #4')], new Set([3, 4]));
    expect(await unblockReadyIssues(tracker)).toEqual([20]);
    expect(tracker.marked).toEqual([{ issue: 20, dependencies: [3, 4] }]);
  });

  it('leaves an issue alone while any dependency is still open', async () => {
    const tracker = new FakeTracker([issue(20, '#3, #4')], new Set([3]));
    expect(await unblockReadyIssues(tracker)).toEqual([]);
    expect(tracker.marked).toEqual([]);
  });

  it('never touches an issue that is already ready', async () => {
    const tracker = new FakeTracker([issue(20, '#3', ['ready'])], new Set([3]));
    expect(await unblockReadyIssues(tracker)).toEqual([]);
  });

  it('never marks an issue that needs the owner', async () => {
    const tracker = new FakeTracker([issue(20, '#3', ['needs-owner'])], new Set([3]));
    expect(await unblockReadyIssues(tracker)).toEqual([]);
  });

  it('ignores issues with no dependencies, which are triaged by hand', async () => {
    const tracker = new FakeTracker([issue(20, 'none')], new Set());
    expect(await unblockReadyIssues(tracker)).toEqual([]);
  });

  it('looks each dependency up once', async () => {
    const tracker = new FakeTracker([issue(20, '#3'), issue(21, '#3')], new Set([3]));
    expect(await unblockReadyIssues(tracker)).toEqual([20, 21]);
    expect(tracker.lookups).toEqual([3]);
  });
});
