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
| Adapter contract       | Vitest against a temporary `FDB_HOME` and the pinned upstream                                       | `live-upstream.test.ts` in `packages/upstream-adapter` (more tests coming) |
| Provider contract      | One shared suite per port, run against each implementation                                          | Beside the port in `packages/testing` (planned)                            |
| Integration            | Server, worker, database and adapter with a test SMTP/IMAP server, mock OIDC provider and fake ntfy | `apps/server` (planned)                                                    |
| Isolation and security | Start-up gate: every route declares its access. Matrix from the route list (planned)                | `apps/server/src/http/access`, `http/isolation` (planned)                  |
| End-to-end UI          | Playwright, phone-sized screen                                                                      | `apps/web` (planned)                                                       |
| Replay                 | Reply corpus; letter snapshots (planned)                                                            | `fixtures/reply-corpus` and `packages/upstream-adapter/src/reply-corpus`   |

## Commands

```
npm test                          run every test once
npm run test:watch                run tests as files change
npm run typecheck                 type-check every package
npm run lint                      lint everything
npm run format:check              check formatting (npm run format fixes it)
npm run check                     typecheck, lint, format check and test
npm run build -w @unlisted/web    build the web app (CI runs this too)
```

`npm run check` can pass while CI fails, because CI does more. The `check` job in `.github/workflows/ci.yml` runs these steps in order:

1. **Install:** `npm ci`.
2. **Static checks:** `npm run typecheck`, `npm run lint` and `npm run format:check`.
3. **Build the web app:** `npm run build -w @unlisted/web`.
4. **Test on real Postgres:** runs `packages/db/src/postgres-server.test.ts` against a real server for each Postgres version the job starts, and fails if any of its tests is skipped. Everywhere else, including step 6, these tests are skipped unless `UNLISTED_TEST_POSTGRES_URL` is set; the file's header shows how to run them.
5. **Install the pinned upstream release:** the exact file named in `upstream.lock.json`.
6. **Test without a network:** runs `npm test` with no network and an almost entirely read-only disk (`.github/scripts/without-network.sh`). This includes the live upstream tests, which are skipped on your machine unless `UNLISTED_UPSTREAM_DIR` is set; [../upstream/versioning.md](../upstream/versioning.md) shows how to run them.

## Vitest 5 and jest-dom 8

What the current versions change about writing tests here:

- **Await every asynchronous assertion.** `expect(promise).resolves` or `.rejects` without `await` now fails the test instead of printing a warning.
- **Mocks start each test with an empty call history** (`clearMocks` is on by default). Calls made in a setup file, at module level or in `beforeAll` are gone by the time a test asserts on them. Implementations are kept.
- **`vi.mock`, `vi.unmock` and `vi.hoisted` go at the top level of the file.** Inside a `describe` or a test they throw. Prefer a fake from `packages/testing` to a module mock anyway.
- **Use a `function` or a `class`, not an arrow function, to mock something called with `new`.**
- **Test options come second:** `it('name', { timeout: 1000 }, () => {})`, not last. A bare timeout number may still be last.
- **`toThrow('')` matches any message.** Name the message you expect.
- **Filter across suite and test names with `>`:** `npx vitest run -t 'mapStatus > maps'`, as the report prints it. The pattern is a regular expression, so escape the brackets of a requirement marker.
- **A config file with a `test` block imports `defineConfig` from `vitest/config`,** not from `vite`, which does not know the `test` key. This includes `apps/web/vite.config.ts`.
- **jest-dom matchers are registered once,** by `import '@testing-library/jest-dom/vitest'` in `apps/web/src/test-setup.ts`. That import also supplies their types, and jest-dom 8 only supports Vitest 5, so raise the two together.
- **Use a current Node 22** (`.nvmrc` picks the newest). `jsdom` 29 needs 22.13 or newer and ESLint's dependencies need 22.18. `jsdom` 30 and later need 22.22.2, which is why it stays at 29.

## Fakes

Shared fakes live in `packages/testing`. Add a new fake there rather than in a single package's tests, so every agent reuses it. A fake's header comment says how it was derived (which real behaviour it copies).

## Leak check

Tests must not contain real email addresses, phone numbers, keys or passwords. A scan for these is part of CI (planned issue). Test fixtures from upstream use made-up people.
