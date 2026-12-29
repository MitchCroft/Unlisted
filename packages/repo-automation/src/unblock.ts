import { parseDependencies } from './dependencies.js';

export interface IssueSummary {
  readonly number: number;
  readonly labels: readonly string[];
  readonly body: string;
}

/** The slice of the issue tracker this automation needs. Real and fake versions are injected. */
export interface IssueTracker {
  listOpenIssues(): Promise<readonly IssueSummary[]>;
  /** True only for an issue that exists and is closed. */
  isClosed(issueNumber: number): Promise<boolean>;
  markReady(issueNumber: number, closedDependencies: readonly number[]): Promise<void>;
}

const NEVER_AUTOMATE = ['ready', 'needs-owner'] as const;

/**
 * Marks every open issue ready whose dependencies are all closed. Issues that are already
 * ready, that need the owner, or that declare no dependencies are left for people to triage.
 * Returns the numbers that were marked.
 */
export async function unblockReadyIssues(tracker: IssueTracker): Promise<readonly number[]> {
  const closedCache = new Map<number, boolean>();
  const isClosed = async (issueNumber: number): Promise<boolean> => {
    const known = closedCache.get(issueNumber);
    if (known !== undefined) {
      return known;
    }
    const closed = await tracker.isClosed(issueNumber);
    closedCache.set(issueNumber, closed);
    return closed;
  };

  const marked: number[] = [];
  for (const issue of await tracker.listOpenIssues()) {
    if (NEVER_AUTOMATE.some((label) => issue.labels.includes(label))) {
      continue;
    }
    const dependencies = parseDependencies(issue.body);
    if (dependencies.length === 0) {
      continue;
    }
    let allClosed = true;
    for (const dependency of dependencies) {
      if (!(await isClosed(dependency))) {
        allClosed = false;
        break;
      }
    }
    if (allClosed) {
      await tracker.markReady(issue.number, dependencies);
      marked.push(issue.number);
    }
  }
  return marked;
}
