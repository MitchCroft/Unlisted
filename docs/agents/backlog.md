# Initial task backlog

Draft issues for `MitchCroft/Unlisted`, ordered by phase. Each uses the format of `.github/ISSUE_TEMPLATE/task.yml`: labels, paths owned, dependencies and acceptance tests. When the issues are created, this file stays as the record; keep both in step. See [workflow.md](workflow.md) for how to claim and finish one.

Common context for every task: [../design.md](../design.md), [../architecture/implementation-structure.md](../architecture/implementation-structure.md), [../architecture/testing.md](../architecture/testing.md), and [../research/upstream-findings.md](../research/upstream-findings.md) for anything touching upstream.

## Phase 0: spike (verify before building)

### P0-1. Fixture-driven characterization tests for upstream state

- **Labels:** `phase-0`, `adapter`, `ready`
- **Owns:** `packages/upstream-adapter/src/state/**`, `fixtures/upstream-states/**`
- **Depends on:** none
- **Do:** Write a typed, defensive `state.json` reader (unknown keys tolerated, optional keys optional, no schema version assumed). Load the fixtures from 3, 9 and 16 Dec and a new fixture from the pinned version, and assert the app's view of them (requests, states, `via`, dates, queued answers).
- **Acceptance:** Tests for every fixture; a request key dropped between versions fails a test; the reader never writes to `state.json`.

### P0-2. Install and pin upstream; version check

- **Labels:** `phase-0`, `adapter`, `ready`
- **Owns:** `packages/upstream-adapter/src/install/**`, `upstream.lock.json`, `docs/upstream/**`
- **Do:** Add a lock file recording the exact post-release string and hash; a function that reads the installed version and refuses unsupported ones (`isSupportedUpstreamVersion`); a script that classifies a candidate release as data-only or code by diffing the wheel.
- **Acceptance:** Unit tests for the classifier using two small synthetic wheels; the app refuses to start jobs on an unsupported version.

### P0-3. MCP client for upstream

- **Labels:** `phase-0`, `adapter`
- **Owns:** `packages/upstream-adapter/src/mcp/**`
- **Depends on:** P0-2
- **Do:** A minimal stdio JSON-RPC client that runs upstream's MCP server as a subprocess with `buildJobEnvironment`, lists tools and calls them, with a timeout and no secrets in logs. Reference: `tools/reference-lab/mcp_call.py`.
- **Acceptance:** Contract tests against the real pinned upstream in a temporary `FDB_HOME` (skipped with a clear message if it is not installed): `fdb_setup`, `fdb_status`, `fdb_write_letters`, `fdb_send` with and without `accept_warning`.

### P0-4. Fake SMTP and IMAP test servers in TypeScript

- **Labels:** `phase-0`, `testing`, `ready`
- **Owns:** `packages/testing/src/mail/**`
- **Do:** Port `tools/reference-lab/fake_smtp.py` (STARTTLS, self-signed certificate generated at run time, numbered saved messages, options to refuse a recipient and to limit by subject) and add a small IMAP server that serves scripted replies and a spam folder. Both must be usable from tests with an ephemeral port.
- **Acceptance:** Their own tests; a shared contract test with the behaviours recorded in [../research/upstream-findings.md](../research/upstream-findings.md) (550 recipient refusal, 4xx stops the run).

### P0-5. Send-path characterization tests

- **Labels:** `phase-0`, `adapter`
- **Depends on:** P0-3, P0-4
- **Do:** Turn the observed behaviours into tests: first letters held without consent and sent with it; `auto` sends a queued answer with first letters; `alias_domain` From and Bcc; 550 recipient becomes `form` or `bounced`; 4xx stops the run; `sent_ids` kept; lock contention exits 1 after 10 s and a different home is not delayed.
- **Acceptance:** Each behaviour in section 4 and 5 of the findings has a named test.

### P0-6. Settle the unverified items

- **Labels:** `phase-0`, `adapter`, `needs-owner`
- **Depends on:** P0-4
- **Do:** Run and record IMAP reading including `FDB_IMAP_FOLDERS`, wrong password, server down and mid-batch interruption, `reply_only`, and the file lock on a network or bind-mounted volume. Read the unread upstream modules. Update the findings doc and add tests. Gmail with an app password (including whether alias From addresses are accepted) needs a real test mailbox and the owner.
- **Acceptance:** The "Not verified" list in the findings doc shrinks to what genuinely needs the owner; each resolved item has a test.

### P0-7. Jurisdiction coverage matrix

- **Labels:** `phase-0`, `adapter`, `ready`
- **Do:** For every key in upstream's `laws.PLACES`, generate a profile and record the law name, deadline, regulator route and whether a letter is produced; read a sample of letters. Export the list the app will show in onboarding.
- **Acceptance:** A generated matrix document and a test that fails when a new key appears without a matrix row.

### P0-8. Reply corpus and classifier replay

- **Labels:** `phase-0`, `adapter`, `ready`
- **Owns:** `fixtures/reply-corpus/**`
- **Do:** Build the corpus from upstream's own test texts and anonymised samples; record the class upstream gives each (including the known unclear cases). The replay test reports each class change on an upstream bump for review rather than failing the build.
- **Acceptance:** Replay test and report.

### P0-9. Upstream contribution proposals

- **Labels:** `phase-0`, `upstream-contribution`, `needs-owner`
- **Do:** Draft small, upstream-style proposals: `send --only`, non-interactive setup including `alias_domain` and `own_domain`, `list --json`, a no-network flag, a state schema version, keep-reply-text, a consent flag option. Do not open them without the owner's approval.

## Phase 1: minimum viable product

### P1-1. Database layer and migrations

- **Labels:** `phase-1`, `server`, `ready`
- **Owns:** `packages/db/**`
- **Do:** Drizzle schema for the entities in the design (account, identity, auth_provider, person, person_access, mail_connection, notification_channel, job, event, notification, request_view, reply, audit event), SQLite default and Postgres optional, forward-only migrations with an automatic backup copy first. Repository interfaces stay in `packages/core`.
- **Acceptance:** Repository contract tests run against SQLite; `AccessRepository` implemented and passes the same contract as `FakeAccessRepository`.

### P1-2. Person folders and the per-person lock

- **Labels:** `phase-1`, `server`
- **Owns:** `packages/jobs/**`
- **Do:** Create `DATA_ROOT/people/<uuid>` (mode 0700) from a database-sourced uuid only; one job at a time per person; job timeout; scrubbed environment through `buildJobEnvironment`.
- **Acceptance:** Concurrent jobs for different people never touch each other's folders; two jobs for one person never overlap; no endpoint accepts a path.

### P1-3. Secret storage and key handling

- **Labels:** `phase-1`, `security`
- **Do:** Store sealed credentials (`SecretBox`) in `mail_connection` and `notification_channel`; decrypt just before a job; never write them to folders, logs or job records. Key from `SECRET_KEY` or `SECRET_KEY_FILE`.
- **Acceptance:** An automated scan finds no credential in logs, job records or person folders after a full job; key-loss behaviour (every connection shows "reconnect") is tested.

### P1-4. Authentication core and local accounts

- **Labels:** `phase-1`, `server`
- **Depends on:** P1-1
- **Do:** The `AuthProvider` registry, server-side sessions, local accounts (argon2 or scrypt, rate limiting, optional TOTP later), the first-run wizard with `SETUP_TOKEN`.
- **Acceptance:** A fresh install reaches a working admin login using only the compose file.

### P1-5. Generic OIDC with auto-provisioning

- **Labels:** `phase-1`, `server`
- **Depends on:** P1-4
- **Do:** Any OIDC provider; matching rules and optional auto-creation of users, allowed email domains, default role.
- **Acceptance:** With a mock OIDC provider a user is created on first login and reaches onboarding.

### P1-6. Authorisation matrix and isolation tests

- **Labels:** `phase-1`, `security`
- **Depends on:** P1-1
- **Do:** Every route calls `AccessService.authorise`. A matrix generated from the route list runs each endpoint as two users, and CI fails if a route is missing from it.
- **Acceptance:** User A cannot read or change user B's people, jobs, credentials or events on any endpoint.

### P1-7. Upstream gateway implementation

- **Labels:** `phase-1`, `adapter`
- **Depends on:** P0-3
- **Do:** Implement `SubprocessUpstreamGateway` (setProfile, prepare, sendQueued, readReplies, listRequests) using the MCP client and the state reader; pass `accept_warning` only after the app has recorded consent.
- **Acceptance:** The same shared contract suite passes for `FakeUpstreamGateway` and the real gateway.

### P1-8. People and onboarding wizard

- **Labels:** `phase-1`, `web`, `server`
- **Do:** Create a person (an adult collects the details for a child), choose a jurisdiction from the list built from upstream, mail connection with the Gmail preset and generic SMTP/IMAP, connection test, the first-letter consent screen. Mobile-first, plain wording, accessible to WCAG 2.2 AA, strings externalised.
- **Acceptance:** A mock-OIDC user completes onboarding against the test mail server in the end-to-end suite.

### P1-9. Prepare, review and approve

- **Labels:** `phase-1`, `web`, `server`
- **Depends on:** P1-7
- **Do:** `prepare` job, review screen showing every queued letter, approve-all-queued with `skip` for anything the person sets aside, `send_approved` job, the manual send page fallback, the sent log.
- **Acceptance:** An approved batch is delivered to the test mail server; nothing is sent without approval; held first letters show a distinct status.

### P1-10. Request read model and dashboard

- **Labels:** `phase-1`, `web`, `server`
- **Depends on:** P1-7
- **Do:** Rebuild `request_view` after each job using `mapStatus`; person overview with "Needs you" first, request table, request detail with timeline, run history, empty and error states, freshness indicator. Decide where the four newer states (`suppressed`, `form_blocked`, `form_followup`, `id_wall`) belong in the mapping and update the design doc.
- **Acceptance:** Dashboard tests per bucket; wording says "they say", never "deleted" on the app's own authority.

### P1-11. Replies, reply text storage and action cards

- **Labels:** `phase-1`, `server`, `web`
- **Depends on:** P1-7, P0-8
- **Do:** On-demand "Check now" job; store matched reply text with a per-person off switch and a retention period (default 12 months); action cards for ID requests, requests for details, forms, bounces, done and nothing held. Prefer an upstream option for keeping reply text; otherwise a read-only mailbox fetch.
- **Acceptance:** A reply delivered to the test mailbox is read, stored, classified, shown with its card, and raises an event.

### P1-12. Notifications: in-app inbox and ntfy

- **Labels:** `phase-1`, `server`
- **Do:** `NotifyChannel` registry, mandatory in-app inbox, ntfy (long random topic by default, optional token), optional channels per person, event de-duplication. Email is optional and appears only when an admin configures a sender.
- **Acceptance:** A shared contract suite for channels, a fake ntfy server, and an event reaching both.

### P1-13. Container image and compose file

- **Labels:** `phase-1`, `docs`
- **Do:** One image with Node, Python and the pinned upstream installed with pip from the lock file; non-root; one data volume; `/healthz` and a health check; configuration from environment variables with `_FILE` secrets.
- **Acceptance:** A fresh install runs from the compose file alone.

## Phase 2

### P2-1. Scheduler, `chase` job and autopilot level 1

- **Labels:** `phase-2`, `server`
- **Do:** Jittered scheduler in the worker; `read_replies`, `chase` jobs; autopilot level 1 sends first letters and reminders only when the app's pause rule allows (no answer or notice waiting for review). Level 2 is out of scope and off by default.
- **Acceptance:** Tests for the pause rule; credentials failure pauses the person and raises a critical event.

### P2-2. Delegates, export and delete

- **Labels:** `phase-2`, `server`, `web`
- **Do:** Sharing with view or manage rights, export, delete a person with confirmation and a tombstone event.

### P2-3. Admin health page, backup and restore

- **Labels:** `phase-2`, `server`, `docs`
- **Do:** Queue depth, last successful run per person without content, failed jobs, upstream version, pending migrations; documented backup and restore with a restore test.
- **Acceptance:** A restore on a clean machine yields identical dashboards.

### P2-4. Upstream upgrade automation

- **Labels:** `phase-2`, `adapter`
- **Do:** The daily job and pull request described in [../upstream/versioning.md](../upstream/versioning.md), snapshot before the first job on a new version, dry run and health check.

### P2-5. Email notifications and weekly digest

- **Labels:** `phase-2`, `server`

## Repository tasks

### R-1. CI additions

- **Labels:** `docs`, `security`, `ready`
- **Do:** Add a leak scan (real emails, phone numbers, keys), an egress check for tests, a dependency audit, and Playwright smoke tests when the UI exists.

### R-2. Create labels, project board and issues

- **Labels:** `needs-owner`
- **Do:** Create the labels from [workflow.md](workflow.md), a project board, and the issues in this file. Needs write access to the repository and the owner's go-ahead.
