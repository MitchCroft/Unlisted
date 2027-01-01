# Implementation structure

How the design in [../design.md](../design.md) maps onto this repository. Agents: read this after the design doc and before choosing where code goes.

## Layout

```
apps/
  server/            Fastify HTTP API, worker loop, composition root (src/compose.ts, src/main.ts)
  web/               React (Vite) single-page app
packages/
  core/              Pure domain: ids, ports (interfaces), access check, status mapping, events, mail settings and presets, codes for problems. No I/O.
  upstream-adapter/  The ONLY code that knows upstream: environment, subprocess, MCP calls, state.json reading
  db/                Database: Drizzle schema and migrations for SQLite and Postgres, backup before migrating, repositories
  jobs/              Upstream jobs: the folder of each person, the queue and the runner
  auth-local/        Hashing of passwords, random tokens, and marks for known browsers
  auth-oidc/         Signing in through a service that speaks OpenID Connect
  testing/           Fakes and test helpers shared by every package (fake clock, fake gateway, recording logger)
  repo-automation/   Repository housekeeping run by GitHub Actions (marks issues ready when their dependencies close, and reads the daily dependency audit), and checks of the whole repository that run as tests; depends on nothing else
docs/                Design, research, architecture, agent workflow
fixtures/            Recorded upstream states and the reply corpus (real behaviour, not invented)
tools/reference-lab/ Python scripts from the research, kept as a reference for the TypeScript test helpers
.github/             Issue and pull request templates, CI
```

Planned addition, its own issue: `packages/notify-ntfy`. A new package follows the same rules as the existing ones.

## Dependency rules (enforced by lint)

```
apps/web ──► core
apps/server ──► core, upstream-adapter, (db, auth-*, notify-*, jobs)
upstream-adapter ──► core
db ──► core
jobs ──► core
testing ──► core (types, and the errors that fakes throw)
core ──► nothing
```

- `packages/core` is pure. It may not import Node built-ins, Fastify, React or the database. A rule in `eslint.config.js` fails the build if it does. Anything that touches the outside world is a **port** (an interface in `core/src/ports`) with an implementation elsewhere.
- Only `packages/upstream-adapter` may start subprocesses or mention upstream's commands, environment variables or `state.json` shape. Tests elsewhere may start this repository's own code as a separate process, but no other program.
- Every process that runs upstream starts through `src/sandbox/launcher.py`, which limits what it can do ([decision 0009](decisions/0009-job-sandbox.md)). So in the adapter, too, only a short list of files in `eslint.config.js` may start a process: `mcp/json-rpc-process.ts` for jobs, `sandbox/run-to-end.ts` for everything else, and a few tests and helpers.
- `packages/db` does not depend on `packages/jobs`. Only its tests import from there, by path: the runner, for a queue that several runners share, and the folders, for people on a real disk. In the same way one test looks for passwords in the files of a database with the real hashing of `packages/auth-local`, and its tests read the recorded upstream states with the reader of `packages/upstream-adapter`, and one test of `packages/jobs` uses the gateway from there.
- Only `apps/server/src/compose.ts` (and `main.ts`) may choose concrete implementations. See [dependency-injection.md](dependency-injection.md).

## Ports (interfaces in `packages/core/src/ports`)

| Port                   | Purpose                                                     | Real implementation                                               | Test double                 |
| ---------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------- |
| `Clock`                | Current time                                                | `SystemClock` (server)                                            | `FakeClock`                 |
| `Logger`               | Scrubbed structured logs                                    | Console JSON logger (server)                                      | `RecordingLogger`           |
| `IdGenerator`          | New random ids; person folder names come only from here     | `RandomUuidGenerator`                                             | `SequentialIdGenerator`     |
| `SecretBox`            | Seal and open stored credentials                            | `AesGcmSecretBox` (AES-256-GCM)                                   | Real class with a fixed key |
| `AccessRepository`     | Who owns a person, who has a grant                          | `SqliteAccessRepository`, `PostgresAccessRepository` (db)         | `FakeAccessRepository`      |
| `CredentialRepository` | Mailboxes, and the sealed secrets of mailboxes and channels | `SqliteCredentialRepository`, `PostgresCredentialRepository` (db) | `FakeCredentialRepository`  |
| `JobRepository`        | The job queue, with one running job per person              | `SqliteJobRepository`, `PostgresJobRepository` (db)               | `FakeJobRepository`         |
| `RequestRepository`    | Requests and letters that the app shows of each person      | `SqliteRequestRepository`, `PostgresRequestRepository` (db)       | `FakeRequestRepository`     |
| `ReplyRepository`      | Replies of companies, and which mails were looked at        | `SqliteReplyRepository`, `PostgresReplyRepository` (db)           | `FakeReplyRepository`       |
| `SendingRepository`    | Approvals, what came of each letter, letters in doubt       | `SqliteSendingRepository`, `PostgresSendingRepository` (db)       | `FakeSendingRepository`     |
| `TextHash`             | Fingerprint of what was shown                               | `NodeTextHash` (server)                                           | `testHash`                  |
| `AuditRepository`      | Who did what, and when: add, read and remove old entries    | `SqliteAuditRepository`, `PostgresAuditRepository` (db)           | `FakeAuditRepository`       |
| `OpenJobs`             | Whether a job of a person waits or runs                     | `createOpenJobs` (db)                                             | `FakeOpenJobs`              |
| `UpstreamRuns`         | Told of each call of upstream, and can refuse it            | `RunRecords` (core)                                               | `RecordingRuns`             |
| `Timers`               | Waits that do not depend on the time of day                 | `NodeTimers` (jobs)                                               | `FakeTimers`                |
| `PersonFolders`        | Make and open a person's upstream folder                    | `DiskPersonFolders` (jobs)                                        | `FakePersonFolders`         |
| `KnownPeople`          | Whose folder was made: asked and recorded by person folders | `SqliteKnownPeople`, `PostgresKnownPeople` (db)                   | `FakeKnownPeople`           |
| `PersonRepository`     | People with their details, settings and consents            | `SqlitePersonRepository`, `PostgresPersonRepository` (db)         | `FakePersonRepository`      |
| `UpstreamGateway`      | Run upstream for a person, and read what it recorded        | `SubprocessUpstreamGateway`                                       | `FakeUpstreamGateway`       |
| `MailCheck`            | Ask a mail server whether it takes letters from a person    | `SubprocessMailCheck` (upstream-adapter)                          | `FakeMailCheck`             |
| `AuthProvider`         | Login method: a password, or a sign-in service              | `PasswordSignIn` (core); the service is planned (#158)            | Planned fake IdP            |
| `AccountRepository`    | Accounts, their passwords, and that an admin is left        | `SqliteAccountRepository`, `PostgresAccountRepository` (db)       | `FakeAccountRepository`     |
| `SessionRepository`    | Who is signed in                                            | `SqliteSessionRepository`, `PostgresSessionRepository` (db)       | `FakeSessionRepository`     |
| `PasswordHasher`       | Hash a password, and check one                              | `Argon2PasswordHasher` (auth-local)                               | `FakePasswordHasher`        |
| `TokenGenerator`       | Random tokens, and the hash that is stored                  | `RandomTokenGenerator` (auth-local)                               | `FakeTokenGenerator`        |
| `KnownBrowsers`        | Mark a browser in which somebody has signed in              | `SignedKnownBrowsers` (auth-local)                                | `FakeKnownBrowsers`         |
| `ServiceAuthProvider`  | Begin a login at a sign-in service, and say who came back   | `OidcSignIn` (auth-oidc)                                          | `FakeServiceAuthProvider`   |
| `NameLookup`           | Every address of the name of a machine                      | `SystemNameLookup` (server)                                       | `FakeNameLookup`            |
| `AllowedMailServers`   | Mail servers that an admin allowed, by name, port and use   | `SqliteAllowedMailServers`, `PostgresAllowedMailServers` (db)     | `FakeAllowedMailServers`    |
| `EventRepository`      | Events, and who was told of them                            | `SqliteEventRepository`, `PostgresEventRepository` (db)           | `FakeEventRepository`       |
| `ChannelRepository`    | Where the messages of an account go outside the app         | `SqliteChannelRepository`, `PostgresChannelRepository` (db)       | `FakeChannelRepository`     |
| `NotifyChannel`        | One way out of the app: ntfy, later others                  | Planned (#76)                                                     | `FakeNotifyChannel`         |

Mail transports are not a separate port in version 1: the adapter only assembles the environment variables upstream needs (see `buildJobEnvironment`). A delivery-by-the-app transport is a later extension.

## What exists already

- `core`: branded ids, ports, `AccessService.authorise` (isolation rule 2), `mapStatus` (the state-mapping table, with `unmapped` for a state nobody has placed yet), event kinds and severities.
- `core/src/mail`: `checkMailSettings`, `checkMailPassword` (kept apart, because the password is), and the mail presets as plain data (`preset-data.ts`). They are in `core` because the browser needs them too. `MailServerCheck` decides whether the app may connect to a mail server, and `MailServersForAdmins` is the list of those that an admin allowed.
- `upstream-adapter`: `buildJobEnvironment` (isolation rule 5), the supported-version list, the read-only `state.json` reader (`src/state`), the client that runs upstream's MCP server for one job (`src/mcp`), the sandbox that each job runs in (`src/sandbox`), the check that asks a mail server before the first letter of a send (`src/mail-check`, [decision 0014](decisions/0014-ask-the-mail-server-first.md)), the reading of the text of replies (`src/reply-text`, [decision 0022](decisions/0022-text-of-replies.md)), what runs the scripts of these two and first asks whether their mail server may be used (`src/mail-program`), and the gateway (`src/gateway`, one file per method, `chosen-companies.ts` for who may get a first letter, and `send-watch.ts`, which ends a send between two letters). `src/gateway/record-copy.ts` is the only place where the app touches upstream's record: it goes back to the one from before a mailbox check that has left one that cannot be used ([decision 0016](decisions/0016-record-put-back.md)).
- `server`: configuration with `_FILE` secrets, `AesGcmSecretBox`, `compose`, `buildApp` with `/healthz`, the built web app (`src/web`), and `startServer`, which opens the database, says what limits the jobs on this system (`src/job-isolation`, also as a command), sets up the folders of the people, listens, starts the jobs and stops cleanly. `src/worker` has the handlers of the jobs (`job-handlers.ts` for `prepare` and `update_profile`; `compose.ts` adds `send_approved`, `act` and `test_mailbox`), `Worker`, which sees to what has to be there before the first job, `JobStarts`, through which every request starts a job except for the test of a mailbox, `withoutReadingMail`, which takes what looks into a mailbox out of the gateway, and `onlyWriting`, which also takes out everything that sends, sets aside or marks, for the handlers that only write. #183 adds the kind that reads. `src/people` has the routes for people, places and consent: `PersonAnswers` chooses what the pages get to know about a person, `KnownPlaces` has the places of the pinned upstream version, and `DetailsHandOver` starts the job that brings saved details into the folder. `src/auth` has the routes to sign in and out and to make the first admin, the cookies, and who asks by the session in them (`SessionActorSource`); `src/http/access` also refuses requests that another website makes, `src/http/isolation` has the matrix that asks every route as everybody (only tests, [testing.md](testing.md#a-new-route)), and `src/http/security-headers.ts` has the headers of every answer (HSTS is left to the reverse proxy; [decision 0021](decisions/0021-signing-in-over-http.md)). `main.ts` also logs an error that nothing caught, and ends the process.
- **The container:** `Dockerfile`, `docker-compose.yml` with two files that are added to it, and `docker/smoke-test.sh`, which tries them ([decision 0025](decisions/0025-image-and-compose-files.md)). In the server, `src/data-folder` refuses to start when the data would be lost with the container, `src/job-isolation/check-key-is-closed.ts` when a job could read the key there, and `src/health-check.ts` is what Docker asks.
- `web`: the shared parts of the look in `src/ui`, a page for developers that shows them (`parts.html`, `src/showcase`, not in the build for users), the pages to sign in and to make the first admin in `src/auth` ([decision 0021](decisions/0021-signing-in-over-http.md#what-the-pages-do)), the frame around every screen in `src/navigation`, the set-up in `src/onboarding`, with a folder for each part (`about` holds the first two, which are one form), the overview of a person and the list of companies in `src/dashboard`, one request with its history and the recent jobs in `src/request`, the page to check letters, send them and see what came of them in `src/review` (one page, because the same letters are in all three), the letters that somebody sends from their own mail and those that went in `src/letters`, and days and times in words in `src/time`. `src/server` asks the server for something, and has a pretend server for tests and for two pages for developers: `pretend.html` asks it one thing, and `pretend-app.html` runs the whole app with it (`?new` begins without people, `?slow` waits, `?at=/people/new` opens a page, `?companies=900` gives a person so many requests, `?work=held`, `?work=running` or `?work=no-mailbox` shows how the work can stand, `?mailbox=none` begins the set-up before there is a mailbox, `?mailbox=wrong-password` or another problem lets its tests end that way, `?letters=700` gives so many letters to check, `?ends=partly`, `?ends=stopped` or another name in `made-up-sends.ts` says what a send ends with, `?why=no-mailbox` why nothing can go, `?going=6` shows a send with so many gone, `?written=44` with `?work=running` how many letters there are, `?check=data` or `?check=limits` with `?at=/admin/start-check` a setting that is not right, `?out` begins signed out, `?first` before there is an admin). Neither is in the build for users. **With the real server,** `npm run dev:web` needs `npm run dev:server` on port 3000 with `BASE_URL=http://localhost:5173`, or nobody can sign in. See [how a screen is built](#how-a-screen-is-built).
- `db`: tables for every entity in the design, `openDatabase` (checks the migration history, backs up, migrates) and the access repositories.
- `core/src/people`: `checkProfile` (the details that letters state), `People`, which every request about a person goes through and which asks `AccessService` first, and `NewPersonFolders`, which makes the folders that were missing when the app stopped. The start uses the last one. `People` also writes the audit trail for all of it. The routes are in the server, in `src/people`.
- `server/src/requests`: `RequestAnswers`, which asks who may see the person and then gives the pages the overview, the list, one request with its history, and the last jobs. `request-lines.ts` says what a request asks somebody to do and what is most urgent, for the list and the overview alike. The overview names one reason why nothing goes on: work that is on hold comes first, because nothing else helps before that, and then what is missing in the order in which somebody sets it up. The text of a reply is in none of these answers.
- `core/src/requests`: `RequestReadModel`, which copies upstream's record into the database, and `statusOf`, which gives the status of a stored request at this moment ([decision 0011](decisions/0011-stored-requests.md)). The routes about people count with it what waits for somebody. `UpToDate` rebuilds after each job, and the routes for the requests themselves are in the server, in `src/requests`.
- `server/src/start-check`: `StartCheck`, which says to admins whether the settings are right. It keeps nothing from one look to the next. `startServer` gives it the folders and the `Worker` of the jobs. `server/src/worker/letters-so-far.ts` has how many letters a `prepare` job has written. It is only in memory, and gone once the job is over.
- `core/src/changes`: what a job changed and who is told of it. `AfterJobs` goes around the handlers, inside `RecordCheck`. `UpToDate` brings the list up to date and tells the news, and does later what did not work. `whatHappened` says which events a change makes ([decision 0026](decisions/0026-the-list-and-what-people-are-told.md)). A handler gives what it knows besides in its result: `saveFirst`, `stopped` and `happened`.
- `core/src/replies`: `Replies`, which every request about a stored reply goes through and which asks `AccessService` first, and `ReplyKeeper`, which stores what a look into a mailbox found and deletes what is too old ([decision 0013](decisions/0013-stored-replies.md)). The start calls `ReplyKeeper.removeOld`. The routes are in the server, in `src/replies`: `ReplyAnswers` says what the pages see, and starts "Check now".
- `core/src/reading`: how the last look into a mailbox went, and whether reminders wait for a better one ([decision 0029](decisions/0029-reading-what-companies-answer.md)). `RemindersWait` answers that for writing, approving, sending and the page. `MailboxLooks` is for the route and asks `AccessService` first. `ReadReplies` is the job that looks for replies, `matchTexts` decides which text belongs to which of them, `StoredMailboxesToLookInto` gives it the mailbox, and `UnclearMail` keeps the subjects of other mail in memory. `composeWorker` gives this job alone what reads mail (`onlyReading`, `createReplyReader`). `readingWorld` in `testing` puts it together with fakes.
- `core/src/sending`: what somebody approved, and the rules around it ([decision 0024](decisions/0024-approvals-and-open-questions.md)). `Sendings` is for the routes and asks `AccessService` first. `mayBeSent`, `endOf` and `lettersToday` are for the job. `OpenQuestions` goes around the handlers of all jobs and keeps them from starting while nobody knows whether a letter went. `composeWorker` puts it there. `SendApproved` is the job that sends what was approved, `ActOnLetters` the one that sets letters aside and marks them as sent, and `StoredMailboxes` gives them the mailbox ([decision 0028](decisions/0028-the-job-that-sends.md)). The routes are in `server/src/letters`: `LetterAnswers` says what waits, what became of a send and what went, and `LetterDecisions` passes on what somebody decided. It holds the limits on presses. `sendingWorld` and `sendJob` in `testing` put it together with fakes, and `KillSteps` ends the app at any step.
- `core/src/mailbox`: `Mailboxes`, which every request about a mailbox goes through and which asks `AccessService` first, and `MailboxTests`, the handler of `test_mailbox` ([decision 0027](decisions/0027-connecting-a-mailbox.md)). Only the second one can open a password, and `composeWorker` makes it. The routes are in the server, in `src/mailbox`. `MailboxTests.needsNewConnection` is for #175, #178 and #183, when a job finds that the password does not work any more. A job that uses the mailbox takes its settings from `connectedSettings`, with what it read together with the password. `mailboxWorld` in `testing` puts both together with fakes.
- `core/src/audit`: every action that the audit trail can have, with its details (`AUDIT_ACTIONS`, checked by `checkAuditEntry`), and which entries go when there is a limit (`removableBefore`, [decision 0015](decisions/0015-audit-entries-never-change.md)). `core/src/auth` and `People` write entries, and so will other features (#164, #178, #183). Nothing uses the limit yet: #423 does.
- `core/src/auth`: `Accounts` (who has one, who is an admin, passwords), `PasswordSignIn` with `SignInLimits`, `FailedSignIns`, which counts failures for the audit trail, and `Sessions` ([decision 0017](decisions/0017-passwords-and-sessions.md)). `FirstAdmin` has the one-time code. `ServiceAccounts` in `external` says which account somebody gets who comes through the sign-in service ([decision 0031](decisions/0031-who-gets-in-through-the-service.md)). Its rules are in `decideAccount`, and the port `ServiceAccountRepository` (in `db`, with a fake in `testing`) asks them inside its step. `SignInSetup` in `testing` puts them together with fakes.
- `auth-oidc`: `OidcSignIn`, which begins a login at the service and makes an `ExternalIdentity` of what comes back ([decision 0030](decisions/0030-signing-in-with-a-service.md)). Nothing uses it yet: #164 has the settings and the routes. Tests of a login use `FakeOidcService` in `testing`, and tests of what comes after it `FakeServiceAuthProvider`.
- `core/src/events` and `core/src/notify`: `Events`, with which a job says what happened to a person; `Messages`, which every request about the message centre goes through and which asks `AccessService` first; and `OutsideMessages`, which sends to all channels alike ([decision 0019](decisions/0019-events-and-messages.md)). `messagesSetup` in `testing` puts them together with fakes. The job runner raises `job_failed`. `AfterJobs` and `UpToDate` raise the other events, #76 adds ntfy, and #22 the routes. Until #76 the server uses no `OutsideMessages`, because there is no channel. `OutsideMessages.stop` has to be called before the database is closed.
- `core/src/record-check`: `RecordCheck`, which goes around the handlers of the jobs and the queue, and lets no job start on another copy of a person's folder. The gateway tells its `RunRecords` what each call of upstream left there ([decision 0012](decisions/0012-no-job-on-another-copy.md)). `composeWorker` in the server puts it around the handlers. `core/src/on-hold` has the two parts for admins: `HoldMessages`, which tells them once for each stop, and `PeopleOnHold`, which the page "On hold" goes through (`apps/server/src/on-hold`, `apps/web/src/admin`). They have to use the `RecordCheck` that guards the jobs, so `composeWorker` makes them.
- `core/src/http`: what the server and the screens say to each other: `ROUTES`, `checkShape` and `readError`. See [below](#what-the-server-and-the-screens-say-to-each-other). The routes themselves come with their features.
- `core/src/errors`: `describeError`, which says what the log may know about something that was thrown. The server and the job runner use it too.
- `core/src/jobs`: what a job is, what its handler must do (`JobHandler`), `checkJobArguments`, which keeps text out of job records, and why a job failed (`JOB_FAILURES`), with one sentence for each reason (`whyJobFailed`, [decision 0023](decisions/0023-why-a-job-failed.md)).
- `jobs`: `DiskPersonFolders` (isolation rule 1), `JobQueue` for requests that start a job, and `JobRunner`, which runs the jobs (isolation rule 4) and tells people of those that failed. The server starts the runner. Saving the details of a person starts `update_profile`. The end of the set-up starts `prepare`.
- `testing`: fakes for each existing port, and local SMTP and IMAP servers (`FakeSmtpServer`, `FakeImapServer`) for testing mail without a real mailbox, and the guard that keeps tests from reaching other machines (`src/egress`). Its tests of the server as a process (`src/server-process`) are here because tests in the apps may not start one.
- `repo-automation`: dependency parsing and the issue tracker port behind the "mark unblocked issues ready" workflow; the leak scan and the licence check, which run as tests (`src/checks`); the rules of the dependency audit (`src/audit`), which its workflow runs with Node alone, without installing anything; and which test files GitHub runs side by side (`src/ci`).

## How a screen is built

A screen has a folder of its own in `apps/web/src`, such as `src/onboarding`.

- **Address.** One line in the list in `App.tsx`: the address, the title of the tab, and what it shows. Ids of people are in the address, and personal details never are. Links to a person's pages take the address from `pageOf` in `navigation/people.ts`.
- **Frame.** `<PersonFrame personId current>` puts the menu around the page, and shows "This page does not exist" for anybody whom the account cannot see. The menu gets a line in `navigation/places.ts` when its screen is there, not before. A page that has counted the requests gives them as `known`, so that the menu shows the same numbers. `LeadsTo` in `navigation/leads-to.tsx` is a button to a page of the person, such as `pageOf.mailbox`, which is a part of the set-up. `useAccount()` says who is signed in and has the list of people. Call its `peopleChanged()` after a change that the list shows.
- **Loading.** `const letters = useAnswer(ROUTES.letters, { params })`, then `<WhenLoaded from={letters} what="the letters">{(answer) => ...}</WhenLoaded>` with the words from `texts.ts`. It shows that it waits, and what went wrong with a button to try again. An answer for another question is never shown. `again()` asks for the newest, and the old one stays until it comes. If that fails, the page looks as before, so say it: `again()` gives the failure back, and `save(() => letters.again())` shows it. What somebody typed stays until the newest is there, and goes only then.
- **Something that is going on.** `useLookAgain(isRunning, again)` asks every few seconds until it has ended, and says when that fails.
- **Text of a company.** Show it with `PlainText`, and an address in it as words, never as a link. The words of the removal tool stand under "Details" only.
- **Saving.** `const { save, saving, failure } = useSaving()`, and in it `useServer().send(...)`. It does one thing at a time. Return the failure for `Problem`. Return nothing for a `reason` or for `problems`, and show those yourself: a question, or the error at its field (`withoutFieldName`) with the focus on the first one.
- **A yes.** It counts for the details that somebody saw. `versionOnPage(person)` in `server/based-on.ts` gives the `basedOn` for what the page shows. **Never use a version from an answer for a yes without `versionIfSeen(answer, seen)`**, also not one that came with a refusal or with the answer to a save: somebody else may have changed the details in between. When it gives `undefined`, send no yes, do not put that answer on the page, and say that the details have changed since. A box that is ticked because of an earlier yes is no new yes. A test finds a version that is read anywhere else.
- **Unsaved input.** Keep only what somebody changed, `const shown = changed ?? stored`, so that a newer answer never writes over it. `useUnsaved(changed !== undefined)` asks before it is lost. Never put it into the address, the storage of the browser or the log. If the same person signs in again in another tab, the page stays as it is. Otherwise everything goes, and the page to sign in says that what was not saved is lost.
- **Words and look.** All words are in the `texts.ts` of the folder, and a test finds any other. The look comes from the parts in `src/ui`. A screen has no styles of its own: what is missing becomes a part.
- **Test.** `await openApp('/people/new', pretend)` in `server/pretend/open-app.tsx` opens the whole app at an address with the pretend server. Find things as a person does, by role and name. After a press, `await settled()`. `changes()` has what was sent. See `onboarding/set-up.test.tsx`.

## What the server and the screens say to each other

`packages/core/src/http` has one small file for each area, and `ROUTES` has all of them: the method, the address, who may call it, what goes in, and the type of the answer. The server and the screens both take them from there, so they can be built at the same time and cannot come apart.

**What goes in** is a shape. One definition gives the type, the check (`checkShape`) and the JSON Schema. The server's start-up check needs that schema. A shape says what kind of thing is where and how long it may be. Whether an email address is one is still for `checkProfile`, `checkMailSettings` and `checkMailPassword`, which have words for the person who typed it.

**What comes out** is a type, chosen field by field: never a whole stored record. Times are text. No answer has a field for a password, a token or a key, and the type check fails when one gets there. The value that shows the server that a request comes from the app goes in the header `x-csrf-token` both ways.

**Every no has one form**, `ErrorAnswer`: `statusCode`, `error` and `message`, and where they fit `problemCode`, `problems` (which field, and what is wrong), and `reason` with `details`. A `reason` is for what a screen has to do next, such as asking before texts are deleted. All of them are in `Refusals`. What only the owner of a person may do has `ownerOnly`. The access check does not read that, so the part behind the route has to refuse others.

To add a route in the server:

```ts
addRoute(app, ROUTES.saveChoices, async ({ actor, personId, body, reply }) => {
  const result = await people.changeSettings(actor, personId, body);
  return result.ok ? answerFor(result) : refuse(reply, { statusCode: 409, ... });
});
```

`addRoute` and `refuse` are in `apps/server/src/http/shared-route.ts`. The first one takes everything from `ROUTES`, lets in 16 KB at most (512 KB for a route with `takesLongLists`), and gives the input and the answer their types. It is for those who are signed in. A route for everybody uses `optionsOf`, as those to sign in do. For "there is no such person", throw `withStatus(404)` and say nothing else: the answer is then the same as that of the access check.

In a screen, `Server.send(ROUTES.saveChoices, { params, body })` never throws. It gives the answer, or a `failure` for the part `Problem` and the `error` that the server named.

`PretendServer` takes the place of `fetch` in tests: `new Server({ fetch: pretend.fetch, onWhoChanged })`. It answers from memory with made-up people. `behave` makes it slow, fail, refuse or give no answer, and `world` holds what it knows, which a test may change. It knows only as much of the rules as a screen needs, so a test against it says nothing about the real server. A new route needs an answer there too, or the type check fails.

## Build order

Follow the phases in the design doc. The initial task issues are drafted in [../agents/backlog.md](../agents/backlog.md).

1. **Phase 0 (spike):** settle every "not verified" item in [../research/upstream-findings.md](../research/upstream-findings.md), turn each observed upstream behaviour into a characterization test against recorded fixtures, and implement `SubprocessUpstreamGateway` against the MCP server.
2. **Phase 1 (MVP):** database and migrations, local accounts and first-run wizard, one OIDC provider, people and onboarding, Gmail preset and generic SMTP/IMAP, `prepare`, review and send, dashboard, in-app inbox and ntfy, container image and compose file.
3. **Phase 2:** replies and actions, scheduler and autopilot level 1, email notifications, delegates, export and delete, admin health, backup and restore.
4. **Phase 3:** extensions in any order.

## Module ownership for parallel work

Agents work on separate branches in separate git worktrees. To avoid conflicts, each task names the paths it owns, and an agent does not edit paths owned by another open task. Shared files (`packages/core/src/index.ts`, `apps/server/src/compose.ts`, `package.json`) are the usual conflict points: change them in small commits and rebase often. If two tasks need the same new port, one agent adds the port interface in its own small pull request first.
