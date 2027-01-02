# Upstream state fixtures

`state.json` files written by real upstream versions, for the adapter's state-reader and upgrade tests. All personal data is synthetic: the profile is "Upgrade Tester", `upg@example.org` ("Test Person", `tester@example.org` in `v1228/` and `zoe@example.org` from `v1230/` on), in Penrith NSW with the `australia` jurisdiction key (`v1231/`: in Berlin with `germany`; `v1231-oklahoma/` and `v0101/`: in Tulsa, Oklahoma), and the letters only ever went to a local fake mail server.

| Folder | Written by | Notes |
| --- | --- | --- |
| `v1203/` | Upstream of 3 Dec 2026 | Keys: `profile`, `brokers`, `requests`, `mail`. No `lists` key. 3 requests. Has a queued `wants_id` answer in `mail`. |
| `v1209/` | Upstream of 9 Dec 2026 | Adds `lists`. 3 requests. |
| `v1216/` | Upstream of 16 Dec 2026 | 3 requests. |
| `head-after-load-v1216/` | The 28 Dec 2026 code (commit `e60a35a`, PyPI `1.0.0.post202612281558`) after loading the 16 Dec state | Shows what the current code writes: broker list refreshed to 1,023 entries and the `lists` key present. |
| `v1228/` | PyPI `1.0.0.post202612281558` | 16 requests covering every request state: `draft` (letter and form sheet), `form`, `sent` (letter and form), `acknowledged`, `answered`, `done`, `no_record`, `refused`, `bounced`, `suppressed`, `form_blocked`, `form_followup`, `id_wall`. 3 queued mails: two answers and a final notice. |
| `v1230/` | PyPI `1.0.0.post202612301158` | 6 requests to made-up brokers, with what is new in that release: `numbers` in two of them, `answered_at` and the history line "Not counted as a second wants_id", `send_refused` with an answer about the sender, and a request that was closed by a mail with only the company's number. 1 queued answer. |
| `v1231/` | PyPI `1.0.0.post202612311641` | 5 requests to made-up brokers, under the law `de_gdpr`, which is new in that release. One company pointed to its form again after the person had submitted it, and the answer that waits for it stayed. 1 queued answer. That release writes no new key while it leaves the mailbox alone, as it always does for the app. |
| `v1231-oklahoma/` | PyPI `1.0.0.post202612311641` | Somebody in Oklahoma under `us_other`, before the state had a place of its own. 6 requests to made-up brokers: one whose reminder waits, one whose answer waits, one that went, a form, one that is done and a letter that never went. |
| `v0101/` | PyPI `1.0.0.post202701012339` (the pinned version) | The record of `v1231-oklahoma/`, after that release went on with it. The place is `oklahoma` now. 8 requests: those from before keep the law `us_other`, and a new one has `ok_75a`. 1 queued answer and 1 letter that waits. |

What the upgrade test showed (see [../../docs/research/upstream-findings.md](../../docs/research/upstream-findings.md)): the 3, 9 and 16 Dec states loaded in the 28 Dec code with requests, answers and dates preserved, no request key dropped, and `lists` as the only new key. There is no schema version field.

How `v1228/` was recorded: the pinned wheel's MCP server was driven with all networking removed (`unshare -n`) and no mail settings, so nothing could be sent. The calls were `fdb_setup`, `fdb_import_brokers`, `fdb_add_broker` (a made-up broker with no form page, so a bounce stays `bounced`), `fdb_write_letters`, `fdb_forms`, `fdb_mark_sent`, `fdb_read_reply` with made-up reply texts, `fdb_form_problem` (`broken`: a request that was emailed becomes `form_followup`, a form-only one becomes `form_blocked`) and `fdb_form_demands_id` (a form-only broker becomes `id_wall`). "Sent" here means marked as sent.

How `v1230/` was recorded: the same way, but with the fake mail servers of the live tests on loopback, so letters were really sent and replies really read. The mail server refused one letter with "553 5.7.1 … Sender address rejected: not owned by user". The replies had the lines that a mail provider writes at the top (`Received`, `Authentication-Results`), with `example.org` names. The broker list was imported last, so no real broker got a request. `v1231/` was recorded like that too: its mail server refused the address of one letter with "550", and the last letter was written after the send. So were `v1231-oklahoma/` and `v0101/`. For the reminder of the first one, the date on which its request was due was put into the past before `fdb_chase` ran: the release waits 45 days.

Each of them is loaded by the pinned release, which then sends what waits and reads a reply, in `packages/upstream-adapter/src/state/older-record-live-upstream.test.ts`.

Rules for adding a fixture: record it from a real upstream run in a scratch `FDB_HOME`, use only synthetic people, and add one for every new supported upstream version. Never edit a fixture by hand.
