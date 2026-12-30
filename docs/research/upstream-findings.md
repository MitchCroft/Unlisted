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
- The MCP server has 25 `fdb_*` tools, including `fdb_optout`, `fdb_optout_all` and `fdb_telecom`. A `limit` outside 1 to 500 is refused, and nothing is done.
- `fdb_send` and `fdb_check_inbox` need `FDB_SMTP_PASS` and refuse OAuth transports. `fdb_check_inbox` needs it even if `FDB_IMAP_PASS` is set (read).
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
- **Keys that this version does not know are kept when it saves**, at the top level and in a request. So a state that a later version wrote does not lose them, but whether a later version changes the meaning of a known key can only be seen when it exists.
- **Where the file system has no locks, upstream runs without one and says nothing.** It treats every error from the lock except "held by another run" as permission to go on, which is deliberate for "some network drives". Two runs then work together, and the one that saves last undoes what the other saved. Tested by making the lock fail as Linux does on a drive without locks. So the app's own rule of one job at a time per person is needed there, and is not only a second safeguard.
- **A bind mount is safe.** With a run holding the lock on a folder, a second run on a bind mount of that folder waited 10 seconds and exited with 1, as on the folder itself. This is a manual check of 29 December 2026 and not a test, because CI does not allow mounts. To repeat it, leave `letters` waiting at its question in one terminal and run in another: `unshare --user --map-root-user --mount sh -c 'mount --bind <folder> <empty folder> && FDB_HOME=<empty folder> <python> -I -m fuck_data_brokers status'`.
- The points above are covered by `packages/upstream-adapter/src/file-lock/live-upstream.test.ts`, except where they say otherwise.
- A damaged `state.json` makes the tool refuse to run and say what to do. If `state.bak` can be read, that is to put it in its place, which is one save older (`storage.damaged`, read). Upstream also never waits until a file is on the disk (`storage.private_output` has no `fsync`, read), so after a power cut the record can be a save older too. The app starts no job on either ([decision 0012](../architecture/decisions/0012-no-job-on-another-copy.md)).
- **Which companies are left out, and the person's details, are only in `state.json`.** An older copy of the folder undoes both: the next `fdb_write_letters` writes to a company that was left out since. Nothing about the requests that went shows it. Tested in `packages/upstream-adapter/src/state/older-copy-live-upstream.test.ts`.
- `FDB_HOME` must be an absolute path with no symbolic links, owned by the running user and not writable by its group or by others. The check stops at that folder: upstream does not look at who can change the ones above it (read).
- **A missing `FDB_HOME` is made without a word,** also when the folders above it are missing, and `status` then answers as for a new person. So a wrong path or a disk that is not mounted looks like "nothing sent yet". The app checks the folder itself before every use (`packages/jobs/src/person-folders`). Tested in `packages/upstream-adapter/src/gateway/live-upstream.test.ts`.
- **On a full or read-only disk every send repeats a letter.** The mail server takes the first waiting letter, upstream cannot save that it went, and it stops. Its answer is "1 sent and recorded, then it stopped" and "nothing will be sent twice", which is wrong here: each further `fdb_send` sent the same letter to the same broker again. On a read-only disk upstream also runs without its lock (read). These are manual checks of 29 December 2026 on the pinned release, with the fake mail server and a small memory disk (`mount -t tmpfs -o size=30m`) that was filled or remounted read-only. A test repeats the first one with a save that fails (`send-path/live-upstream.test.ts`). So before each `fdb_send` the app writes and removes two files as large as the new record and its copy (`gateway/send-room.ts`), and calls upstream only if that works. That leaves a disk that fills up during the call. Then one letter went without a record, and the app stops and says so.
- **What waits, and what is sent of it.** The app shows people these letters and asks for their agreement, so it has to read them as upstream does (`records.unsent`, `tracker.send_queue`). `packages/upstream-adapter/src/state/letters.ts` does. A test sends what it read and compares recipient, subject, text and order (`gateway/live-upstream.test.ts`, which covers this point and its parts except where they say "read").
  - A first letter waits when its request is a `draft` that does not go through a form. A follow-up waits when it is in `mail` and its request is still there. Neither waits for a broker with `left_out`, or without an email address.
  - **The recipient is not stored with the letter.** Upstream looks up the broker's address when it sends. So the same letter can go to another address than when it was written.
  - **The stored text can differ from the one that is sent.** Each time upstream loads the record, it takes marks that turn letters around out of waiting letters, and puts a space for each other control character except a tab and a line break. The reader does the same.
  - **A letter that was sent can wait again.** When a broker names a new address, its request becomes a `draft` that keeps `sent_at`, and the same letter goes there. **Upstream cannot set that letter aside.** `fdb_skip_brokers` with its reference answers `set_aside: []`, and with the broker's name leaves out the broker, but the next send takes the letter all the same.
  - **A reply counts as proof that a waiting letter went.** `fdb_read_reply` for a `draft` records its letter as sent before it reads the reply, so a reply pasted for the wrong request makes a letter look sent that nobody sent, and it never goes. It also happens within one `fdb_check_inbox`: after a reply with a new address, a second mail about the same request records the letter to that address as sent. For a request of which nothing went, `fdb_check_inbox` does not look for mail (`inbound.py`, read).
  - Sending a first letter also records the waiting follow-ups of its request as sent, and a bounce sets them aside (`tracker.mark_sent` and `send_all`, read). Section 5 says what follows when one of them bounces and another one is taken in the same send.
  - **`unseen` marks a broker that an assistant added.** `fdb_send` leaves its letters out, and the person has to send them by hand. That holds for first letters, answers, reminders and final notices alike (`state/live-upstream.test.ts`).
  - A letter that the mail server refused goes last. Several follow-ups can wait for one request, and `REF:LABEL` names one of them (read). With `avoid_apps`, a new first letter to an `app-` broker does not go (read).
  - **With `simplelogin`, letters go to an alias that is made during the send** (read). What is shown would not be the recipient, so the reader refuses such a record.
  - **Rules by region cannot be seen in the record.** `regions.allowed` compares it with data that comes with upstream. A letter that waited to go again stayed behind, without a word, after its person moved to Hong Kong. So the app can show a letter as waiting that no send takes. It never misses one that goes.
- **Any call can change what waits before it does its own work.** When the broker lists that come with upstream are not the ones the record was last updated with, which is so after each upgrade that changes them, every call except `fdb_import_brokers` and `fdb_routine` updates the record first. `fdb_status` gave a waiting letter another recipient. It can also turn a letter into a form or drop it (read). So after an upgrade, a send can differ from what the person agreed to. The app has to make another call first, then read what waits, and only then send.
- **`fdb_setup` replaces the whole profile** and rewrites the letter or form text of each request of which nothing has gone (`tracker.not_gone_out`). **All else that waits keeps the old name and details:** a follow-up, the text for a form after "use our form" to a letter (while `fdb_forms` fills in the new name beside it), and a letter that goes again. After a move to Hong Kong upstream also set a waiting answer aside. An optional detail that is left out is taken away. It splits `email2` at each comma. Covered by the contract suite in `packages/upstream-adapter/src/gateway`.
- **When a save fails for lack of room, `fdb_setup` answers "It failed: [Errno 28] No space left on device"** and the path, and the record stays as it was. The test makes the save fail as Linux does.
- **Upstream starts over from a record that is not damaged but empty.** A `state.json` without `requests`, or no `state.json` beside a `state.bak`, is a new person to it, without a word. Upstream writes `profile`, `brokers` and `requests` with every save and leaves no folder with only the copy, so the app refuses both, and reads the record before it starts any job. Tested in `gateway/live-upstream.test.ts`.
- **An interrupt (`SIGINT`) ends a run, also while it waits for the lock,** and the record stays as it was. The app stops a job this way.
- Reply text is not stored. `to_read` holds up to 50 one-line summaries.
- **A record keeps growing.** Upstream asks a broker again 180 days after it said "done" or "no record" (`AGAIN_DAYS`, read), in a new request, and keeps the old one. A record with a letter or form for all 743 brokers that a person could write to, each answered with "done" after a final notice, had 2.1 MB. Another round of all of them would add about 1.8 MB.
- **What a mail can put into the record** (read in `inbound.py`, `replies.py` and `storage.py`). None of it has a limit that keeps a record small, so the app refuses no record for how long or odd one of these is:
  - its `Message-ID`, whole, in `read`. Upstream never takes one out again.
  - a new address for the broker, in `email` and `moved_to`, with the old one in `moved_from`. It has to be on the broker's own domain, but in front of the @ it can have up to 100,000 letters and digits of every script, `_`, `.`, `+` and `-`.
  - the address that bounced in `bounced_to`, a link of up to 100,000 characters in `form_url`, the sender in `to_read`, and a reference of at most about 40 characters in `their_ref` and `log`.
  - which state, answer and history lines follow. All times come from upstream's own clock: it does not store the date of a mail.
- **A mail makes the record grow, but hardly by any fields or lists,** only by texts in the lists that are there. An ordinary mail adds about 80 bytes, so it takes over 400,000 of them to reach the 32 MiB that the app reads. Mails with a very long `Message-ID` need far fewer: a few hundred with 100 KB of ordinary characters, which many mail servers let through, and only about 60 with 90,000 control characters each. A control character takes six bytes in the record, so one such mail added 540,000 bytes. Which real mail servers let those through was not checked. Upstream itself goes on without a word. This was checked on the pinned release on 29 December 2026 with 30,000 random hostile mails to 125 made-up people, read in 750 mailbox checks, with letters marked as sent, new details and reminders in between: odd and very long headers, addresses, links and texts, wrong character sets, control characters and broken parts. The app could read the record after each check. The runs were made by hand and are not in CI. A few such mails are in `gateway/live-upstream.test.ts`.
- **State size:** 719 requests plus 1,023 brokers gave a 2.0 MB `state.json` (1.7 MB of it requests) and 698 `.eml` files totalling 2.8 MB. `status` took 0.2 s and a save about 10 ms. Each person holds a full copy of the broker list.
- Old states load in new code: states written by the 3, 9 and 16 Dec versions loaded in the 28 Dec code with requests, answers and dates preserved, no request key changes, and the broker list refreshed to 1,023. Fixtures are in [../../fixtures/upstream-states](../../fixtures/upstream-states/README.md).
- **Request record** (from the pinned version's code and the recorded states; read by `packages/upstream-adapter/src/state`):
  - Upstream itself cannot work without `broker` and `state`. `requests` is a map by reference and `mail` a list whose items need `ref` and `label`.
  - `via` is only ever written as `form`. A request made by email has no `via` key.
  - Times are whole epoch seconds, and `sent_at: 0` and `due_at: 0` mean "not yet". A form marked as submitted also sets `sent_at`.
  - Optional keys: `draft`, `sent_ids`, `via`, `email_body`, `form_previous`, `bounced_to`, `their_ref`, `reminded`, `notice_due`, `send_refused`. More exist for form checks and regional services (`form_url`, `form_check`, `partial_body`, `regional_place`, `regional_target`, `regional_batch`, `batch_market`, `batch_place`, `batch_seller`), which the reader keeps without interpreting.
  - When a broker that was emailed answers "use our form", `body` is replaced by the form text and the letter that went is kept in `email_body`. When the form is then marked as submitted, `email_body` is removed, so the sent letter's text is no longer in `state.json`.
  - **What the record holds is not always the letter that went.** After a form went, or a bounce, a reply with a new address makes upstream write a new letter into `subject` and `body`, while `sent_at` stays. Only the lines in `log` tell the two apart, and not always, so `state/sent-letter.ts` follows them and says "unknown" when they do not settle it. It was compared with what really went over 135 random runs of 150 steps on the pinned release, with invented brokers and a stand-in for the mail server: it gave a letter 70,048 times, and never one that had not gone, or an older one. This was a manual check of 29 December 2026.
  - **A request that something went for only ever grows.** Upstream never takes it out of `requests`, never changes `sent_at` once that is set, and only adds lines to the end of `log` (read: each `del state['requests'][ref]` is for a request with no `sent_at`, and only `records.log` writes to `log`). So a record in which such a request is missing, went at another time or lacks a line that was there before is an older copy. The app relies on this to keep an older copy from replacing newer rows. A walk through 18 steps on the pinned release, with replies, a form, a letter that went again, a reminder, moves to other places and the broker left out, is in `packages/upstream-adapter/src/state/older-copy-live-upstream.test.ts`. A request that nothing went for can go at any time, for example when its broker is left out.
  - `email_body` is kept only for a "use our form" reply. When a letter bounces and the broker has a form, or a reminder goes through the form because the broker has no email address, `body` is replaced and `state.json` keeps no copy of the earlier text.
- **The four newer states:** `form_blocked` (the form failed and there is no email thread to follow up) and `form_followup` (the form failed and an `answer-form_…` mail is queued) both keep the state to return to in `form_previous`. `id_wall` is a form-only broker whose form demands ID. `suppressed` is a reported opt-out with deletion unconfirmed, and it has two meanings (`tracker.opt_out_settles`): a request made through a form (`via: form`) or to the person's own phone company (a `tel-` broker) is settled by it, while any other request stays open for a deletion reply and is still chased when overdue. The fixture `v1228` holds one of each.
- **Queue labels** in `mail`: `answer-<kind>`, `final-notice` and `reminder`. The pinned version has seven kinds: `form_broken`, `form_details`, `partial`, `refused`, `use_form`, `wants_details` and `wants_id` (read in `templates.ANSWERS` and in every call of `records.queue`). The app's jobs accept only these names (`packages/core/src/jobs/job-arguments.ts`), so look at them again with each new version. First letters are not in `mail`: they are the requests in state `draft` without `via`.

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
- **Upstream takes almost every permanent refusal of a recipient for a missing address,** also one that is about something else: "553 5.7.1 Sender address rejected", "554 5.7.1 Relay access denied" and "550 5.7.1 Refused by policy" all became "Bounced: … does not exist." Only words about a limit and a full mailbox are told apart. So a mail server that refuses everyone uses up the whole queue in one call. **Upstream keeps neither the code nor the words,** in its answer or in the record, so the app cannot see the reason. It goes by the order (`gateway/send-bounces.ts`): as long as the mail server took no letter, and after each bounce, a call has one first letter. The send ends when nothing was taken yet, or when two addresses in a row were refused. **All reminders, answers and notices go with the first call,** and reminders of one big send fall due together. So the first try against such a server loses all of them, and nothing is left to send when it takes letters again. A server that takes some letters and then begins to refuse everyone costs all that is still to come in that call: with 60 reminders and 30 first letters waiting, one that took a single reminder cost the other 59 and one first letter. In a later call it is up to 10 first letters, and the answers that were refused for their text before. Tested in `gateway/mail-live-upstream.test.ts`.
- **No command of upstream brings a letter back that bounced.** With a page on record, the request waits as a form, and the person can use that page. Without one it stays `bounced`: `fdb_write_letters`, `fdb_mark_sent`, `fix`, `skip` and its `--undo`, `formproblem` and `noid` change nothing, and neither does a reply that names the same address. Two ways lead to a letter all the same. A reply that names another address at the company makes it wait again, to that address. For a form, `noid` writes one, but it says that the company's form demanded an ID, which is not true here. Both points are tested in `send-path/live-upstream.test.ts`. **That page is often no form.** All 903 brokers with an email address in the list of the pinned release have a page. For about 330 it is only the front page of the website. Going by the web address alone, about 340 more are a privacy policy, and only about 160 look like a form for requests (counted twice by hand on 30 December 2026).
- A 4xx refusal or a limit refusal raises and **stops the run**. A permanent refusal counts as a limit refusal when its text speaks of one, such as "550 Daily sending limit exceeded". Letters that went before it stay recorded, and `send_refused` is not set.
- **Upstream calls every temporary refusal a limit,** also "450 4.1.2 Domain not found" for one address or "4.7.1 Greylisted". The next send comes to the same letter again. The app reads what upstream quotes, and only calls it `sending-limit` when that speaks of one. Otherwise it is `refused-for-now`. Tested in `gateway/mail-live-upstream.test.ts` and `gateway/failures.test.ts`.
- Other refusals set `send_refused`, and that letter is sent last next time. Three in a row stop the run.
- **A connection that is lost after the mail server took a letter also leads to a repeat** (see section 2). Upstream does not resend by itself: the run stops, the letter is still a `draft`, and the **next** send posts it again. If it was the first letter ever, that send needs consent again. Upstream ends its message with "nothing will be sent twice", which is wrong here. If the letter before it was refused, the message is wrong in another way: it says that nothing after the refused letter was tried (read).
- **What became of a letter is in the history of its request,** in one line each: "Sent. They have until …" for a first letter, "Answer wants id sent." and the like for a follow-up, "Your mail server refused this email: …" and "Bounced: …". Upstream saves after each of them. So the app takes the result of a send from there, which also works when the call gave no answer. Tested in `gateway/mail-live-upstream.test.ts`, as are the next five points.
- **A save that failed can look like something else.** Upstream counts a letter before it saves it, and then ends the connection. If the mail server answers that with an error (421 or 502, tested), Python reports this in place of the full disk, and upstream says for example "1 recorded before stopping. Your email provider stopped sending". The letter went, and it still waits. So the app compares that number with the record, and says that one letter may have gone when they differ.
- **A follow-up that the mail server refused is tried again by every further `fdb_send`,** because follow-ups always go along, and it goes last. If there are three or more of them, every call ends with "refused 3 letters in a row", after all that were never refused had their turn. **Among refused letters, follow-ups go before first letters.** So a letter that was refused once, for example because of a full mailbox, never has another turn behind three letters that are refused each time: answers, or first letters that were there before it. It went at once when those three were set aside (both tested). The app keeps to batches of 10 first letters all the same, and goes on after that error when only letters are left that were refused before. So a refused answer is tried once for each batch, about 50 times for 500 letters, and three of them make about 150 tries. One large call would try it once, and could lose all 500 to a mail server that begins to refuse everyone.
- **An error can also come after the last letter,** when the mail server answers the end of the connection with anything but 221 (421, 502 and 250, tested). Upstream then says that the call failed, although each letter has its result. The app goes on if upstream's count and the record agree and no letter of the call is left.
- **A refused follow-up counts as sent as soon as the first letter of the same request goes.** The record then says that both went. The app's result names the follow-up as refused. **This hardly occurs**: when upstream writes a letter that is to go again, it takes the follow-ups of that request off the queue. The test has to edit `state.json` to get there.
- **A bounce takes all that waits for the same request off the queue,** also what upstream did not come to. The app reports those as bounced too. Upstream still tries the ones that were in the same call. If the mail server takes one of them after all, no line says so, except for a first letter to a broker with a page: that is recorded as "Form submitted". The app counts such a letter as sent once upstream has passed it. If the call fails or is cut off before that, any number of them can have gone, so the app then says that more than one may have gone. **This needs no edited record:** an answer and a reminder wait for one request when an answer was pasted, was not sent for over 30 days, and `prepare` ran. Only a first letter beside an answer has to be made by hand, as above.
- **While another run holds the lock**, an MCP call is refused after the same 10 seconds as a command. The refusal is an ordinary one ("Another run of this tool is still working"), and nothing is sent or changed.
- Consequence for the app: review before sending is approve-all-queued. The person approves the whole queue, and anything they do not want is set aside with `skip` first. Autopilot runs `auto` without `--send` and sends through the adapter only when the app's pause rule allows. If the app sent a letter itself and recorded it with `sent REF`, upstream's `sent_ids` bounce believability would be lost.

### Leaving out, marking as sent, and forms

What the app has to know before it changes one letter. Covered by the contract suite and `decisions-live-upstream.test.ts` in `packages/upstream-adapter/src/gateway`, except where it says "read".

- **`fdb_skip_brokers` takes any text.** A text that is not a reference in the record is looked for in the names of all brokers, so a reference that is gone, or `alpha`, can leave out companies that nobody meant.
- **The reference of a first letter leaves out its broker, with all that waits for it.** Upstream throws away each unsent first letter to it and sets aside the follow-ups of its other requests (read). A form that the broker asked for in another request is no longer listed. So the app refuses while something else waits for the same broker. The reference of a request that something went for sets aside its follow-up instead, and `REF:LABEL` names one.
- **`fdb_mark_sent` takes a list, and `all`.** Marking a first letter also records every follow-up of its request as sent (`tracker.mark_sent`, read).
- **Neither repeats itself for a reference that is done.** A second `fdb_mark_sent` with the reference alone would take a follow-up that waits by now. So the app sends the label along, and only after it saw in the record that exactly this letter waits.
- **An update of the lists can make a letter that went wait again,** when the new list says that nobody reads its address. That happens inside whichever call comes first after an upgrade. If that is `fdb_read_reply`, upstream takes the reply as proof that the letter to the new address went, and it never goes. So the app calls `fdb_status` first, and reads the record then.
- **An update of the lists can also change what waits:** a letter goes to another address, a letter becomes a form where the new list only has that, and a form that nobody submitted becomes a letter where it has an address now. The reference stays the same in all three. `fdb_mark_sent` and `fdb_skip_brokers` update the list and go by the reference, all in one call. So "I sent it" about the old letter would record the new one as sent, and that would never go. The app compares the letter or form that the person was shown with the record before and after `fdb_status`, and refuses if it is another one.
- **Leaving a broker out is for good.** Its request is deleted, so its reference means nothing afterwards. Only `fdb_skip_brokers` with `undo` and a part of the name takes it back, for every broker with that in its name. The next `fdb_write_letters` then writes a new letter.
- **Some forms cannot be left out by reference:** one that the broker asked for after a letter, one that took the place of a letter that bounced, and one that a reminder became. `fdb_skip_brokers` answers `set_aside: []` and changes nothing.
- **`fdb_forms` cannot only list:** each call also writes new form sheets, at least one. It writes none when `match` fits no name, and lists all forms that wait all the same. The app uses a control character, which a name cannot have.
- **`fdb_import_brokers` makes a record for somebody without details,** with `profile: null` and the whole list. The other tools then refuse with "Tell me who you are first".
- **Each of these tools saves once, at its end.** A job that was stopped at any moment left the record as it was before the call or as it is after it, and never in between.
- **Only `cppa.ca.gov` is asked.** Writing letters, forms and reminders, both decisions, form reports and pasted replies looked up no other server, also with mail settings of upstream itself in the folder. `fdb_import_brokers` asks every time, and the other tools only when the list is older than the release.

### Sellers of work contact details

What `business on` and `fdb_business` do. Covered by `packages/upstream-adapter/src/profile/work-contacts-live-upstream.test.ts`, except where it says "read" or "measured".

- **Off by default.** Upstream writes to such a company only when somebody asked for that, or named that one company in full (read).
- **It adds few companies, and in four places all brokers are none.** Counted for all 77 places on 30 December 2026, letters and forms together (measured):

  | Places                          | People-search sites | All brokers | The switch adds |
  | ------------------------------- | ------------------- | ----------- | --------------- |
  | China, Hong Kong, Macao, Taiwan | 0                   | 0           | 6 to 8          |
  | The other 73                    | 39 to 53            | 706 to 793  | 3 to 17         |

  Going from people-search sites to all brokers adds 667 to 749. That number depends on the switch: in the UK it is 707, and 715 with the switch on. Of the 2,926 pairs of places, 225 have the same three numbers.

- **The number that `fdb_business` gives is not that number.** Its `companies` counts the sellers of all places together, 29 to 32 of them, and most do not apply to the person. So the app cannot show it as "how many more".
- **With people-search sites only, it adds nobody.** `fdb_write_letters` with `type` `people-search` leaves these companies out, whatever was chosen. The type `work-contacts` writes to them, and to more than 100 others as well (measured).
- **Off again, their unsent first letters are thrown away** (measured). Letters that went stay, and their requests go on (read).
- **All other letters stay when somebody goes back to fewer.** With people-search sites only, `fdb_write_letters` and `fdb_forms` leave what waits already as it is: in the UK all 751 still waited, where 44 are the fewest. After a move, `fdb_setup` drops the ones that do not apply to the new place and rewrites the others. From the UK to Australia 709 still waited then, where 41 are the fewest (measured, #398).
- **Leaving out a request and taking its broker back removes only the letter.** With people-search sites it is not written again, and with all brokers it is (measured with five).
- **A move keeps the choice,** except to, from or between China, Hong Kong, Macao and Taiwan. In those four, the companies are fixed at the moment when it is switched on: one that joins the list later is written to only after somebody asks again (read).

### A registry that does not answer

Tested in `decisions-live-upstream.test.ts` in `packages/upstream-adapter/src/gateway`, with a stand-in that has seven addresses and drops every connection, as a firewall does. In the test a minute is a second.

- **Upstream waits 60 seconds for each address of `cppa.ca.gov`, one after the other,** and then goes on with the list that it came with. That works for a new person too. The 60 seconds are read, and the number of addresses that the server has is not known: nobody has looked, because our tests never contact it.
- **A refused connection ends the wait at once** (tried by hand), and so does a name that cannot be looked up.
- **Nothing is saved until then.** When the call is stopped before, the record is as it was, and a new process with the same list writes letters, forms and reminders without asking.
- **A list from before an update makes any tool ask first,** with the same wait. `fdb_status` is enough to bring it up to date, also from the shipped list. After that no other tool asks.
- **`fdb_setup` waits too** when it is the first call after an update, and takes in the new list in the same call. So the app gives that call the longer limit and makes no `fdb_status` first: for a person without a record, `fdb_status` saves an empty one, and that stays when `fdb_setup` then refuses the details (tried by hand).
- What the app does then is in the design, under "Network and reverse proxy".

## 6. Sending address (`alias_domain`)

- With `alias_domain`, each letter goes From `<broker-name>@alias_domain`, with the profile email added as a Bcc envelope copy. Mail from the alias domain is treated as the person's own and ignored when reading replies. Replies need a catch-all address that forwards.
- Verified: From `01advertising@optout.example.net`, with the real address as a Bcc envelope recipient.
- Not verified: whether Gmail accepts or rewrites such From addresses.
- The person's own copy of a letter sent from an alias is not taken for a reply.
- **`reply_only` works end to end.** The letter goes from the new address. It names only the addresses in `email2` to search by, and asks the broker not to add the new one to its records. A reply to the new address is read as usual. `fdb_setup` can set it, and refuses it without an `email2`.
- With `reply_only`, "we found no data associated with your email address" does not close the request, because a search by the new address finds nothing whatever the broker holds. Upstream queues one answer (`answer-partial`) that asks for a search by name and the known addresses.
- `own_domain` exists. It asks for every address at a domain that only the person uses (read).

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
- Newer request states exist beyond the first design: `suppressed`, `form_blocked`, `form_followup`, `id_wall`. `mapStatus` has a place for each.

### Reading the mailbox

Tested with the fake mail servers in `packages/upstream-adapter/src/mailbox/live-upstream.test.ts`. Points marked "read" were only read in the code.

- **Which folders.** Without `FDB_IMAP_FOLDERS`, upstream reads `INBOX` and every folder that the server marks as junk, whatever its name. **`FDB_IMAP_FOLDERS` replaces that choice.** So naming only the spam folder leaves the inbox unread, without a warning. If the app sets it, `INBOX` has to be in it. **An empty value reads no folder at all**, also without a warning: the answer is 0 new replies. So the app leaves the variable out when it has no folders to name, and never sets it to an empty value: `buildJobEnvironment` refuses one, and also a list of only commas and spaces. Folders that do not exist are listed in `folders_not_found`, and the others are still read.
- **What it leaves behind.** Nothing in the mailbox: mail stays unread. In `state.json` it keeps the Message-ID of each mail it downloaded, so each is reported once. **That holds also for mail that it only wanted to point out.** If it is cut off after it saved and before it answered, no later check names that mail, and no line in the record says which request it was about. The app then takes the number of new IDs without a "Reply" line, and tells the person that so much mail may need a look. Some of it can be about something else, because upstream also downloads mail that it then finds to be of no interest (`inbound.read_message`, read). Tested in `gateway/mail-live-upstream.test.ts`.
- **What it answers with.** The reference, the broker, the class, a sentence of explanation, and any answer it wrote. **It gives neither the reply's text nor its Message-ID**, so the app cannot store a reply from this answer alone. For a reply it did not act on it also gives the subject (read).
- **It acts on a reply only if** the mail names the request, by its reference or by answering the letter's Message-ID, and comes from one of these:
  - the domain of the broker's email address
  - another domain on the broker's record: that of its website or its privacy page
  - one of nine privacy-request platforms (`inbound.PLATFORMS`): `trustsuperset.com`, `zendesk.com`, `atlassian.net`, `servicetitan.com`, `onetrust.com`, `fmnotify.com`, `datagrail.io`, `datasubject.com` and `transcend.io`. Zendesk was tested, and the rest are read.
- **It only lists, and changes nothing for,** mail from the broker that names no request (`unconfirmed`), mail from anyone else that names one (`stranger`), and mail that the person's provider marked as failing DMARC (`unconfirmed`).
- **A bounce is believed** if it carries the letter's Message-ID, or comes from the person's own mail provider or the broker's domain (the last is read). Any other is `unconfirmed`. It must also name the address the letter went to (read).
- **A letter that the person marked as sent by hand has no Message-ID in the state.** Replies to it are matched by the reference only.
- It looks at mail from the day before the first letter (read), and reads at most the first 100,000 characters of a reply (read).
- **With no letter sent, it still logs in and checks the folders.** That makes `fdb_check_inbox` a safe way to test a new mailbox connection.

### Later replies

- **When a broker repeats a demand after our answer to it went, upstream writes a final notice**, which names the regulator. It waits in the queue and goes with the next send. If the answer has not gone yet, the repeated demand counts as the first one, and the answer stays queued.
- A demand that comes after a broker said "deleted" or "nothing held" changes nothing.
- `fdb_read_reply` for a letter that is still a draft marks the letter as sent.
- These points are covered by `packages/upstream-adapter/src/reply-rules/live-upstream.test.ts`.

### Reminders, and answers that did not go

- **Upstream reminds once.** `fdb_chase` (and `auto`) writes a reminder when the waiting time is over and the request has no `reminded` time. After that it never writes another.
- **`reminded` is set when the reminder is written, not when it is sent.** While it waits, it is a `reminder` in `mail`. When it is sent, `reminded` is set again, to that moment. So a reminder has gone only if `reminded` is set and `mail` holds no `reminder` for the request. That is not enough where the reminder is a form (below), so `packages/upstream-adapter/src/state/follow-ups.ts` also asks the log for "Reminder sent." or "Reminder form submitted."
- **Then it waits 14 days from the sending** (`SILENCE_DAYS`) and names the regulator, where the place has one. While the reminder is still queued it names nobody, however long that takes. Where there is no regulator, nothing follows.
- **A reply that settles nothing does not start the 14 days again.** After a receipt, or an answer to a demand that went on day 13, it names the regulator all the same once the 14 days since the reminder are over. It counts 14 times 24 hours, and at exactly 14 days it still names nobody. While any follow-up of the request waits in the queue, it names nobody either. Tests for a receipt, a demand and the exact moment are in `packages/upstream-adapter/src/reminders/live-upstream.test.ts`.
- **The regulator is only in the answer to `fdb_chase`.** The request stays `sent`, so `state.json` does not show that the 14 days are over.
- **The wait is in the request's own `due_at`, and can be longer than the number for the place.** For New Zealand the count pauses from 25 December to 15 January: a letter of 29 December 2026 is due after 52 days, while `DEADLINE_DAYS` says 35.
- **Setting a reminder aside removes `reminded`,** so the next `fdb_chase` writes it again. A broker that the person skips gets none, **but answers to it are still written and sent**. Its form stays in the state `form`, although `fdb_forms` no longer lists it. No reminder goes either to a broker that upstream took off its list, or that is outside the regional coverage.
- **What waits does not always go.** A reminder or answer that is in `mail` when its broker goes off the list, or loses its address, stays there, and no send takes it. When upstream itself takes a broker off its list it sets such mail aside first (read).
- **Of the regional coverage, the record shows only a part.** After a move into or out of China, Hong Kong, Macao or Taiwan, no request from before gets a reminder: its `regional_place` is not the new place. The reader knows that for reminders. Upstream also ties 19 of its 1,022 brokers to certain places and writes to 8 more nowhere, by data that comes with it (`coverage.permitted`). The person's country can also decide it, when it names one of the four and the place does not. Then the app says that a reminder will come, and none does.
- **That also happens without a move.** Upstream compares such a broker with its own data, address included. When the broker names another address of its own, upstream writes the letter again and then holds it back: the request is a `draft`, no send takes it, and marking it as sent or skipping the broker is refused or changes nothing. Seen on the pinned release with the three such brokers that have an email address and get letters in the UK or California. The totals of `fdb_status` and upstream's own `list` command call it "outside current regional coverage, no further requests", but a request with an opt-out stays "opted out, deletion unconfirmed" there.
- **Where the broker has no email address, the reminder becomes a form:** the request goes back to `form` with `reminded` set, and nothing is queued. Marking it as submitted sets `due_at` to 14 days later.
- **Upstream can say that a broker was reminded when it was not.** If the broker answers that form with a demand before it is submitted, the request becomes `answered` and the form can no longer be marked as submitted. `reminded` stays, so no other reminder comes, and after 14 days `fdb_chase` names the regulator with "even after a reminder". The same happens when a new address comes for such a request and the letter goes there (read). The app says that no reminder went.
- **A form on hold leaves `form_previous` behind.** Upstream removes it only when the person tries the form again, or when the follow-up about the form goes or is set aside. If the broker writes while the form is on hold, the request moves on, and `form_previous` still says `form`. It means something only in `form_blocked` and `form_followup`.
- **A request is `answered` from the moment the answer is written, and stays so if the answer never goes.** Three cases look alike once the queue is empty:

  | What became of the answer            | `answers`      | Last log line about it                   |
  | ------------------------------------ | -------------- | ---------------------------------------- |
  | Sent                                 | Names its kind | "Answer wants id sent."                  |
  | Set aside                            | Kind removed   | "Answer wants id set aside, not sent."   |
  | The broker has no address to send to | Names its kind | "Answer written (wants_id)." and no more |

  In the third case the text is only in the answer to that one `fdb_read_reply` call, so the app has to keep it. `fdb_mark_sent` does not change such a request. It stays `answered` until something else changes it.

  `answers` can also hold the kind of an earlier answer that did go, so only the log tells them apart.

- **"Answer … sent." can be a line that upstream wrote along with another one.** When the first letter or the form of a request is recorded as sent, all that waits for it is recorded as sent too (section 3). The reader answers "unknown" when such a line comes right after "Sent." or "Form submitted.".

- **Upstream sets a waiting answer aside by itself** when a later reply makes it out of date. If that reply is a second "use our form" after the form was submitted, no new answer takes its place, and the request stays `answered`.
- **`suppressed` can hide a waiting answer.** After a follow-up about a form was sent, a demand queues an answer. If the broker then reports an opt-out, the request becomes `suppressed` and the answer stays in the queue, and goes with the next send.
- **An opt-out through a form settles a request that also asked for deletion.** The text for the form is the normal request, for California "delete all personal information". Upstream sends no reminder after it, but says "Deletion is unconfirmed" and counts it as "opted out, deletion unconfirmed". Only a phone company was asked for no more than an opt-out (read).
- **`form_blocked` is not always a broken form.** It is also what follows when the person declines to give more details and there is no email thread.
- These points are covered by `packages/upstream-adapter/src/reminders/live-upstream.test.ts` and `packages/upstream-adapter/src/state/live-upstream.test.ts`.

### Parts the app does not use

Read in the code, not tested.

- The modules that the first research left unread were read for [#7](https://github.com/MitchCroft/Unlisted/issues/7): `replies`, `registry`, `laws`, `templates`, `regions`, `coverage`, `batch`, `formcheck`, `telecom`, `simplelogin`, `cloudmail`, `gmail` and `mailapi`. What matters to the app is in this document. The letters are covered in [jurisdiction-coverage.md](jurisdiction-coverage.md), and the long word patterns in `replies` were only skimmed: the reply corpus covers what they do.
- A phone company gets a letter only after the person says it is theirs (`telecom`).
- `setup --simplelogin` gives the broker's address and the letter to a third party, SimpleLogin, at send time. MCP cannot turn it on.

## 8. Network use per command

With outside network blocked and logged:

- `brokers` and `auto` fetch the California registry at `cppa.ca.gov` and fall back to the shipped list (1,022 entries) when the fetch fails.
- Other commands refresh only when `state['lists']` differs from the shipped lists.
- `update` goes to PyPI and `password` to Have I Been Pwned. **The app never runs either.**
- `checkform` reads broker form pages: `https` only, on the broker's own domain or one of a few privacy form services, and never an address on a private network. **It refuses to work through an HTTPS proxy** (read), so it cannot be used if outgoing traffic is limited with one.
- `status`, `list`, `letters`, `reply` and `send` (apart from mail) make no outside connection.
- A strict egress allow-list is practical: the user's mail hosts and `cppa.ca.gov`.

## 9. Mail transports and credentials

- Mail settings can come from `FDB_SMTP_*` and `FDB_IMAP_*` environment variables. For the tests, `FDB_SMTP_HOST=localhost`, `FDB_SMTP_PORT=2587`, `FDB_SMTP_SECURITY=starttls` and `FDB_MAIL_CA_FILE` pointed at a self-signed certificate. The 3 Dec and 9 Dec versions lack `FDB_MAIL_CA_FILE`, so they could not send to the test server (certificate verify failed).
- `FDB_IMAP_FOLDERS` chooses the folders to read: see [Reading the mailbox](#reading-the-mailbox).
- `FDB_IMAP_HOST` can hold a port (`host:port`). Without `FDB_IMAP_HOST`, upstream uses the sending server's name with `smtp` changed to `imap` (read).
  - **How the server's name may be written.** Tested in the same file as the next point. Upstream makes the name small and drops spaces and line breaks around it. An IPv6 address needs square brackets, also without a port. A dot at the end is refused.
  - **Odd numbers pass as names:** `127.1`, `2130706433`, `0x7f000001` and `0177.0.0.1`. The system then connects to 127.0.0.1 (tried on Linux). The app refuses them in mail settings, so that the text shows whether the server is on the same machine.
- **Port and encryption for reading.** Tested in `packages/upstream-adapter/src/mailbox/live-upstream.test.ts`.
  - `FDB_IMAP_SECURITY` is `ssl` (encrypted from the start) or `starttls`, in any letter case. Any other value is refused with "must be ssl or starttls. Unencrypted mail is not supported.", also one with a space or line break around it. **No mode sends the password unencrypted.**
  - `FDB_IMAP_PORT` is one to five digits, from 1 to 65535, and wins over a port in `FDB_IMAP_HOST`. Anything else is refused. The default is 993, or 143 with `starttls`.
  - **An empty value counts as not set**, without a warning, and not set means `ssl`. (For both settings, a value saved in upstream's own `mail.json` comes first, but the app never writes that file: read.)
  - The port does not choose the mode: port 143 without a mode is still encrypted from the start.
  - With `starttls`, upstream sends only `CAPABILITY` and `STARTTLS` before the connection is encrypted and the certificate checked. If the server does not offer STARTTLS, refuses it, or has an untrusted certificate, upstream gives up and does not log in.
  - **The reasons it gives then are misleading.** Without STARTTLS it says "Your mailbox said no (…). It wants an app password". For an untrusted certificate it says "It failed: [Errno 9] Bad file descriptor", not the certificate message in the table below.
  - `FDB_IMAP_SSL=1` overrides the mode with `ssl` (read). The app does not pass it on.
  - The app is stricter: `buildJobEnvironment` accepts only the exact words `ssl` and `starttls` and a plain port number, and refuses an empty value.
- **Port and encryption for sending.** Tested in `packages/upstream-adapter/src/send-path/live-upstream.test.ts`. The rules are those for reading, with these differences:
  - The default is port 587 with STARTTLS, or 465 with `ssl`.
  - **Without a mode, the port chooses it:** 465 is encrypted from the start, any other port uses STARTTLS. A mode wins over the port, so 465 with `starttls` uses STARTTLS.
  - `FDB_SMTP_HOST` can hold a port, and `FDB_SMTP_PORT` wins over it.
  - If the server does not offer STARTTLS, upstream gives up before the login. **No mode sends the password unencrypted.**
  - `FDB_SMTP_SSL=1` overrides the mode with `ssl` (read). The app does not pass it on.
  - `buildJobEnvironment` is stricter in the same way as for reading.
- **The app refuses a line break or other control character in every mail setting, in `FDB_HOME` and in the four variables that a job gets from the app's own environment** (`PATH`, `LANG`, `LC_ALL` and `TZ`). It also refuses a list of folders without a name in it, and any mail setting that is not on its own list. Node does not start a job with a null byte in a variable, and its error then quotes the value, which can be the password (a long one is cut short, after more than 100 characters). A line break stays part of its own variable and cannot add another.
- **A user name with a letter outside ASCII cannot log in.** Sending and reading both stop before the login with "'ascii' codec can't encode character". An invisible character that was pasted along does the same. A space inside the name works for sending. For reading, Python 3.13.18 puts the name in quotes, but 3.11.18, 3.12.3 and 3.14.6 do not, so the login is not valid (read in Python's `imaplib`, no test). The app refuses all three. **A password with a letter outside ASCII fails like such a user name.** Every other printable character works for sending and reading, also a space at either end, which upstream keeps. An empty password counts as none. So `checkMailPassword` in `packages/core` accepts only characters from the space to `~`, and at least one. It gives the same answer for every other character, so the answer does not tell what is in the password.
- **Which domains are Microsoft's.** Upstream itself refuses only outlook.com, hotmail.com and live.com (read). Its list of mail providers, `PROVIDERS` in `person.py`, also has the national endings, such as hotmail.co.uk, and msn.com and windowslive.com. The app's preset takes its 48 domains from there. A test in `packages/upstream-adapter/src/mail-presets` fails when a new release names others.
- Reading uses the sending user and password unless `FDB_IMAP_USER` and `FDB_IMAP_PASS` are set (read). The app sets `FDB_IMAP_USER` to the sending user, as it sets every mail setting for both directions (`gateway/mail-variables.ts`). It passes on no second password until someone needs a separate login, because that would have to be stored ([#124](https://github.com/MitchCroft/Unlisted/issues/124)).
- **When a mail server refuses or is gone, nothing changes.** The state file stays the same to the byte, no letter is recorded, and the same call works once the setting is right. Consent passed with a failed send is not kept, as in section 2.

  | What is wrong         | `fdb_send` says                                    | `fdb_check_inbox` says                                                      |
  | --------------------- | -------------------------------------------------- | --------------------------------------------------------------------------- |
  | Wrong password        | "It failed: (535, …)", with the server's own words | "Your mailbox said no ([AUTHENTICATIONFAILED] …). It wants an app password" |
  | Server down           | "It failed: [Errno 111] Connection refused"        | The same                                                                    |
  | Untrusted certificate | "It failed: … certificate verify failed"           | "Could not verify the mail server certificate"                              |
  | Connection lost       | See section 2                                      | "Your mailbox said no (socket error …). It wants an app password"           |

- **"It wants an app password" does not mean that the password is wrong.** Upstream adds it to every IMAP error, also when the connection was only lost. The app must not ask for a new password on those words alone.
- **"Your email provider refused that password" from `fdb_send` does not mean it either.** Upstream says it only when the mail server answered the login with a temporary error (4xx) or spoke of a limit. A login that was really refused is "It failed: (535, …)". Tested with five answers in `gateway/mail-live-upstream.test.ts`. The app reports the first as a sending limit.
- The app turns all these texts into its own names in `gateway/failures.ts`, and passes none of them on. A text that it does not know is `interrupted` for sending, with one letter that may have gone, and `mailbox-not-read` for reading.
- The `inbox` command exits with 1 and prints a sentence.
- **A read that is cut off before upstream has saved changes nothing in `state.json` over MCP**, whether the connection is lost or the app stops the job. The next read starts again and reports every reply.
- **A job that stops after the save and before the answer loses the report.** Upstream saves first and answers afterwards. The request has then changed, and the next `fdb_check_inbox` answers 0 new replies. The gap is short, but the app cannot tell which side of it a stopped job was on. So after every read that did not answer, the app compares the requests in `state.json` with what it knew before.
- **Upstream can leave a reply out of its answer although it recorded it.** When something goes wrong in the middle of one mail, for example because the draft of an answer cannot be written, it goes on with the next mail. The history of the request then has its line ("Reply: wants_id."), but the answer does not name the mail, the draft is missing, and the mail is not read again. So the app also compares the record after a read that did answer, and adds such replies to its result. Tested in `gateway/mail-live-upstream.test.ts`.
- **A cut-off read can leave a draft in `outbox/`.** After an ID demand, `<ref>-answer-wants_id.eml` was there although `state.json` had not changed. So a file in `outbox/` does not show that an answer is queued: only `mail` in `state.json` does. The next read writes the same file again.
- **The `inbox` command is different.** It keeps what it had read, but prints only the error. The next run does not show those replies again, although their requests have changed. (Those it could not act on are shown later: read.) So the app uses MCP, and takes the state of requests from `state.json`.
- Upstream waits up to two minutes for a silent mailbox and holds the folder's lock meanwhile (read), so other calls for that person are refused after 10 seconds. The app needs a time limit of its own.
- Gmail and Microsoft Graph OAuth transports exist but need the person's own app registration. Access tokens go in `FDB_GMAIL_ACCESS_TOKEN` or `FDB_GRAPH_ACCESS_TOKEN`. Not exercised.
- `vault` (the OS keychain) is not available in containers. Passwords must come from environment variables.
- Mailbox credentials must never be stored in plaintext or logged. They are passed to each job through environment variables and encrypted at rest.

## 10. Jurisdictions and Australia

- `laws.PLACES` has 77 keys (20 on 3 Dec), with 69 distinct laws. Upstream waits 30 days before a reminder for 53 places and 45 days for 20. 9 places have no named regulator, including `other`. `DEADLINE_DAYS`, `REGULATOR` and `LAW_NAME` are exportable constants. Additions since 3 Dec include South Korea, New Zealand, the Philippines, Thailand, the Netherlands and 19 US states. `--language de` produces German letters.
- The Australian key is `au_privacy`. There are **12 entries restricted to Australia**: 8 by email (Cotality, Equifax Australia Marketing Services, Lead Lists, List Factory, Reverse Australia, Conexum, Data Solutions Australia, Thryv Australia) and 4 by form (Experian Australia, smrtr, iD4me, Person Lookup). CompanyData.com was moved to `left_out` because it holds no matchable consumer records. About 724 of 903 brokers with an email address are eligible for an Australian profile.
- The design needs no per-jurisdiction instructions of its own. The person picks from a list built from upstream's data. Every place, with its law, waiting time, regulator and whether a letter is written, is in [jurisdiction-coverage.md](jurisdiction-coverage.md), with notes on all 73 letters.
- **Four places get no ordinary letters.** `fdb_write_letters` writes none for `china`, `hong_kong`, `macao` and `taiwan`, and at least one for each of the other 73. Those four go through upstream's regional batch (`fdb_optout_all`).
- **Some letters depend on the date.** Paraguay's law (`ley_7593`) is used from 27 November 2027; until then `laws.applicable` turns it into `policy`, which has no regulator, and a request keeps the law it was written under. India's letter cites its Act from 13 May 2027 and the broker's own policy before that. Montenegro's letter stops citing its current Act on 19 March 2027.
- **Chile's law changes and this version does not follow it.** Upstream's own comment in `laws.py` says Law 21.719 replaces Law 19.628 on 15 October 2027, but the letter has no switch for that date and keeps citing Law 19.628. The export therefore shows Chile as not date dependent. Check that a later upstream version has the new text before then.
- `DEADLINE_DAYS` is a waiting time before a reminder. For New Zealand the 35 days are counted without the summer break (25 December to 15 January).
- Upstream does not fill in the profile's country from the chosen place, so a letter names no country unless one is given.

## 11. Upstream's own security review

`docs/security-analysis.md` (13 Dec) lists four weaknesses. Each was tried on the pinned release, in `packages/upstream-adapter/src/reply-rules/live-upstream.test.ts`:

| Weakness                                                   | Now                                                                                                                                                                                                |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A "moved" reply redirects a letter on a shared mail domain | **Fixed for the shared mail domains on upstream's list.** On the broker's own domain a "moved" reply is still followed: the letter becomes a draft to the new address, and the next send sends it. |
| A phrase taught with `teach` applies to all brokers        | **Still so, but weaker.** It does not close a request if the same reply also asks for something, refuses or bounces. The app calls `teach` only when the person clicks.                            |
| A negative limit sends more than asked                     | **Fixed.** It is refused.                                                                                                                                                                          |
| Form links with `http`                                     | **Fixed.** The page is given as `https`, also when the broker's record says `http`.                                                                                                                |

## Not verified

- Gmail with an app password: sending, reading, sending limits, and whether it accepts alias From addresses. It needs a test account that only the owner can make: [#117](https://github.com/MitchCroft/Unlisted/issues/117) has the steps.
- Gmail and Microsoft OAuth sending and reading. The code was read, but trying it needs an app registration of the owner's. Version 1 does not use it.
- What the lock does on a particular network drive. What upstream does when a drive has no locks is known (section 3). A drive that accepts a lock without honouring it on other machines would look the same to upstream as a good one. The app keeps people's folders on a local disk.
- Whether a later upstream version changes the meaning of a key in `state.json`, or adds a version field. This can only be checked on each upgrade.

## Design consequences (already reflected in the design doc)

1. No per-request send, so approval is approve-all-queued, with an upstream `send --only` contribution preferred.
2. The app owns the first-letter consent UI and passes `accept_warning` on.
3. Install pinned PyPI versions rather than vendoring. Classify each upgrade as data-only or code by diffing the `.py` files between versions. Batch updates, given 141 releases in 27 days.
4. Contract tests cover: bounce to form, the consent gate, `auto` sending queued answers, alias From and Bcc, the lock exit code, loading of old states, `status` JSON, and the reply corpus including the unclear cases.
5. Early upstream contribution candidates: `send --only`, non-interactive setup including alias and own domain, `list --json`, a no-network flag, a state schema version, an option to keep reply text, and a consent flag option.
6. The adapter is upstream's MCP server for actions plus reading `state.json`, with a small pinned helper only where MCP refuses a field.
