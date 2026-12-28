# Research method and lab

How the upstream findings were established, so a future agent can repeat or extend them. The sandbox itself was temporary; what remains is in this repository: the scripts under [`tools/reference-lab`](../../tools/reference-lab/README.md) and the saved states under [`fixtures/upstream-states`](../../fixtures/upstream-states/README.md).

## Research stages (all complete)

1. Feasibility review of the upstream README and source.
2. Multi-user web app plan: SSO through Authentik, plus local accounts and any OIDC provider, with optional auto-created users.
3. Per-user isolated data, user-entered details, a connected mailbox (Gmail default), review before sending as an option, status tracking, collated replies and required actions, alerts through ntfy and other channels.
4. Design doc, including a testing strategy (failing test first, characterization tests that mimic past behaviour, tests that identify failing parts).
5. All proposed improvements approved; jurisdiction-neutral design with Australia as one worked example.
6. Encryption decision: credentials only, AES-256-GCM, one server-held master key.
7. Upstream re-check on 16 Dec, applied to the doc.
8. Full clone and run on 29 Dec (this research): findings in [upstream-findings.md](upstream-findings.md).

## What was done on 29 Dec

- Cloned the repo at commit `e60a35a` and read the main modules: `cli`, `storage`, `outbound`, `tracker`, `mcp_server`, `mailsettings`, `vault`, `prompts`, parts of `person`, `inbound` and `commands` (`do_auto`, `do_setup`, `do_send`, `deliver`), `roster.keep_current`, `docs/security-analysis.md`, `.github/workflows/publish.yml` and `more_brokers.json`.
- Ran upstream's full test suite (605 tests, all pass, 2 skipped).
- Installed the PyPI release into a virtual environment and compared it with the git head.
- Exercised the CLI and the MCP server in a sandbox against a local fake SMTP server (STARTTLS, with a self-signed certificate). There was no fake IMAP server, so IMAP reading was not exercised.
- Replayed old states (3, 9 and 16 Dec) into the current code.

## Checks run and results

| Check                                          | Result                                                                                      |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Upstream test suite                            | 605 pass, 2 skipped                                                                         |
| MCP `setup`, `status`, `write_letters`, `send` | Work. First letters held without `accept_warning`, sent with it.                            |
| `sent_ids`                                     | Recorded for each sent request                                                              |
| CLI `status`                                   | JSON, no network. `list` is text. A bad reply reference exits 1.                            |
| `brokers` and `auto`                           | Try `cppa.ca.gov` (the proxy returned 403) and fall back to 1,022 shipped entries           |
| `auto --send --limit 1` with a queued answer   | Sent the answer and three first letters (4)                                                 |
| Lock contention                                | Second run waited 10 s, exited 1. A different home was not delayed (0.19 s).                |
| `alias_domain`                                 | From `01advertising@optout.example.net`, real address as Bcc envelope recipient             |
| 550 recipient refusal                          | Request became `state: form`, `via: form`, with `bounced_to`                                |
| Old-state upgrade (3, 9, 16 Dec)               | Requests, answers and dates preserved; broker list refreshed to 1,023; only new key `lists` |
| Performance (719 requests)                     | 2.0 MB state, `status` 0.2 s, saves about 10 ms                                             |
| Wheel versus git head                          | Only `__init__.py` differs                                                                  |
| Law constants                                  | 77 places, 69 laws                                                                          |

## Lab scripts

In [`tools/reference-lab`](../../tools/reference-lab/README.md) (Python, kept as a reference for the TypeScript test helpers that replace them):

- `mcp_call.py` drives the upstream MCP server over stdio for a list of tool calls.
- `traced.py` runs the CLI with all non-loopback network blocked and logged.
- `fake_smtp.py` is a STARTTLS SMTP test server that saves numbered `.eml` files, with `REFUSE_RCPT` and `LIMIT_SUBJECT` options.

## Lessons and traps

- `python -I` ignores `PYTHONPATH`, so the MCP driver needs the `fuck_data_brokers.py` launcher.
- `letters` hangs without a terminal at the consent prompt. Always set `letters_warning_accepted` (or use MCP `accept_warning`) in automation, and always run with stdin closed (`</dev/null`).
- Old upstream versions (3 and 9 Dec) cannot send to a test server with a self-signed certificate; mark their letters sent with `fdb_mark_sent` instead.
- Treat downloaded repositories as untrusted: run Python with `-I` where practical and keep scripts outside the cloned repository.
- Tests must never contact real mail servers or brokers. Use `example.org` addresses and synthetic people.
