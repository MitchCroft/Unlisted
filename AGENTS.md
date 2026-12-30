# Unlisted: instructions for agents

Unlisted is a self-hostable, multi-user web app that wraps the open-source upstream tool [f\*ck_data_brokers](https://github.com/gary23w/f-ck_data_brokers) so non-technical people can send, track and chase data-broker removal requests. It is MIT licensed. This repository holds the design, the research behind it, and the code.

**Status:** research and design are complete; implementation has just started. The scaffold builds, type-checks and passes its tests, but most features do not exist yet.

## Read first, in order

1. [docs/design.md](docs/design.md): the full design. It is the source of truth for requirements.
2. [docs/architecture/implementation-structure.md](docs/architecture/implementation-structure.md): where code goes, dependency rules, ports.
3. [docs/research/upstream-findings.md](docs/research/upstream-findings.md): what was learned by running upstream. **Required before touching `packages/upstream-adapter`.**
4. [docs/agents/workflow.md](docs/agents/workflow.md): how to claim work, branch, test and finish.
5. [docs/architecture/testing.md](docs/architecture/testing.md) and [docs/architecture/dependency-injection.md](docs/architecture/dependency-injection.md).

Everything else is indexed in [docs/README.md](docs/README.md).

## Commands

```
npm install          install everything; needs Node 22.18 or newer (or 24)
npm run check        typecheck, lint, format check and test: run before every push
npm test             tests only
npm run typecheck    type-check all packages
npm run lint         lint
npm run format       format with Prettier
npm run dev:server   run the API (needs BASE_URL, DATA_ROOT and SECRET_KEY set)
npm run dev:web      run the web app
```

## Hard rules

- **Failing test first.** Write the test, watch it fail for the right reason, then implement. Everything that can be tested is tested. Mark each `describe` with a bracketed requirement marker, for example `[isolation-rule-2]`.
- **Dependency injection.** Services take interfaces (ports) through their constructors. Only `apps/server/src/compose.ts` and `main.ts` choose concrete implementations. No `new` of infrastructure inside services, no `process.env` outside configuration, no globals for time or randomness. See [docs/architecture/dependency-injection.md](docs/architecture/dependency-injection.md).
- **`packages/core` is pure.** No Node, framework or database imports. Lint enforces this.
- **Upstream is a black box behind one adapter.** Only `packages/upstream-adapter` may start subprocesses or mention upstream's commands, environment variables or `state.json` shape. Tests elsewhere may start this repository's own code as a separate process, but no other program. Never edit or vendor upstream. The app conforms to how upstream works (for example, upstream sends its whole queue, so review is approve-all-queued).
- **Secrets and personal data.** Mailbox credentials are never stored in plaintext, never logged, and never written to a person's folder; they reach upstream only through the environment of one job. Never commit real names, emails, phone numbers, keys or passwords. Test data is synthetic, with `example.org` addresses.
- **Never send real mail or contact real brokers** from tests, scripts or experiments.
- **The app never says "deleted" on its own authority.** Broker claims are shown as "they say".
- **Strict TypeScript.** Do not weaken `tsconfig.base.json`, lint rules or tests to make a change pass. No `any`, no unchecked non-null assertions.
- **Do not lose information.** If you learn something about upstream, jurisdictions or behaviour, record it in `docs/research/` in the same pull request, with a test. Security weaknesses of upstream or another package are the exception: tell only the owner ([workflow](docs/agents/workflow.md#weak-points-that-a-pull-request-leaves), rule 6).

## Coordination

Work items are GitHub issues in `MitchCroft/Unlisted`, drafted in [docs/agents/backlog.md](docs/agents/backlog.md). Claim one, work in your own git worktree on an `agent/<issue>-<slug>` branch, stay inside the paths the issue owns, and open a small pull request. Details in [docs/agents/workflow.md](docs/agents/workflow.md).

Anything you notice that is not part of your issue goes into a new issue (template "Found during other work"), with a link to what you were doing; do not fix it silently and do not leave it unrecorded. Triage it yourself: simple and obvious fixes get `ready` and can be picked up by any agent; anything with a real choice that affects functionality, operation or security gets `needs-owner`. When you finish, list the issues you unblock in your pull request. Details are in [docs/agents/workflow.md](docs/agents/workflow.md).

Pull request titles become release notes: write them for a reader, add one category label, and never edit `CHANGELOG.md` (see [docs/releases.md](docs/releases.md)).

When something is unclear, check [docs/research/requirements-log.md](docs/research/requirements-log.md) for what the owner asked and decided, then ask the owner rather than guess.
