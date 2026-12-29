# Repository settings the owner controls

Agents cannot change repository settings, so these are listed here for the owner. Tick them off as they are done.

## Done

- [x] Ruleset "Protect Main": pull request required (0 approvals), `check` required and up to date, linear history, no force push, no deletion, squash merge only, no bypass actors.
- [x] The "Unlisted" project board with auto-add, closed and merged workflows.

## Recommended

- [ ] **Secret scanning and push protection** (Settings, Advanced Security). This repository is public and handles personal data, so a leaked credential must be stopped before it is pushed.
- [ ] **Private vulnerability reporting** (same page), so `SECURITY.md` works.
- [ ] **Dependabot alerts and security updates.** `.github/dependabot.yml` already schedules version updates.
- [ ] **Actions default token to read-only** (Settings, Actions, General, Workflow permissions), with workflows asking for more when they need it. Allow GitHub Actions to create pull requests only if a workflow needs it.
- [ ] **Delete head branches on merge** (Settings, General), so agent branches do not pile up.
- [ ] **Tag ruleset for `v*`**: block deletion and updates of tags (see [releases.md](releases.md)).
- [ ] **Package visibility** of the container image when the first release is published.

## Worth considering later

- A separate GitHub identity (a bot or machine user) for agents. While agents act through the owner's account, GitHub treats every agent pull request as the owner's own, so "require review from Code Owners" or a required approval would block the owner from merging. A separate identity makes real review rules possible for security-sensitive paths.
