# Unlisted: design doc

Dec 29, 2026 · @Mitch

> **Repository copy.** This file is the source of truth for requirements. It was exported from the research document (titled "Privacy request manager: design doc") and then adapted: the app is named **Unlisted**, the stack is TypeScript (see [Stack](#stack-decided) and [architecture/decisions](architecture/decisions)), and the two diagrams are in [diagrams.md](diagrams.md). Where this file and an architecture decision record disagree, the decision record is newer. The detailed upstream evidence is in [research/upstream-findings.md](research/upstream-findings.md); the owner's requests and decisions are in [research/requirements-log.md](research/requirements-log.md). Fix this file in the same pull request as any change that makes it wrong.

## Summary and goals

The app is a self-hostable, multi-user web front end around the open-source upstream tool [f\*ck\_data\_brokers](https://github.com/gary23w/f-ck_data_brokers) (MIT licence). It lets non-technical people send, track and chase data-broker deletion and opt-out requests without using a terminal. Upstream writes the legal letters, supplies the broker list and reads replies. The app adds accounts, onboarding, per-person isolation, review before sending, status tracking and alerts.

The first deployment is one household on a home server. The design must not depend on that setup: anyone should be able to run it with one compose file and no required external service.

### Goals

**The guiding principle:** Unlisted is an interface around upstream. It makes it easier for non-technical people to enter and access the information that upstream uses. Upstream handles the legal and regulatory requirements of the process, and the app adds none of its own unless there is a critical flaw that needs resolving ([decision 0007](architecture/decisions/0007-upstream-handles-legal-requirements.md)).

1. **Usable by non-technical people.** A new user reaches a first batch of drafted letters through a guided wizard, with no terminal and no file editing. Target: under ten minutes, excluding the time to create a mailbox app password.
2. **Isolated data per person.** No person's profile, letters, replies or credentials are readable or writable through another person's session, and no two people can collide on files or state.
3. **Pluggable identity, mail and notifications.** Local accounts, any OIDC provider (with optional auto-creation of users), Gmail by default plus generic SMTP/IMAP, and in-app plus ntfy alerts, with room for more of each.
4. **Review before sending by default.** Letters are drafted, shown to the user, and sent only after approval. Autopilot is an opt-in setting.
5. **Clear status and next actions.** Every request shows where it stands and what, if anything, the user must do.
6. **Upstream stays unmodified.** The app depends on a pinned upstream release and updates through a tested bump, never through a fork with patches.

### Success criteria

- A user created through any supported login method can finish onboarding and approve a first batch of letters unaided.
- Automated tests prove that user A cannot read, change or trigger anything belonging to user B.
- Bumping the pinned upstream version is a single pull request that passes the contract tests or fails clearly.
- With only local accounts and the in-app inbox enabled, the app is fully functional.

## Non-goals and constraints

### Non-goals (version 1)

- **No patched fork of upstream.** Features upstream declined (a browser GUI, unauthenticated mail relay) are built outside it.
- **No CAPTCHA solving, ID submission or link clicking on the user's behalf.** Upstream refuses these deliberately, and the app keeps that behaviour.
- **No collection of extra personal data.** Upstream sends only name, one or more email addresses and city/region/country. It never sends street address, birthday, phone number or ID. The app does not collect these either.
- **No hosted service for the general public.** The target is self-hosters and families. Running it for strangers would make the operator custodian of their mailboxes and personal details.
- **No Gmail API or Microsoft Graph transport in version 1.** Upstream already supports both through an app registration each person makes themselves, which is too hard for non-technical users. An operator-run OAuth flow that hands upstream short-lived access tokens is a later extension.
- **No guarantee of deletion.** Upstream reports what brokers say, and the app must do the same ("they say deleted", never "deleted").
- **No AI-written explanations of replies in version 1.** A local-model feature that explains broker replies is attractive, but it adds privacy risk and scope. Revisit it once the classifier and reply corpus are solid.
- **No user-held encryption keys in version 1.** They would break unattended operation. Encryption at rest uses a server-held master key, and a locked mode is a later option.

### Hard constraints

- **Letters are sent From the profile's own email address.** Upstream builds the From header from the profile email. Only the login name can differ, through `FDB_SMTP_USER`. A person therefore needs a mailbox that may send as that address.
- **Outlook.com, Hotmail and Live mailboxes do not work over SMTP and IMAP.** They accept only Microsoft's own sign-in. Upstream’s only route is Microsoft Graph, where each person registers an app of their own and signs in by device code, so most such users need another address, the manual send page, or an operator-run OAuth flow (see Mail providers).
- **Upstream is a CLI with undocumented state.** It exposes no stable library API. Its MCP server returns JSON for most actions and `status` prints JSON, but per-request detail is available only in `state.json` and in the text of `list`. Per-person data lives in `state.json` under the folder named by `FDB_HOME`.
- **Upstream reads its home folder from the process environment on every call.** The app must therefore run upstream as a separate process per job, with the environment set explicitly. Importing it into a multi-threaded web process would let users collide.
- **Upstream's broker list comes from US registries** (California, Oregon, Texas), plus reviewed reports of brokers on no registry, each marked with the places it applies to. Its legal letters cover many jurisdictions, including Australia, the EU and the UK. For non-US users many US-registered brokers may not be legally bound, so the app should say so. Local brokers ship with upstream (12 restricted to Australia on 28 December: 8 by email and 4 by form) and more arrive when upstream is upgraded. Upstream also has an `add` command for adding a broker by hand, which the app does not use (see Jurisdictions and coverage).
- **Python 3.8 or newer, standard library only** for upstream itself.
- **Upstream guards its own state.** It takes a file lock (`state.lock`) and gives up after ten seconds with a clear message, keeps the previous save as `state.bak`, and refuses to continue from a damaged `state.json`. `FDB_HOME` must be an absolute path with no symbolic links, owned by the running user and not writable by others.
- **Mail settings are set from the CLI, and passwords come from the environment.** `setup --mail` writes `mail.json` (server names, security and user, never a password) into the person’s folder. Passwords and OAuth refresh tokens saved with `--remember` go to the operating system’s password manager, which a container does not have, so the app supplies passwords through environment variables for each job. The MCP server cannot set up mail.
- **Releases are frequent and the version number barely moves.** Each broker-list update is a PyPI post-release (for example `1.0.0.post202612081119`) while the code reports `1.0.0`. Several outside contributors merged changes on 15 and 16 December.

## Users, roles and scenarios

The app has three kinds of actor. An **account** is a login. A **person** is someone whose data is being removed. One account can manage several people.

| Actor | What they can do | What they cannot do |
| --- | --- | --- |
| Admin | Configure login providers, mail presets, notification backends and the pinned upstream version. Create, disable and invite accounts. See aggregate health (job failures, accounts count). | Read other people's letters, replies or mail credentials by default. With a link for a new password they can get into an account, and not unnoticed: see [Trust model](#trust-model). |
| User | Manage their own people: profile, mailbox, review and approve letters, see status, handle actions, set alerts. Share a person with another account. | See or touch any person they do not own or were not granted. |
| Delegate | Access one specific person shared by an owner, with view or manage rights, and with each further permission that the owner gave them. | Anything outside the shared person. |

### Key scenarios

1. **Parent for a child.** One account manages two people, the parent and a child. The child has an email address the parent controls, and each person has a separate profile and mailbox connection.
2. **Non-technical adult.** A relative is invited by the admin, signs in with their existing login, and is led step by step through mailbox setup. They approve the first batch and then switch on autopilot.
3. **First-login user from an identity provider.** A person signs in through OIDC for the first time. The app creates their account automatically if that provider allows it, and starts the onboarding wizard.
4. **Standalone install.** A stranger runs the compose file, creates the admin through the first-run wizard, and adds local-password users. No other service is running.
5. **Broker replies.** A broker answers asking for ID. The user sees a clear card explaining the request, the refusal option and what happens next.
6. **Credential failure.** A mailbox app password is revoked. The user is alerted and the person's jobs pause until they reconnect, instead of failing silently.

## Upstream tool: what is known

Upstream began as a single Python file (`fuck_data_brokers.py`) and is published on PyPI as `fuck-data-brokers`. The code now lives in a package of 38 modules under `src/fuck_data_brokers` (about 9,400 lines, no dependencies, Python 3.8 or newer), and the root file is a launcher. Facts below come from a full clone at commit `e60a35a` (28 Dec 2026, 14:15 UTC). Its 605 tests pass offline in about 40 seconds, and the commands and the MCP server were run in a sandbox against a local mail server, with all other network use blocked and logged. Read closely: `cli`, `storage`, `outbound`, `tracker`, `mcp_server`, `mailsettings` and `vault`. Read in part: `commands`, `person`, `inbound`, `roster`, `records` and `prompts`. Not read: `replies` (its behaviour was tested on sample text), `registry`, `laws` (constants only), `templates`, `regions`, `coverage`, `batch`, `formcheck`, `telecom`, `simplelogin`, `cloudmail`, `gmail` and `mailapi`. States written by upstream versions of 3, 9 and 16 Dec were loaded into the 28 Dec code for an upgrade test. **Everything marked unverified must be checked in the first spike** (see Risks and spike).

### Verified

- **What it does.** It builds a broker list from public registries (California, Oregon, Texas), writes jurisdiction-specific legal letters from the user's profile, sends them through the user's own mailbox or hands them over as drafts, reads replies, classifies them, writes answers, chases silence, and points to the regulator when a broker refuses.
- **Profile.** Name, a first email, optional further emails (comma-separated), city, region, country, a jurisdiction key, and two privacy options: `reply_only` (the first address is new and made only for these requests, so letters give brokers only the other addresses) and `alias_domain` (a catch-all domain of the person’s own, so each broker is written from an address of its own; only the person can set it, through the interactive CLI). On 3 Dec there were 20 jurisdiction keys. By 28 Dec there were 77 and by 30 Dec 80 (counted in the code’s places table), including South Korea, New Zealand, the Philippines, Thailand, Vietnam, the Netherlands, Sweden, France and 19 US states. The 3 Dec keys were (`california`, `us_other`, `quebec`, `canada_other`, `eu`, `uk`, `brazil`, `australia`, `switzerland`, `mexico`, `south_africa`, `japan`, `chile`, `argentina`, `colombia`, `ecuador`, `peru`, `uruguay`, `israel`, `other`).
- **State.** `state.json` inside the folder named by `FDB_HOME` (default `~/.fuck_data_brokers`), written atomically with owner-only permissions, with the previous save kept as `state.bak`. Top-level keys seen: `profile`, `brokers`, `requests`, `skip`, `mail`, `read`, `learned`. Newer keys include `to_read` (replies waiting for the person), `business` and `simplelogin`. Drafts are written to an `outbox` folder as `.eml` files, plus `send.html` and `forms.html`.
- **Request record.** Fields seen: `ref` (like `req-1a2b3c4d`), `broker`, `law`, `state`, `subject`, `body`, `sent_at`, `due_at`, `answers`, `log` (dated lines), and optionally `their_ref`, `sent_ids`, `bounced_to`, `form_previous`, `via`, `draft`, `reminded`, `notice_due`.
- **Request states seen.** `draft`, `form`, `sent`, `acknowledged`, `answered`, `done`, `no_record`, `refused`, `bounced`.
- **Reply classes.** `bounced`, `done`, `click_link`, `wants_id`, `wants_details`, `no_record`, `moved`, `use_form`, `refused`, `received`, `suppressed`, `unclear`. Classification is regular-expression based and is still being corrected by pull requests.
- **Mail configuration** is by environment variable: `FDB_SMTP_HOST`, `FDB_SMTP_PORT` (465 means implicit TLS), `FDB_SMTP_SSL`, `FDB_SMTP_USER` (defaults to the profile email), `FDB_SMTP_PASS` (never stored), `FDB_IMAP_HOST`. Also `FDB_SMTP_SECURITY`, `FDB_IMAP_PORT`, `FDB_IMAP_USER`, `FDB_IMAP_PASS`, `FDB_IMAP_FOLDERS` (comma-separated folders to read; by default INBOX and every folder the server marks as junk) and `FDB_MAIL_CA_FILE` (a custom certificate authority, for example for Proton Mail Bridge). Unencrypted mail is refused. **Every job also gets `FDB_SORT=off`** ([#510](https://github.com/MitchCroft/Unlisted/issues/510)): since the release of 31 December upstream can file replies into a folder of the mailbox, and the app promises only to read. Built-in server presets exist for Gmail, Yahoo and iCloud. Outlook.com, Hotmail and Live are refused over SMTP and IMAP with an explanation.
- **Inbox reading** uses IMAP (or the Graph and Gmail APIs) in read-only mode and matches replies by the request reference, by a domain on the broker's record (its mail address, website or privacy page), or, for nine privacy-request platforms (such as Zendesk and OneTrust), by the reference quoted in the mail. It reads the folders named in `FDB_IMAP_FOLDERS`, and only those, and reports any that do not exist. It checks the provider’s SPF, DKIM and DMARC results, and believes a bounce only if it carries a Message-ID the tool sent or comes from the provider or the broker. It acts only on mail from those domains and platforms that names the request; other mail that names a request, and mail from the broker that names none, is listed for the person.
- **Network use seen:** the California registry CSV and the user's own mail servers or mail APIs. Commands the person runs by hand also contact PyPI (`update`), Have I Been Pwned (`password`, a leak check that sends five characters of a hash) and broker form pages (`checkform`). The app never runs the first two.
- **Deliberate refusals:** it never sends street address, birthday or ID, never clicks links, never gets past CAPTCHAs, and writes to platform entries (social media, shops) only when named explicitly.
- **Maintainer stance.** On 30 November the maintainer declined a browser GUI because the script was meant to stay one small terminal-menu file, and left out a relay-mode feature. By 16 December the code had been split into a package of modules and several outside contributors were merging changes, so the single-file reason no longer holds. A multi-user web mode still looks out of scope, because the same author sells a paid hosted service.
- **More request states.** `id_wall` (their only form demands ID), `suppressed` (opted out, deletion unconfirmed), `form_blocked` (on hold: no email thread to follow up) and `form_followup`. `answer_waiting` is a display state for `answered` with an unsent answer.
- **Saved mail settings and OAuth.** Transports are `smtp`, `graph` (Microsoft Graph) and `gmail` (Gmail API). The API transports need a client ID from an app registration the person makes, sign in by device code (Microsoft) and check that the signed-in mailbox matches the profile email. For unattended use an access token can be supplied in `FDB_GRAPH_ACCESS_TOKEN` or `FDB_GMAIL_ACCESS_TOKEN`.
- **Mail queue and sending.** `send` and `auto --send` send everything in the queue: follow-ups first (answers, final notices, reminders), then first letters up to the limit. The only hold is for brokers an assistant added, which the tool will not send to by itself.
- **Reply text is not stored.** (The app can get it with [a program of its own](architecture/decisions/0022-text-of-replies.md).) Upstream keeps a reply’s class, the Message-IDs it has read and, for replies only the person can judge, a one-line summary (`to_read`, up to 50, shown by `status` as `read_yourself`).
- **Machine-readable interface.** The MCP server (JSON over standard input and output) has 25 tools that return JSON, including `fdb_setup` (non-interactive profile setup), `fdb_status`, `fdb_write_letters`, `fdb_send`, `fdb_check_inbox`, `fdb_read_reply`, `fdb_routine`, `fdb_skip_brokers`, `fdb_mark_sent`, `fdb_form_problem`, `fdb_apps` and `fdb_business`. Each call runs under the file lock. It needs `FDB_SMTP_PASS` for sending and reading, refuses OAuth transports, and has no tool for per-request listings or for setting `alias_domain`.
- **Broker data now includes local brokers.** `more_brokers.json` holds reviewed brokers that are on no registry, each with an evidence link and the places it applies to (`only`). A letter is written only to brokers that apply to the person’s place, or to every place when `only` is absent. A broker flagged `business` (sellers of work contact details) is skipped unless the person turns that class on, and platform entries (`app-*`) are written to only when named with `--match`.
- **First launch.** In a terminal with no `state.json`, upstream plays a short ASCII animation and creates an `intro-seen` file. It makes no network call and is skipped when output is not a terminal, so jobs never see it.
- **Package and releases.** The app is pinned to `1.0.0.post202701012339`. The first release that was studied, `1.0.0.post202612281558`, matches the git head file for file, except `__init__.py`, which carries the stamped version. The bundled data files are identical, and it installs with `pip install fuck-data-brokers==<version>` and no dependencies. PyPI holds 141 post-releases published between 2 and 28 Dec, up to nine in one day. There are no git tags, and `VERSION` stays `1.0.0`. The repository took 208 commits between 16 and 28 Dec. CI runs a type check (basedpyright) and the tests on every push, and publishes on each merge that changes code, plus weekly when the lists change.
- **Setup is not scriptable from the CLI.** `setup` asks questions at a terminal. The MCP tool `fdb_setup` takes the profile as arguments, but it refuses to set `alias_domain` or `own_domain` (an assistant must not choose where replies go) and cannot set mail settings. Those need either a small upstream option or a helper that calls `person.set_profile` inside a subprocess. That worked in the sandbox, but it is an internal function with no stability promise.
- **First-letter consent.** Before the first batch of first letters goes out, upstream wants a yes to this warning: “Some of these companies may not have you yet. This letter gives them your name and email.” The answer is stored as `letters_warning_accepted` in `state.json`. Without it, `letters` waits for typed input (it hung in the sandbox when stdin was not a terminal), `send` and `auto --send` send follow-ups but hold first letters, and MCP `fdb_send` holds them until it is called with `accept_warning` set to yes. A person who has already sent a letter, or marked a form as submitted, counts as having answered. The app should show this warning itself, record the answer with the person's consent (rule 8 of the [integration rules](#integration-rules)), and pass it on through `fdb_send` (SMTP only) or by writing the flag.
- **What `send` and `auto --send` do (tested).** Both send the whole queue at once. In the sandbox, one `auto --send --limit 1` sent a queued answer refusing an ID demand together with three first letters. The `--limit` caps only newly written letters, because the send step uses at least 20, so up to 20 waiting first letters go. Nothing lets the caller name which items to send; only the one-off regional batch (`optout-all`) has such a list. Letters leave two seconds apart, and each is recorded and saved the moment the server accepts it. Its Message-ID is kept in `sent_ids` (the last ten) so that a later bounce can be believed.
- **Failure handling (tested).** A broker address that the mail server refuses with a permanent error turns the request into `form` (if the broker has a form page) or `bounced`, keeps the address in `bounced_to`, and the other letters still go. Since the release of 30 Dec that is not so when the answer is about the sender or the server’s own rules: that letter stays queued, as one refused for another reason. A temporary or sending-limit refusal stops the run and leaves the letter queued. A letter refused for another reason is marked `send_refused` and goes last next time, and three such refusals in a row stop the run. An interruption in the middle of a batch can send one letter twice. With a wrong password or a server that is down, nothing is sent or changed, and the same call works later.
- **Sending address (tested).** With `alias_domain` set, each letter was sent From a per-broker address at that domain (for example `01advertising@optout.example.net`), and the person’s own address was added as a hidden copy so the sent letter reaches the mailbox the app reads. Replies go to the alias domain, so its catch-all must forward to that mailbox, and mail from the alias domain is treated as the person’s own and ignored when reading replies. Whether a mail provider accepts such a From address was not tested.
- **Machine-readable output.** Only `status` and the MCP tools print JSON. `list`, `find`, `chase` and the other commands print text for people, so per-request detail (state, dates, log, `sent_ids`, queued mail) has to be read from `state.json`. Exit codes seen are 0 for success and 1 for a handled error, such as an unknown reference or a busy lock. The totals in `status` use display words such as “letter written, not sent”, not the state keys.
- **Locking (tested).** Every command except `update`, `password` and `optout` takes a lock on `state.lock` in the person’s folder, and each MCP call takes it too. A second command waits 10 seconds, then exits with code 1 and a message that another run is still working, and changes nothing. A lock held on one person’s folder did not delay a command on another folder (0.19 s).
- **Network use per command (tested with all outside network blocked).** `status`, `list`, `letters`, `reply` and `send` (apart from the mail server) made no outside connection. `brokers` and `auto` tried to fetch the California registry at `cppa.ca.gov` and fell back to the list shipped in the package, which had 1,022 entries. Other commands refresh the list only when the shipped lists have changed since the last refresh (`state.json` key `lists`), never on a timer. `checkform` and `fdb_check_form` read broker form pages only when asked. `update` (PyPI) and `password` (Have I Been Pwned) are the remaining outside calls.
- **Old states load (tested).** State files written by upstream at 3, 9 and 16 Dec, each holding a sent letter, an unsent letter and a queued answer, were loaded by the 28 Dec code. The requests, queued answer and sent dates were all kept, no request key was added or dropped, and the broker list grew from 892 to 977 entries to 1,023. The only new top-level key was `lists`. The state has no version field, so this holds only for the three versions tried.
- **State size and speed (tested).** A person with 719 requests and the full broker list had a `state.json` of 2.0 MB (1.7 MB of it requests) and 698 draft files of 2.8 MB. Saving took about 10 ms and `status` took 0.2 s. Each person holds their own copy of the broker list.
- **Reply reading (tested on text).** `reply` and `fdb_read_reply` read six of ten plain test replies as expected: deleted, received, nothing held, use our form, refused, and “we’ve removed you”. Three came back `unclear` (a verification link, “we have unsubscribed you”, and “we need a copy of your driver licence”), and an out-of-office message came back `received`. An ID demand worded as “government-issued photo ID” was read as `wants_id` and queued an answer refusing it. The app must therefore show every `unclear` reply to the person, whole.
- **Jurisdiction data can be exported.** `laws.PLACES` maps 84 keys to a name and a law, and `DEADLINE_DAYS`, `REGULATOR` and `LAW_NAME` give upstream’s waiting time before a reminder and the complaint route for each law: 76 distinct laws, 30 days for 59 places and 45 days for 21, and no named regulator for 9 places (including `other`). The app can read these constants from the pinned package at build time instead of copying them.
- **Upstream’s own security review.** `docs/security-analysis.md` (13 Dec) lists weaknesses the maintainers found. Among them, a “moved” reply could redirect a letter to another address on a shared mail domain, and a phrase taught with `teach` applies to every broker, so a hostile reply could mislead an assistant into teaching a harmful rule. In the pinned release the first is fixed for the shared mail domains on upstream's list, and a taught phrase no longer closes a request whose reply also asks for something, but it still applies to every broker. The app should call `teach` only on the person’s own click and should treat reply text as hostile data: shown as plain text, never rendered or followed.

### Commands relevant to the app

| Command | Purpose | Notes |
| --- | --- | --- |
| `setup` | Set or edit the profile | Interactive. `setup --mail PROVIDER [--remember]` configures mail. For a non-interactive profile use MCP `fdb_setup`; `alias_domain` can only be set interactively |
| `auto` | Refresh list, write next 20 letters and reminders, rebuild pages | `--send` also sends; `--inbox` also reads replies |
| `send` | Send waiting mail through SMTP | Also sends queued answers and notices |
| `inbox` | Read replies over IMAP | Read-only |
| `reply` | Record a pasted reply and write the answer | Takes a request reference |
| `sent REF` or `sent all` | Mark drafts as sent | The hook for external delivery |
| `skip` | Leave a broker out, or set aside unsent mail for one request | Works by name text or by reference |
| `find`, `letters --match` | Search the list, write letters for matching brokers only |  |
| `forms`, `checkform`, `noid` | Handle brokers that insist on a web form or on ID | Submission stays manual |
| `chase` | Write reminders for quiet brokers |  |
| `add` | Add a broker by hand | Not used by the app: upstream is the only source of brokers |
| `teach` | Teach a reply rule | Stored in `state.json` under `learned` |
| `list`, `status` | Show requests | `status` prints JSON; `list` prints a text table (`--page`, `--hide`, `--theirs REF NUMBER`) |

Other commands in current code: `update` (checks PyPI for a newer version), `password` (a leak check for a password, not used for mail), `business on|off` (sellers of work contact details), `apps on|off` (platform entries), `formproblem REF broken|details|retry`, `setup --mail clear`. The persona feature moved off the main branch on 15 December. The app must never run `update` or `password`.

### Unverified

- Gmail and Microsoft OAuth sending and reading, and the access-token variables. Both need an app registration of the person’s own, and neither was exercised.
- Gmail with an app password: how many letters a new account may send, and whether Gmail accepts the per-broker From address that `alias_domain` produces. Gmail may rewrite or refuse a From address that is not an alias on the account; this is an expectation, not a test. The rest works, as the owner's check showed ([findings](research/upstream-findings.md#gmail-with-an-app-password)). An address for each company is [#434](https://github.com/MitchCroft/Unlisted/issues/434).
- What the file lock does on a particular network drive. On a drive without locks upstream goes on without one (tested), and a bind mount is safe.
- Whether state written by a future upstream version loads in the pinned version (only older states were tried), and whether upstream will ever add a state version field.

## Architecture

The app is one container with a web app, a worker and an adapter, plus a data volume. Provider plug-ins (auth, notifications, mail) attach to the part that uses them.

*Diagram: Upstream runs only as a per-person subprocess behind one adapter. See [diagrams.md](diagrams.md#architecture).*

People and admins\
Reverse proxy: terminates TLS, the only way in\
App container: one image, non-root user\
Web app · Onboarding, review, dashboard · Access check on every call · Auth plug-ins: local, OIDC\
Worker · Job queue and scheduler · One job per person at a time · Notify plug-ins: in-app, ntfy\
Adapter · Only code that knows upstream · Builds each job's environment · Mail plug-ins: SMTP/IMAP\
Upstream tool (pinned) · One subprocess per job · Clean environment, own folder\
Web app and worker share state\
only through the database\
Data volume\
App database (SQLite or Postgres) · Accounts, logins, people, jobs, events · Encrypted secrets and request read model\
People folders · One private folder per person · state.json and letter drafts

The web app never runs upstream. It writes a job to the database, the worker picks it up, and the adapter runs upstream as a subprocess in that person's folder.

### Component rules

1. **Web app:** serves the UI and API, handles login through auth plug-ins, enforces the central access check, and queues jobs. It holds no upstream knowledge.
2. **Worker:** runs the scheduler and the job queue, takes the per-person lock, calls the adapter, turns state changes into events, and sends them to the message centre and through notify plug-ins.
3. **Adapter:** the single module that knows upstream's commands, environment variables and `state.json` shape. It builds each job's environment from the person's decrypted mail settings, runs upstream and reads the result.
4. **Upstream:** installed unmodified at a pinned version. It runs only as a short-lived subprocess with a scrubbed environment and the person's own folder as `FDB_HOME`.
5. **Provider plug-ins:** registered by name, each with a settings schema and a `test()` action. Auth plug-ins turn a login into an external identity. Mail plug-ins prepare transport settings and, later, deliver mail. Notify plug-ins send a short message to a target; the test message comes from the part that they share.
6. **External systems** are reached by one part each: the identity provider by the web app, ntfy and other channels by the worker, and the user's mail servers and the broker registry by upstream.

## Data model and isolation

Two stores exist. The **app database** (SQLite by default, Postgres optional) holds accounts, logins, people, settings, jobs, events and encrypted credentials. Each person's **upstream folder** holds upstream's own files (`state.json`, `outbox`). Upstream's files stay the source of truth for requests. The database holds only a read model rebuilt from them. Upstream alone writes its files, with one exception: when a mailbox check leaves a record that cannot be used, the app puts the one from before the check back ([decision 0016](architecture/decisions/0016-record-put-back.md)).

### Entities

| Entity | Key fields | Purpose |
| --- | --- | --- |
| `account` | id (uuid), display name, email, who vouches for that address, role (`admin`, `user`), status, timestamps | A login |
| `local_login` | account id, address to sign in with (unique), hash of the password | For accounts that sign in with a password |
| `session` | hash of the token, account id, how somebody signed in, start, last use; from the sign-in service also the sealed refresh token, the last answer and an open question | Who is signed in. The token itself is only in the browser. |
| `identity` | account id, issuer, subject, email at login, email verified | With which person of a sign-in service an account signs in. Unique on (issuer, subject), and on (account id, issuer). An account can have one for each service that was ever set. |
| `disconnected_identity` | issuer, subject, account id | Whom somebody has disconnected from their account, so that the service does not lead back to it by itself |
| `account_link` | id, hash of the token (unique), purpose, account id or address, whether it went by email, the admin who made it, start, end | A link that works once. The token itself is only in the link. |
| `auth_provider` | kind (`local`, `oidc`), non-secret config, encrypted secret (an OIDC client secret), enabled, auto-provision flag, allowed email domains, group rules, default role | Not used: the sign-in service is set in the environment ([Generic OIDC](#generic-oidc)) |
| `person` | id (random uuid), owner account id, display name, the details that letters state (full name, email, other emails, whether the first one is only for replies, city, region, country, jurisdiction) and their version, starting set of brokers, whether sellers of work contact details are written to, review mode, autopilot flag, status (`active`, and `set-up` once the set-up is finished), whether the owner sends every letter by hand, when their folder was made, the version of the details that upstream has in it (empty when nobody knows) | Someone whose data is being removed. Names their upstream folder. |
| `consent` | person id, number, version of the details, given by (account id), given at, given for (`self`, `guardian`), the whole wording | Every consent that was given. Never changed, and deleted only with the person. |
| `consent_taken_back` | person id, number of the consent, taken back by (account id), taken back at | Which consents were taken back. Never changed, and deleted only with the person. |
| `person_access` | person id, account id, rights (`view`: see all details and every consent; `manage`: also change the details and the settings, but not agree for the person or let more companies get their data) | Sharing with delegates |
| `person_permission` | person id, account id, permission (`take-back-consent`) | What the owner allowed a delegate besides the rights, one row for each. Goes with the sharing. |
| `mail_connection` | person id, kind, preset, non-secret settings, encrypted secret, last test time and result (a fixed word for each part, and how often the password was refused) | How that person's letters are sent and replies read |
| `allowed_mail_server` | number, name, port, use (`sending`, `reading`) | The mail servers on a private network, or at an unusual port, that an admin allowed. A number is never used twice, because the audit trail has only that |
| `practice_mode` | round (random), since when, whether this is the real database or a copy | One row at most, and none while practice mode is off. See [practice mode](#practice-mode) |
| `notification_channel` | account id, kind, settings, encrypted secret, enabled, event filters, when the last message failed and why (a fixed word) | Where alerts go outside the app |
| `job` | person id, kind, state (`queued`, `running`, `done`, `failed`), arguments (references, fingerprints, counts and fixed words only), requested by, timestamps, exit code, log reference, attempt, place in the order, mark of the start, signs of life, why it failed (a fixed word), when people were told of that | A single upstream run |
| `event` | person id, kind, severity, payload (references of requests, and for a failed job the fixed word that says why), timestamp, job id | Something worth showing or notifying. One for each person, kind and job. |
| `notification` | account id, event id, read time | The in-app inbox, also called the message centre |
| `request_view` | person id, request ref, broker, upstream's state, form or email, law, dates, what became of the answer and the reminder, history lines, a letter that did not go although upstream counts it, prints of the details that each text was written with | Read model for the dashboard, rebuilt after each job. It holds facts, not the status: that is worked out when somebody looks ([decision 0011](architecture/decisions/0011-stored-requests.md)) |
| `letter` | person id, `waiting` or `sent`, number, request ref, follow-up, kind, broker name, recipient, subject, sent time, full text | The letters that wait, replaced after each job, and the ones that went, which are only added because upstream forgets some |
| `read_model` | person id, version, version of the list of letters that wait, when upstream's record was read and its fingerprint then, the fingerprint of the record that the last job left, or the job that is running | Tells when the two tables above were last updated, keeps a late update from replacing a newer one, and tells another copy of the folder (isolation rule 7) |
| `complaint_put_away` | person id, request ref, what it is about (upstream's state, the times that it goes by, and the ids of the replies that were there) | A complaint that somebody does not want among the things to do. It shows again when what it is about has changed |
| `reminder_kept_back` | person id, request ref, reason (`left-out`, or `unclear` after damage), since when, checksum | Reminders that must not go to a company until somebody undoes it. One row for each reason, so a row that the app cannot read keeps reminders back as well. That somebody said what an answer means is not here: it is beside the reply, and keeps reminders back by itself |
| `sending` | id, person id, number, job id, what was approved (versions of the list and the details, fingerprints of the agreement and the mailbox), approved by, when it was approved, began and ended, why it stopped, tries, whether it took one more first letter than the limit of the day | An approval, which counts once, and what came of it. Never deleted before the person is ([decision 0024](architecture/decisions/0024-approvals-and-open-questions.md)) |
| `sending_letter` | send id, number, request ref, follow-up, kind, broker name, fingerprint of what was shown, whether it is to go, state, what the person said, address and text while nobody knows whether it went | Each letter that was on the page of an approval |
| `untold_news` | person id, job id, start of the job, what happened (references of requests) | What people have to be told of a job, from the step that changed the list until they were told ([decision 0026](architecture/decisions/0026-the-list-and-what-people-are-told.md)) |
| `reply` | person id, request ref, received time, class, sender, subject, text, whether only the owner gets it, what somebody said that it means, with who and when, checksum of that | Stored text of matched broker replies, never their attachments, with a choice for each person between three ways, and for how long |
| `mailbox_look` | person id, start, whether it got to its end, why not, counts, when the owner looked themselves | How the last look into the mailbox went, and nothing of any mail |

### Isolation rules

1. **Folder per person.** `DATA_ROOT/people/<person uuid>/`, mode 0700, created by the app. The path is built only from a uuid that came out of a database lookup, never from request input. No endpoint accepts a path. To make that checkable, a request with a query or body field that its endpoint has not declared is refused (400) and never reaches the endpoint; undeclared fields are not silently dropped. The exception is a short list of named endpoints that other services link to, such as the return address of a login: these discard query fields they have not declared before the endpoint runs. The list is written out in a test, and bodies are always strict. The server does not start if an endpoint's declaration would let one through. Upstream requires `FDB_HOME` to be an absolute path with no symbolic links, owned by the running user and not writable by others, so the worker’s user must own the folder. The folder is made once, when the person is added, and only for a person the database knows. Upstream takes a missing folder for a new person and would write to every broker again, so jobs and reads never make one: they refuse a folder that is missing, is a link, belongs to another user or can be changed by others. The database records that a person's folder was made, before the folder is first used. After that nobody gets a second one: a folder that is gone has to be restored. `people` itself is made at a start while no folder is recorded for anybody. If it is missing later, nothing runs for anybody. That happens when the disk with the data is not mounted and the database is somewhere else. In the default setup the SQLite database is on the same disk and goes with it, and the app then starts as if newly installed ([#241](https://github.com/MitchCroft/Unlisted/issues/241)). Restoring an older database can lose the record that a folder was made. A folder that is still there is then kept with everything in it, but one that is gone as well is made again, empty, and brokers are written to again. A folder that is there but empty or out of date is noticed by its record, see rule 7. `DATA_ROOT` may be a link, but it has to exist, belong to the app’s user or to root, and be writable by its owner only. All this needs a system with file owners and permissions (Linux or macOS), so the app does not manage people’s folders on Windows itself.
2. **One authorisation function** decides every read and write: (account, person, required right). In place of a right it can be asked for one action that no right includes, such as taking a consent back: a delegate needs the permission of that name, which the owner of the person gave them. A right or a permission that the app does not know allows nothing. An account that is disabled, or gone, may do nothing at all, whoever asks for it, also a job that it left waiting. Its helpers keep their own rights on its people (rule 3). All handlers and workers call it. A test suite exercises it with two users on every endpoint. It always looks up the owner, the grant and whether the account is active before deciding, so a person that does not exist and a person that belongs to someone else cost the same lookups and a stranger cannot tell them apart by a skipped one. When a stored value that says who may see a person is damaged, the answer is "not found" as well, and only the log says what is wrong. That includes an owner whom the app cannot recognise because of the damage, until it is repaired. Somebody who may see the person all the same gets an error: a helper when the owner is damaged, or the owner when a share is.
3. **Data is keyed by person, not by login.** Changing or adding a login method never orphans data. Deleting an account does not delete a person that has other owners or delegates.
4. **One job at a time per person**, enforced by the app’s lock. Upstream also takes its own file lock (`state.lock`) and gives up after ten seconds with a clear message. Different people run in parallel. This prevents two processes rewriting the same `state.json`. The lock is a unique index in the database (one `running` job per person), so it holds between several processes of the app too. A person is free again only when their job has really ended, also after it was told to stop. While a job runs it gives a sign of life every 15 seconds. When these stop for 2 minutes, because the app that ran it is gone, another process of the app marks it as failed. This never depends on the time of day. Before a job starts, and before each call of upstream, the app asks the database whether the job is still its own, and does nothing without a yes. Few cases remain in which only upstream's lock protects the folder. See [decision 0008](architecture/decisions/0008-running-jobs-give-signs-of-life.md).
5. **Minimal subprocess environment.** Each job starts with only `PATH`, locale, `FDB_HOME` and the mail variables it needs. It inherits none of the app's secrets. The working directory is the person's folder. Jobs have a timeout and run as a non-root user. Each job also runs in a sandbox: it can change only the person's folder, read only what upstream needs, connect only to the ports of its mail servers, of websites and of name servers, and neither start nor see another program. The limit on ports needs Linux 6.7, and even then most systems of today do not limit what is sent with UDP. A job that cannot be limited does not start, unless the operator has accepted weaker protection for a system that cannot limit files (`JOB_ISOLATION`, under [Packaging](#packaging)). See [decision 0009](architecture/decisions/0009-job-sandbox.md).
6. **Credentials live only in the database, encrypted**, with a key supplied through an environment variable or secret file that is never stored with backups. They are decrypted just before a job and passed by environment variable. They never touch the person's folder, logs or the job record.
7. **Backups cover the database and the people folders together** so that a restore is consistent. Losing state risks duplicate letters, because upstream would re-ask brokers it no longer remembers. Upstream also keeps `state.bak`, the previous save, and refuses to run from a damaged `state.json`; the app detects that message, pauses the person and offers a restore. **No job starts on another copy of a folder than the one that the person's last job left.** The app compares the two before each job, and in a job before each call of upstream. If they differ, or the record is gone, that person's jobs fail before upstream starts, nothing in the folder changes, and other people's jobs run. This also happens when a job was cut off by a crash, because nobody knows then what it had sent. It ends when the newest copy is back, or when an admin has looked at it and says "use what is there", on the page "On hold". Each admin gets one message each time that the work of a person stops, and the person is told that the admins know only if that message was saved. The page has the name of the person, the reason, the folder and the day of the newest entry in it, and nothing of a company, a letter or a reply. See [decision 0012](architecture/decisions/0012-no-job-on-another-copy.md). A record that a mailbox check has made unusable is another matter: a check sends nothing, so there the app goes back to the record from right before it, by itself ([decision 0016](architecture/decisions/0016-record-put-back.md)).
8. **Deleting a person** removes their folder, the copy of their record beside it if there is one, and their rows, and records a tombstone event. It requires confirmation.

### Audit trail

The app keeps an append-only **audit event** record per person: who (account), what, and when. Events cover logins and failed logins, mailbox connected, changed or removed, the choice to send every letter by hand made or taken back, people added, profile edits, consent given or taken back, a yes to more companies, batch approved, what somebody said about letters of which nobody knows whether they went, for how long the texts of replies are kept, "use what is there" for a folder (who, for whom, and what was wrong), a mail server allowed or taken back (its number on the list, and never its name), practice mode switched on or off, a place for messages outside the app added, changed, switched on or off, or removed (and never which one), letter skipped, autopilot switched, sharing granted or revoked, export, delete, a link that works once made, withdrawn or used, and admin actions. Entries never contain letter text, reply text or secrets. The owner sees their people's trail. The admin sees only aggregate counts. Each account sees its own sign-ins, those that were refused, and what was done to the account (#437).

- **An entry never changes.** The app can only add entries, read them, and remove old ones, and the database itself refuses every change, whatever part of the app asks. Entries can be deleted, for a limit, and the database cannot tell a mistake there from the limit. Of the ways to delete all at once, it refuses only one, `TRUNCATE` on Postgres.
- **This protects against mistakes in the app, and not against whoever has the database file.** Whoever has the file, or the login to the database, can take that rule away, or delete and add entries. So the trail proves nothing against the operator, and the app never says that it does.
- **An entry holds only fixed words, ids, counts and yes or no,** and never what somebody typed. One list in the core package has every action with exactly the details that belong to it, and anything else is refused. An entry names the person and the account by their random ids, and stays as it is when they are deleted.
- **Entries stay, unless whoever runs the app sets a limit** with the environment variable `AUDIT_KEPT_FOR_DAYS` (#423). Without it, nothing is removed. With it, the app looks for old entries at each start and once a day. Entries are small, and hold only what was done in the app: letters and replies are kept elsewhere, with rules of their own. An admin cannot set a limit inside the app, because that could remove the traces of what they did. With a limit, of 7 days or more, the time counts back from the entries themselves and not from the clock alone, because a clock can be wrong by years. So an entry goes a little later than its time, and later still if the app is hardly used. What has to be known whatever the limit is, such as a consent, is not kept only here.

- **Who sees what** (#437). The owner of a person sees who did what for them, on the page "Who did what". A helper does not, whatever their right, until [#356](https://github.com/MitchCroft/Unlisted/issues/356) decides it. Everybody sees on "Your sign-ins" what their own account did apart from any person, and what was done to it: when somebody signed in to it and with what, when that was refused, and for example that an admin switched the account off. Nobody sees a refused sign-in with a name that no account has, or a try that had to wait, because the app then does not look at the account. Both are only in the number for admins, and the pages say so. An admin gets two numbers on the page "Signing in", how often signing in was refused in the last 7 days and in all, and not at whose account. Something to go on from that is not in the same trail gets the same answer, whether it is somebody else's or made up.
- **What a page says.** The newest 50 entries, and a button for older ones. An entry that is damaged, or from another version of the app, has a general line in its place and hides no other. There is never a bare id: a page says "you", the name of whoever did it, or "somebody whose account is gone". An account whose name is an email address is "somebody", and an admin is "an admin". The page says that entries prove nothing against whoever runs the app, and after how many days they go. The app does not know whether there was another limit before, so a page never says that none are gone.
- **A page about sign-ins says no more than the app knows.** That is that somebody got into the account, and not that it was its owner. A refused sign-in is written down up to an hour late, as one entry for many tries, and stands at the time of the first one. So a typing mistake stands before the sign-in that came after it. A wrong password where somebody was signed in already, such as the old one at "Change your password", has a sentence of its own.

See [decision 0015](architecture/decisions/0015-audit-entries-never-change.md).

## Authentication

Login methods are plug-ins behind one interface. Local accounts are built in. One sign-in service that speaks OpenID Connect (OIDC) can be added, and no specific one is required.

### Provider interface

A sign-in service implements two steps: start a login, and turn the callback into an **external identity** (issuer, subject, email, whether the email is verified, display name, groups). Everything after that, matching, provisioning and sessions, is shared code.

### Local accounts

- The first-run wizard creates the admin. To stop a stranger claiming an exposed fresh install, it requires a one-time setup token printed in the container log. A start makes one whenever people sign in with passwords and no active admin has one, also when a sign-in service has admins: that is the way back in when the service breaks. There is no way to set an admin's password in the settings ([decision 0021](architecture/decisions/0021-signing-in-over-http.md)).
- People sign in with their email address, which is unique among the accounts with a password.
- Passwords use argon2id and have at least 12 characters, with no rule about which ones. A wrong password and an address that nobody has give the same answer after the same work.
- Failed logins are rate-limited per account and per address. Nobody is locked out for good, because a stranger could do that to somebody else. Repeated failures become one entry in the audit trail with a count, once an hour. The numbers and the reasons are in [decision 0017](architecture/decisions/0017-passwords-and-sessions.md).
- People change their own password under **Your account**, with the old one. It is offered only to an account that has a password, and only while signing in with one is on, and the server refuses it otherwise. All their other sessions end, and the browser that asked goes on with a new one (decided by the owner on 31 December 2026, [#439](https://github.com/MitchCroft/Unlisted/issues/439); [decision 0017](architecture/decisions/0017-passwords-and-sessions.md#changing-ones-own-password)). An account from a sign-in service gets its first one [after a fresh sign-in there](#connecting-an-account).
- Optional TOTP second factor per account.
- Links for an invitation, a password, another sign-in service or an address work once and run out. Opening one changes nothing, and it signs nobody in. It also ends when its account is disabled, becomes an admin or gets a new password, and when the admin who made it is none any more. By email it goes only to an address that somebody vouches for (approved by the owner on 2 January 2027, [#78](https://github.com/MitchCroft/Unlisted/issues/78); [decision 0037](architecture/decisions/0037-links-that-work-once.md)).
- **An admin invites somebody with a link that they pass on by hand** (#78), on the page "Invite somebody" behind the list of accounts. The link is shown once. The list there says how long each one still works and which ones ran out, and withdraws one after a question. Whoever opens the link reads who asks them (whoever looks after this Unlisted, without a name), what the app is and which address the account will have, and chooses a name and a password. The account is no admin and begins empty. If somebody is signed in in that browser already, the page says who, and that they are signed out if the new account is made. While nobody signs in with a password there are no invitations, and open ones do nothing. Links by email and self-registration (off by default) come later.
- **An admin gives somebody a link with which they choose a new password** (#78), on the page of their account, and passes it on by hand. It is for every active account that has a password, also that of another admin, and lasts 24 hours. The own one is changed with the old password only. Before it is made, the page says that whoever has the link gets into that account with everything in it, and that the audit trail records who made it. The link is shown once, and after that only that one is open, until when, and a button to withdraw it. Whoever opens it reads whose account it is and that it is signed out everywhere, before they type anything. In one step, the link is used up, the new password counts, and every session and every other link of the account ends. Nothing else of the account changes, and nobody is signed in: they sign in with the new password like everybody. An account that signs in only with the service gets no such link, which only the admin reads. While nobody signs in with a password there are none, and open ones do nothing.
- **The only admin gets back in with a command on the computer that runs Unlisted** (#78). It shows a link for a new password in the terminal, which works once and for 1 hour, and the link is in no log. With several admins it asks for one. It is only for an active admin who has a password, changes nothing else, and says what helps when it cannot make a link. The audit trail says that the command made one ([decision 0037](architecture/decisions/0037-links-that-work-once.md#the-way-back-in-for-an-admin)).
- Password reset by email will work only if a system mail sender is configured. It does not exist yet.
- An admin can give up their own right, or lose it, only while another admin is left who can really sign in as the app is set up now. The same goes for disabling the account. Two admins who do it at the same moment cannot both succeed (decided by the owner on 31 December 2026, [#78](https://github.com/MitchCroft/Unlisted/issues/78)).
- **An admin looks after the accounts on the page "Accounts"** (#78): the name, the address, whether it is an admin, how somebody signs in, and whether they can. It says nothing about the people in an account, not even how many they are. An admin switches an account off and on, and gives and takes the admin right. Before each of these the page says what happens then, and whoever does it to themselves reads that only another admin can undo it. Why the last admin stays one is on the page before anybody presses. An account that is connected with the sign-in service is only shown while a group there says who is an admin, and the server refuses a change too. It can still be switched off.
- **Whoever asks has to be an admin at the moment of the change,** not only when the request came in. That is looked at once more in the same step, so an admin who was switched off or lost the right a moment ago changes nothing.
- **When an account is switched off,** all its sessions end in the same step, and the sign-in service does not bring them back. Its people stay as they are, with their folders, requests and consents. The jobs that it asked for and that wait end in that step too, as `not-allowed`, and what others asked for about the same people stays. Nothing starts in its name, and it gets no message outside. What upstream has begun goes on to its end, because a send that is cut off leaves nobody knowing what went. Switched on again, people sign in as before, an admin is an admin again, and what had waited is not started by itself.

### Generic OIDC

Decided by the owner on 30 and 31 December 2026 ([#15](https://github.com/MitchCroft/Unlisted/issues/15)):

- **There is one service, and its whole connection is set in the environment,** so that nobody can change by accident who gets in: the name on the button, the address (issuer), the client id, the secret (also as a file), the scopes, and the names of the claims for email, name and groups. The admin page shows what is set, without the secret, and changes nothing. That page is **Signing in** in the menu of an admin. It shows the exact return address to register too: `BASE_URL` with `/api/oidc/callback` after it. The settings are under [Configuration](#configuration-of-the-sign-in-service).
- **Two groups can be set:** one for admins, and one for everybody who may use the app. Being in the first is enough. Both are looked at with every sign-in, and about every 15 minutes while somebody is signed in ([decision 0033](architecture/decisions/0033-sessions-follow-the-service.md)). Whoever is in neither sees "You do not have access", and their open sessions end. Losing the admin right counts at once in all sessions. Without a group for users, everybody whom the service signs in passes. Without one for admins, admins are made in the app.
- **An answer that does not say which groups somebody is in, although a group is set, is not "in no group".** The person sees the same page, and the log has a code of its own for it.
- **Signing in with a password can be switched off.** Then there are no invitations, and accounts are made automatically. The app refuses to start if that leaves nobody who could become an admin, or get in at all. Whoever has an account with a password can still connect it with the service then, by giving that password once. Each start says how many accounts are not connected ([START-36](wiki/troubleshooting.md#start-36-passwords-are-switched-off-and-some-accounts-have-no-other-way-to-sign-in)). The way back is to switch passwords on again.

How a login works ([decision 0030](architecture/decisions/0030-signing-in-with-a-service.md)):

- Authorization code flow with PKCE, using the provider's discovery document.
- The return address discards query fields it does not know, because providers add their own (RFC 6749, section 4.1.2). It must declare `iss` and check it against the provider's issuer, not discard it: that is how an answer from the wrong provider is noticed (RFC 9207).
- A switch, **allow private or local addresses** (`OIDC_ALLOW_PRIVATE_ADDRESS`), is needed because self-hosted identity providers often resolve to LAN addresses, which the app refuses by default. It counts only for the host in the address of the service. Another switch (`OIDC_ALLOW_HTTP`) is needed for a service without `https`, and then each start says so in the log.
- The browser comes back only to a page of this app. What the page says is one of a few words, and the log has the rest. A login belongs to the browser in which it began, and the session is always a new one ([decision 0032](architecture/decisions/0032-the-way-through-the-service.md)).
- The check after the first start also says whether the service can be reached, and whether it calls itself by the address in the settings.
- This works with Authentik, Keycloak, Authelia, Google, Entra and similar. [The guide](wiki/sign-in-service.md) has a worked example for Authentik. None of them has been tried with the app yet ([#388](https://github.com/MitchCroft/Unlisted/issues/388)).

### Configuration of the sign-in service

There is a service as soon as `OIDC_ISSUER` is set, and it needs the first three. Everything else that begins with `OIDC_` stops the start, so that a name that is spelled wrongly cannot let in people who are not meant to come in. So does one of these settings that is there without a value: a compose file passes on a variable so that nobody has set, and a group that is lost in this way would let everybody in. A name that is nearly `PASSWORD_SIGN_IN` stops it too. A wrong value stops it too ([START-33](wiki/troubleshooting.md#start-33-a-setting-of-the-sign-in-service-is-missing-or-cannot-be-used)).

| Setting                                            | What it says                                                                                                                                                                                                     |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OIDC_ISSUER`                                      | The address of the service, letter by letter as it calls itself                                                                                                                                                    |
| `OIDC_CLIENT_ID`                                   | The name under which the service knows the app                                                                                                                                                                     |
| `OIDC_CLIENT_SECRET` or `OIDC_CLIENT_SECRET_FILE`  | The secret that the service has given the app                                                                                                                                                                      |
| `OIDC_NAME`                                        | What the button calls the service, up to 60 characters. Without it, the button names none                                                                                                                          |
| `OIDC_SCOPES`                                      | What the app asks for, with spaces between them. `openid profile email` if absent. The app adds `offline_access` by itself, to be able to ask again later |
| `OIDC_ADMIN_GROUP`                                 | Whoever is in this group of the service is an admin, and nobody else who comes through it                                                                                                                          |
| `OIDC_USER_GROUP`                                  | Only people in this group, or in the one for admins, may use the app. Without it, everybody whom the service signs in may                                                                                         |
| `OIDC_AUTO_ACCOUNTS`                               | `true`: somebody new gets an account when they sign in. `false` if absent, but `true` without passwords. Also with `false`, somebody in `OIDC_ADMIN_GROUP` gets one while there is no admin                                                                                                            |
| `OIDC_ALLOWED_DOMAINS`                             | Only addresses at these domains get a new account, with commas between them                                                                                                                                       |
| `OIDC_EMAIL_CLAIM`, `OIDC_EMAIL_VERIFIED_CLAIM`, `OIDC_NAME_CLAIM`, `OIDC_GROUPS_CLAIM` | In which fields of its answer the service has the address, whether it is verified, the name and the groups. `email`, `email_verified`, `name` and `groups` if absent. With another field for the address, name the second one too if there is one |
| `OIDC_SECRET_IN`                                   | `header` or `form`: where the app shows its secret, if the service announces both and takes only one                                                                                                               |
| `OIDC_ALLOW_PRIVATE_ADDRESS`                       | `true`: the host in `OIDC_ISSUER` may be at an address in a private network                                                                                                                                       |
| `OIDC_ALLOW_HTTP`                                  | `true`: `OIDC_ISSUER` may begin with `http://` ([START-35](wiki/troubleshooting.md#start-35-the-sign-in-service-is-asked-without-encryption) says what that means)                                                |
| `OIDC_ASK_AGAIN_MINUTES` | After so many minutes the service is asked again about somebody who is signed in, from 1 to 30. `15` if absent ([decision 0033](architecture/decisions/0033-sessions-follow-the-service.md)) |
| `PASSWORD_SIGN_IN`                                 | `false`: nobody signs in with a password. Needs the service and `OIDC_ADMIN_GROUP` ([START-34](wiki/troubleshooting.md#start-34-with-these-settings-nobody-could-sign-in-or-become-an-admin))                       |

### Matching and auto-provisioning

On every OIDC login the app first asks the two groups whether the person may come in, and then looks for their account, in this order ([decision 0031](architecture/decisions/0031-who-gets-in-through-the-service.md)):

1. **The identity (issuer, subject) is known:** sign in with its account, unless that is disabled.
2. **Not known, but an account has the same address:** nothing is made and nothing is connected by itself. The page asks for the password of that account once, and then it is connected ([Connecting an account](#connecting-an-account)).
3. **Not known, and accounts are made automatically:** create an account and identity, then start onboarding. With a list of allowed email domains, only for an address at one of them that the service vouches for. While sign-in with a password is off, accounts are always made automatically. While there is no admin, somebody of the group for admins gets one in any case (decided by the owner on 1 January 2027, [#164](https://github.com/MitchCroft/Unlisted/issues/164)).
4. **Otherwise:** deny. The person reads "There is no account for you yet".

Rules that must hold:

- Never link or match by an unverified email. That is an account takeover route.
- An account that signs in through the service becomes or stops being an admin only through the group that is set in the environment, and never through another claim. Without that group, the service changes no right. Accounts with a password only keep the rights that they have in the app.
- **No second account for an address the other way round either.** An account with a password is not added for an address that an account from the service has, and the admin reads why. Only the one-time code goes through, because it is the way back in when the service does not work: the page says first that it will be a second account, and asks once more. Only whoever has the right code sees that, and the question does not use it up (decided by the owner on 1 January 2027, [#516](https://github.com/MitchCroft/Unlisted/issues/516)).
- The last admin who can really sign in keeps the right, also when the group says otherwise. The log says so.
- The first person of the group for admins who signs in becomes the first admin. That ends the one-time code. Of two at the same moment, one becomes the first admin.
- Subject is the stable key. A changed email at the identity provider updates the stored email but does not change who the account is. The new one counts only when the service vouches for it, and never when another account has it. Until then the old one stays.
- A name, an address and a subject from the service are text from outside. They are checked before anything is stored.

### Connecting an account

Decided by the owner on [#449](https://github.com/MitchCroft/Unlisted/issues/449). How it is kept safe is in [decision 0035](architecture/decisions/0035-connecting-accounts.md).

- **An account with a password is connected by giving that password once:** after signing in at the service with the address of the account, or under **Your account**. The password is asked for in both cases. It works for that also while signing in with a password is off. Under **Your account**, a sign-in at the service that is known to be from before the button was pressed, or older than 5 minutes, connects nothing. A service that does not say the time is no reason to refuse (decided by the owner on 2 January 2027, [#567](https://github.com/MitchCroft/Unlisted/issues/567)).
- **One person of the service for each account.** An account that has one already takes no second one, and somebody who has another account here keeps that one. Nothing is moved or deleted by connecting or disconnecting.
- **If an admin would lose the right by it,** because they are not in the group for admins, the page says so first.
- **Disconnecting** is under **Your account** too, with the password. It is refused if the account has no other way to sign in. After that, the service leads to the account again only with the password.
- **An account without a password can get a first one** under **Your account**, while signing in with one is on. Its owner signs in at the service once more right before. The server takes it only if the service itself says, in what it signs, that the same person has signed in since the button was pressed, and less than 5 minutes ago. An open browser alone is never enough. All sessions end then, and the browser that asked goes on with a new one (decided by the owner on 1 January 2027, [#542](https://github.com/MitchCroft/Unlisted/issues/542); [decision 0035](architecture/decisions/0035-connecting-accounts.md#a-first-password)).
- **A move to another service** connects nobody by itself. Each start and the page **Signing in** say how many accounts belong to another service ([START-37](wiki/troubleshooting.md#start-37-some-accounts-belong-to-another-sign-in-service-than-the-one-that-is-set)).

Not built yet: a setting that makes a matching address enough when it is confirmed on both sides (it needs [#455](https://github.com/MitchCroft/Unlisted/issues/455)), and a way for an admin to disconnect somebody.

### Sessions

Server-side sessions in an HttpOnly, Secure, SameSite=Lax cookie, with CSRF tokens on state-changing requests and configurable idle and absolute timeouts. Each such request also has to come from a page at `BASE_URL`, signing in and the setup included. How is in [decision 0021](architecture/decisions/0021-signing-in-over-http.md). A session ends after 7 days without use and after 30 days in any case, unless `SESSION_IDLE_HOURS` and `SESSION_MAX_HOURS` say otherwise. A new sign-in in the same browser ends the one before. Disabling an account ends its sessions, and so does a new password. A new role counts at once in open sessions. A session counts only while the way in which it began is on: after a start with `PASSWORD_SIGN_IN=false`, those that began with a password are over, and those from a sign-in service are over when it is taken out of the settings or another one takes its place. Those from the service also follow what it says, and those that began with a password do not, also when the account is connected: it is asked again while they are in use, they go on for an hour at most when it does not answer, and for 8 hours at most when it gives no refresh token. When it says no, the session ends. Signing out never waits for it. The database holds only a hash of each session's token. Logout ends the local session. Whoever came in through the sign-in service and presses "Sign out" is then sent there to sign out too, if the service answers and names an address for it. It sends them back only if its ID token has no personal details in it, because that would stand in an address. What ends there is up to the settings of the service. How is in [decision 0034](architecture/decisions/0034-signing-out-at-the-service.md).

One account has at most 20 open sessions: with one more, the one that was not used for the longest time ends, in the same step as the sign-in. Signing in again in the same browser takes the place of its old session, so no other one ends for it.

### Later extensions

Trusted-header login behind a forward-auth proxy, only from allow-listed proxy addresses. SCIM or similar deprovisioning.

### Testing

CI runs the full login, provisioning and linking matrix against a fake service on the same machine (`FakeOidcService`), with no container and no network.

## Mail providers

Each person connects one mailbox. Gmail is the default. The design separates three things: **how letters leave** (transport), **how replies are read** (reader), and **the setup guide** shown to the user.

### Transports

| Transport | How it works | Status |
| --- | --- | --- |
| SMTP and IMAP with an app password | Upstream sends and reads itself. The app supplies host, port, user and password as environment variables for each job. | Version 1. Covers Gmail, Yahoo, iCloud, Fastmail, Zoho and self-hosted servers. |
| Manual (send page) | No mailbox is connected. The app shows each approved letter with an "open in my mail app" link and copy buttons. The user presses send, then marks the batch sent. | Version 1 fallback. Needs no credentials. Replies must be pasted in, and no reminder is written by itself. The app remembers that the owner chose it (see the rules below). |
| Delivery by the app | Upstream writes drafts as `.eml` files. The app delivers them over any channel (Gmail API, Microsoft Graph, a relay), then runs upstream's `sent` command so tracking stays correct. | Later. Upstream now has its own Microsoft Graph and Gmail API transports, so the app needs this only for an operator-run OAuth flow that passes short-lived access tokens to upstream in `FDB_GRAPH_ACCESS_TOKEN` or `FDB_GMAIL_ACCESS_TOKEN`. |

The interface a transport implements: `test()` (log in and send nothing), `send(drafts)` and `read_replies(since)`. Version 1 transports are thin: they only assemble the upstream environment.

### Presets

Presets are plain data files, so anyone can add one without code:

- Display name and the email domains it matches.
- Host, port and security mode for SMTP and for IMAP, login username rule (full address or local part).
- Whether an app password is required, and the link and step list for creating one.
- Known limitations and a support status (`supported`, `unsupported`).
- IMAP folders to read, for example the spam folder (Gmail’s is `[Gmail]/Spam` in English-language accounts), passed to upstream as `FDB_IMAP_FOLDERS`. The list replaces upstream’s own choice, so it always includes `INBOX`. With no folders to name, the app leaves the variable out: an empty value makes upstream read nothing. It is needed only where the server does not mark its junk folder, because upstream reads a marked one by itself. Upstream reports folders that do not exist, and the wizard shows that as a setup problem.

The wizard detects the preset from the profile email's domain and preselects it. Gmail is selected when nothing matches. There is also a "custom server" option with host, port, security mode and username fields. Sending and reading each have their own host, port and security mode (implicit TLS or STARTTLS, never unencrypted), and share one username and password.

**Decided by the owner ([#162](https://github.com/MitchCroft/Unlisted/issues/162)):** STARTTLS for reading mail is offered only when the mail server is on the same machine. For every other server, reading mail uses SSL/TLS from the start. The app decides this from the server name as written (`localhost`, an address starting with 127, or `::1`) and never looks the name up.

**Gmail setup guide** (the default path): turn on two-step verification, create an app password, copy the 16-character code, paste it into the app. Each step has a screenshot and a link to the right Google page. This is the highest-friction part of onboarding and deserves the most design effort. The code can be pasted with its spaces.

**What a real Gmail account does** (the owner's check of 31 December 2026, [#117](https://github.com/MitchCroft/Unlisted/issues/117)): sending works on ports 587 and 465, and replies are found in the inbox and in spam without a setting for folders. With a wrong password, Gmail hangs up on port 587, and no refusal could be seen. Port 465 was not tried with a wrong one. So when a mail server hangs up right after it got the password, the app names a wrong password as the most likely reason, and does not claim it. If the server had refused one way to sign in before that, the app says that the password was not accepted. Letters from a new account can land in spam ([#433](https://github.com/MitchCroft/Unlisted/issues/433)).

**Unsupported:** Outlook.com, Hotmail and Live over SMTP and IMAP (Microsoft allows only its own sign-in). The wizard shows a plain explanation and offers three choices: use a different address, create a free Gmail address for this purpose, or use the manual send page. Upstream’s Microsoft Graph mode needs an app registration of the person’s own, so it is left to advanced users and to the later OAuth extension.

### Rules

- The profile email and the connected mailbox must be the same address, or an alias the provider allows sending as. The wizard checks this and explains it. Upstream builds the From header from the profile email.
- Upstream accepts several emails per profile (comma-separated after the first) and lists all of them in each letter. The wizard asks for them under a plain heading such as “Other addresses brokers may know you by”.
- A **Test connection** step must succeed before a person can leave onboarding, unless they send every letter by hand. It sends nothing and opens no mail. The mailbox is saved first, and a job tests it. Only a test of what is saved now counts, and after two refused passwords the app does not try that password again ([decision 0027](architecture/decisions/0027-connecting-a-mailbox.md)).
- **Sending every letter by hand is a choice that the app remembers** (#552), for each person. Whoever may connect the mailbox makes it: the owner, in the set-up or later, and it can be changed there in both directions. From then on nothing says that a mailbox is missing. “Send them yourself” is the main button under “Check and send”, and the overview says in small letters that no replies are read and no reminders are written by themselves, with the way to change it. Everything else that stops the work is still said. The choice ends when a mailbox is saved, and counts only while there is none. Whoever disconnects the mailbox makes the choice with it, and the page says so beside the button and afterwards. A person from before the app remembered it, or whose set-up a helper finished, has not chosen anything as far as the app knows, so the warning stays until the owner chooses.
- Until [#356](https://github.com/MitchCroft/Unlisted/issues/356), only the owner of the person can save, test or remove the mailbox. Whoever changes a server, a port or the username types the password again. Changing which mailboxes are read needs none.
- If a later job fails to authenticate, the person's jobs pause, an alert is raised, and a reconnect prompt appears. The app never retries a failing login repeatedly.
- Sending is rate-limited. Upstream already pauses between messages. The app adds a per-person daily cap, to avoid triggering provider abuse limits, with a conservative default to be tuned during the spike.
- Credentials are encrypted at rest and decrypted only inside the worker, per job.
- **The app looks at each mail server before it connects** (approved by the owner in [#346](https://github.com/MitchCroft/Unlisted/issues/346)). Without an admin's permission it uses only servers on the internet, at 465 or 587 for sending and at 993 for reading. All addresses behind a name are looked at, and one that is not public refuses it. The permission is for exactly one name, port and use. The person reads the same sentence for a server that nobody knows and for one that is not allowed, and the log says which it was, without the name (`MAILBOX-10`). This happens when a mailbox is saved and tested ([#173](https://github.com/MitchCroft/Unlisted/issues/173)) and before each job, and the job then connects only to the addresses that were looked at.
- **An admin allows a mail server on the page "Servers"** ([#460](https://github.com/MitchCroft/Unlisted/issues/460)), by its name, its port and whether it is for sending or for reading. Ports 80 and 443 are refused. The list is only in the database: no setting and no environment variable opens it. It is read again each time, and an entry that is damaged allows nothing. Before an admin takes a server back, the page says how many mailboxes use it, and the server counts them once more. Their next job then connects to neither of their two servers, whichever of them it was. A test of the mailbox asks the one for sending first, so it still asks that one when only the one for reading was taken back. A server on the internet at a usual port needs no permission, so taking it back stops nothing, and the page says so. A job that is on may still reach it until its next call of upstream.
- Two programs get the password: upstream, and the app's own check of the mail server before a send. Both run in the sandbox, and get it only through the environment of that one process.

### Connection health

- A scheduled check (daily, off-peak, with random delay) runs each person's `test()` without sending anything. A revoked app password or changed provider setting then shows up as a reconnect prompt before a job runs into it.
- The result is stored on the mail connection and shown on the dashboard. A failure raises `credentials_failed`.
- After two consecutive failed logins the app stops trying until the user reconnects, because providers may lock an account after repeated bad logins.
- The check also confirms that the connected address matches the profile email or an alias the provider allows sending as, and that the reply folders (inbox, plus spam or junk) can be read.

### Which address to use

Upstream sends From the profile email, and brokers match requests on it, so the choice matters. The wizard asks one plain question, "Use your everyday address or a separate one for this?", and explains the trade-offs:

1. **Everyday address.** Best chance that a broker finds the record. Replies sit in the normal inbox, and the request confirms to the broker that the address is live. This is the default.
2. **Separate address for removal requests.** Keeps replies apart and limits exposure of the everyday address. The broker may not hold it, so matching leans on name and location. Upstream supports this directly: with `reply_only` on, the new address sends the letters and is never given to brokers as a lookup address, letters list only the other addresses to find the person by, and brokers are asked not to add the sending address to their records.
3. **Family-domain aliases.** One mailbox on a domain the family controls, with a send-as alias per person. The app logs in as the main mailbox (`FDB_SMTP_USER`) and the letter goes out From the alias. It needs a provider that allows send-as and lets the main mailbox read mail sent to the alias. Upstream has a stronger version of this idea: with `alias_domain` set to a catch-all domain of the person’s own, every broker is written from an address of its own on that domain, which also shows which broker leaked or sold an address. Only the person can set it, through the interactive CLI, and it needs a mail server that accepts any local part on the domain. Untested end to end, so verify it in the spike.

For a child, the address must be one a parent controls.

### Future: API transports

Upstream already has Gmail API and Microsoft Graph transports, which remove app passwords, but it expects each person to make an app registration of their own, which non-technical users cannot do. An operator-run flow would hold one registration, sign people in through the browser and hand upstream short-lived access tokens in `FDB_GMAIL_ACCESS_TOKEN` or `FDB_GRAPH_ACCESS_TOKEN`. That is the biggest usability gain available. As far as is known, Google keeps OAuth refresh tokens for unverified apps in testing mode for only seven days, so this needs either app verification or an admin-run Google Cloud project, and should be treated as its own project.

## Notifications

The app turns state changes into typed **events**. Events become entries in the in-app inbox and, depending on each user's settings, messages on external channels. Channels are plug-ins behind one interface: a name, the fields that a person fills in, `prepare`, which checks them, and `send(target, message)`. Everything else is the same for all of them: who gets what, further tries, the test message, and the note about a failure. The inbox is not a plug-in: it is saved in the same step as the event, so nothing can keep a message from it ([decision 0019](architecture/decisions/0019-events-and-messages.md)).

### Channels

| Channel | Settings | Status |
| --- | --- | --- |
| In-app inbox | None. Always on. | Version 1, mandatory |
| ntfy | Server URL, topic, optional access token or basic auth | Version 1 |
| Email | Uses an optional admin-configured system sender, to the account's email | Version 1 if a system sender exists |
| Generic webhook | URL, optional headers, JSON body template | Later |
| Apprise | One Apprise URL per user, which opens up 100+ services such as Telegram, Discord and Pushover | Later |

**ntfy specifics** ([decision 0036](architecture/decisions/0036-messages-through-ntfy.md)). No server is filled in, unless the operator has set one for everybody (`NTFY_SERVER`). Each user gets a long random topic by default, so topics cannot be guessed, and can enter their own server, topic and token. The topic is a secret: it is sealed together with the token and the address of the server, and shown once. Whoever changes the address enters topic and token again, so neither can go to another server. A server in the home network works only if the operator names it in `OUTBOUND_ALLOW`, and one without `https` only if its `http://` address stands there. Where the ntfy server enforces access control, the token must carry write rights to that topic. Mobile push reliability depends on the user's own ntfy setup, which is why the in-app inbox is mandatory.

### Events

| Event | Default severity | Meaning |
| --- | --- | --- |
| `letters_ready` | Info | First letters or answers are written and await review |
| `action_needed` | Warning | A broker needs something from the user: a form, an ID decision, more details, a link to check, an unclear reply, or a letter came back |
| `reply_received` | Info | A broker answered and it was classified |
| `reminder_ready` | Warning | A reminder is written and awaits review |
| `request_overdue` | Warning | A broker did not answer within upstream's waiting time, and a reminder is written |
| `batch_sent` | Info | A batch was sent |
| `final_notice_due` | Warning | A broker refused twice and the regulator step is next |
| `credentials_failed` | Critical | The mail server refused the password. The mailbox needs a new connection, and the person's schedule is paused (#24). A lost connection does not raise it |
| `job_failed` | Warning | A job failed, for any reason, also when it never started or was cut off. The job runner raises it, once for each job |
| `work_on_hold` | Critical | The work for a person has stopped, because their folder is not as the last job left it (isolation rule 7). Only for admins |
| `weekly_digest` | Info | Summary of counts and open actions |

### Behaviour

- Users choose channels and which events go to each. Defaults: critical and warning events go to every enabled channel, the rest go only to the inbox.
- The page "Messages" is in the menu with the number of unread ones, and the link in a message outside the app opens that message there. The page "Messages outside Unlisted", reached from "Your account", has the channels: on or off, what goes there, a test message, a change, and removing one, which asks first. It says what leaves the app, and who can read it.
- Everything about a stored channel but its topic, its token and its password is on that page, and neither the page nor an answer of the server has those. A topic that the app made up is shown once, when it is made.
- An account has at most five channels, and five test messages an hour.
- Messages never contain letter text, broker reply text, email addresses or credentials. They carry one of a few fixed sentences, with a number at most, and a link into the app, since ntfy and webhook messages leave the system. An event itself holds only references of requests, and for a failed job a word from a fixed list, so nothing else can get out. Names go into a message only if the person switches that on ([#428](https://github.com/MitchCroft/Unlisted/issues/428)).
- A person gets one message for each kind of event and job, so a burst of replies becomes one. What the same job adds later goes into the same message, which becomes unread again, and gives no second message outside.
- Opening a message in the inbox marks it as read. One message, or all, can be marked as read or as unread. Reading a message finishes nothing: what has to be done stays on the overview until it is done.
- A delivery failure on an external channel is recorded and shown to the user, but never blocks the job that raised the event. There are three tries within a minute, and none after a restart, because the inbox has the message.
- What is for admins only goes to every admin, whether or not they may see the person. It names the person, and is gone from an account that is no admin any more.
- A shared person notifies every account that has `manage` rights, unless that account turned the event off for its channels. The access check is asked when the event is raised, before each try to send, and whenever the inbox is read. So the messages about a person are gone from an account as soon as it may not see the person any more.

## Jurisdictions and coverage

Upstream supported 20 jurisdiction keys on 3 December, including an `other` fallback, and had 84 on 1 January (South Korea, New Zealand, the Philippines, Thailand, the Netherlands and Germany among the additions). The app must read the list from upstream at run time and treat jurisdiction as data, so every supported place is shown in the same way and nothing is Australia-specific in code.

**Decided by the owner on 29 December 2026 ([#189](https://github.com/MitchCroft/Unlisted/issues/189)):** the app writes no notes of its own about any place's law, and gives no place a level such as "full right" or "limited right". It has no broker lists of its own either: upstream is the only source of brokers. This follows from [decision 0007](architecture/decisions/0007-upstream-handles-legal-requirements.md).

### Principles

1. **Jurisdiction comes from upstream.** The adapter reads the keys upstream supports and the app shows display names. A jurisdiction added upstream becomes selectable without app code changes.
2. **Only upstream's data about a place.** For the chosen place the app shows the law that upstream uses there now, how long upstream waits before a reminder ("we wait N days before a reminder", never a legal deadline), and the regulator that takes complaints, if upstream names one. The app does not sum up the law, and does not say how strong a right is.
3. **Honest expectations.** A coverage panel in onboarding and on the dashboard shows this data. For a place outside the US it adds one general sentence, the same for each of them: many of the listed brokers may not be bound by the law there.
4. **Steps beyond brokers.** For some jurisdictions upstream lists extra steps, such as do-not-call registers, credit-report access or bans, identity-theft help, a state deletion service, or browser privacy signals. The adapter surfaces them as an "Also do" checklist the person can tick off. The app adds no steps of its own.
5. **Upstream is the only source of brokers.** It ships reviewed local brokers, each with an evidence link and the places it applies to, and writes a letter only to brokers that apply to the person’s place. The app adds none, neither from a list of its own nor through upstream's `add` command. New local brokers arrive when upstream is upgraded. Neither the app nor the agents who work on it report missing brokers to upstream: nothing is submitted there without the owner's separate approval.
6. **Moving.** A person's jurisdiction can change. The app warns that letters already sent keep the law they quoted.
7. **Tests.** Letter snapshots exist per jurisdiction.
8. **Count what is on offer.** For each person’s jurisdiction the coverage panel counts, from the broker list itself, how many brokers apply, how many have an email address and how many take only a form. For Australia that was 12 on 28 December (eight by email, four by form), next to the US-registry brokers that apply everywhere.
9. **Two optional classes are off by default and belong in settings:** sellers of work contact details (`business on|off`) and platform entries such as social media and shops (`apps on|off`, and named only with `--match` even when on). The wizard explains both in plain language.

### Worked example: Australia

Upstream's Australian letter relies on Australian Privacy Principle 7.6 (stop direct marketing, name the source) and 11.2 (destroy or de-identify what is no longer needed), because Australia has no general deletion right. Many brokers on the US registries may not carry on business in Australia, so for them the letter is a request, not a demand. The app does not judge this itself: it shows upstream's data and the general sentence. Upstream lists extra steps for Australia (Do Not Call Register, free credit reports, credit bans, IDCARE) and names the Office of the Australian Information Commissioner as the complaint route. On 28 December upstream ships 12 broker entries that apply only to Australia, and about 720 of the 903 brokers with an email address are eligible for a letter under an Australian profile (counted by running upstream’s own coverage check on its list). By email (8): Cotality Australia (formerly CoreLogic), Equifax Australia Marketing Services, Lead Lists, List Factory, Reverse Australia, Conexum, Data Solutions Australia and Thryv Australia. CompanyData.com, listed here earlier, has since been left out of the list because it says it holds no consumer records that a letter could match. By their removal forms: Experian Australia, smrtr, iD4me and Person Lookup. It also records Australian companies it checked and left out, with reasons: for example Quantium, which says it does not sell personal information, and Oracle Advertising, which closed in 2024. Credit reporting is outside upstream’s scope, so credit-report steps stay in the extra-steps checklist. Every other jurisdiction follows the same pattern.

## Core workflows

### 1. First run (admin)

1. Open the app, enter the setup token from the container log, create the local admin. With a sign-in service it depends on the settings who becomes the first admin:

   | Settings                                                    | The first admin                                                                                                  |
   | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
   | A group for admins, and no passwords                        | Whoever of that group signs in first. There is no code, and no page asks for one                                 |
   | A group for admins, and passwords                           | The same, also when accounts are not made automatically. The code works as well, until there is an admin         |
   | No group for admins, and passwords                          | Only whoever has the code. Somebody who comes through the service before that gets an ordinary account at most    |
   | No group for admins, and no passwords                       | The app does not start                                                                                           |

   Whoever becomes an admin through the service goes on with the next step as well.
2. See whether the settings are right: the public base URL, the sign-in service if there is one, the data folder, the encryption key and, where something is wrong with them, the limits of the jobs and the installed program that writes the letters. What could not be looked at is named, and then the page does not say that everything is ready. Each problem has its code. The app says only what it has looked at in that moment, and “Look again” looks at all of it anew. Somebody can go on at any time, also while the app looks and when that fails, and while something is wrong, because everything but the letters still works. HTTPS belongs to the reverse proxy, so the app only says whether the address fits. Only an admin can see this page.
3. Optionally add a system mail sender. A sign-in service and a default ntfy server are set in the environment.
4. Invite users or enable auto-provisioning.

### 2. Onboarding (per person)

1. **Sign in** by any enabled method.
2. **Consent.** Plain-language screen: letters are sent in the person's own name from their own mailbox, they are responsible for them, and the app is not legal advice. It lists what is sent (name, email addresses, city, region, country) and what is never sent (street address, birthday, phone, ID). It tells everyone that a broker may send back a copy of what it holds about them, which can be more than the letter gave. When the person is a child, it shows the parent or guardian the sentence that upstream's English letters use, “This is my own request about my own personal information”, before they consent. The app stores who agreed, when, whether it is the person's own request or that of a parent or guardian, and the whole text that was shown. The text is in `packages/core/src/people/consent-wording.ts`, and a changed text gets a new id.
3. **Profile.** Full legal name, as the letters call it (upstream also accepts a single word), one or more emails, town or city, region, country. The town and the country are needed, because the letters state them (upstream needs neither). Somebody who was saved without a town stays as they are, and is asked for it the next time that their details are saved. The jurisdiction is suggested from the country and can be changed.
   - **Where the person lives.** The wizard asks for the place they live in now and says that the letter will state it. It stops when the country differs from the chosen place's country, or when the region is the name of another place on the list. If it cannot tell, it asks the person to confirm. Upstream itself refuses only some of these contradictions, and the wizard explains such a refusal in plain words.
   - **China, Hong Kong, Macao and Taiwan** are on the list, with an explanation that automatic letters are not available there yet. No job is started for them.
   - **Later changes.** Changing details later rewrites the letter or form text of each request of which nothing has gone yet. Once a letter or form of a request went, everything that still waits for it keeps the old details, because upstream does not rewrite it: a follow-up (an answer, reminder or notice), the text for a form that the broker asked for, and the letter when it has to go again to a new address. Letters already sent keep what they said. A consent stands only for the details it was given for, so the owner has to give it again after a change, and nothing is sent until then ([decision 0010](architecture/decisions/0010-people-and-consent.md)). The app marks what waits with the old details, as described below.
   - **Stopping.** The owner can take the consent back at any time, and so can a delegate whom the owner allowed it. From then on the app sends nothing in the person's name: no letter, reminder or answer. A send that is on its way already ends in the next pause between two letters, so usually no other letter or one more goes, and the screen says so. What had not gone still waits. If somebody agrees again, none of it goes until a person has looked at it. The app still reads the replies to what was sent. Only the owner can agree again. The history shows who took it back and when.
4. **Mailbox.** Choose or confirm the preset, follow the guide, press Test connection. Alternatively choose the manual send page, which is saved at once when the owner does it. The server lets nobody finish the set-up without one of the two.
5. **Choose brokers.** Default to a small starting set, likely people-search sites, with an option for all. Explain the trade-off: a letter tells a broker who the person is, and some brokers hold nothing until they get one. Per-broker exclusion is available, and two optional classes are explained here and off by default: sellers of work contact details, and platform entries such as social media and shops. Choosing all brokers, or the sellers of work contact details, lets more companies get the name and address. So the screen says how many more, and saves the choice only after a yes from the owner of the person. That is no new consent, and going back to fewer needs no yes. After a move to another place both start again with the fewest, and the screen says so and asks again ([decision 0010](architecture/decisions/0010-people-and-consent.md)). Letters that wait for companies that are not chosen any more are taken out the next time that letters are prepared, and the screen says how many. For non-US jurisdictions, state that many listed brokers may not be bound by local law and show how many local brokers upstream already lists for their place.
6. **Checking and alerts.** Every batch is reviewed, and the page says so. Another choice comes with autopilot. Somebody can also choose here where messages go outside the app, or leave that out: the set-up can be finished without it, and the same is on the page “Messages outside Unlisted” later. These messages belong to the account of whoever is signed in, and not to the person whose set-up it is, so this part needs no saved details.
7. **First run.** Finishing the set-up queues a `prepare` job, once, and the app shows progress: how many letters are written so far. Nobody knows the total before the end ([why](research/upstream-findings.md#leaving-out-marking-as-sent-and-forms)), so the app shows none.

### 3. Job cycle

Every upstream run is a **job** with a kind. The app serialises jobs per person.

| Job kind | Does | Upstream equivalent |
| --- | --- | --- |
| `prepare` | Refresh the broker list, write the next batch of letters and reminders. Never sends. | `auto` without `--send` |
| `send_approved` | Send what has been approved. | `send` |
| `read_replies` | Read the mailbox, classify replies, queue answers and notices. | `inbox` |
| `chase` | Write reminders for brokers that have not answered within upstream's waiting time. | `chase` |
| `act` | Apply a user decision. | `sent`, `skip`, `noid`, `formproblem`, `reply` |
| `update_profile` | Hand changed details of the person to upstream. | `setup` |
| `test_mailbox` | Sign in to send and to read, and say whether it works. Sends nothing, opens no mail, and does not touch the person's folder. | none |

A job waits (`queued`), runs (`running`), and ends as `done` or `failed`. It never goes back, so nothing runs twice by itself.

- **A job that was cut off by a restart or a crash is marked as failed, and the person starts it again** (owner's decision, 29 December 2026, #12). Upstream may have been in the middle of a batch, and a repeat could contact brokers twice. After a crash, this shows about 2 minutes after the app is back, and that person's next job waits as long. When the app is stopped properly, it tells a running job to stop, and a job that ends within 6.5 seconds is marked as failed at once. Jobs that had not started stay in the queue and run when the app is back.
- **Limits:** a job is told to stop after 30 minutes, because letters leave two seconds apart and a large batch is slow. Two people's jobs run at the same time. Both are constants in `packages/jobs`. A job that was told to stop counts as failed, whatever it reports.
- **Order:** a person's jobs run in the order they were queued. People take turns, so somebody with many jobs does not hold up the others.
- **Rights:** the right to manage the person is checked when a job is queued and again when it runs (isolation rule 2). A job whose requester has lost it, or whose account was deleted, fails without running. A job that is already running then goes on to its end. Only when the person is deleted is a running job told to stop, within 15 seconds.
- **A job can fail without having run,** and the person then starts it again. This happens when the database is slow to confirm its start, or loses the answer. It happens when the right to manage the person cannot be checked, because the database refuses that question or was too slow to answer it twice. It also happens when this version of the app does not know the job's kind or one of its arguments, because a newer version queued it, and when its record is damaged. The log says which it was.
- **No reminder after a look that failed.** A reminder says that no answer came. If the last look into the mailbox failed, nobody knows that, so no reminder or final notice is written, approved or sent until a look works, the person sets it aside, or they say that they looked themselves (owner's decision, #183; [decision 0029](architecture/decisions/0029-reading-what-companies-answer.md)).
- **New letters get the details of now.** The database knows which version of a person's details upstream has in their folder. It forgets that before it hands over others, and notes the new version only after upstream has said yes. A `prepare` job that finds another version there, or none, first does the work of `update_profile`. So a change of the details that was cut off, or whose job never ran, does not leave the old name in new letters. One gap stays: if somebody changes the details just while that job hands them over, it still writes with those from before. Nothing is sent by it, the next job hands over the new ones, and a send compares the versions first (#178).
- **What the app can do so far:** `update_profile`, `prepare`, `send_approved` and `act`, so letters are written, wait, and go once somebody has approved them ([#178](https://github.com/MitchCroft/Unlisted/issues/178)), and `test_mailbox`. The server takes an approval over HTTP since [#180](https://github.com/MitchCroft/Unlisted/issues/180). The pages to check, send and see what came of them ([#184](https://github.com/MitchCroft/Unlisted/issues/184)), and those for letters that somebody sends from their own mail and for everything that went ([#185](https://github.com/MitchCroft/Unlisted/issues/185)), are in `apps/web`. "Check now" looks for replies, and since [#183](https://github.com/MitchCroft/Unlisted/issues/183) the server also takes answers that came by post or phone, words for the history, and what somebody says about a form. Since [#186](https://github.com/MitchCroft/Unlisted/issues/186) their pages are there too. If a letter still waits, "Add an answer" shows it and asks whether the person sent exactly that letter themselves. A form of a company opens only by a press, and the app gives its page nothing: the person copies each field. A job of any other kind fails without running.
- **How often:** 12 jobs of a person can be started at once, and then one more every 5 minutes. Approving letters has a count of its own with the same numbers. Saying what became of letters can be done 120 times at once, because it can be one press for each letter of a day. After that a request gets the number of seconds to wait. It counts for the person, whoever asks, in the memory of the app, so a restart clears it.
- **When the app starts,** it first makes the folder `people` if nobody has a folder yet, then the folders of people who were being added when it stopped, and deletes replies that are too old. Only then, and once it answers requests, the first job starts. If the folders of the people are not there or cannot be trusted, the app starts all the same, so that everybody can read what is there, but no job starts until the next start (`DISK-02`, or `DISK-01` when the disk refuses).
- **What is kept:** the kind, what it was about, who asked, the state, times and the exit code. An error's text is not stored. The log has the job's id and the error's class and code, the table and column of a damaged value, and when upstream did not do its work, also why, in the app's own words. The record of a failed job has a word from a fixed list that says why. The app has one sentence for each, which says what to do next, and says that a letter may arrive twice only where that is possible. Everybody who may manage the person gets one message about it, also when the app was gone in between ([decision 0023](architecture/decisions/0023-why-a-job-failed.md)).
- **What a job was about** can only be a reference of a request, a fingerprint, a count or a word from a fixed list. The database code refuses everything else, so names, addresses and pasted text cannot get into the record.

Schedule: per person, default weekly, with a Run now button. Upstream writes 20 letters per `prepare`, so a full list takes several months.

### 4. Review and send

1. After `prepare`, the person sees a review screen listing each drafted letter: broker, law quoted, and full text.
2. They approve all, approve selected, or skip individual brokers. Skipping runs upstream's `skip`. Letter text is not editable in version 1, because upstream generates it from legal templates.
3. Upstream's `send` sends everything waiting, so the app must leave only approved items queued at that moment. Because jobs are serialised per person, nothing new can arrive between review and send.
4. Approval triggers `send_approved`. A failure is reported without marking anything sent.

**What an approval is** (part one of #178, [decision 0024](architecture/decisions/0024-approvals-and-open-questions.md)). It stands for exactly the letters that were on the page, word for word, for the details and the agreement of that moment, and for the mailbox. It counts once: a second press or a second window starts nothing. It stops counting when any of these change, when other letters wait, and when an admin says "use what is there". `mayBeSent` checks that before the first letter and before each batch.

**How the job sends** (part two of #178, [decision 0028](architecture/decisions/0028-the-job-that-sends.md)). It looks at everything, has upstream leave out what the person left out, and looks at everything again. If one of those letters still waits then, nothing goes, because upstream sends all that waits. Right before the first letter it saves that letters may be on their way, and before each batch it looks once more. If anything does not fit any more, or nobody can tell, nothing else goes. It sends only with a mailbox that passed its test as it is saved now, and not for somebody whose account was disabled. It begins no batch when the time of the job is nearly over. A send is never tried again by itself, and what did not go needs another approval. The person can also set letters aside without sending any, or mark those that they sent themselves (`act`).

**A reminder that somebody set aside stays away** (#289, owner's decision). Upstream forgets that somebody set a reminder aside, and writes it again the next time. So the app remembers it, in the step that saves the approval or the job that sets it aside. From then on:

- Each job that writes letters takes such a reminder out again, before it ends.
- The job that sends looks as well, and takes out one that is there all the same, for example because a job was stopped right after upstream wrote it. No other letter waits because of that.
- No page and no message shows one that upstream still has. The history says once that the person set it aside.
- The owner of the person can undo it on the page of the company. Then it is written again the next time the app looks for what is due, and it waits for approval as any other. Until it has gone, the app names the regulator as it did before. Helpers read that only the owner can undo it.
- If what is stored is damaged, no reminder of that person goes, and the log says JOB-10. Undoing it for one company keeps the others back.
- It is about reminders that go by mail. Where the company takes only forms, the reminder is a form, and nothing goes by itself.

Each row has its reason. What somebody said about an answer is another reason (see below). An undo takes away only that the person set the reminder aside. Any other reason for that request stays, also one that only a later version knows, and so does every row of another request. The answer to the undo says which reason is left (`stillKeptBack`), so that no page promises a reminder that does not come.

**What an unclear answer means** (#523, owner's decision, [decision 0038](architecture/decisions/0038-what-a-person-says-that-an-answer-means.md)). When the app cannot place an answer, a person can say what it means. It counts for this one answer of this one request. Nothing is matched with it, nothing is guessed, and upstream is taught nothing.

| Somebody says | Where the request stands | What goes |
| --- | --- | --- |
| They say it is deleted (`deleted`) | “They say resolved”, as “You said: they say it is deleted” | Nothing. Letters that wait for this company are taken out, and no reminder goes |
| They say they have nothing about me (`nothing`) | “They say resolved”, as “You said: they say they have nothing” | The same |
| They want an ID or more details (`details`) | “Needs you” while an answer waits, “Waiting for them” once it went | Upstream writes one answer that declines, once for a request. It waits for the owner's yes like every letter. The reminder comes as usual |
| They refuse (`refused`) | “You can complain”, as “You said: they refuse” | Nothing, as with `deleted` |
| I am not sure (`not-sure`) | As before anybody said something | An answer that declines and still waits is taken out. The next reminder that is due comes again |

- **It is never the word of the company.** The answer stays one that the app cannot place. The status, the list, the numbers (`saidHere`) and the timeline say who said it, and when. A helper who may only look reads “Somebody said”.
- **Only about the newest answer, and only while the request is open.** A receipt changes nothing. An answer with a meaning ends what was said before, which stays in the timeline. Another unclear answer asks again, and reminders stay back until somebody has said what that one means.
- **Nobody's press counts for what they did not see.** The page gets a mark of the answer, of what was said about it, of where the request stands and of the letters that wait, and sends it back. If any of that has changed, nothing is saved (`changed-since`).
- **What was approved before does not go.** An approval that names a letter to this company is ended as a whole while its job has not begun, and the owner looks again. That is also so when the letter was left out there, because it can be the very answer that is wanted now. The page of the letters says why nothing went (`answer-said`). An approval without one goes as it was approved. Nothing is saved while the job for such an approval runs, while any letters go and upstream has something to do for the choice, or while upstream is being told something about this request, and the page says so. A job that died keeps nobody from it, once the app has noticed.
- **What was said last is what upstream ends up with.** Somebody can take “ID or more details” back and say it again before the letter was taken out. Then it is taken out, and written again after that. It is never there twice. A stop between the two loses nothing, because both wait in the queue. After a stop in the middle of one, the work for the person is on hold and what waits fails, as always, and the same press asks for the letter again.
- **Where upstream cannot write the answer that declines, it is not asked,** because it would put the request on hold without an address. Then only the note is there, and the answer to the page says why (`noAnswerBecause`).
- **Who can say it:** the owner, and a helper with “manage” who can read the answer. While a letter for this company waits, only the owner, because they decide what goes.
- **Damage keeps reminders back** (JOB-10), as with one that was set aside.
- **What stays different from a real answer:** upstream asks a company that deleted something again after 180 days. It does not know of this, so that does not happen.

**What the page says of a send.** While it goes on, it counts only the letters that may go today, and says how many wait for another day. Afterwards it says of first letters that had no turn that they still wait, and does not count them as letters that did not go (#546). It names no reason as if it were known: the limit that counted for a send is not stored once the send is over, and the operator can have changed it since. Upstream also keeps some letters back by its rules by region, without a word (#556). After a crash, letters that upstream has noted as sent are shown as sent, also while the person's work is still on hold. Of the others the page says that nobody knows, and never that no letter went (#550).

**A reminder to a company that did answer** (#560). The text of a reminder speaks of no answer. When that company has sent an answer whose meaning the app could not tell, the page says beside the reminder, and in the last question, that the company did answer and on which day. That counts also once somebody has read it. The steps for sending it by hand say the same (#569); on the page of the company, the words of that answer stand above them. Nothing is kept back for it: whoever approves decides.

**A letter that goes again, to a new address** (#266, owner's decision). When something went for a request and the company has another address since, its letter waits once more. Upstream sends it with the next send, and cannot leave it out. So the list, the letter and the last question say that it goes again, on which day the request went before, and to which address it goes now. It has no "Set this one aside", and the server refuses that as well (`letters-changed`), because the send would only stop at it. It is not counted among the companies that learn something for the first time. One letter that must not go holds back all others: whoever does not want it sends no letters for now.

**A letter that upstream counts as sent although it did not go** (#266). When the company writes again before such a letter went, upstream notes it as sent. Then the page of that company says that the letter to the new address did not go, and offers its text to copy. It is in no list of letters that went and in no number. The app says so only when it is certain ([decision 0011](architecture/decisions/0011-stored-requests.md)). It goes away when the letter waits again or goes, and once they say that it is settled only the timeline has it. Nobody can note in the app that they sent such a letter by hand.

**A text with the old details** (#254, owner's decision). Once something went for a request, upstream does not write again what still waits for it, so after a change of details it keeps the old name, addresses or place. The app marks each such text as "Written with your old details", says what has changed since, and leaves the decision to the person. Nothing is thrown away by itself, and which letters go does not change.

- **Where.** On the page for checking, in its list and in the last question; on the page of the company, also beside the steps for sending by hand; above the steps for a form; and on the page with the details, with a link to each company.
- **What can be done.** A follow-up can be set aside. A letter that goes again cannot, as above. What somebody sends or submits themselves can be corrected by hand.
- **Only when it is known.** The app keeps which details each text was written with, and looks for no name in a text. Where nobody can tell, it says "Perhaps written with your old details" and that it cannot tell ([decision 0011](architecture/decisions/0011-stored-requests.md)).
- **The subject of a follow-up** (#582) goes on with that of the first letter, which usually has the name in it. So after a change of the name it still has the old one, also where the text has the new one. One sentence beside such a letter says so: on the page for checking, on the page of the company and with the steps for sending by hand. It does not count as written with the old details. Nothing is offered for it, because the next follow-up has the same subject, and with another subject the company may not see that the letters belong together. Where nobody knows with which name the first letter was written, nothing is said.
- **Another choice for the same home.** A country can get a choice of its own later, such as Sweden, which was part of the EU choice before. Whoever takes it has not moved. Their first letter counts as old only if upstream would write other words now, and then the reason is the law, not where they live. A final notice counts as old because it names another authority.
- **While upstream does not have the newest details,** from "Save" until a job has handed them over, each letter and form that waits says that it may still have the old ones. That counts also when the job failed, or when no job was started because upstream writes nothing for that place. The app sends nothing in that time, but somebody can send a letter or submit a form by hand.
- **After a move** upstream sets aside what waits for a company to which it does not write for the new place. The page of the company and the page with the details name it, until they say that it is settled, something else waits or goes, or the person moves again.

**What the page gets and sends back** (#180). It gets the letters with a fingerprint of each, and one of the list, the agreement and the mailbox. An approval sends exactly these back, and the server compares them and works out none of them again. So a page from before a change gets "something has changed", and a second press gets the answer of the first. Only the owner of the person approves, sets letters aside and says what became of them. Whoever may manage the person can mark a letter as sent by hand. Each no has a reason of its own (`Refusals`), so that the page can say what to do next. While letters go, the page gets those that upstream has noted so far. **The app learns only from a send that a letter waits for a company that is not chosen any more.** It then says so, and one press takes these letters out without writing new ones.

**When nobody knows whether a letter went,** for example because the app was stopped in the middle, the person is asked: "It went", "It did not go" or "I cannot tell". After "I cannot tell" they choose to send it again, which can make it arrive twice, or to count it as sent, so that the company may never get it. Such a letter is shown as "Counted as sent. Nobody knows whether it went.", and never as one that went (#589). About several letters there is one question with one list: "Which of these are in the folder “Sent” of your mailbox?" (#551). They tick those that are there, nothing is ticked before, and one press notes all of it or nothing. The page says how many can have gone at most, or that it cannot tell. If nothing is ticked, or more than can have gone, it asks once more and then takes the answer. About several letters of which they cannot tell there is a second list: "Which of these should go again?" (#585). Nothing is ticked before, those that are not ticked count as sent, and one question says what follows for both before it is noted. While the folder of the person cannot be read, some of these letters may have gone for certain, so the page says that instead and takes no answer. Until they have said something, no job of this person writes or sends. After "I cannot tell", new letters are written, but nothing is sent before that choice. The question is saved before the first letter goes, so it is still there after a crash. If the app cannot tell upstream that a letter went, the owner of the person can close the question. That letter then goes again only when somebody says of it that it may arrive twice.

**At most 50 letters go in a day** for each person, or another number from 1 to 500 that the operator has set with `LETTERS_A_DAY`. First letters above that wait for another day, and for another approval. Answers and reminders count but are not held back, and every letter that the mail server refuses counts too. Upstream cannot send answers and reminders alone while a first letter waits, so once a day one approved first letter goes along with them above the limit. After that they wait for the next day as well, unless no first letter waits, and the person is told. A day begins at midnight in the time zone of the operator (`TZ`).

**How approved letters go.** The adapter sends them in batches of 10 first letters. All answers, notices and reminders go with the first batch, because upstream cannot hold them back. If the mail server refuses one of those for its text, each further batch tries it once more, after all others. That is a nuisance, but between two batches the app looks again at everything that it checks before one. Upstream ends a batch after three such refusals in a row. If other letters did not have their turn by then, the send says so. Those that were never refused get their turn with the next one, or after a few more if more than three letters are refused, because refused letters go last. **One that was refused once can stay behind for good:** behind three letters that are refused each time it has no other turn, although the mail server would take it now. These can be answers, which upstream puts before first letters, or first letters, for example to three companies whose mailbox is always full. The app cannot change that order. The way out is to set aside the letters that the result names as refused each time, or to mark them as sent, and the screen has to say so. It also has to say that a letter that is set aside never goes, and that a first letter that is set aside leaves its company out from then on.

- **Before each batch** it checks that the job still has the person, that what waits is exactly what was approved, word for word, that there is room to record what goes, and that the person's consent still counts. Without room, upstream would send the same letter again with every further send (#240). If one of these is not so, nothing more goes.
- **Nothing goes while a first letter waits for a company that is not chosen any more** (#391, #398). A job reads the choice from the person when it runs, because somebody can go back to fewer companies, or move, after the letters were approved. The adapter compares it with what waits before it asks the mail server. If one letter is for somebody else, nothing is sent and the result says so (`not-chosen`). The next `prepare` takes those letters out, and then the person looks at what is left. Right after somebody saves a choice for fewer companies, the server starts one that writes nothing new (#501). If that job cannot start or finish, nothing is lost, because the send looks all the same. After one that failed, "Send" stays off and one press starts it again, until a later `prepare` is done. A send looks at the choice once, when it begins.
- **A letter that may have gone is never taken out.** The record says that it never went, so only the app knows. The job asks the person what happened to it, and tells `prepare` about each one without an answer (`mayHaveGone`). As long as one is for a company that is not chosen, nothing is sent. If that company sells work contact details, no new first letters are written either, unless only people-search sites are chosen.
- **The mail server is asked before the first letter** (#350, [decision 0014](architecture/decisions/0014-ask-the-mail-server-first.md)). Once in each send, the app signs in as upstream will, names the person as the sender and asks about up to five of the companies that wait, one after the other, until the mail server takes one. Then it leaves. No letter is begun, so nobody gets anything. If the mail server refuses the sender or all of those companies, takes nothing for now, or gives an answer that nobody can read, nothing is sent, every letter still waits, and the result says why. **A yes is no promise:** the mail server can still refuse the letter itself, or change its mind. **"Cannot tell" is not "refused":** the app shows the two as different things. In both cases the person can choose to send all the same (`sendAllTheSame`). Then the mail server is not asked, and the next rule is all that protects the letters. The screen has to say what that can cost. **Companies that are really gone cost several tries.** If up to four of them come first and the next one is there, the mail server says yes, and the send then ends at the first one that is gone, because of the next rule. That letter is off the list, and all others still wait. So the person has to send once more for each of them: five times for four. That stays, because it is the careful side: a send never goes on past an address that is refused before the mail server took a letter. With five or more it is more often, and setting aside the letters that the result names is the short way ([the numbers](architecture/decisions/0014-ask-the-mail-server-first.md#what-companies-that-are-gone-cost)). Addresses with special characters are left out of the question, because not every mail server takes them, and the log says how many. If the person's own address is one, or each company gets a letter from another address, the server is not asked at all.
- **The mail server has to take a letter first.** Until then, and after each address that it refuses, a batch has one first letter. Upstream takes almost every refusal for a missing address, takes that letter off its queue for good and keeps no word of the reason. So a mail server that refuses everyone, for example because it does not accept the person's own address, would use up all letters. The job ends when no letter was taken yet, or when two addresses in a row were refused. The result names the letters whose address may well exist: two or more refused in a row, or none taken at all. A single one between letters that went is not among them. The app cannot bring any of them back. The person can use the page that is on record for the company, but often that is only its front page or its privacy policy. The first try also takes all reminders, answers and notices that wait along, which can be nearly everything. That is why the mail server is asked first, and why the next rule is there.
- **A batch can also end in the middle, in the pause between two letters** (#364). Upstream saves its record after each letter and then waits two seconds. The app only reads that record while a batch goes out, and tells upstream to stop in such a pause for one of two reasons:
  - _The mail server refused two different addresses in a row._ So a mail server that begins to refuse everyone in the middle of a send costs two letters, and not all that is still to come. Two companies in a row that are really gone end the send too, and the person sends again.
  - _The person's consent ended,_ or nobody can tell whether it still counts. The send looks at it in each pause. It goes only by the consent that it began with, so agreeing again at once does not let it go on. The result is `no-consent`.

  **A stop never comes in the middle of a letter on purpose.** The app knows a moment at which the last letter was not in the record yet, and counts the two seconds from there. When less than half a second is left, it waits for the next pause, so one more letter goes. "Nothing may have gone" is only said when upstream was told to stop before the pause could be over, and has written nothing after that. If the computer stood still at the wrong moment, the result says that one letter may have gone. A record that cannot be read for a moment stops nothing. If a new release of upstream saves or waits differently, a test fails.
- **The first failure ends the job, and nothing is sent again by itself.** The person decides whether to send the rest. An error that comes after each letter of a batch had its result is no such failure: one when the connection ends, or three refusals in a row of letters that were refused before.
- **The result comes from what upstream recorded,** not from its answer. If the connection or the job was lost in the middle of a letter, or upstream could not save, nobody knows whether that letter went. The result then says so and, where it can, names the letter: sending again could mean that the broker gets it twice.
- **Reading replies** works the same way: one try, a reason if it fails, and what changed is taken from the record. If upstream was cut off after it saved, the result also says for how much other mail the person should look in their own mailbox. **If the mail has made the person's record unusable,** the person has the record from before the check back when it ends, nothing counts as read, and the result says so (`RECORD-01`, [decision 0016](architecture/decisions/0016-record-put-back.md)). If something else has saved the record during the check, it may have sent a letter. Then nothing is put back, and the person's jobs stop. No check is repeated by itself. Until one gets to the end again, no reminder and no final notice is written or sent, because the company may have answered.

**Two autopilot levels.** Level 1 auto-sends first letters and reminders. Level 2 also auto-sends answers and final notices. Level 2 is off by default and discouraged, because replies are classified by regular expressions and can be misread, so those messages normally wait for approval. Upstream’s `send` and `auto --send` send everything queued, answers and notices included, with no way to hold some kinds back. Level 1 therefore needs one of two things: an upstream option to send only chosen items, or an app rule that pauses automatic sending for a person while any answer or notice waits for review. Version 1 uses the second rule. The same limit decides review before sending: there is no per-request send, so approval works in one of three ways. (a) An upstream \`send --only\` option, which is the preferred long-term answer. (b) Approve-all-queued: the person approves the whole queue, and anything they do not want is set aside with \`skip\` first. (c) The app sends the letter itself and records it with \`sent REF\`, which loses upstream’s record of sent Message-IDs, and with it the believed-bounce checks. Version 1 uses (b). The autopilot job runs \`auto\` without \`--send\`, then sends through the adapter only when the pause rule allows.

### 5. Replies and actions

After each job, the app updates the read model, compares it with what was there before, and tells people what changed, each change once ([decision 0026](architecture/decisions/0026-the-list-and-what-people-are-told.md)). What a reply was about comes from the record as well, so nothing is lost when the app stops in the middle of a look ([decision 0029](architecture/decisions/0029-reading-what-companies-answer.md)). Each reply class maps to an **action card** written in friendly language by the app, not copied from upstream:

| Reply class | What the user sees | User choices |
| --- | --- | --- |
| `use_form` and `form` state | The broker wants its web form. Link, copy buttons for name, email, city and request text, and a reminder to complete the CAPTCHA personally. | "I submitted it" runs `sent`. "It demands ID" runs `noid`. |
| `wants_id` | The broker asked for ID. An answer refusing is drafted for review. | Approve or skip the answer |
| `wants_details` | The broker asked for more details. | Approve the drafted answer |
| `click_link` | The broker wants a link clicked. The app never clicks it. Explain how to check where it goes. | Mark handled |
| `unclear` | Show the stored reply and ask what it means. | Say what it means. It counts for this answer only, and upstream is not taught ([#523](https://github.com/MitchCroft/Unlisted/issues/523)) |
| `bounced` | The mail server refused the address: it does not exist, or the mail server refuses by its own rules. | Use form if one exists, otherwise mark closed |
| `refused` twice | Final notice drafted, then regulator steps shown. | Approve notice, later follow the complaint guide |
| `done`, `no_record` | "They say deleted" or "they say they hold nothing". For `done` from the person's own phone company: "They say it is done", because that letter asks the company to keep the account. | None. Rechecks happen later. |

Newer upstream states need cards too. `suppressed` means the broker says the person was opted out but deletion is unconfirmed: show that wording and keep chasing. `form_blocked` means on hold because no email thread exists: show the reason and a retry action. `id_wall` means their only form demands ID and no email address exists: show the complaint route. The person can also report a broken form or decline extra details, which drafts a follow-up for review (`formproblem`).

### 6. Ongoing and end of life

- Brokers that said "done" are asked again after upstream's re-ask interval, because they buy the same data again. The dashboard shows this as a recheck, not a failure.
- A person can export their data as a zip of their upstream folder, or delete themselves, which removes the folder and rows. The zip leaves out the files that a killed job left (`tmp` and 8 more characters, and `.unlisted-room-1` and `-2`). The next job removes them.
- If a user loses access to their mailbox, the person is paused and must reconnect.

### Practice mode

Being built in five parts ([#371](https://github.com/MitchCroft/Unlisted/issues/371), plan and both choices approved by the owner on 2 January 2027). **Only the first part is there: the switch in the database. Nobody can switch it on yet,** by any page, setting or command.

While it is on, the whole app will work on a copy of the database and of everybody's folders, with a mail server inside the app that passes no letter on. Everybody can then see the whole way, up to a reminder, without a letter to a real company.

What holds already, and for every later part ([decision 0039](architecture/decisions/0039-the-switch-of-practice-mode.md)):

- **Safe by what is missing.** The copy has no real mailbox, and the app has no open connection to the real database and no path to the real folders. They are never written in practice mode, except by the switch itself.
- **No job starts on the real database while it is on,** in any process. Each claim of a job asks for that in the same statement. It can only be switched on while no job waits or runs.
- **When nobody can tell whether it is on, nothing is sent.** Each start reads it before anything else. If it is damaged or cannot be read, the app does not start, and says why with a code. The same goes for an app that is pointed at the copy as its real database.
- **Each switch signs everybody out,** and is in the audit trail. Who signed in meanwhile, and who was refused, goes over into the real trail. Nothing else of the copy does.
- **What people must be able to rely on will be refused while it is on,** and not thrown away with the copy: accounts, passwords, links, mailboxes, places for messages, taking back a consent, and what is kept of the texts of replies.

## Status model and dashboard

The dashboard shows upstream's request states in plain language, grouped by who must act next. The app must say "they say" for broker claims and never "deleted" on its own authority.

*Diagram: Three request states wait on you; the rest wait on the broker. See [diagrams.md](diagrams.md#request-lifecycle).*

Form needed · form\
They say deleted, or They say it is done (own phone company) · done\
Draft ready · draft\
Sent and waiting · sent, acknowledged\
They say they hold nothing · no\_record\
Answer drafted · answered\
Refused twice · refused\
Complaint steps · from chase\
send\
they say it is done\
they say nothing is held\
wants form\
you submit\
needs an answer\
Needs you · Waiting for them · They say resolved · You can complain · Closed

A broker bounce with no form on file ends as `bounced`. Replies classed `click_link` or `unclear` also need the user, but they are reply classes, not request states, so they appear as action cards (see Core workflows), and their request is shown as “Reply to read” under “Needs you” until somebody has read the reply. That comes before anything else that the request asks for, because a letter that is written already may not fit any more after it. A stored reply that is damaged keeps its request under “Needs you” too, as “Reply cannot be read”, until somebody has read it, but only where the request asks for nothing else: it may never be repaired, and must not hide a letter, a form, an identity question or a complaint. The pages say in every case how many replies cannot be read. Brokers that said done or nothing held are asked again after upstream's re-ask interval, so those two states are not permanent. A `sent` request may be a submitted form rather than an email, so the adapter must read `via` before saying “emailed”.

### State mapping

| Bucket | Upstream state | Shown as | Next step for the user |
| --- | --- | --- | --- |
| Needs you | `draft` (also `draft` with a form sheet) | Draft ready, or Form needed | Review and approve the letter, or send it where it goes by hand only. Or complete the broker's form and mark it submitted |
| Needs you | `form` | Form needed | Complete the form personally, then mark it submitted |
| Needs you | `form_blocked` | Form problem: try again, or find a different way | The form failed, or the person declined to give it more details, and there is no email thread to follow up on. Try the form again, or look for another route |
| Needs you | `form_followup`, and `answered` or `suppressed` while an answer waits to be sent | Answer drafted | Review and approve the answer to the broker, or send it where it goes by hand only |
| Needs you | `answered`, when no send takes the answer, for example because the broker has no address | Answer not sent | Answer the broker personally |
| Needs you | `answered`, when upstream's record does not tell what became of the answer | Answer may not have gone | Look at the broker's reply, and answer it personally if needed |
| Needs you | A waiting request whose reminder is written and still in the mail queue, unless autopilot will send it | Reminder ready | Review and approve the reminder, or send it where it goes by hand only |
| Waiting for them | `sent`, `acknowledged` | Sent and waiting, or Form submitted and waiting | None. See the notes below |
| Waiting for them | `sent`, when the first letter only counts as sent ([#589](https://github.com/MitchCroft/Unlisted/issues/589)) | Counted as sent, and waiting | None. See the notes below |
| Waiting for them | `answered`, once the answer went | Answer sent and waiting | None. See the notes below |
| Waiting for them | `answered`, when the answer only counts as sent ([#589](https://github.com/MitchCroft/Unlisted/issues/589)) | Answer counted as sent, and waiting | None. See the notes below |
| Waiting for them | `answered`, when the answer was set aside, by the person or by upstream after a later reply | Answer set aside | None, but it says that the answer was not sent. See the notes below |
| Waiting for them | `suppressed`, for a request made by letter | They say you are opted out. Deletion not confirmed | None. See the notes below |
| They say resolved | `suppressed`, for a request made through a form | They say you are opted out. Deletion not confirmed | None. The form asked for deletion too, but upstream treats the request as settled and sends no reminder |
| They say resolved | `suppressed`, from the person's own phone company | They say you are opted out | None. The opt-out was all that was asked |
| They say resolved | `done` | They say deleted | None. Asked again later. |
| They say resolved | `done`, from the person's own phone company | They say it is done | None. That letter asks the company to keep the account, so nobody claims a deletion |
| They say resolved | `no_record` | They say they hold nothing | None. Asked again later. |
| You can complain | `refused` | Refused twice | Approve the final notice, or send it where it goes by hand only, then follow the complaint guide |
| You can complain | `id_wall` | Their only form demands ID | Follow the complaint guide |
| You can complain | A waiting request, more than 14 days after its reminder went, where the place has a regulator | No result after the reminder | Follow the complaint guide |
| You can complain | A waiting request for which no reminder went, more than 14 days after one was due or upstream wrote the one that never went, where the place has a regulator. One that is written and waits for approval is under “Needs you” ([#292](https://github.com/MitchCroft/Unlisted/issues/292)) | No result, and no reminder went | Follow the complaint guide |
| Closed | `bounced` | Your letter could not be delivered | Use the form if one exists, otherwise nothing more can be done |

**Putting a complaint away.** Nobody has to complain. Whoever may manage the person can put a complaint away, and bring it back in the same place. Then it is not among the things to do, and the request stays under “You can complain” in every number and list. It shows again by itself when there is something new: another reply, another letter or reminder, a day for the final notice, or another state. A reply counts by its id and not by its date, so one that gets its text later, or that is pasted, damaged or deleted, brings nothing back. This is for what the app would show as a complaint: an identity document that a form demands stays.

Each waiting request has a note that says what happens next. Upstream reminds **once**.

| Reminder | Note |
| --- | --- |
| Not written | “We wait N days before a reminder.” |
| Not written although it is due, because nobody has looked for what is due since, for example after an undo | “The time before a reminder is over. A reminder is written the next time Unlisted looks for what is due.” More than 14 days after it was due, where the place has a regulator: “No reminder went to this company. You can complain to …”, with the same second sentence, and the request is under “You can complain” |
| Set aside by the person ([#289](https://github.com/MitchCroft/Unlisted/issues/289)). The app remembers that, because upstream's record does not tell who set it aside | “You set the reminder aside. None goes to this company until you undo that.” For a helper: “The reminder was set aside. Only the owner of these requests can undo that.” More than 14 days after it was due, where the place has a regulator: “No reminder went to this company. You can complain to …”, and the request is under “You can complain” as “No result, and no reminder went” |
| Kept back because somebody said that an answer means deleted, nothing held or refused ([#523](https://github.com/MitchCroft/Unlisted/issues/523)) | The status says who said it, and nothing is said of a reminder. If a newer answer is not clear either, the request is under “Needs you” as “Reply to read” |
| Nobody can tell whether the person set it aside, because what is stored is damaged | “We cannot tell any more whether you set the reminder aside. So none goes to this company until you say that it may.” For a helper: “… until the owner of these requests says that it may.” After 14 days as above |
| Written, and still in the mail queue | “A reminder is written and waits to be sent. You have to approve it first.” The request is under “Needs you”. If autopilot will send the reminder, the second sentence is left out, and the request stays under “Waiting for them”. More than 14 days after it was due, where the place has a regulator, the note also names the regulator, until the reminder has gone |
| Written, for a broker whose letters go by hand only | “A reminder is written. This one does not go by itself: you have to send it yourself.” The request is under “Needs you” |
| Gone, up to 14 days ago | “The reminder has gone. We wait 14 days after it for a result, then tell you who to complain to: …” Where the place has no regulator: “The reminder has gone. We have no regulator to name for this place.”, however long ago it went |
| Gone, more than 14 days ago, where the place has a regulator | “The reminder went more than 14 days ago. You can complain to …” The request is under “You can complain” |
| One was there as a form, and a reply took the request on before somebody submitted it. Upstream writes no other ([#292](https://github.com/MitchCroft/Unlisted/issues/292)) | “No reminder will go to this company.” More than 14 days after it was written, where the place has a regulator: “No reminder went to this company. You can complain to …”, and the request is under “You can complain” |
| None went and none will come, for example because the person skipped the broker (answers to it still go) | “No reminder will go to this company.” |
| Gone, and then the person skipped the broker, or upstream took it off its list. Upstream does no more then, and names no regulator | “No further reminder will go to this company.” |
| Upstream's record does not tell whether it went | “We cannot tell whether a reminder went.” |
| Only counts as sent, because nobody could tell after a crash ([#589](https://github.com/MitchCroft/Unlisted/issues/589)) | “The reminder counts as sent, and nobody knows whether it went.” Where the first letter only counts too: “The first letter and the reminder only count as sent. Unlisted writes no other reminder.” Once a complaint would be offered, it ends with “…, but you can still complain by yourself.” |

While the newest first letter to a company only counts as sent, and nothing else went for certain that the company could have got, no complaint is offered because nobody answered, and no regulator is named. Where one would be, the note says: “Unlisted offers no complaint yet, because nobody knows whether anything went to this company.” A reminder that went for certain, or an answer of the company, ends that. An earlier letter does not end it once one came back as not deliverable. The time limit and the reminder stay as they are.

The notes about a waiting reminder, and those that name the regulator, also stand beside “Answer not sent” and “Answer may not have gone”.

**Some letters go by hand only.** Upstream sends nothing to a broker that an assistant added and nobody has looked at yet, so approving a letter does not send it, and autopilot does not either. The person has to send it, and the note says so:

| Shown as | Note where it goes by hand only |
| --- | --- |
| Draft ready | “This letter does not go by itself: you have to send it yourself.” |
| Answer drafted | “This answer does not go by itself: you have to send it yourself.” |
| Reminder ready | “A reminder is written. This one does not go by itself: you have to send it yourself.” |
| Refused twice, while the final notice waits | “A final notice is written. This one does not go by itself: you have to send it yourself.” |

**The reminder can take a waiting request to another list:** see “Reminder ready”, “No result after the reminder” and “No result, and no reminder went” above. Whether autopilot will send the reminder is for the caller to say: it will not while an answer waits for review or while the person is paused. The 14 days are 14 times 24 hours from the moment the reminder went, as upstream counts them, so they are the same in every time zone. A reply that settles nothing, such as a receipt, does not start them again. Upstream saves nothing when they are over, so the list has to be worked out from the time now and not only after a job. A request with an answer to send, or with one that could not go, stays under “Needs you”.

N is how long upstream waits for this request, taken from the request's own due date. It is usually 30 or 45, but can be longer than the number for the place: in New Zealand upstream does not count 25 December to 15 January, so a letter of 29 December waits 52 days, not 35. A request without a due date gets no reminder. N is never called a legal deadline: the letter gives the legal time where it has one.

Upstream marks a reminder as made when it writes it, and a request as `answered` when it writes the answer. So the adapter must read the mail queue as well as the request, and for an answer that is no longer queued also the request's log, which alone says whether it was sent or set aside. What waits in the queue is only called waiting if a send takes it, which none does for a broker that is off the list or has no address. An answer that waits comes before a reminder that waits, and also counts after an opt-out. A state that a later upstream version adds is reported as unmapped until it has a place here. The words are in `packages/core/src/status/status-mapping.ts`.

### Dashboard requirements

1. **Per-person overview** with a person switcher. A "Needs you" list sits at the top, ordered by urgency, with a one-tap path to each action. Below it are counts per bucket.
2. **Request table:** broker, plain-language status, sent date, reminder date, last event. Sortable and filterable by bucket, with search by broker name.
3. **Request detail:** a timeline built from upstream's dated `log` lines, the letter as sent, any stored replies, and the actions available.
4. **Run history:** recent jobs per person with outcome, so a stalled person is obvious without reading logs. It says what a job brought only where that is stored, such as how many letters it wrote and what came of the letters that were to go. Otherwise it claims nothing.
5. **Empty and error states** that explain what is happening and what to do. A paused person shows why and offers the fix. A set-up that is not finished is named with one link, to whoever may finish it, where no other note says what is missing.
6. **Plain wording.** Upstream state names appear only in a details view.
7. **Freshness.** The read model updates after every job, and the page shows when it was last updated. If that fails, the app tries again every 15 seconds. A record that is missing, damaged or older than what the app read before never empties or changes the list: the log says why, and the page keeps its earlier date.
8. **Sent log:** for each person, every letter and notice actually sent, with recipient, date, subject and full text, taken from upstream's request records and the mail queue, so the user can see exactly what went out in their name.
9. **Audit view:** the owner can see the audit trail for their people (logins, mailbox changes, approvals, sharing).
10. **Looking for replies.** The overview says when the last look was and what it brought, and has “Check now” wherever a look can work. Before anything went to a company, and without a mailbox, it says neither. Mail of that look that belongs to no request is there as a number, with its subjects only for the owner.
11. **Reading a reply.** It is plain text. Beside it stand the domains of its links, or that nobody can tell for certain where one leads, that nobody has checked who wrote it, and that it can look different in the mailbox. Whoever manages the person can mark one that waits as read. Where the app cannot show it, also because it is damaged, they say that they have looked in the mailbox.

## Security and privacy

The app holds mailbox credentials and personal details for several people, which is a higher-stakes position than upstream's single-user local design. These requirements apply from the first release.

### Trust model

- The **operator** (whoever has host access) can read the database, the people folders and, with the key, the credentials. The app is for families and self-hosters who trust their operator. This must be stated plainly in the docs.
- An **admin** in the UI cannot read other people's letters, replies or credentials by default.
- **An admin can get into the account of somebody else, and that cannot be prevented:** they can open a link for a new password themselves, instead of passing it on. Whoever helps people who do not know their password can always do that. They then see everything in that account. They cannot do it unnoticed: the password of the owner does not work any more, they are signed out everywhere, and the audit trail has who made the link, which the owner reads under "Your sign-ins" as done by an admin. Somebody who has a password but signs in only through the service notices less: they are signed out once, and only "Your sign-ins" says why. So make only those an admin whom everybody trusts. An account that signs in only with the service cannot be opened like that.
- A **user** can reach only the people they own or were given rights to.

### Requirements

| Area | Requirement |
| --- | --- |
| Authorisation | One central check for (account, person, right), used by every handler and worker. Cross-user tests on every endpoint in CI. |
| Secrets | Mail and notification secrets encrypted at rest with a key from an environment variable or secret file. Replacing the key means users reconnect their mailboxes. Secrets never appear in logs, job records, error pages or person folders. |
| Transport | Run behind TLS. Secure, HttpOnly, SameSite cookies. A strict content security policy with every answer, errors included, and no guessing of types, no address of the app for other websites, and no frames (`apps/server/src/http/security-headers.ts`). The app sends no HSTS (`Strict-Transport-Security`), whatever `BASE_URL` is: that is left to the reverse proxy, see [Network and reverse proxy](#network-and-reverse-proxy). With an `http` address that is not `localhost`, the app starts only if the operator sets `ALLOW_HTTP_SIGN_IN` to `true`. Then the cookies are not Secure, and each start warns about it (`START-26`). |
| Outbound URLs | Destinations that a user can set (mail servers, ntfy, webhook, Apprise) may only have addresses on the internet (`isPublicAddress`). Everything else, such as private, loopback, link-local and cloud-metadata ranges, is refused by default. The admin can allow a home mail server in the app, and the operator a home ntfy server in `OUTBOUND_ALLOW` ([decision 0036](architecture/decisions/0036-messages-through-ntfy.md)). A sign-in service on a private address needs its own explicit switch, which counts only for the host in its settings. For mail servers, see [Rules](#rules) under the mailbox and [decision 0020](architecture/decisions/0020-checked-mail-servers.md). |
| Untrusted content | Broker replies are untrusted input. Render as escaped plain text, cap sizes, never execute or auto-follow links, and show link domains in plain view. |
| Abuse limits | Rate-limit logins, invite redemption, test-connection and run-now actions. A mailbox can be saved or tested 10 times at once for a person and then once more every 6 minutes. For an account it is 20 and one every 3 minutes, for everybody together 60 and one every minute. Cap sends per person per day. |
| Process isolation | Containers run as non-root with a read-only root filesystem where practical. Only the data volume is writable. No container-runtime socket is mounted. Jobs run as separate processes with a scrubbed environment, each in a sandbox of its own ([decision 0009](architecture/decisions/0009-job-sandbox.md)). |
| Error replies | One handler answers every error in the server's own words (`apps/server/src/http/errors.ts`). A reply never holds an error's message, a stored value, SQL, a stack trace or what the person sent. Input that fails its check is answered with the name of the field and what is wrong with it. |
| Logging | Every failure is logged, and nothing secret or personal is, at any level: see [Failures in the log](#failures-in-the-log). The one exception is the setup token that the app generates: it is printed, because nobody can finish the setup without it. Job logs expire. A request that fails with a 5xx status is logged with its method, the route's pattern, its problem code, and what the log may know about the error (rule 2 there), nothing else. The same goes for an answer that breaks off halfway, also when a time limit of the route ends it, and for a request that fails after it was answered, but not for a person who closes the page early. The few failures that are not logged, all in kinds of hooks that the app does not have, are listed in `apps/server/src/http/errors.ts`: whoever adds such a hook logs its failures itself. |
| Telemetry | None. The app does not phone home and does not check for updates by itself. |
| Retention | Each person chooses for how long the stored text of replies is kept: 12 months by default, another time, or until they delete it. The app asks first when texts are older than the new time, with the number of texts that go. When nobody can tell what was chosen, nothing is deleted ([decision 0013](architecture/decisions/0013-stored-replies.md)). Attachments are never stored: the app points to the mailbox for them. Deleting a person deletes their folder, rows and queued notifications. |
| Consent | Each person's onboarding records consent to send requests in their name. A parent or guardian gives it for a child. It is kept apart from the audit trail, so it stays known when old entries are removed, and the database refuses to change it, or to delete it while the person is there. Only the account that owns the person can give it, also as a parent or guardian. The owner can take it back, and so can a delegate whom they gave that permission, which neither `view` nor `manage` includes. More companies than before get a person's name and address only after the owner's own yes to their number, which counts for the place it was given for. Where anything about it is unclear, there is no consent ([decision 0010](architecture/decisions/0010-people-and-consent.md)). |

### Failures in the log

This is the rule for every part of the app (asked for by the owner on 29 December 2026, #277). When something goes wrong, the log is where somebody looks for the cause, and later the diagnostics page (#228) shows it.

1. **Every failure that the app notices leaves an entry,** as a warning or an error, through the app's own logger. That includes a failure where the person sees a friendly message, the app tries again, or background work goes on. A failure that is passed on is logged where it is handled. While the app keeps trying, the same failure is logged once until it works again. A different kind of failure gets its own entry. Whoever drops a failure on purpose says why in a comment.
2. **An entry says what failed and what kind of failure it was.** It uses names and codes from the app's own code, and the error's class and code, so that it helps to find the cause. When a value in the database is damaged or could not be written, the entry also names its table and column, for example `code: UNREADABLE_VALUE, column: person.other_emails`. These names come from the app's own schema. For a person's folder it adds two fixed words, what is wrong and whom it affects, and for upstream the kind of failure and a sentence of the app about it, also when upstream was not called. Names that a database gives with an error stay out, and so does the value. One function decides all this for requests and for jobs: `describeError` in `packages/core/src/errors`. Each entry also has the time at which it was written, in UTC.
3. **An entry never holds a password, key, token, letter or reply, or a person's name, address or any other personal detail.** It also never holds the text of an error from the system, a library or upstream, because such a text can quote them. When somebody has to read what an error says, the app says it in its own words, in a `ProblemError`, and the log shows those. This is how a failed start gives its reason ([#302](https://github.com/MitchCroft/Unlisted/issues/302)). This applies at every log level.
4. **Every new feature has a test for its failure entry.** The test puts a marker in each secret and personal field, makes the feature fail, and checks that the entry is there and holds no marker.
5. **An error that nothing catches ends the app, with one last entry** ([#301](https://github.com/MitchCroft/Unlisted/issues/301)). It has the kind of error as in rule 2, and in `places` the file and line of each step in the app's own code, such as `apps/server/src/main.ts:12`. It has none of a library, so an error that comes only from one has no `places`. The error's message is left out before the places are read. The app closes nothing first, because nobody knows what was left half done, and the exit code is 1.
6. **The log never ends the app.** An entry that the standard output does not take, because the disk is full or whoever read it has gone, goes to the standard error. If that does not take it either, it is lost. When nobody reads the log, the app does not wait for it: only the last entry before the end can hold it up, for one second at most.

### Codes for problems

Asked for by the owner on 29 December 2026 ([#330](https://github.com/MitchCroft/Unlisted/issues/330)). A problem that a person or an operator can do something about has a short code, such as `START-07`. Somebody can search for it, and it stays the same when the words of a message change.

1. **There is one list,** in `packages/core/src/problems/problems.ts`, with one fixed sentence for each code. A code is a part of the app that a person knows, and a number of two digits. It stands for a problem with a way of its own to fix it, so several messages can share one.
2. **A code never gets another meaning.** One that is no longer used stays in the list, and its entry says so. The test has a copy of the list, so that a change of an old code shows in the review.
3. **An error carries its code** as a `ProblemError`, or as a class that extends it. If another error is behind it, it keeps what `describeError` says about that one, and never that error itself. `problemCodeOf` gives the code of anything that was thrown. If it has none, that is `APP-01`, and the message of the log entry says where it happened.
4. **The code stands next to the message.** In a log entry and in an answer of the server it is the field `problemCode`. When the error handler or the access check answers that the server failed (5xx), the answer has one, and so has its entry in the log. Two other answers with 5xx have none: the one that Fastify gives to a request that comes while the server stops, which says only "Service Unavailable" and leaves no entry, and one that a handler sends itself, as `/healthz` will ([#235](https://github.com/MitchCroft/Unlisted/issues/235)). For the second kind, rule 6 says whether it needs a code. Somebody who is not signed in gets `APP-01`, whatever is wrong, because that is nothing for a stranger to know. The same goes for an address that is open to anybody, where the app does not ask who is there. The log has the real code ([#376](https://github.com/MitchCroft/Unlisted/issues/376)). On a screen it is in brackets after the message: "The mailbox did not accept the password (MAIL-03)". The field `code` of a log entry is something else: the code of the system or a library, such as `EADDRINUSE`, or one that the app gives to a kind of failure and that nobody has to look up, such as `UNREADABLE_VALUE`.
5. **Each code has an entry in [the troubleshooting page](wiki/troubleshooting.md):** what it means, how to check and how to fix it, for somebody who runs the app at home, with commands that were tried. A test fails when a code has no entry, or an entry no code.
6. **When a new code is needed:** when a message, on a screen or in the log, tells of a problem that a person or an operator can fix, and no entry says how. The code and its entry are part of the same pull request. A field in a form needs none, if the message beside it is about what somebody typed and says what to type. An answer from outside needs one, also beside a field, such as a mail server that refuses the password.

Messages from before this rule get their codes one area at a time. What stops the start of the server has them, and so have the warnings about Postgres and the reverse proxy.

### Encryption at rest

**Decision for version 1: keep it simple.** The app encrypts secrets itself. Everything else relies on the host and the backups. The goal is protection against external leaks (stolen or leaked backups, volume snapshots, file-read bugs) while keeping unattended operation. It does not try to hide data from the operator.

- **App-level encryption covers credentials only:** mail and notification secrets, using AES-256-GCM and one master key from a secret file or environment variable. The key is never on the data volume or in backups.
- **One pair of functions** encrypts and decrypts a secret. The associated data names the kind of record, its owner (for a mailbox, the person) and its id, so a value copied to another person, record or use fails to decrypt. The ciphertext starts with a version byte so the scheme can change later. Login identity is context here, not key material, because it is not secret.
- **Everything else is plaintext on the volume**: the database, people folders and stored reply text. Upstream needs its files in the clear, and letters and replies hold similar information, so one rule covers them. Protection comes from owner-only permissions, host disk encryption (recommended in the docs), **encrypted backups** with a key kept apart from the data, and never exposing the volume directly.
- **No rotation tooling in version 1.** Replacing or losing the master key means each person reconnects their mailbox, as described in the key-loss runbook.
- **Not in version 1:** keys held only by the user. They would stop unattended jobs while the user is logged out. A locked mode with unlock windows is a later option, and keeping encryption behind those two functions leaves room for it.
- **Tests:** a secret moved to another person fails to decrypt; a scan of the database file and a backup finds no credentials in plaintext; the app refuses to run jobs when the master key is missing.

### Supply chain and upstream trust

Upstream receives each person's mailbox password in its environment and talks to their mail server, so each version bump is a security event.

- Pin upstream by exact version and hash. Review the diff on every bump.
- CI runs upstream in a container with a recording or restricted network, and fails if it contacts any host other than the expected registry hosts, the test mail server and the broker form pages that `checkform` reads. The app never runs `update` (PyPI) or `password` (Have I Been Pwned), and CI fails if a job ever contacts those hosts.
- Scan dependencies and images on a schedule, and publish an SBOM with releases.

### Legal and privacy notes

Upstream handles the legal and regulatory requirements of the process: what each letter says, which law it cites, when it reminds a broker and where to complain. The app shows what upstream provides and does not add legal requirements of its own, unless there is a critical flaw that needs resolving. Improvements to the wording of a letter are suggested to upstream, not made in the app.

The app gives no legal advice and guarantees no outcome. Upstream's policy makes each user responsible for the letters they send, and the consent screen says so. An operator who hosts other people's data may carry data-protection duties under local law, for example in the EU, and the docs should say that without giving legal advice.

## Upstream updates and testing

Upstream moves fast: its maintainer merges contributions often (177 non-merge commits from 16 to 28 Dec, and 141 PyPI releases from 2 to 28 Dec, up to nine in one day) and a bot commits new brokers. The app absorbs this by treating upstream as a pinned, replaceable dependency behind one adapter, never by editing it.

### Integration rules

1. **Install upstream unmodified**, from PyPI (`fuck-data-brokers`) at an exact version recorded in a lock file. The wheel matches the git head file for file and has no dependencies, so the app image can simply install the pinned version with pip; there is no reason to vendor or fork it, and upstream has no git tags to pin instead. Upstream publishes every broker-list update as a PyPI post-release (for example `1.0.0.post202612081119`) while the code’s own `VERSION` stays 1.0.0, so the lock file records the full post-release string.
2. **One adapter module** is the only code that knows upstream's command line, exit codes, environment variables and `state.json` shape. Everything else in the app talks to the adapter's own typed interface.
3. **Adapter versions.** Each supported upstream version range maps to an adapter implementation or a set of compatibility shims. An unsupported version makes the app refuse to start jobs rather than guess. The version is read from the files of the package, so nothing of upstream runs to find it out.
4. **Read state defensively.** The adapter reads `state.json` read-only, tolerates unknown fields and missing optional ones, and records the upstream version that produced it.
5. **Never write upstream's files directly**, except by running its commands. This keeps its invariants (for example, never writing twice to one broker) intact. The one exception puts back upstream's own bytes from before a mailbox check, when the check has made the record unusable ([decision 0016](architecture/decisions/0016-record-put-back.md)).
6. **Read model.** After each job the adapter turns `state.json` into `request_view` rows and diffs the result against the previous run to emit events.
7. **Adapter transport (decided after testing).** Run upstream’s MCP server as a short-lived subprocess per job, with a scrubbed environment that holds only that person’s `FDB_HOME` and mail variables, and in a sandbox (isolation rule 5). It returns JSON for every action and takes the file lock for each call. Read `state.json` for per-request detail, because no command lists it as JSON. Mail settings can come from the `FDB_SMTP_*` and `FDB_IMAP_*` variables, so the app never has to write `mail.json`. No job runs while a person’s folder has one. Two things need more: the MCP server refuses the OAuth transports and the fields `alias_domain` and `own_domain`. Until upstream adds options for them (see Early upstream contributions), the app uses a small pinned helper script for those, and a contract test fails the build if the helper stops working.
8. **Consent and sending rules live in the app.** Upstream sends its whole queue and holds first letters until the first-letter warning is answered. The app shows that warning itself, on the consent screen. So the answer is part of the person's consent, which has a table of its own ([decision 0010](architecture/decisions/0010-people-and-consent.md)) and stays when old entries of the audit trail are removed. The app passes it on with every send, because upstream can forget it when one is interrupted. It never calls `auto --send` or `send` while any queued item still needs review; it sends only after the person approves what is queued, and until upstream can name items, an unapproved item is set aside with `skip` first.
9. **Reply text is hostile data.** Replies are shown as plain text, never rendered or followed, and the app never calls `teach`.

### Update procedure

1. A scheduled job checks PyPI once a day for the newest release and opens one pull request for it, not one per release. One per release would open about five a day.
2. The job compares the new wheel with the pinned one. If only JSON files under `data/` changed, it is a data-only release. If anything else changed, it is a code release. The version stamp that every release writes into `__init__.py` and the package metadata is set aside first.
3. CI runs the contract tests below against the new version.
4. A data-only release that passes merges on its own. A code release waits for a human who reads the diff, with attention to network calls, credential handling and anything on the send path.
5. The deployment rebuilds the image. Before any job runs on the new version, the app snapshots every person's folder, so a bad release can be rolled back.
6. The first run after an upgrade is a dry run (`prepare` without sending) with a health check on the read model.

### Contract tests

- **CLI contract.** In a temporary `FDB_HOME`, run the commands the adapter uses and assert exit codes, files created and key output.
- **State contract.** Load fixture `state.json` files from each supported upstream version and assert the adapter's view of them. Add a fixture for every new version.
- **Mail contract.** Run `send` and `inbox` against a local test mail server (SMTP and IMAP, with TLS) and assert drafts, sent marks and reply classification.
- **Isolation contract.** Run two people's jobs concurrently and assert neither touches the other's folder.
- **Egress contract.** As described under supply chain: no unexpected outbound hosts.
- **Reply corpus.** A growing set of anonymised real broker replies with expected classes, so classifier drift between versions is visible. Upstream fixes reply rules often (several on 16 December alone), so a bump can change how a recorded reply is classified; the test reports each change for review instead of failing the build.
- **Consent and send-queue contract.** With `letters_warning_accepted` unset and no letter or form sent before, `send` and `auto --send` send no first letter. Otherwise, one `auto --send` sends a queued answer together with the waiting first letters (up to 20, or `--limit` if that is higher). This test guards the app’s own pause rule, and it must fail loudly the day upstream adds a way to name the items to send.
- **Failure contract.** The test mail server refuses one recipient permanently: that request becomes `form` or `bounced`, the others still go. A temporary refusal stops the run and leaves the letter queued.
- **Sending-address contract.** With an alias domain, each letter is sent From a per-broker address at that domain and the person’s address receives a hidden copy.
- **Lock contract.** A second command on the same folder waits 10 seconds and exits with code 1, changing nothing; a command on another folder is not delayed.
- **Upgrade contract.** The saved states from 3, 9 and 16 Dec load in the pinned version, with every request, queued answer and sent date kept and no request key dropped.

### If upstream changes direction

If upstream becomes unmaintained or its state format changes incompatibly, the fallback is to pin the last good version. A deeper fallback is to re-implement the narrow parts the app needs behind the same adapter interface. Contributions that would help every upstream user, such as a machine-readable output flag, are offered upstream as small pull requests instead of being kept as local patches.

### Two kinds of upgrade

Broker-list releases change only data files (the package’s `data` folder: broker lists and shared reply rules). Code releases change modules. The app tells them apart by diffing the package against the pinned one. Data-only releases may be applied automatically once the contract tests pass, because new brokers and corrected addresses are the point of staying current. They are the minority, though. Of 177 non-merge commits from 16 to 28 Dec, 94 changed only code, 24 changed code and data together, 23 changed only data and 36 touched neither (tests, documents, CI). Most daily or weekly diffs therefore include code, and the automatic path will seldom apply. Data and code also move together (fields such as \`only\` and \`business\` need code that reads them), so copying new data files into older code is not safe. Plan for a reviewed code upgrade about once a week, with an urgent path for a security fix. Code releases need the human review described above. Upstream refreshes the California registry live on each run, but the reviewed local brokers ship only inside the package, so they arrive only through upgrades.

### Early upstream contributions

Small changes that help every upstream user also shrink the adapter. Candidates:

- machine-readable output for `list` and `status`, such as a `--json` flag
- non-interactive `setup` flags
- documented exit codes
- a schema version field in `state.json`
- an option to keep the text of replies
- an option to send only chosen kinds of queued mail (first letters and reminders, but not answers or notices)
- an option to send only named requests (`send --only REF`); upstream already has the mechanism for the one-off regional batch
- a way to answer the first-letter warning without a terminal, and to set `alias_domain` and `own_domain` without prompts, for example `setup` reading a JSON file on standard input
- an option to skip the California registry download in `brokers` and `auto`, for installations that allow no outside network access, and so that nobody has to wait for a registry that does not answer

The maintainer has merged outside fixes, sometimes rebuilt on top of the latest code, while declining larger features. So: open an issue first, send one small change per pull request with tests, follow the package’s module layout and style, and expect it to be rewritten. The adapter must never depend on an unmerged change. It must work with the old behaviour and use the new behaviour when present.

## Testing strategy

Tests are written before the code they check, and every bug fix starts with a test that fails. The contract tests described under Upstream updates and testing are one layer of this strategy.

### Principles

1. **Failing test first.** For every new behaviour and every bug, write the test, run it, and confirm it fails for the stated reason before writing the implementation. A bug report becomes a permanent regression test named after the behaviour and linked to the issue.
2. **Mimic observed behaviour with recorded data, not invented data.** Upstream's real behaviour is captured as characterization tests and fixtures. The world around the app (mail servers, identity provider, ntfy) is replaced by fakes that behave as the real services were observed to behave.
3. **Tests run all the time.** A fast suite runs on every change. The full suite runs in CI on every pull request, and a failing test blocks the merge.
4. **No real targets in CI.** Tests never use real mailboxes, real brokers or the live registry. Optional live smoke tests use a dedicated test mailbox and test brokers added with upstream's `add` command, and are run by hand before releases.
5. **Synthetic people only.** Test data uses made-up names and reserved addresses (`example.org`, documentation IP ranges), as upstream's own tests do. A leak check scans the repository for real emails, phone numbers and keys.

### Test layers

| Layer | What it proves | Tools and fakes | When it runs |
| --- | --- | --- | --- |
| Unit | Pure logic: the access check, OIDC matching rules, preset detection, event de-duplication, state-to-status mapping | Vitest | Every change |
| Adapter contract | Upstream's commands and `state.json` behave as the adapter expects, per supported version | Temporary `FDB_HOME`, recorded fixtures | Every pull request and every upstream bump |
| Provider contract | Every auth, mail and notify plug-in passes the same shared suite for its interface, so a new plug-in is tested by construction | Shared suite plus fakes | Every pull request |
| Integration | Web app, worker, database and adapter together complete one job end to end | Compose test stack with a test SMTP/IMAP server, a mock OIDC provider and a fake ntfy | Every pull request |
| Real Postgres server | What the in-process Postgres cannot show, because it has one session: starts that overlap take turns | Postgres 16 and 19 containers beside the CI job, the oldest and newest supported versions; tests in `packages/db` | Every pull request |
| Isolation and security | User A cannot reach user B's data on any endpoint. No secrets in logs or folders. Private-address URLs refused. No unexpected outbound hosts. | Matrix generated from the app's route list | Every pull request |
| End-to-end UI | Onboarding, review, approve, status and action cards work on a phone-sized screen | Playwright | Smoke on every pull request, full run nightly |
| Replay | Reply classification and letter text match recorded expectations | Reply corpus, letter snapshots per jurisdiction | Every pull request |
| Live smoke | Real Gmail sending and reading still behaves like the fake | Dedicated test mailbox | By hand before a release |

### Characterization tests (mimicking observed behaviour)

- In Phase 0, every behaviour seen while exploring upstream becomes a test: given this profile, state and command, these files, states and exit codes result. They record what upstream does today and fail loudly when a new version changes it.
- The **reply corpus** holds anonymised real broker replies with the class they should receive, with names, addresses and ticket numbers removed. It grows whenever a misread is found.
- **State fixtures:** one `state.json` per supported upstream version, plus fixtures for awkward cases (form states, bounced mail, queued answers).
- **Fakes are checked against reality.** Each fake records how it was derived. The live smoke tests and a periodic opt-in job compare the fake's behaviour with the real service, so drift is noticed.

### Red-green workflow for the implementing agent

1. Reproduce the problem or state the new behaviour as a failing test, and keep the failure output.
2. Check that it fails for the right reason: an assertion about behaviour, not an import error or typo.
3. Make the smallest change that passes it.
4. Run the new test, then the whole suite.
5. Keep the test permanently, named for the behaviour, with a link to the issue or requirement.
6. When a bug comes from real use, the first commit is the failing test.

### Finding failing parts as development proceeds

- **Requirement markers.** Each test carries a marker naming the requirement it covers, for example the isolation rule number or the reply class. CI groups failures by layer and marker, so a report reads "mail contract failed for the Gmail preset", not a wall of stack traces.
- **Acceptance criteria are tests.** Each phase's acceptance criteria are written as tests before that phase's features.
- **Endpoint coverage gate.** CI fails if any route is missing from the isolation matrix, so a new endpoint cannot skip the cross-user check.
- **Flaky tests** are quarantined with an issue and a deadline. They are never silently ignored.
- **Coverage** is a guide, not a goal. The gates are the required layers and the cross-user matrix. Mutation testing is optional for the access check and secret handling.

## Deployment and packaging

The default install is one container image and one compose file, with no required external service.

### Packaging

- **One image** contains the web app, the worker and the pinned upstream. A compose file starts it with a single data volume. A second service for Postgres is optional. SQLite is the default database. [install.md](install.md) says how to use it, and [decision 0025](architecture/decisions/0025-image-and-compose-files.md) why it is made like this.
  - **`docker-compose.yml`** is for a computer by itself, on `127.0.0.1`. Two small files are added to it with `COMPOSE_FILE`: `docker-compose.proxy.yml` takes the published port away and names the proxy, and `docker-compose.postgres.yml` adds Postgres in a network that leads nowhere. Nobody has to change these files: settings are in `.env`, and the rest goes into a `docker-compose.override.yml` of the operator's own.
  - **The files hold the protection:** no root, a read-only file system, no special rights, the key as a file, and 15 seconds to stop.
- **In the container, the app does not start when its data would be lost with it** (`START-30`): when `DATA_ROOT`, or the SQLite file, is not on a volume or a mounted folder, only in memory, or on a volume of Docker or Podman to which nobody gave a name. The image sets `UNLISTED_CONTAINER`, and the app looks at this only then. The image has no `VOLUME` line, because Docker would then make a volume without a name, and nobody would notice that theirs is missing.
- **Supported Postgres versions: 16 to 19.** CI tests every pull request on the oldest and the newest of these, not on the ones between. Versions outside the range are untested, and the app does not check which version it is given.
- **Schema and rights on Postgres.** The app's tables are in the schema `public`, which must come first in the search path of its connection when the app first makes them. The database user needs `CREATE` on the database, because the migration history is in a schema of its own (`drizzle`), and `CREATE` on `public`. It owns the tables, because only an owner can alter them in an upgrade. If something is missing when the database has to be set up or upgraded, the start says what.
- **Postgres must keep every change that it has confirmed.** If it loses the start of a job, that job can run a second time, and brokers can be written to twice. At every start the app reads `synchronous_commit`, `fsync` and `full_page_writes`. When one of them is `off` for its connection, or they cannot be read within 5 seconds, the app leaves one warning in the log and starts all the same. It does not check the settings for a standby server.
  - Leave `fsync` and `full_page_writes` on, and `synchronous_commit` at `on`. All three are the defaults. Do not turn `synchronous_commit` off to gain speed. It can be set for the server, all database users, the database, the database user, that user in one database, and the connection (the options of `DATABASE_URL`). Of these, the last one that is set counts, so a server that has it `on` does not help when the user has it `off`. The warning names the one that counts. `fsync` and `full_page_writes` can only be set for the whole server. With one of them off, a crash of the machine can also damage the whole database. Some providers turn them off because their storage does not need them, and `full_page_writes` is not needed on a file system that never writes half a page, such as ZFS. `fsync` is needed there too. Leave off only what your storage does not need. The warning says so. When `fsync` was off, turning it on does not cover what was written before: run `sync` on the machine of the server after that, or restart the machine. After a change for the server, Postgres has to read its settings again before it counts. The app reads it only at the start, so it does not notice a change made while it runs.
  - With a standby server that can take over, list it in `synchronous_standby_names`, so that a change counts only when the standby has it too. `synchronous_commit` must then not be `local` or `remote_write`. Switch over only to a standby that has everything.
  - While that standby is away, every change waits. The app can show what it has, but nobody can save anything, and no job starts. A running job is told to stop after about a minute. A change that has waited for a minute is given up, and the person gets an error, although the change is often saved. Then everybody who may see it sees it at once, although the standby does not have it yet, so it is lost if the standby takes over at that moment. No job starts because of such a change, because each start needs an answered change after it. Waiting jobs keep waiting. At most 2 of them for each running copy of the app fail without having run, because it was just starting them when the standby went away. When the standby is back, or is taken off the list and Postgres reads its settings again, the app goes on by itself. More than one standby in the list avoids this.
- **Changes on Postgres that come at the same moment.** Each connection of the app sets its own isolation level, `read committed`, before it is used. So it does not matter which level the server, the database or the user has. With a higher one, a change fails when it had to wait for another change of the same row.
  - A pooler in between, such as PgBouncer, must keep one connection to the server for each connection of the app (`pool_mode = session`). With `pool_mode = transaction` or `statement`, neither the level nor the lock of a start stays with its connection. A start looks for that before it changes anything in the database, and stops with `START-21`. Tried with PgBouncer 1.22, also with two and three of them behind one address. It often misses it when there are four or more behind one address, or when only some of those behind one address are in such a mode. It can also miss it when the pooler has no free place at that moment. It does not notice when the mode is changed while the app runs.
- **Configuration** by environment variables, with every secret also accepted as a file path: `BASE_URL`, `DATA_ROOT`, `SECRET_KEY_FILE`, `DATABASE_URL`, `LISTEN_ADDRESS`, `PORT` and `TRUSTED_PROXIES` (see [Network and reverse proxy](#network-and-reverse-proxy)), `JOB_ISOLATION` (`required` or `weaker`; `required` if absent; see the next point), `JOB_PYTHON`, `UPSTREAM_FOLDER` and `MAIL_CERTIFICATES` (what the jobs need, see below), `SETUP_TOKEN` (auto-generated and logged if absent; 16 to 200 characters), `ALLOW_HTTP_SIGN_IN` (`true` or `false`; `false` if absent), `SESSION_IDLE_HOURS` and `SESSION_MAX_HOURS` (168 and 720 if absent), optional system mail sender, `NTFY_SERVER` (the ntfy server for everybody who enters no other one; none if absent), `OUTBOUND_ALLOW` (ntfy servers that may be in the home network or without `https`, with commas between them; none if absent), `LOG_LEVEL` (`debug`, `info`, `warn` or `error`; `info` if absent), `LETTERS_A_DAY` (1 to 500; 50 if absent), `AUDIT_KEPT_FOR_DAYS` (7 to 36500; entries of the [audit trail](#audit-trail) stay for good if absent), `TZ` (the time zone, by which a day begins; that of the computer if absent), `PASSWORD_SIGN_IN` (`true` or `false`; `true` if absent) and those of the [sign-in service](#configuration-of-the-sign-in-service). The log holds lines at that level and more serious ones, except that a generated setup token is always shown, because nobody can finish the setup without it.
- **`JOB_ISOLATION` says whether jobs may run with weaker protection** ([#249](https://github.com/MitchCroft/Unlisted/issues/249), decided by the owner on 29 December 2026). It counts only on a system that cannot limit files (isolation rule 5).
  - `required` is the default. On such a system the app starts and everybody can read what is there, but no job starts.
  - `weaker`: the operator has read what is then missing, and accepts it. Jobs run there with the filter for system calls alone. They can read and change everything that the app can, and the app's own secrets are not protected from them. Where the system can limit files, `weaker` changes nothing. Without the filter no job starts either.
  - No value switches the protection off. Only the two exact words count: another spelling, a space or an empty value stops the start with a code, so that nobody gets weaker protection by a slip.
  - With `weaker` the app starts only if `SECRET_KEY` is given as a variable and not as a file, and with Postgres `DATABASE_URL` too, because a job could read the file. The same goes for `SETUP_TOKEN` and `OIDC_CLIENT_SECRET`. This is the same on every system. A `SECRET_KEY_FILE` beside the variable is refused as well, and so is a `DATABASE_URL_FILE` beside an address of Postgres. If `DATABASE_URL` has the address of a SQLite file, the app does not look at the other file. Other files with a secret are not noticed, such as a password file of the Postgres driver, although a job can read each one that the app can.
  - **At every start** the app starts a job that does nothing, and says in the log what this system can do and what that means: every limit, or every one but the one on UDP (`info`, nothing to do), no limits on ports (`info`, `JOB-04`), weaker protection (a warning, `JOB-03`), no job can start (an error, `JOB-01`), or the check itself failed (an error, `JOB-02`). None of these stops the start, with the one exception below, and the check takes about a minute at most, also when Python hangs. `LOG_LEVEL` counts for these entries as for all others: with `error`, the warning about weaker protection is not in the log. With weaker protection it also tries whether a job could read `SECRET_KEY`, and says so. That depends on how the app was started, so it cannot be promised for every system. **In the container the app does not start in that case** (`START-31`), because the options of the container alone decide about it: the compose file, or `--cap-drop ALL`, closes it. Outside of a container it is a part of the warning.
  - **The same check is a command**, `npx tsx apps/server/src/job-isolation/cli.ts`, and in the image `docker run --rm IMAGE apps/server/src/job-isolation/cli.ts`. It answers in plain words, and with the exit code 0 for yes and 1 for no.
- **What the jobs need** is named by three settings. Each has to be a full path, or the start stops (`JOB-06`), because a job runs in the folder of a person and would look for any other path there. If nothing is at the path, the app starts, and each job fails with the reason.
  - `JOB_PYTHON`: the system's own Python, `/usr/bin/python3` if absent. The check at the start uses the same one.
  - `UPSTREAM_FOLDER`: the folder that the pinned upstream is installed in, and nothing else, `/opt/unlisted/upstream` if absent. See [how to install it](upstream/versioning.md#installing-the-pinned-version).
  - `MAIL_CERTIFICATES`: the file with the certificates that mail servers are checked against, `/etc/ssl/certs/ca-certificates.crt` if absent.
- **Runs as a non-root user.** The only writable paths are the data volume and the folder for temporary files.
- **Database address:** `DATABASE_URL`, or `DATABASE_URL_FILE` because the address can hold a password. The server does not start if the database cannot be opened. It says why without repeating the address, a password or a path. If Postgres lets the app in, and the start is not finished 30 seconds later, one entry says what it waits for (`START-24`). The wait itself has no limit, because an upgrade by another copy of the app can take long. On `SIGTERM` or `SIGINT` it gives the requests in progress 5 seconds, cuts any connection that is left, closes the database and ends, within 8 seconds in all. Running jobs are told to stop at the same moment as the requests and get 6.5 seconds, and only after both come what is left to write down, such as the failed sign-ins, and the end of the database. A second signal ends it at once.
- **The code runs as TypeScript, with `tsx`,** as `npm start` does everywhere (decided by the owner on 29 December 2026, [#77](https://github.com/MitchCroft/Unlisted/issues/77)). So `tsx` is a package that the app needs to run, and an install without the packages for development (`npm ci --omit=dev`) can start the server.
- **The server gives the web app to the browser,** from `apps/web/dist`, where the build puts it. It reads the whole build into memory when it starts, so no address can reach another file.
  - The page and its files need no sign-in, because the page has to come before it. They are no routes, so they open none.
  - An address that no route has gives the page, so that every screen can be opened directly. Below `/api` the answer stays "not found", and so it does for a file that is missing.
  - Files in `assets/` get a new name with each change, so a browser keeps them for a year. For all others it asks each time whether they have changed.
  - Without a build the server starts all the same, and the log says so (`WEB-01`).
- **Health:** a `/healthz` endpoint and a container health check. The check is `apps/server/src/health-check.ts`, which Node runs without `tsx`. It asks the app at its own address for exactly `/healthz`, looks at the answer, and gives up after 3 seconds.
- **Scheduler** is built into the worker. No host cron is needed. Starts are jittered to avoid synchronised load.
- **Migrations** are forward-only and run at start-up, after an automatic backup copy of the database. The database holds its own version: a whole number that goes up by one with each migration, the same for SQLite and Postgres, stored with the app version and time of each step. The number, the migration history and the data change in one transaction. A start refuses a database whose number and history disagree, or that is newer than the app supports, and names both versions. An upgrade from any older version runs each step in order, including steps that rewrite data.
- **Install the pinned release with pip** in the image build, from a lock file that has the exact post-release string and a hash. The image should have no other upstream code.
- **Plan for state size.** Upstream keeps a full copy of the broker list for each person: 719 requests and 1,023 brokers made a 2.0 MB `state.json` and 698 letter files of 2.8 MB. A family of five is about 10 MB of state and 15 MB of letters. This is small, but backups and the per-person folder snapshots before each upgrade must count it.
- **Keep each person’s folder on a local disk.** The lock is a file lock with a 10 second wait; it works on a local disk and on a bind mount of one. On a network drive without locks, upstream goes on without one and says nothing, so two jobs could write one state file and one would undo the other. Run one job at a time per person in the app as well, and do not rely only on upstream’s lock.

### Network and reverse proxy

- **The app speaks plain HTTP and never handles certificates** (decided by the owner on 29 December 2026, [#327](https://github.com/MitchCroft/Unlisted/issues/327)). HTTPS is the job of a reverse proxy in front of it, such as nginx-proxy with a companion certificate container, Traefik or Caddy. The app works by itself or behind one.
- **The app never sends `Strict-Transport-Security` (HSTS)** (decided by the owner on 31 December 2026, [#77](https://github.com/MitchCroft/Unlisted/issues/77)). Only whoever runs the reverse proxy may set it, because only they know what else has the same host name. Before setting it, know that:
  - **It counts for the whole host name, on every port.** A browser that has seen it opens everything under that name with https only. Another service on the same machine that has only http, such as `http://nas.example.org:8080`, then stops opening. So give the app a host name that nothing else uses. With `includeSubDomains` it counts for every name below it too.
  - **Nobody can go past a warning about the certificate.** If the certificate expires, the app cannot be opened until there is a new one. So the renewal has to work first.
  - **It cannot simply be taken back.** Each browser remembers it for as long as `max-age` says. To end it, send `max-age=0` over https, which reaches a browser only at its next visit. Start with a short time, such as `max-age=300`, and make it longer when everything works.
  - **What it gives:** after the first visit, a browser no longer opens the app over http, where somebody in the network could read along or change the page. Without it, let the proxy send http on to https.
- **Where it listens.** `LISTEN_ADDRESS` is the IP address of an interface. The default, `0.0.0.0`, is every interface over IPv4, and `::` is every interface over IPv4 and IPv6. `PORT` is 3000 by default. In a container both are about the container itself: with `127.0.0.1`, nothing outside the container reaches the app, not even through a published port. The compose file decides on which address and port of the host the app can be reached.
- **`BASE_URL` alone decides** links, cookies, the origin check and the return address of a sign-in service. It is the scheme, the host name and, if needed, the port, because the app needs a host name of its own. What a proxy says about the host and the protocol is ignored, also from a trusted one. A proxy has to pass on the header `Origin` as it comes, which all of them do unless they are told otherwise. If people open the app at another address, they can look but not sign in, and the answer and the log say `ADDRESS-01`.
- **`TRUSTED_PROXIES` names the reverse proxies** by IP address or range (CIDR), separated by commas, for example `172.20.0.2,10.0.0.0/24,fd00:20::/64`. By default nobody is trusted. Names of hosts or containers are not accepted.
  - **How the app finds the visitor's address.** It reads `X-Forwarded-For` only on a connection from a trusted address. It goes through the header from the end and takes the first address that is not trusted. With several proxies in a row, name each of them. What a visitor puts into the header stands in front of the entry that the proxy adds, so it changes nothing, as long as the proxy adds one. If an entry is not an IP address, or has a port with it, the search ends at the last proxy that is known.
  - **The proxy itself has to add the visitor's address to `X-Forwarded-For`, on every request.** The app cannot tell who wrote an entry. Without that, all visitors count as one, and any visitor can make up an address. Each of these was tried with the app, except nginx-proxy, whose template was only read:
    - Traefik and Caddy do it as they come. nginx-proxy has the line in its template.
    - nginx needs `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`. With only `proxy_pass` it passes on what the visitor wrote.
    - HAProxy needs `option forwardfor`, without `if-none`. With `if-none` it adds nothing when the visitor has sent the header, so a made-up address counts, and nothing in the log shows it.
  - **Name the proxy, not a network that people are in.** Anybody with an address in a trusted range can pretend to have another one. The proxy's own address is safer than the range of its Docker network. With a range, do not publish the app's port as well: Docker can show people from outside with the address of the network's gateway, which is in the range.
  - **Not accepted:** ranges that together hold every address that a visitor can have over IPv4 (below `224.0.0.0`) or over IPv6 (`2000::/3`), and a range whose address is not its first one. `172.20.0.2/16` could be meant as one address or as 65,536.
- **One place gives the visitor's address:** `request.visitorAddress`, from `apps/server/src/app-visitor-address.ts`. Whatever needs the address uses that, such as the limit on failed sign-ins, and not Fastify's `request.ip`, which is the proxy. An address is always written in the same way, so that nobody counts as two people. It is personal data and is never logged.
- **A wrong value stops the start.** The message names the setting and does not repeat the value. The same goes for an address that the machine does not have, a port that is in use and one that the app has no right to. An empty value is the same as none, for `LOG_LEVEL` too. Some are different: `BASE_URL` is required, an empty `DATABASE_URL` stops the start, so that the app does not quietly begin with a new, empty database, and an empty `JOB_ISOLATION` stops it too, because whoever left it there may think that it says something. The same goes for `PASSWORD_SIGN_IN` and all that begin with `OIDC_`. Quotes are not part of a value: in the list form of a compose file, `- PORT="3000"` passes them on, and the start stops.
- **In the log,** the start says the port and, in words, whether the app listens on every interface, on this machine only or on the one in `LISTEN_ADDRESS`. Three problems are logged once per start each, without an address, as `PROXY-01` to `PROXY-03`:
  - Headers of a proxy come from an address that is not trusted. A proxy that is not in `TRUSTED_PROXIES` and sends no such headers is not noticed. Neither is it when two proxies are in a row, such as Cloudflare in front of your own, and only the inner one is named: then everybody counts as the outer one.
  - A trusted proxy sends a request without `X-Forwarded-For`, except to `/healthz`. A check that the proxy makes by itself, or a program on a machine that is trusted, looks the same, so the entry says that there may be nothing to do.
  - A trusted proxy sends something that is not an IP address.
- Default to **internal-only exposure**. Expose it publicly only with strong authentication (OIDC with MFA, or local TOTP), rate limiting and, where available, an intrusion-prevention tool reading the app's access logs. The access log format must be documented for that purpose.
- Outbound access needed: the user's mail servers (SMTP and IMAP), the OIDC issuer and notification targets. Upstream adds `cppa.ca.gov` (the California registry; it falls back to the shipped list of 1,052 entries if the fetch fails, and the next point says what happens when nobody answers), the broker form pages (`checkform` only), PyPI (`update`, which the app never runs) and Have I Been Pwned (`password`, never run). The app’s own image build needs PyPI, and nothing else does at run time. A strict egress allow-list is therefore practical: allow the mail hosts and `cppa.ca.gov`, and block everything else. Commands that read state only (`status`, `list`, `letters`, `reply`) make no outside connection.
- **When the registry does not answer, the app goes on with the list that is there** ([#311](https://github.com/MitchCroft/Unlisted/issues/311)). Upstream waits a minute for each address of the server before it falls back. Before letters are written, a person who has a list waits at most five minutes. Then the app stops that process and goes on in a new one without asking, with a warning in the log (`BROKERS-01`). For a new person, and for a list from before an update, upstream has to ask, so it gets up to 15 minutes. That is enough for 14 addresses. With more, that job fails and changes nothing. When upstream falls back to its own list by itself, the log has an entry of the level info without a code, because that is also how it goes where the registry is refused on purpose. A firewall that blocks the registry on purpose should refuse the connection and not drop it: then upstream falls back at once.

### Operations

- **Backups:** the database and the people folders together, with the encryption key stored separately. Documented restore steps. A restore test belongs in the release checklist. The name of the copy made before a migration says which database version it holds (`unlisted.db.v3.<time>.before-migration`), and the same number can be read inside it (the highest `version` in the `database_version` table). After each successful start the app keeps the 3 newest of these copies, by the time in the name, and none older than 30 days. Some stay beyond both limits, also when the clock is right: the newest copy, the one from just before the latest upgrade, and the one with the highest version. So after a failed upgrade the copy from the last successful one stays beside the newer copy, and after a restore the copy with the highest version stays until a copy of that version or a higher one is made. Usually that is one or two copies more. Because the computer's clock may be wrong, or have been wrong during an upgrade, the app also keeps all copies that may be one of these when their dates are equal, or when one of them is dated after the recorded upgrade. This works because a copy and the upgrade it was made for get the same time, read once when the upgrade starts. An upgrade uses an earlier copy again when the data is the same as then, but not when a whole copy of that version with other data is dated between that copy and the start of the upgrade. It then makes a new one, because a later start would take the copy in between for the one from the latest upgrade. When there are too many copies, one that a newer copy repeats byte for byte is not counted and goes first, so that it does not push out a copy with other data. A copy that is cut short or cannot be opened does not count as one of them; damage deeper inside a copy is not noticed. Each start that upgrades or succeeds names such copies in the log, in one warning for each problem code, by version and time, with a code for what is wrong; when `backups` is a link, only a start that upgrades does. A copy that could not be read, for example because another program had locked it, may still be good, and the warning says so. The app removes nothing while the clock is earlier than a recorded upgrade, or while such a record is damaged. So after an upgrade with the clock far ahead, every copy stays until that date unless the operator deletes old ones by hand from the `backups` folder; a warning in the log says so and names the date. The app never removes or counts a copy dated in the future, a file with any other name, or a renamed copy that holds another version than its name says; a changed time in a name cannot be told. If the clock is far ahead for one start, older copies go but the one from the latest upgrade stays. The app removes none after a failed migration or start, and restarts on a migration that keeps failing share one copy while the data is unchanged; with a wrong clock they add at most one for each copy with other data that was there already. After a successful start with a right clock and no contradicting dates, at most 5 whole copies stay: the 3 newest, the one from the latest upgrade and the one with the highest version. While dates contradict each other or the clock is in doubt, there is no fixed limit, but only an upgrade, or a try after the data changed, adds a copy. Any copy, including one that stays beyond 3 copies or 30 days, may still hold the data of a person who was deleted since, so the delete screen says so.
- **Bringing back an older copy:** jobs that were waiting when the copy was made would run again, also those that have run since. So the restore steps have to end them before the app starts (#26). A link that was used since would work again until its time is over, so they have to delete all rows of `account_link` too.
- **Admin health page:** queue depth, last successful run per person (without content), failed jobs, upstream version, pending migrations.
- **A record that gets too large:** the app reads the record of a person up to 32 MiB, and above that nothing works for them. From 16 MiB on, the log says so, and so do the check of the settings and the person's own overview, to everybody who may see it. The log also says when one look for replies added more than 1 MiB. Nothing stops because of it (RECORD-03, [#279](https://github.com/MitchCroft/Unlisted/issues/279)).
- **Logs:** structured, scrubbed. Optional metrics endpoint.
- **Upgrades:** pull the new image. Snapshots are taken automatically before the first job on a new upstream version (see the update procedure).

### Stack (decided)

Decided on 29 December 2026 and recorded in [architecture/decisions](architecture/decisions). This replaces the earlier non-binding suggestion of Python, FastAPI and HTMX.

- **Language:** TypeScript in strict mode on Node 22. The owner prefers strongly typed languages that do not use indentation for meaning.
- **Server:** Fastify. **Web:** React with Vite, mobile-first.
- **Database:** Drizzle ORM, SQLite by default and Postgres optional, forward-only plain SQL migrations.
- **Dependency injection:** manual constructor injection with one composition root. No container library or decorators.
- **Tests:** Vitest for unit and contract tests, Testing Library for components, Playwright for end-to-end flows. A shared `packages/testing` holds the fakes.
- **Jobs:** a database-backed job queue with one worker loop, to avoid extra infrastructure.
- **Monorepo:** npm workspaces (`apps/server`, `apps/web`, `packages/core`, `packages/upstream-adapter`, `packages/testing`, and more as tasks land). See [architecture/implementation-structure.md](architecture/implementation-structure.md).
- **Image:** Node for the app and Python for the pinned upstream, which is installed with pip from a lock file.

### UI requirements

- Mobile-first and responsive, since many users will act from a phone.
- Plain language throughout. Anything technical (jurisdiction keys, request references) is hidden behind a details toggle.
- Accessible to WCAG 2.2 AA.
- All user-facing strings are externalised for translation. English first.

**The look.** The owner approved the fifth round of mock-ups for the first version on 31 December 2026 ([#395](https://github.com/MitchCroft/Unlisted/issues/395)). It is clean and minimalist, and calls the brokers "companies". What needs to change is seen in use.

- **Every screen is made of the shared parts** in `apps/web/src/ui` ([#365](https://github.com/MitchCroft/Unlisted/issues/365)). `npm run dev:web` shows all of them at `/parts.html`. A part that several screens need is added there.
- **Colours are named by what they are for,** in `colours.css`, each with a value for light and one for dark. Nothing else names a colour, so that a theme can change all of them ([#399](https://github.com/MitchCroft/Unlisted/issues/399)). A test computes the contrast of each pair that is used together.
- **Light, dark, or the same as the system.** The system is the default. The browser keeps the choice for now. Later the account keeps it too.
- **A hint explains a field,** and opens with the mouse, the keyboard or a tap. Each field has one, or the code says why it needs none. Warnings, errors, consent, costs and whatever somebody needs to finish the step are never only in a hint.
- **One part shows every failure,** with its code in brackets after the sentence. An answer without a code, or no answer at all, gets a sentence of its own and no made-up code.
- **Every screen has an address,** in the list in `apps/web/src/App.tsx` ([#442](https://github.com/MitchCroft/Unlisted/issues/442)). Each address starts its page anew, so nothing of one person can stay on the page of another. Only a list stays while something opens beside it. After each change the title gets the focus anew, so that a screen reader can say it, and the tab gets its title. So a screen shows its title at once, also while the rest is loading. The browser's back and forward buttons work, and a page comes back where somebody left it. An id in an address takes only letters, digits, `-` and `_`. Any other address shows a page that says so. A form that says so (`useUnsaved`) is never left without a question while something in it is not saved. Whoever leaves all the same gets an empty form.
- **Nothing comes from another server,** fonts included, and no script or style is written into the page, so that the strict content security policy can stay strict.
- **Browsers from about 2024 on:** Chrome and Edge 114, Firefox 125, Safari 17. The reason is in [decision 0018](architecture/decisions/0018-own-parts-for-the-look.md).

### Reference deployment

The first install is a home server using an existing Docker host managed through a Git-backed stack, a reverse proxy, an OIDC identity provider, an ntfy server, and automated dependency updates. These are conveniences of that deployment, not requirements of the app.

## Phases and acceptance criteria

Each phase ends when its acceptance criteria pass in an automated test or a documented manual check.

### Phase 0: spike (verify before building)

Scope: run upstream in a scratch folder and settle every item under "Unverified" and in the spike checklist.

Acceptance:

- A short findings note records the CLI surface, exit codes, JSON availability, reply-text storage and state format for the chosen upstream version.
- The adapter interface is drafted against those findings. A jurisdiction coverage matrix exists for every jurisdiction key upstream supports.
- The way the app reads and stores reply text (its own read-only fetch, or an upstream contribution) is chosen, including which folders are searched and how spam or junk folders are handled.

### Phase 1: minimum viable product

Scope: local accounts and first-run wizard; one generic OIDC provider with auto-provisioning; people and the onboarding wizard; Gmail preset and generic SMTP/IMAP; manual send page; `prepare`, review and `send_approved`; dashboard from the read model; on-demand reply reading (a Check now button) that stores reply text and shows basic action cards for ID requests, requests for details, forms, bounces, done and nothing held; a coverage panel in onboarding, with upstream's data about the chosen place; the sent log; in-app inbox and ntfy; a sandbox around every job; container image and compose file.

Acceptance:

- A fresh install reaches a working admin login using only the compose file.
- A user signs in through a mock OIDC provider, is auto-created, completes onboarding against a test mail server and approves a batch that is delivered.
- Cross-user tests pass on every endpoint: user A cannot read or change user B's people, jobs, credentials or events.
- Concurrent jobs for different people never touch each other's folders; two jobs for one person never overlap.
- A job can use only its own folder, its ports and what it needs to run. No job starts on a system that cannot limit it, unless the operator has accepted weaker protection.
- Credentials are absent from logs, job records and folders (checked by an automated scan).
- Contract tests pass for the pinned upstream version. A broker reply delivered to the test mailbox is read, stored, classified and shown with its action card, and raises an event.

### Phase 2: replies, actions and automation

Scope: `read_replies` and `chase` jobs; action cards for every reply class; forms helper; scheduler with autopilot level 1; email notifications and weekly digest; delegates and sharing; export and delete; admin health page; backup and restore documentation.

Acceptance:

- Every reply class in the reply corpus produces the correct card and event.
- A revoked mailbox password pauses that person's jobs, raises a critical alert, and resumes after reconnection.
- A restore from backup on a clean machine yields identical dashboards for every person.
- An upstream version bump passes the update procedure end to end, including snapshot and dry run.

### Phase 3: extensions

Scope, in any order: webhook and Apprise channels; more than one sign-in service; trusted-header login; delivery by the app with Gmail API or Microsoft Graph; autopilot level 2 with safeguards; an optional locked encryption mode with user-held keys and unlock windows; translations; optional Prometheus metrics.

Acceptance is defined per extension, but none may weaken Phase 1 and 2 criteria or require changes to upstream's files.

## Risks, open questions and spike

### Risks

| Risk | Effect | Mitigation |
| --- | --- | --- |
| Upstream changes its command line or `state.json` | Adapter breaks, jobs fail | Exact pinning, adapter versions, fixtures per version, contract tests, refuse unsupported versions |
| Reply classifier misreads a broker | A wrong answer is sent in the user's name | Review by default, answers held even in autopilot level 1, reply corpus, the person says what an unclear answer means, user can skip |
| App-password setup is too hard | Users abandon onboarding | Step-by-step guide with screenshots, manual send page fallback, API transports later |
| Mailbox provider flags bulk sending | Mailbox throttled or suspended | Small batches, per-person daily cap, upstream's pacing, advise a dedicated mailbox |
| Replies land in a spam or other folder | Replies never read, requests look silent | Upstream reads a folder that the server marks as junk by itself. For a server that does not mark it, the mail preset names `INBOX` and the spam folder, and the app passes both on in `FDB_IMAP_FOLDERS`; chase reminders cover silence |
| Credential or personal data breach | Mailbox misuse, privacy harm | Encryption at rest, internal-only default, no telemetry, least-privilege containers, scrubbed logs |
| A release of the tool, or a reply, makes a job misbehave | A mistake or bad code reaches more than the job was started for | Each job runs in a sandbox: its own folder, its ports, no other programs ([decision 0009](architecture/decisions/0009-job-sandbox.md)). A job still has its own person's records and mailbox, so exact pinning and reading each release stay necessary |
| Upstream abandoned or its direction changes | No security or broker-list fixes | Pin last good version, adapter boundary allows re-implementing narrow parts |
| Legal coverage gaps outside the US | Users expect deletion that law does not require | One general sentence that many brokers may not be bound there, the number of local brokers that upstream lists, report "they say", never "deleted" |
| A letter tells a broker who the person is when it held nothing | Privacy cost of the request | Small starting set, per-broker exclusion, clear consent text |
| State loss or restore error | Duplicate letters to brokers | Backups of database and folders together, pre-upgrade snapshots, restore test |
| Hosting others' data | Operator duties under local law | Document the trust model and the duties, keep the scope to families and self-hosters |
| Upstream sends the whole queue, with no per-request send | An unapproved answer or letter goes out with the approved ones | The app’s pause rule and approve-all-queued model; the consent and send-queue contract test; an upstream contribution for send --only |
| Release rate: 141 PyPI releases in 27 days, most with code changes | Constant review load, or an upgrade that is left behind and lost | One pull request a day or week, data-only auto-merge, human review for code, an urgent path for security fixes |
| First-letter warning blocks sending without a terminal | Autopilot appears to run but nothing is sent | The app shows and records the consent, passes accept\_warning, and shows held letters as a distinct status |

### Open questions

- **Decided: the app conforms to upstream's behaviour.** Where upstream cannot do something, the app works within that rather than around it. This covers the MCP server too.
- **Decided: review before sending is approve-all-queued** (version 1). Upstream sends its whole queue, so the person approves everything queued and sets aside what they do not want with `skip`. A per-item send is an upstream contribution (`send --only`) to propose later, not a dependency.
- **Decided: upstream's MCP server for actions, plus a small pinned helper** for the settings it refuses (`alias_domain`, `own_domain`, OAuth mail options). Each helper use is covered by a contract test and removed when upstream supports it.
- **Decided: the app stores the text of matched broker replies** next to each request, so everything about a request is in one place. Each person has three ways to choose from: the app reads the texts in the mailbox, the person pastes them, or nothing is kept ([decision 0029](architecture/decisions/0029-reading-what-companies-answer.md)). The texts go after 12 months by default, and each person can choose another time or keep them until they delete them. Attachments are never stored: the app says that there is one and points to the mailbox. The preferred capture route is a small upstream option to keep reply text, because upstream already does the matching and spoof checks (SPF, DKIM and DMARC results, and the Message-IDs of letters it sent). If that is not available when the feature is built, the app uses its own read-only mailbox fetch for messages that upstream has matched.
- **Decided: email alerts are optional.** Notification channels (ntfy first, email and others later) are all opt-in per person. No system mail sender is required to run the app; email alerts appear only once an admin configures one.
- **Decided: a person with no email address is handled by an adult.** The app collects the person’s details and an adult connects a working mailbox for them. Children are never expected to set anything up. Upstream requires an address, so a parent-controlled address is used. Upstream's letters say that the request is the person's own, so the guardian sees that sentence before consenting. A [wording for guardians](upstream/proposals/12-guardian-wording.md) is drafted for upstream and has not been sent.
- **Decided: jurisdictions are a plain list.** Upstream generates each letter and knows each place’s law, waiting time and regulator, so the app needs no per-jurisdiction instructions of its own. The person picks a place from a list built from upstream's own data (77 on 28 Dec), and the list refreshes when upstream is upgraded. For the chosen place the app shows upstream's law, waiting time (“we wait N days before a reminder”, never a legal deadline), regulator, number of local brokers and extra steps, and the general sentence from the Jurisdictions section, and no legal explanation of its own. Australia is a test case, not a special path.
- **Decided: letters are not editable** in version 1, since they are generated legal text.
- **Decided: the app is called Unlisted.** The licence is MIT, the same as upstream's. The name does not imply that upstream endorses the app. Before the first public release, search for existing products and trademarks called Unlisted; the name is not yet checked for clashes.

### Spike checklist

Run these in a scratch folder, with a test mail server, before any app code is written.

- [x] Read the source and note every difference from the root file. Done on 29 Dec for the main modules; the list of modules not read is under Unverified.
- [x] Confirm the profile can be created non-interactively. The MCP tool `fdb_setup` does it, except `alias_domain`, `own_domain` and mail settings; CLI `setup` is prompt-driven.
- [x] List every command and flag, with exit codes and any machine-readable output. Only `status` and the MCP tools give JSON; exit codes seen are 0 and 1.
- [x] Confirm what `auto`, `auto --send` and `send` do with queued answers. They send the whole queue, answers included, and nothing selects items. The app needs its own pause rule or an upstream option.
- [x] Run two `FDB_HOME` folders concurrently and confirm no cross-effects. A lock held on one folder did not delay the other.
- [x] Find where reply text is stored. It is not stored; `reply` reads a file or pasted text.
- [x] Test Gmail with an app password: SMTP on 465 and 587, IMAP login, and which folders are read. Done by the owner on 31 December 2026 (#117). No sending limit was reached.
- [x] Finish the failure modes. Dead address and refused letters are done (`form` or `bounced`, other letters continue). An interrupted batch is done too (one letter can go twice). A wrong password or a server that is down changes nothing.
- [x] Record every network destination. Done per command with outside network blocked: only `cppa.ca.gov`, PyPI, Have I Been Pwned, broker form pages and the mail servers.
- [x] Check performance and file size with several hundred requests. 719 requests gave a 2.0 MB state file, 10 ms saves and 0.2 s `status`.
- [ ] For every jurisdiction key, generate a profile and read the letter, the waiting time, the regulator route and the extra steps. The constants are exportable (84 keys), and all 80 ordinary letters have been read (see [research/jurisdiction-coverage.md](research/jurisdiction-coverage.md)). There is no record that the extra steps were read.
- [x] Capture fixture `state.json` files and fix the adapter's supported version range. Fixtures from 3, 9 and 16 Dec load in 28 Dec code; they must now be committed to the real repository with the pinned version.
- [ ] Turn each observed behaviour into a characterization test, record the reply corpus, and build the test mail server, mock OIDC provider and fake ntfy. The sandbox harness (a fake SMTP server with STARTTLS, a tracing wrapper and an MCP driver) is the starting point for the first.
- [x] Read the modules not yet read and anything committed after 16 Dec, as it is in the pinned release. The findings name the modules (section 7). All 79 letter texts have been read too (#125, #336, #510).
- [x] Decide the adapter transport. Use the MCP tools for actions and `state.json` for per-request detail, plus a pinned helper script only where MCP refuses a field. See the integration list in Upstream updates.
- [x] Test `reply_only` end to end. Letters go from the new address and name only the known ones, and replies are read. `alias_domain` is done: From is the per-broker alias, the person’s address gets a hidden copy, and replies need a catch-all that forwards.
- [x] Check how `send` and `auto --send` treat queued answers. Done (see above).
- [x] Run with `FDB_IMAP_FOLDERS` set to a spam folder and confirm replies found there are read. They are, but naming only that folder leaves the inbox unread.
- [x] List the exact outbound hosts for every command the app runs. Done for the commands tried.
- [ ] Try upstream’s Gmail and Graph transports with an access token in `FDB_GMAIL_ACCESS_TOKEN` or `FDB_GRAPH_ACCESS_TOKEN`.
- [x] Capture `state.json` before and after an upgrade across a post-release. Nothing is migrated; new keys are added (`lists`).
- [ ] Install the pinned package from PyPI inside the app image and run the whole contract suite against it. The wheel was installed and matched the git head; the suite does not exist yet.

## Open-source readiness

If the app is shared with others, these items need decisions before the first public release.

- **Licence.** Decide before the first public commit. It must be compatible with upstream's MIT licence. Permissive licences (MIT, Apache-2.0) maximise reuse. AGPL-3.0 requires that changes to a network service be shared. Record the choice and include upstream's licence notice.
- **Documentation set:** install guide, admin guide, user guide with the Gmail screenshots, trust model and security page, backup and restore, upgrade guide and troubleshooting.
- **Plug-in author guide:** the auth, mail and notify interfaces, the settings schema format, the shared contract test suite, and the mail preset format.
- **Versioning and compatibility.** Semantic versioning for the app, a published matrix of app version, supported upstream versions and database migrations, and a deprecation policy for plug-in interfaces.
- **Release process:** tagged releases, reproducible and signed image builds, an SBOM, a changelog with upgrade notes, a migration dry run, and a checklist that includes a restore test and the live smoke tests.
- **Key-loss runbook.** If the encryption key is lost, stored mail and notification secrets cannot be recovered. People's folders and request history stay readable, and each person must reconnect their mailbox. The runbook covers backing up the key, replacing it, and what the app shows afterwards (every connection flagged "reconnect").
- **Project hygiene:** a contributor guide that states the failing-test-first rule, issue and pull request templates, a security policy with a private disclosure route, a code of conduct, plain no-guarantee wording, and a rule that CI never sends real mail to real brokers.

## Sources

Snapshots of upstream pages taken between 28 November and 16 December 2026. Re-check them in the spike, since upstream changes daily.

- [Upstream repository and README](https://github.com/gary23w/f-ck_data_brokers), snapshot 13 Dec 2026
- [Main script](https://raw.githubusercontent.com/gary23w/f-ck_data_brokers/main/fuck_data_brokers.py), snapshot 3 Dec 2026, first 100,000 of 142,000 characters read
- [Pull request 43: browser GUI, declined by the maintainer](https://github.com/gary23w/f-ck_data_brokers/pull/43)
- [Pull request 38: own mail server, partly merged, relay mode declined](https://github.com/gary23w/f-ck_data_brokers/pull/38)
- [Open pull requests](https://github.com/gary23w/f-ck_data_brokers/pulls), snapshot 3 Dec 2026
- [Issues](https://github.com/gary23w/f-ck_data_brokers/issues), snapshot 28 Nov 2026
- [Commit history](https://api.github.com/repos/gary23w/f-ck_data_brokers/commits?per_page=40), read 17 Dec 2026, newest commit 16 Dec 19:39 UTC
- [Reviewed brokers file](https://raw.githubusercontent.com/gary23w/f-ck_data_brokers/main/more_brokers.json), stored copy of 3 Dec 2026
- Package modules `storage`, `commands`, `mailsettings`, `cloudmail`, `inbound`, `tracker`, `mcp_server`, `intro` and `__init__` under [src/fuck\_data\_brokers](https://github.com/gary23w/f-ck_data_brokers/tree/main/src/fuck_data_brokers), stored copies of 16 Dec 2026, 06:49 UTC (superseded for the modules read on 29 Dec)
- [Full clone of the upstream repository](https://github.com/gary23w/f-ck_data_brokers) at commit `e60a35a` (28 Dec 2026, 14:15 UTC), read on 29 Dec 2026: the 38 modules under `src/fuck_data_brokers` (the closely read ones are listed under Upstream tool), the data files, `docs/security-analysis.md` and the `.github/workflows` files. The full test suite (605 tests) was run offline, and the command line and MCP server were run in a sandbox against a local test mail server.
- [PyPI release `1.0.0.post202612281558`](https://pypi.org/project/fuck-data-brokers/), compared file for file with that commit. Only `__init__.py` differs, by the version stamp. What the pinned release after it changed is in [research/upstream-findings.md](research/upstream-findings.md#12-what-changed-with-the-release-of-30-december).
