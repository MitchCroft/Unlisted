# Testing guide

The principles are in [../design.md](../design.md), Testing strategy. This is the practical version.

## Rules

1. **Failing test first.** For every new behaviour and every bug, write the test, run it, and confirm it fails for the stated reason (an assertion about behaviour, not an import error) before writing the implementation. For a bug found in real use, the first commit is the failing test.
2. **Everything that can be tested is tested.** A pull request that adds logic without a test needs a stated reason.
3. **Recorded behaviour, not invented behaviour.** Upstream's real behaviour is captured in `fixtures/` and in characterization tests. Fakes for the outside world copy what was observed.
4. **No real targets.** Tests never use real mailboxes, brokers, identity providers or the live broker registry. Use `example.org` addresses and synthetic people.
5. **Requirement markers.** Every `describe` block starts with a bracketed marker naming what it covers, for example `[isolation-rule-2]`, `[status-mapping]`, `[encryption-at-rest]`. Use the section or rule names from the design doc, so a failure report reads "isolation-rule-2 failed", not a wall of stack traces.

## Tools

| Layer                  | Tool                                                                                                | Where                                                                      |
| ---------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Unit                   | Vitest                                                                                              | `*.test.ts` beside the code                                                |
| Component (UI)         | Vitest, jsdom, Testing Library                                                                      | `apps/web/src/*.test.tsx`                                                  |
| Adapter contract       | Vitest against a temporary `FDB_HOME` and the pinned upstream                                       | `packages/upstream-adapter` (planned, needs the pinned upstream installed) |
| Provider contract      | One shared suite per port, run against each implementation                                          | Beside the port in `packages/testing` (planned)                            |
| Integration            | Server, worker, database and adapter with a test SMTP/IMAP server, mock OIDC provider and fake ntfy | `apps/server` (planned)                                                    |
| Isolation and security | Matrix generated from the route list; fails if a route is missing                                   | `apps/server` (planned)                                                    |
| End-to-end UI          | Playwright, phone-sized screen                                                                      | `apps/web` (planned)                                                       |
| Replay                 | Reply corpus and letter snapshots                                                                   | `fixtures/reply-corpus` and `packages/upstream-adapter` (planned)          |

## Commands

```
npm test              run every test once
npm run test:watch    run tests as files change
npm run typecheck     type-check every package
npm run lint          lint everything
npm run check         typecheck, lint, format check and test (what CI runs)
```

## Fakes

Shared fakes live in `packages/testing`. Add a new fake there rather than in a single package's tests, so every agent reuses it. A fake's header comment says how it was derived (which real behaviour it copies).

## Leak check

Tests must not contain real email addresses, phone numbers, keys or passwords. A scan for these is part of CI (planned issue). Test fixtures from upstream use made-up people.
