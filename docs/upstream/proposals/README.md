# Proposals for the upstream project

Drafts for the owner to read. **Nothing here has been sent.** Opening, posting or sending any of it to the upstream project or its author needs the owner's separate approval, one proposal at a time.

All of them are written against `1.0.0.post202612281558`, which was the pinned release then. The pinned release since, `1.0.0.post202612301158`, has none of them. Check a draft against the newest release before it goes out.

## The order I would send them

The first four fix how it behaves today. The next six add an option. Number 11 guards against a problem that has not happened yet. Number 12 was added later, so its place in the order is not a judgement.

| #   | Proposal                                                                  | Kind   | Matters to Unlisted |
| --- | ------------------------------------------------------------------------- | ------ | ------------------- |
| 1   | [Read "driver licence" as an ID demand](01-driver-licence.md)             | Fix    | Medium              |
| 2   | [Say when a letter may have gone out twice](02-letter-may-have-gone.md)   | Fix    | **High**            |
| 3   | [Keep asking until the warning is answered](03-warning-until-answered.md) | Fix    | **High**            |
| 4   | [Count follow-ups in the send limit](04-limit-counts-follow-ups.md)       | Fix    | Medium              |
| 5   | [Send only the letters you name](05-send-only.md)                         | Option | **Highest**         |
| 6   | [Keep the text of replies](06-keep-replies.md)                            | Option | **High**            |
| 7   | [Set up from a file](07-setup-from-file.md)                               | Option | Medium              |
| 8   | [Answer the warning without a terminal](08-accept-warning-flag.md)        | Option | Low                 |
| 9   | [Use the shipped broker list without downloading](09-no-download.md)      | Option | Low                 |
| 10  | [Print `list` as JSON](10-list-json.md)                                   | Option | Low                 |
| 11  | [Refuse records written by a newer version](11-records-version.md)        | Guard  | Medium              |
| 12  | [Let a parent or guardian write for their child](12-guardian-wording.md)  | Option | Medium              |

**What matters most to Unlisted, and why:**

- **5, `send --only`:** a person could approve letters one by one. Today they must approve everything that waits.
- **2 and 3:** both concern mail a person did not expect. The design gives the app its own protection for each, which is not built yet. It cannot protect people who use upstream directly.
- **6:** the design already prefers this over the app reading the mailbox itself.

**The reviewer's suggestion** (review of #122), if you want to send fewer:

- Send 1 first, then 3 privately, then 2 and 5.
- Send 4 and 6 later.
- Drop 9 and 10, and hold 11.
- Keep 8 only as a follow-up to 3.
- The reviewer made no suggestion about 7, and had not seen 12.

Numbers 8 to 10 save Unlisted little, because it uses the MCP server and reads `state.json` itself. Leave them out if you want to ask for less.

## What was checked, and what was not

- **Checked by reading** that release: every claim about how the tool works today. The published package and the public commit it was built from differ only in the version stamp.
- **Checked by running:** the behaviour in 1 to 4, and the wait in 8, is recorded by tests that run the real release with no network and a fake mail server. For 2, the test does the same through `fdb_send`, not `send`. Each draft names its source. For 12, the change itself was run too, with upstream's own test suite and no network.
- **Not run:** the suggested changes, the example tests, and the exact steps to reproduce in 1, 3, 5 to 7 and 9 to 11. Upstream's own test suite has not been run with any of these changes, except 12. **Do this before sending a pull request.** An issue can go out without it, because each draft says what has not been run.
- **Duplicates:** I looked through the first pages of upstream's public issue and pull request lists and found none of these. The older pages were not searched, so search once more before sending.

## Running the steps safely

The broker list holds real companies. When you follow "How to reproduce":

- use a new, empty folder as `FDB_HOME`, and a made-up person
- point `FDB_SMTP_HOST` at a mail server on your own computer. Numbers 2 to 4 need one with TLS, and `FDB_MAIL_CA_FILE` set to its certificate, because upstream refuses to send without encryption
- turn the network off

## How upstream works

Seen on its public pages and in its history:

- **Contributing:** the README asks for new laws and registries, with sources and a test. It has no rules for other changes and no pull request template.
- **Security and privacy problems:** `SECURITY.md` asks for a private report, not a public issue, for example "if the tool sends mail without permission". That covers number 3.
- **Tests:** `python -m unittest`, with made-up people and brokers, no network, and nothing sent. `basedpyright` checks the types. Python 3.8 must still work, and there are no dependencies.
- **Leak check:** a change with a real address, phone number, key or personal path cannot be merged. These drafts use upstream's own made-up person, Avery Exampleton.
- **Style:** titles are plain sentences that say what the change does ("Keep sending when the mail server refuses one letter"). Messages to the user are full sentences that say what was and was not done.
- **What gets merged:** small fixes with tests, often with the maintainer's own additions. The maintainer declined a web interface with accounts and hosting, and wants the project to stay a command-line tool. Do not present these as features for a web app.
- **AI help:** a merged change said "Code written with LLM support." Each draft says the same. Put the text in your own words first.

## Before sending one

1. Read the draft and decide. Send one, and wait for an answer before the next.
2. Check that the newest release still behaves this way. Upstream changes daily.
3. **Number 3 goes through the private report form** that `SECURITY.md` links to, never a public issue, discussion or pull request.
4. For all the others, open an issue first, with the text under "Draft". Offer the change; do not send it unasked.
5. For a pull request, write the test first, watch it fail, then run upstream's whole suite and `basedpyright`.

When one is merged, Unlisted can use it only after the pinned version moves. It must keep working without it.

Each file has notes for the owner first, which are not for sending. The text to send starts at "Draft".
