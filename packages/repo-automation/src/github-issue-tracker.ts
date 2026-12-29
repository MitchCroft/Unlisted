import type { IssueSummary, IssueTracker } from './unblock.js';

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toSummary(item: unknown): IssueSummary | undefined {
  if (!isRecord(item) || 'pull_request' in item || typeof item['number'] !== 'number') {
    return undefined;
  }
  const rawLabels = Array.isArray(item['labels']) ? (item['labels'] as unknown[]) : [];
  const labels = rawLabels.flatMap((label) =>
    isRecord(label) && typeof label['name'] === 'string' ? [label['name']] : [],
  );
  return {
    number: item['number'],
    labels,
    body: typeof item['body'] === 'string' ? item['body'] : '',
  };
}

/** Talks to the GitHub REST API with an injected `fetch`, so tests never touch the network. */
export class GitHubIssueTracker implements IssueTracker {
  constructor(
    private readonly repository: string,
    private readonly token: string,
    private readonly fetchFn: typeof fetch,
  ) {}

  async listOpenIssues(): Promise<readonly IssueSummary[]> {
    const issues: IssueSummary[] = [];
    for (let page = 1; ; page += 1) {
      const response = await this.request(
        'GET',
        `issues?state=open&per_page=100&page=${String(page)}`,
      );
      const items: unknown = await response.json();
      if (!Array.isArray(items) || items.length === 0) {
        return issues;
      }
      for (const item of items as unknown[]) {
        const summary = toSummary(item);
        if (summary !== undefined) {
          issues.push(summary);
        }
      }
    }
  }

  async isClosed(issueNumber: number): Promise<boolean> {
    const response = await this.request('GET', `issues/${String(issueNumber)}`, undefined, [404]);
    if (response.status === 404) {
      return false;
    }
    const issue = await response.json();
    return isRecord(issue) && issue['state'] === 'closed';
  }

  async markReady(issueNumber: number, closedDependencies: readonly number[]): Promise<void> {
    const base = `issues/${String(issueNumber)}`;
    await this.request('POST', `${base}/labels`, { labels: ['ready'] });
    await this.request('DELETE', `${base}/labels/blocked`, undefined, [404]);
    const list = closedDependencies.map((n) => `#${String(n)}`).join(', ');
    await this.request('POST', `${base}/comments`, {
      body: `Marked \`ready\`: every dependency (${list}) is closed. Check the acceptance tests and owned paths before starting.`,
    });
  }

  private async request(
    method: string,
    path: string,
    payload?: unknown,
    allowedStatuses: readonly number[] = [],
  ): Promise<Response> {
    const init: RequestInit = {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    };
    const response = await this.fetchFn(
      `https://api.github.com/repos/${this.repository}/${path}`,
      init,
    );
    if (!response.ok && !allowedStatuses.includes(response.status)) {
      throw new Error(`GitHub ${method} ${path} failed with status ${String(response.status)}`);
    }
    return response;
  }
}
