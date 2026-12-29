import { GitHubIssueTracker } from './github-issue-tracker.js';
import { unblockReadyIssues } from './unblock.js';

// Composition root for the scheduled job: the only place that reads the environment.
const repository = process.env['GITHUB_REPOSITORY'];
const token = process.env['GITHUB_TOKEN'];
if (repository === undefined || token === undefined) {
  throw new Error('GITHUB_REPOSITORY and GITHUB_TOKEN must be set.');
}

const marked = await unblockReadyIssues(new GitHubIssueTracker(repository, token, fetch));
console.log(
  marked.length === 0
    ? 'No issues to mark ready.'
    : `Marked ready: ${marked.map((n) => `#${String(n)}`).join(', ')}`,
);
