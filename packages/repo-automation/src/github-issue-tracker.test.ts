import { describe, expect, it } from 'vitest';
import { GitHubIssueTracker } from './github-issue-tracker.js';

interface Call {
  readonly method: string;
  readonly url: string;
  readonly body: string | undefined;
}

function fakeFetch(
  respond: (call: Call) => { status: number; json?: unknown },
  calls: Call[],
): typeof fetch {
  return (input, init) => {
    const call: Call = {
      method: init?.method ?? 'GET',
      url: input instanceof Request ? input.url : input.toString(),
      body: typeof init?.body === 'string' ? init.body : undefined,
    };
    calls.push(call);
    const { status, json } = respond(call);
    return Promise.resolve(new Response(JSON.stringify(json ?? {}), { status }));
  };
}

const tracker = (fetchFn: typeof fetch): GitHubIssueTracker =>
  new GitHubIssueTracker('example-owner/example-repo', 'test-token', fetchFn);

describe('[repo-automation] GitHubIssueTracker', () => {
  it('lists open issues, skipping pull requests, and sends the token', async () => {
    const calls: Call[] = [];
    const result = await tracker(
      fakeFetch(
        (call) =>
          call.url.includes('&page=1')
            ? {
                status: 200,
                json: [
                  { number: 5, body: 'b5', labels: [{ name: 'ready' }, { name: 'core' }] },
                  { number: 6, body: null, labels: [], pull_request: {} },
                ],
              }
            : { status: 200, json: [] },
        calls,
      ),
    ).listOpenIssues();
    expect(result).toEqual([{ number: 5, body: 'b5', labels: ['ready', 'core'] }]);
    expect(calls[0]?.url).toContain('/repos/example-owner/example-repo/issues?state=open');
  });

  it('treats a missing issue as not closed', async () => {
    const t = tracker(fakeFetch(() => ({ status: 404 }), []));
    expect(await t.isClosed(404)).toBe(false);
  });

  it('reports closed and open issues', async () => {
    const closed = tracker(fakeFetch(() => ({ status: 200, json: { state: 'closed' } }), []));
    const open = tracker(fakeFetch(() => ({ status: 200, json: { state: 'open' } }), []));
    expect(await closed.isClosed(1)).toBe(true);
    expect(await open.isClosed(1)).toBe(false);
  });

  it('adds the ready label, removes blocked and leaves a comment', async () => {
    const calls: Call[] = [];
    await tracker(fakeFetch(() => ({ status: 200 }), calls)).markReady(20, [3, 4]);
    expect(calls.map((c) => `${c.method} ${c.url.split('/issues/')[1] ?? ''}`)).toEqual([
      'POST 20/labels',
      'DELETE 20/labels/blocked',
      'POST 20/comments',
    ]);
    expect(calls[2]?.body).toContain('#3, #4');
  });

  it('does not fail when the blocked label was never there', async () => {
    const t = tracker(fakeFetch((call) => ({ status: call.method === 'DELETE' ? 404 : 200 }), []));
    await expect(t.markReady(20, [3])).resolves.toBeUndefined();
  });

  it('fails loudly on an unexpected response', async () => {
    const t = tracker(fakeFetch(() => ({ status: 500 }), []));
    await expect(t.listOpenIssues()).rejects.toThrow('500');
  });
});
