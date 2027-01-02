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
| Component (UI)         | Vitest, jsdom, Testing Library, and `axe-core` ([below](#accessibility))                            | `apps/web/src/*.test.tsx`                                                  |
| Page with the server   | The page in jsdom asks the real server, with a database of its own                                  | `apps/web/src/auth/with-the-server.test.tsx`                               |
| Adapter contract       | Vitest against a temporary `FDB_HOME` and the pinned upstream                                       | `*live-upstream.test.ts` in `packages/upstream-adapter` (split by subject) |
| Provider contract      | One shared suite per port, run against each implementation                                          | In `packages/testing`, such as `service-sign-in-contract`                  |
| Server as a process    | Vitest starts the entry points of the server in a process of their own, and stops or breaks them    | `packages/testing/src/server-process`                                      |
| Killed while sending   | What the mail server got against what the database says, after an end at each step of a send        | `killed-while-sending.test.ts` and `sending-live-upstream.test.ts` there   |
| Integration            | Server, worker, database and adapter with a test SMTP/IMAP server, mock OIDC provider and fake ntfy | `apps/server` (planned)                                                    |
| Sandbox                | Each attempt with and without the launcher                                                          | `packages/upstream-adapter/src/sandbox`                                    |
| Isolation and security | Start-up gate: every route declares its access. Matrix from the route list ([below](#a-new-route))  | `apps/server/src/http/access` and `http/isolation`                         |
| First journey          | Vitest over HTTP, from the first sign-in to the first answer, with the pinned upstream              | `apps/server/src/journeys`, and `journey-*` in `server-process` as above   |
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

`npm run check` can pass while CI fails, because CI does more. `.github/workflows/ci.yml` runs these jobs side by side, each on a machine of its own and after an `npm ci`:

1. **`static`:** `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run build -w @unlisted/web`, and the test that holds what this workflow has to do (`packages/repo-automation/src/ci/ci-workflow.test.ts`). That one runs in the third job too, so `check` sees it fail whichever single job it no longer waits for. The lint may use up to 6 GB of memory, because it reads the types of every package at once, and Node's usual limit on GitHub's machines (4 GB) is too little for that.
2. **`postgres`:** runs the `postgres-server.test.ts` files of `packages/db` against a real server for each Postgres version the job starts, and fails if any of its tests is skipped. Everywhere else, including the next job, these tests are skipped unless `UNLISTED_TEST_POSTGRES_URL` is set; the header of `packages/db/src/postgres-server.test.ts` shows how to run them. A test that needs a real server belongs in a file with that name.
3. **`tests`, in three parts:** installs the pinned upstream release, the exact file named in `upstream.lock.json`. Then each part runs its own files of `npm test` with no network and an almost entirely read-only disk (`.github/scripts/without-network.sh`). This includes the live upstream tests, which are skipped on your machine unless `UNLISTED_UPSTREAM_DIR` is set; [../upstream/versioning.md](../upstream/versioning.md) shows how to run them. How long a live test may take is in one place, `LIVE_TEST_LIMIT_MS` in `packages/upstream-adapter/src/live-upstream.test-helper.ts`. In a normal run on GitHub, none should need more than half of it, because its machines are sometimes twice as slow.

Then **`check`** passes only if every other job did. One that failed, was skipped or was cancelled makes it fail. The rule on `main` asks for this one alone. It appears on GitHub only once the others have ended.

### The container image

`.github/workflows/image.yml` builds the image and runs `docker/smoke-test.sh`, only when a pull request changes what the image is made of or how it starts. It is not part of `check`. The script takes its commands out of `docs/install.md`, so a change there is tried too. To run it here: `docker/smoke-test.sh`, with Docker, `curl`, `jq` and `openssl`. What can be told by reading the files is in `packages/repo-automation/src/image/image.test.ts`, which runs for every pull request.

### Which part a test file runs in

`packages/repo-automation/src/ci/test-parts.ts` has a short list of the slow files for each part. Every other file, also a new one, runs in the last part, so there is nothing to do for most tests. A test there holds that each file runs in exactly one part.

- **To run one part here:** `npm test -- --shard=2/3`.
- **When one part takes much longer than the others,** look in its log for the files that take the most time, and move one to a part that has room. The machine runs several files at once, so a part takes about as long as its files together, divided by that number, but never less than its longest file.
- **A file that takes more than about two minutes** is better split by subject, because a file cannot be shared out. Move the tests as they are, keep the name of the `describe`, and put what they share into a `*.test-helper.ts`, as `packages/upstream-adapter/src/gateway/live-gateway.test-helper.ts` does. A new part of the suite for every gateway (`GATEWAY_CONTRACT`) needs a `contract-<part>-live-upstream.test.ts` there, and a test holds that.
- **A new test file that takes more than about 15 seconds** gets a place on the list of the part that ends first. When one on no list takes more than a minute, the run on GitHub shows a notice that names it, and still passes.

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

## The sandbox

A launcher limits what a job of upstream can use ([decision 0009](decisions/0009-job-sandbox.md)). Its tests are in `packages/upstream-adapter/src/sandbox`.

**They need Linux with glibc, and Python 3.** The limits on files need Landlock (Linux 5.13 or newer, switched on), and those on network ports need Linux 6.7. What your machine cannot do is skipped, and a line that starts with `SKIPPED:` says what and why. In GitHub Actions the tests fail instead. A launcher that does not work for any other reason always fails.

- **A refusal proves nothing by itself.** `attempts.test-helper.py` tries what a job needs and what it must not be able to do. It runs once on its own and then through the launcher. In GitHub Actions every attempt has to succeed on its own; elsewhere a line names the ones that did not. To add an attempt, add a function there: no other list has to change. If GitHub's machine refuses it to everybody, name it in `REFUSED_TO_ALL_IN_CI` in `launcher.test.ts`, with the reason.
- **Attempts are safe on your machine.** They touch only files that the test made and `neighbour.test-helper.py`, a second program that the test starts. Where an attempt reaches every process, it uses signal 0, which only asks.
- **Every refused call is on two lists**, the launcher's and `REFUSED_CALLS` in `launcher.test.ts`. A test compares them and has the kernel refuse each call, so that one which gets lost is noticed.
- **The file rules must hold with every version of Landlock.** The attempts run with each older version that this kernel can stand in for, and a test compares the files beside the job's folder before and after.
- **Other kernels are pretended.** `kernel.test-helper.py` starts a program for which the kernel seems to lack something, to have an older Landlock, or to say "done" and do nothing. A new check in the launcher gets a test like that, which also shows that the job has not run.
- **Two jobs at the same time** are in `src/mcp/sandboxed-jobs.test.ts`, with a made-up package in the place of upstream. Each tries to reach the other, the app, its key and its database, with and without the launcher.
- **What upstream itself needs** is shown by the live tests. They start it through the launcher, in the strict form, where a refusal ends the job. If a new release ends with `SIGSYS`, it tries something that a job may not do: find out what, before anything is allowed.
- **Only the files listed in `eslint.config.js` may start a process** in `packages/upstream-adapter`, tests included. To run upstream in a test, use `installUpstream` and `Person` in `src/person.test-helper.ts`: they go through the launcher. What these files start has to come from `sandboxedCommand`. `anyCommand` in `src/sandbox/any-command.test-helper.ts` makes another command for a test, and `subprocess-imports.test.ts` has a list of the files that may use it. `installUpstream` can run Python before upstream, to stand in for a full disk or another clock, and `ask` runs a few lines that import the package.

## Accessibility

Each test of the web app that draws something is looked at once it is over, by [`axe-core`](https://github.com/dequelabs/axe-core). It finds mistakes that people with a screen reader or without a mouse would stumble over, and the test fails with the element, the rule and what to do. `apps/web/src/test-setup.ts` does this, so **a new test needs nothing for it**. Draw the page in each state that matters, and let the test end there.

- **It looks at the page as it is at the end of the test.** For a state in between, or a phone when a hook sets the width back, use `expect(await mistakes()).toEqual([])` with `mistakes` from `apps/web/src/accessibility/mistakes.test-helper.ts`, as `showcase.test.tsx` does. The same page is looked at once in each file.
- **Two pages in one test** count as one page with two of everything. Call `unmount()` on the first.
- **What it finds:** a field, button or link without a name, or with another name than it shows; a role that does not exist or that the element cannot have; something that points to an id that is not there; lists and tables that are put together wrongly; headings that leave out a level; a page without a main area or first heading; areas with the same name.
- **What it cannot find:** jsdom draws nothing and has no styles. So it knows no colours (`colours.test.ts` computes their contrast), no sizes, such as of what has to be pressed, and not what is covered, cut off or hidden by a style. The order of the focus, the keys and whether the words make sense need a test of their own, or somebody who tries it. What axe marks as "needs review" does not fail a test.
- **Rules that are off** stand in `mistakes.test-helper.ts` by name, each with its reason. A few are about a whole page, and are off only for the files listed in `DRAW_PARTS`, which draw a part of one. Add a file there when it does that too. Never switch off a rule because it finds something: repair it, or open an issue when it needs a choice.
- **The menu is in every page twice,** for a wide window and for a phone, and the styles show one of them. The look hides the other. A new part that the styles alone hide needs a place in `MENUS` there.

## Fakes

Shared fakes live in `packages/testing`. Add a new fake there rather than in a single package's tests, so every agent reuses it. A fake's header comment says how it was derived (which real behaviour it copies).

## A new route

Every route of the server has an entry in `apps/server/src/http/isolation/entries.test-helper.ts`. `matrix.test.ts` compares that list with the routes that the real server says it has, and fails with the name of each one that is missing. An entry says who may use the route, and gives a request that works:

```ts
'GET /api/people': { who: 'each-their-own' },
'PUT /api/people/:personId/choices': { who: 'manage', body: { displayName: 'Zoe' } },
```

The matrix sends that request about Ann as everybody who can be different: somebody who is not signed in, Ann, a helper with each choice of right and permissions, Ben, who has nothing to do with her, and an admin with whom she is not shared. They sign in for real, on a real SQLite database, and all of them are signed in when the first request comes. For each it checks the status, that a refusal and a request for reading change no row and no file, that nothing of somebody else is in the answer or was changed, and that a refusal is exactly the same when the thing does not exist.

Ann also asks with the ids of Ben's things, which must not be found under her. If a request names several things, each is swapped alone, and then all of them together, so that one check does not hide that another is missing. A helper does the same with the ids of Cleo, a second person of Ann's who is shared with nobody.

- **`who`** is one of the words that `Who` in `check-route.test-helper.ts` explains. Write what is meant, and not what the route declares: the test is there to compare the two. A part of a route that only the owner may use is `'owner'`, also when the route itself asks for `manage`.
- **The names in the address** (`:personId`, `:ref`, `:replyId` and so on) are filled in with what is Ann's. A body that names such a thing is a function: `body: ({ replyId }) => ({ replyId })`.
- **Something that the app did not store before,** or a new name in an address, has to be there for Ann, Cleo and Ben: `stored.test-helper.ts` says how. The matrix finds what is somebody's by their ids and by a mark in every text. When an answer to Ann has nothing of hers in it, the test says so, because then it could not notice a leak either.
- **`answer`** is for a request that cannot succeed here, and `showsNothing` says why an answer about a person rightly has nothing of theirs in it. `changesNothing` says the same about a request that works and changes nothing, although it is not for reading. `endsWaitingJobs` says why an admin rightly ends the jobs that the account in the address asked for and that wait. `newPasswordOfAnn` says why whoever has a link rightly sets her password. Every other change of what they cannot see still fails.
- **`before`** changes what is stored for one route only, when its request works in no other state. An open question about a letter is one: with it, nothing else can be sent.
- **A new right or permission** does not compile until it stands in `callers.test-helper.ts`, and then has helpers of its own.

`notices.test.ts` shows on routes of its own that the matrix notices each kind of mistake. If you find one that it misses, add it there first. It does not see how long an answer takes, and it looks only for whole ids and marks: a count over other people's data would pass.

## Leak check

Nothing in the repository may hold real email addresses, phone numbers, keys or passwords. `npm test` scans every file (`packages/repo-automation/src/checks/leak-scan.ts`) and fails with the file, the line and the kind of thing it found. It never shows the value, because CI logs are public. **If it finds something real that was already pushed, tell the owner. Deleting it in a new commit does not take it out of the history.**

| Kind                  | What to write instead                                                                                                 |
| --------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `email-address`       | An address at `example.org`, `example.com` or `example.net`, or at a name ending in `.example`, `.test` or `.invalid` |
| `phone-number`        | A number reserved for fiction: `+61 2 5550 1234`, `0491 570 156`, `+44 1632 960123` or `+1 212 555 0123`              |
| `private-key`         | A key made while the test runs                                                                                        |
| `access-token`        | Join it from parts in the test, as `leak-scan.test.ts` does                                                           |
| `cannot-be-scanned`   | A text file saved as UTF-8. This is a file that is not text, such as a database or a PDF: make it while the test runs |
| `host-without-domain` | In recorded texts only: `example.org` in place of an IP address or a machine's name                                   |
| `outside-link`        | In recorded texts only: a link to `example.org`                                                                       |
| `link-token`          | In recorded texts only: the link without its token                                                                    |

Recorded texts are the JSON files in `fixtures/reply-corpus` and `fixtures/upstream-states`, where real data is most likely to slip in. There, any eight digits that are not a date also count as a phone number. A recorded state may repeat the addresses in its own `brokers` list, which holds published company addresses.

**Known access tokens:** GitHub, AWS key ids, Slack, Google, npm, Anthropic, ntfy, SendGrid, Mailgun, Mailchimp, Brevo, Resend and MailerSend. Tokens of any other service pass. Postmark's do too, because they look like any other UUID.

**A false alarm, or a value that has to stay:** first see whether the text can be written another way, for example long numbers with `_` or commas. Otherwise add an entry to `leak-scan-allowed.ts`: the file, the kind, that one value joined from parts, and the reason. For a private key or a file that cannot be scanned, the value is a SHA-256 hash, as the comment on `AllowedValue` says. A private key without its end line cannot be allowed. Review looks at each entry, and one that no longer matches anything fails the test. If a kind is often wrong, open an issue about the rule.

**What it cannot see:**

- names, street addresses, dates of birth, passwords, and tokens of services not listed above;
- a value that is encoded, or split over several strings or lines;
- anything inside an image or a font;
- outside the recorded texts, short or local phone numbers, numbers in links, and a phone number that reads like a list of sizes, such as `250 500 1000` (a field called phone, mobile or fax finds it all the same);
- in recorded texts, a web address without `http` in front (the reply corpus has its own test for those);
- files in `node_modules`, `dist` and `coverage`, even if they were committed by force;
- on your machine, what `.gitignore` keeps out, such as `.env` and `data/`. On GitHub it reads those too, because there they can only have been committed.

## Licence check

`npm test` reads the licence of every package in `package-lock.json` (`packages/repo-automation/src/checks/dependency-licences.ts`) and fails on one that is not on its list, or that states none. A package used only in development may have an exception with a reason in the same file; one that the app runs with may not. Ask the owner before adding a licence or an exception. It believes what each package says about itself, and what the lock file says about which ones are only for development. A package that the web app ships belongs under `dependencies`.

## No connections to other machines

Every package's Vitest config names `packages/testing/src/egress/setup.ts`, and a test fails if one does not. It refuses each connection to another machine before the name is looked up, and fails the test that tried, even if the code swallowed the error. Loopback and socket files work as usual, so use a local fake server.

It covers TCP from the thread that runs the test, which includes `fetch` and TLS, and it trusts the name `localhost`. It does **not** cover processes a test starts (upstream's Python, or this repository's own code in a separate process), worker threads, UDP, or a name that is only looked up. In CI those have no way out either, because the tests run without a network (`.github/scripts/without-network.sh`). The steps before that one do have a network, and so does your machine.
