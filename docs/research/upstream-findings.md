# Upstream findings (29 December 2026)

What was learned by cloning and running the upstream tool, [gary23w/f-ck_data_brokers](https://github.com/gary23w/f-ck_data_brokers) (MIT). This is the detailed record behind the "Upstream tool: what is known" section of [../design.md](../design.md). Read this before writing any code in `packages/upstream-adapter`.

**Snapshot:** git commit `e60a35a` (28 Dec 2026, 14:15 UTC). PyPI release `1.0.0.post202612281558`, compared file for file with that commit: only `__init__.py` differs (the version stamp), and the bundled data files are identical.

How each fact was established is in [method-and-lab.md](method-and-lab.md). Anything not tested is listed in [Not verified](#not-verified) and must be treated as unknown.

## 1. The package

- 38 Python modules under `src/fuck_data_brokers`, about 9,404 lines, no dependencies, Python 3.8 or newer. The root `fuck_data_brokers.py` is a launcher that inserts `src` on `sys.path`.
- 605 tests, all pass offline in about 38 seconds (2 skipped). Upstream CI uses basedpyright.
- Data files: `brokers.json`, `more_brokers.json`, `platforms.json`, `learned.json`, `batch_markets.json`, `broker_types.json`, `telecom.json`.
- No git tags. The code's `VERSION` stays `1.0.0`. The identity of a release is the full PyPI post-release string.
- 141 post-releases between 2 and 28 Dec, up to nine in one day. 208 commits between 16 and 28 Dec (177 non-merge). Of the 177 non-merge commits: 94 changed only code, 24 changed code and data, 23 changed only data, 36 touched neither (tests, documents, CI).
- **Every wheel has a changed `.py` file.** The full version is stamped into `__init__.py` (`VERSION = '1.0.0.post...'`), so a plain "did any `.py` file change" test would call every release code. With the stamp set aside, 11 of the 140 steps between consecutive post-release wheels on PyPI (all 141, checked 29 Dec) changed only data. The very first wheel, plain `1.0.0`, is refused because it is not a post-release. The wheels before the package had a `data/` folder keep their lists beside the modules.
- **The wheels are plain zip archives.** In all 142, every byte belongs to an entry, the file list or the end record: no comments, extra fields, flags, gaps, folder entries or links, only ASCII names, and `RECORD` matches the files exactly. The classifier refuses anything else, because Python can read an odd archive differently (seen in tests with made-up wheels: a second file list hidden in a comment, and a Unicode Path field that renames a data file to a module).
- Workflows: `publish.yml` publishes on code merges and weekly when lists change. Others: check-addresses, update-brokers, remind-refresh, backup-codeberg, tests.
- `pip install fuck-data-brokers==<exact>` works with no dependencies.
- The persona and browser modules were moved off the main branch on 14 Dec.

## 2. Command line and MCP surface

CLI commands: `optout`, `setup`, `brokers`, `add`, `letters`, `apps`, `telecom`, `optout-all`, `control`, `find`, `types`, `list`, `skip`, `fix`, `business`, `registered`, `noid`, `formproblem`, `checkform`, `send`, `forms`, `update-list`, `sent`, `reply`, `chase`, `share`, `teach`, `auto`, `inbox`, `update`, `password`, `status`, `more`, `mcp`.

- Only `status` and the MCP tools print JSON. `list`, `find` and the rest print text. A bad reply reference gives exit code 1. Exit codes seen are 0 and 1.
- The MCP server has 25 `fdb_*` tools, including `fdb_optout`, `fdb_optout_all` and `fdb_telecom`. Its `limit` argument is clamped to 1 to 500.
- `fdb_send` and `fdb_check_inbox` need `FDB_SMTP_PASS` and refuse OAuth transports.
- `fdb_setup` cannot set `alias_domain` or `own_domain` (deliberate on upstream's part). It cannot set up mail at all.
- Every MCP argument is declared as text, also numbers (`"20"`) and choices (`"yes"`). A refused or failed tool call is a normal answer with `isError: true` and the reason as text; the server stays up. An unknown tool is answered the same way. The reason can hold file paths, addresses and the mail server's words, so the app does not log it.
- **A new profile has no brokers over MCP.** `fdb_write_letters` straight after `fdb_setup` writes 0 letters and reports no problem. `fdb_import_brokers` (or `fdb_routine`) has to run first.
- **A send that is interrupted before the mail server accepts the first letter leaves the letters queued, and forgets the consent given with it.** The next `fdb_send` holds them again unless it also gets `accept_warning`. So the app passes `accept_warning` on every send for which it has recorded consent, not only the first.
- **A send that is cut off after the mail server took a letter, but before upstream heard so, sends that letter twice.** Reproduced with the fake mail server by holding back its answer to the letter:

  | Cut off at    | What upstream has recorded                                 | The next `fdb_send`                                                  |
  | ------------- | ---------------------------------------------------------- | -------------------------------------------------------------------- |
  | Letter 1 of 2 | Both still `draft`, no `sent_ids`, and no consent          | Holds them until it gets `accept_warning`, then sends letter 1 again |
  | Letter 2 of 2 | Letter 1 `sent`, letter 2 still `draft`, and consent given | Sends letter 2 again, without asking for consent                     |
  - Consent is saved with the first letter that is recorded, so it is asked again only if none was.
  - The second copy has the same subject and a new Message-ID. Only the second ID is recorded, so a bounce of the first copy is not matched by it.
  - Upstream does it without being interrupted too. It waits 60 seconds for the mail server, then gives up with the same record. After letter 1 its answer is "It failed: Connection unexpectedly closed". After letter 2 it is "1 sent and recorded, then it stopped", and it ends with "nothing will be sent twice", which is wrong in this case.
  - Interrupting it does not close the gap: it does not learn that the letter was accepted. So after a send that failed or was cut off, the app has to say that one letter may have gone out and may be repeated.

- The points above are covered by `packages/upstream-adapter/src/mcp/live-upstream.test.ts`.
- `setup` is prompt-driven on the command line. Setup is not scriptable apart from `fdb_setup`.

## 3. State and files

- `FDB_HOME/state.json` is the main file. Beside it: `state.bak` (previous save), `state.lock` (flock, 10 second wait, then exit 1), `mail.json` and `outbox/`.
- Keys include: `profile`, `brokers`, `requests`, `mail`, `lists`, `letters_warning_accepted`, `skip`, `to_read`, `business`, `simplelogin`, `registered`, `avoid_apps`.
- **There is no schema version.** Nothing is migrated on upgrade; new keys are added (`lists` was the only new key between 3 Dec and 28 Dec).
- A damaged `state.json` makes the tool refuse to run and say what to do.
- `FDB_HOME` must be an absolute path with no symbolic links, owned by the running user and not world-writable.
- Reply text is not stored. `to_read` holds up to 50 one-line summaries.
- **State size:** 719 requests plus 1,023 brokers gave a 2.0 MB `state.json` (1.7 MB of it requests) and 698 `.eml` files totalling 2.8 MB. `status` took 0.2 s and a save about 10 ms. Each person holds a full copy of the broker list.
- Old states load in new code: states written by the 3, 9 and 16 Dec versions loaded in the 28 Dec code with requests, answers and dates preserved, no request key changes, and the broker list refreshed to 1,023. Fixtures are in [../../fixtures/upstream-states](../../fixtures/upstream-states/README.md).
- **Request record** (from the pinned version's code and the recorded states; read by `packages/upstream-adapter/src/state`):
  - Upstream itself cannot work without `broker` and `state`. `requests` is a map by reference and `mail` a list whose items need `ref` and `label`.
  - `via` is only ever written as `form`. A request made by email has no `via` key.
  - Times are whole epoch seconds, and `sent_at: 0` and `due_at: 0` mean "not yet". A form marked as submitted also sets `sent_at`.
  - Optional keys: `draft`, `sent_ids`, `via`, `email_body`, `form_previous`, `bounced_to`, `their_ref`, `reminded`, `notice_due`, `send_refused`. More exist for form checks and regional services (`form_url`, `form_check`, `partial_body`, `regional_place`, `regional_target`, `regional_batch`, `batch_market`, `batch_place`, `batch_seller`), which the reader keeps without interpreting.
  - When a broker that was emailed answers "use our form", `body` is replaced by the form text and the letter that went is kept in `email_body`. When the form is then marked as submitted, `email_body` is removed, so the sent letter's text is no longer in `state.json`.
  - `email_body` is kept only for a "use our form" reply. When a letter bounces and the broker has a form, or a reminder goes through the form because the broker has no email address, `body` is replaced and `state.json` keeps no copy of the earlier text.
- **The four newer states:** `form_blocked` (the form failed and there is no email thread to follow up) and `form_followup` (the form failed and an `answer-form_…` mail is queued) both keep the state to return to in `form_previous`. `id_wall` is a form-only broker whose form demands ID. `suppressed` is a reported opt-out with deletion unconfirmed, and it has two meanings (`tracker.opt_out_settles`): a request made through a form (`via: form`) or to the person's own phone company (a `tel-` broker) is settled by it, while any other request stays open for a deletion reply and is still chased when overdue. The fixture `v1228` holds one of each.
- **Queue labels** in `mail`: `answer-<kind>`, `final-notice` and `reminder`. First letters are not in `mail`: they are the requests in state `draft` without `via`.

## 4. First-letter consent gate

The warning "Some of these companies may not have you yet. This letter gives them your name and email." is stored as `letters_warning_accepted`.

Each point here and in section 5, and the alias From and Bcc in section 6, has a named test in `packages/upstream-adapter/src/send-path/live-upstream.test.ts`, which runs the pinned release. What is marked "read" was only read in the code, and no test fails if it changes.

- CLI `letters` prompts for it and **hangs without a terminal**, holding the folder's lock while it waits. If its input is closed instead, it writes nothing and exits with 130.
- `send` and `auto --send` hold first letters without consent but still send follow-ups. **This combination hardly occurs**: a follow-up answers a letter that was sent, and that letter counts as consent (below). The test has to edit `state.json` to get there.
- MCP `fdb_send` with `accept_warning="yes"` sets the flag, even if the mail server then refuses every letter and the run goes on. So does `fdb_write_letters`.
- A person who has ever sent a letter (not by regional batch) counts as having answered. The flag itself stays unset, and `fdb_mark_sent` or reading a reply is enough.
- **A form marked as submitted counts too**, although no letter ever went. With no consent, `fdb_send` held a first letter. After `fdb_mark_sent` on a form, the same call sent it.
- So after the first letter or form, upstream no longer holds anything back, and only the app's own record says whether the person agreed.
- Consequence for the app: it shows and records the consent itself, then passes it on. An autopilot that has not recorded consent appears to run and sends nothing, so the dashboard needs a distinct "held" status.

## 5. Send behaviour

- `send` and `auto --send` send the **whole queue**, with follow-ups and queued answers first. There is no per-request send option. `first_refs` exists only for the regional batch (`optout-all`) (read).
- **The limit counts first letters only.** `send --limit 1` with two answers and two first letters waiting sent both answers and one first letter. So a small limit does not make a small batch when many follow-ups wait. Without a limit, `send` and `fdb_send` stop at 20 first letters (read).
- In `auto --send`, the send limit is `max(limit, 20)`. The test shows that a lower `--limit` does not hold back three first letters; the exact number 20 is read. A queued `wants_id` answer was sent together with three first letters by `auto --send --limit 1` (4 sent). The `--limit` of `auto` is for writing new letters.
- Letters go 2 seconds apart, and each is saved on server acceptance. `sent_ids` keeps the last 10 Message-IDs.
- A **550 recipient refusal** turns the request into `form` (if the broker has a form) or `bounced`, with `bounced_to`. The other letters still go.
- A 4xx refusal or a limit refusal raises and **stops the run**. A permanent refusal counts as a limit refusal when its text speaks of one, such as "550 Daily sending limit exceeded". Letters that went before it stay recorded, and `send_refused` is not set.
- Other refusals set `send_refused`, and that letter is sent last next time. Three in a row stop the run.
- **A connection that is lost after the mail server took a letter also leads to a repeat** (see section 2). Upstream does not resend by itself: the run stops, the letter is still a `draft`, and the **next** send posts it again. If it was the first letter ever, that send needs consent again. Upstream ends its message with "nothing will be sent twice", which is wrong here. If the letter before it was refused, the message is wrong in another way: it says that nothing after the refused letter was tried (read).
- **While another run holds the lock**, an MCP call is refused after the same 10 seconds as a command. The refusal is an ordinary one ("Another run of this tool is still working"), and nothing is sent or changed.
- Consequence for the app: review before sending is approve-all-queued. The person approves the whole queue, and anything they do not want is set aside with `skip` first. Autopilot runs `auto` without `--send` and sends through the adapter only when the app's pause rule allows. If the app sent a letter itself and recorded it with `sent REF`, upstream's `sent_ids` bounce believability would be lost.

## 6. Sending address (`alias_domain`)

- With `alias_domain`, each letter goes From `<broker-name>@alias_domain`, with the profile email added as a Bcc envelope copy. Mail from the alias domain is treated as the person's own and ignored when reading replies. Replies need a catch-all address that forwards.
- Verified: From `01advertising@optout.example.net`, with the real address as a Bcc envelope recipient.
- Not verified: whether Gmail accepts or rewrites such From addresses.
- `own_domain` and `reply_only` exist; `reply_only` was not run end to end.

## 7. Reply handling

- `replies.classify(text)` is regex-based. Sample results seen: "government-issued photo ID" gave `wants_id` and queued an answer; "verification link" gave `unclear`; "unsubscribed" gave `unclear`; "driver licence" gave `unclear`; an out-of-office message gave `received`. 6 of 10 sample texts gave the expected class. A misread is therefore normal, which is why answers are held for review.
- **The reply corpus** ([../../fixtures/reply-corpus](../../fixtures/reply-corpus/README.md)) holds 915 texts with the class the pinned version gives each. A test replays them and reports each change. The points below come from it and from reading `replies.classify`.
- **There are twelve classes.** The first research missed `suppressed`: the broker reports an opt-out, and deletion is unconfirmed.
- **The misreads found so far all come back as `unclear`.** Of 40 replies in ordinary wording, 21 were read as a careful reader would and 19 came back `unclear`. None was read as a wrong class. The 40 were chosen to look for gaps, so this is not an error rate.
- **An ID demand that names only a "driver licence", "driving licence" or "driver license" is `unclear`,** so no refusal is drafted. The rule needs the "s" of "driver's licence". This is the usual Australian and British wording. "Identity card" is not matched either.
- **The `unclear` seen for "verification link" could not be reproduced.** The exact text of the first research was not kept, and the six sentences tried since (four of them with those words) are all `click_link`. A bare "you have been unsubscribed" is still `unclear`, in line with upstream's own tests, which say that coming off a mailing list is not a deletion.
- **An out-of-office reply is `unclear` by itself.** It is `received` when its text also has receipt wording, such as "thank you for your email". An "Out of office:" or "Automatic reply:" subject does not make it `received`: "Automatic reply: I am out of the office until Monday" is `unclear`. Such a subject at the start of the text, or a mail marked as automatic by its headers, does one thing only: a reply that would be `refused` becomes `received`.
- **The classifier moves fast.** `1.0.0.post202612161956` (16 Dec) reads 194 of the 915 texts differently from the pinned version, 35 of them as an answer that closes the request where the pinned version keeps it open. For example, it read "Your email address has been removed from our mailing list" as `done`. Most of the texts are upstream's tests for fixes made since, so a large difference is expected.
- `classify` also takes rules a person taught, whether the mail was sent automatically, the letter that was answered and the company's name. The corpus uses none of these, so a real reply can be read differently: `read_reply` first removes sentences quoted from our own letters, then passes all four.
- Newer request states exist beyond the first design: `suppressed`, `form_blocked`, `form_followup`, `id_wall`. They have no place in the status mapping yet (see `mapStatus`, which returns `unmapped`).

## 8. Network use per command

With outside network blocked and logged:

- `brokers` and `auto` fetch the California registry at `cppa.ca.gov` and fall back to the shipped list (1,022 entries) when the fetch fails.
- Other commands refresh only when `state['lists']` differs from the shipped lists.
- `update` goes to PyPI and `password` to Have I Been Pwned. **The app never runs either.**
- `checkform` reads broker form pages.
- `status`, `list`, `letters`, `reply` and `send` (apart from mail) make no outside connection.
- A strict egress allow-list is practical: the user's mail hosts and `cppa.ca.gov`.

## 9. Mail transports and credentials

- Mail settings can come from `FDB_SMTP_*` and `FDB_IMAP_*` environment variables. For the tests, `FDB_SMTP_HOST=localhost`, `FDB_SMTP_PORT=2587`, `FDB_SMTP_SECURITY=starttls` and `FDB_MAIL_CA_FILE` pointed at a self-signed certificate. The 3 Dec and 9 Dec versions lack `FDB_MAIL_CA_FILE`, so they could not send to the test server (certificate verify failed).
- `FDB_IMAP_FOLDERS` lets upstream read extra folders such as a spam folder (not exercised).
- Gmail and Microsoft Graph OAuth transports exist but need the person's own app registration. Access tokens go in `FDB_GMAIL_ACCESS_TOKEN` or `FDB_GRAPH_ACCESS_TOKEN`. Not exercised.
- `vault` (the OS keychain) is not available in containers. Passwords must come from environment variables.
- Mailbox credentials must never be stored in plaintext or logged. They are passed to each job through environment variables and encrypted at rest.

## 10. Jurisdictions and Australia

- `laws.PLACES` has 77 keys (20 on 3 Dec), with 69 distinct laws. 53 places have a 30-day deadline and 20 have 45 days. 9 places have no named regulator, including `other`. `DEADLINE_DAYS`, `REGULATOR` and `LAW_NAME` are exportable constants. Additions since 3 Dec include South Korea, New Zealand, the Philippines, Thailand, the Netherlands and 19 US states. `--language de` produces German letters.
- The Australian key is `au_privacy`. There are **12 entries restricted to Australia**: 8 by email (Cotality, Equifax Australia Marketing Services, Lead Lists, List Factory, Reverse Australia, Conexum, Data Solutions Australia, Thryv Australia) and 4 by form (Experian Australia, smrtr, iD4me, Person Lookup). CompanyData.com was moved to `left_out` because it holds no matchable consumer records. About 724 of 903 brokers with an email address are eligible for an Australian profile.
- The design needs no per-jurisdiction instructions of its own. The person picks from a list built from upstream's data. Every place, with its law, deadline, regulator and whether a letter is written, is in [jurisdiction-coverage.md](jurisdiction-coverage.md), with notes on the seven letters read in full.
- **Four places get no ordinary letters.** `fdb_write_letters` writes none for `china`, `hong_kong`, `macao` and `taiwan`, and at least one for each of the other 73. Those four go through upstream's regional batch (`fdb_optout_all`).
- **Some letters depend on the date.** Paraguay's law (`ley_7593`) is used from 27 November 2027; until then `laws.applicable` turns it into `policy`, which has no regulator, and a request keeps the law it was written under. India's letter cites its Act from 13 May 2027 and the broker's own policy before that. Montenegro's letter stops citing its current Act on 19 March 2027.
- **Chile's law changes and this version does not follow it.** Upstream's own comment in `laws.py` says Law 21.719 replaces Law 19.628 on 15 October 2027, but the letter has no switch for that date and keeps citing Law 19.628. The export therefore shows Chile as not date dependent. Check that a later upstream version has the new text before then.
- `DEADLINE_DAYS` is a waiting time before a reminder. For New Zealand the 35 days are counted without the summer break (25 December to 15 January).
- Upstream does not fill in the profile's country from the chosen place, so a letter names no country unless one is given.

## 11. Upstream's own security review

`docs/security-analysis.md` (13 Dec) lists: a moved-reply redirect on shared mail domains, `teach` rules applying to all brokers, a negative-limit bug (now clamped), and `http` form links. Whether the others are fixed was not checked.

## Not verified

- Reading a mailbox over IMAP, including the spam folder (`FDB_IMAP_FOLDERS`). No IMAP server was available.
- Gmail and Microsoft OAuth sending and reading.
- Gmail with an app password: sending limits, and whether it accepts alias From addresses.
- `reply_only` end to end.
- Unread modules: `replies` (apart from `classify`), `registry`, `laws`, `templates`, `regions`, `coverage`, `batch`, `formcheck`, `telecom`, `simplelogin`, `cloudmail`, `gmail`, `mailapi`.
- Whether upstream fixed the findings in its security analysis.
- Wrong password and server down.
- The file lock on network or bind-mounted volumes (tested only on a local disk).
- Whether state written by a newer upstream loads in the pinned version (only older states were tried), and whether upstream will add a state version field.
- The text of the generated letter for 66 of the 73 jurisdictions that get one. Seven were read: see [jurisdiction-coverage.md](jurisdiction-coverage.md).

## Design consequences (already reflected in the design doc)

1. No per-request send, so approval is approve-all-queued, with an upstream `send --only` contribution preferred.
2. The app owns the first-letter consent UI and passes `accept_warning` on.
3. Install pinned PyPI versions rather than vendoring. Classify each upgrade as data-only or code by diffing the `.py` files between versions. Batch updates, given 141 releases in 27 days.
4. Contract tests cover: bounce to form, the consent gate, `auto` sending queued answers, alias From and Bcc, the lock exit code, loading of old states, `status` JSON, and the reply corpus including the unclear cases.
5. Early upstream contribution candidates: `send --only`, non-interactive setup including alias and own domain, `list --json`, a no-network flag, a state schema version, an option to keep reply text, and a consent flag option.
6. The adapter is upstream's MCP server for actions plus reading `state.json`, with a small pinned helper only where MCP refuses a field.
