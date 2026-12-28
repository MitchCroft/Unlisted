# 0004. Agent coordination through GitHub issues

**Status:** accepted, 29 Dec 2026

**Decision.** Work is tracked as GitHub issues and a project board in `MitchCroft/Unlisted`. Agents work on separate branches in separate git worktrees, claim an issue before starting, and open a pull request that closes it. The full protocol is in [../../agents/workflow.md](../../agents/workflow.md). Issues are drafted in [../../agents/backlog.md](../../agents/backlog.md) so no plan is lost if the issues are not yet created.

**Consequences.** Agents need access to the GitHub repository. Offline sessions cannot see issue state, so each task's context is also written into the issue body (links to the design and research docs, the paths the task owns, and acceptance tests).
