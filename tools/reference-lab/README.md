# Reference lab

Python scripts used in the 29 Dec 2026 research to run the real upstream tool against a local fake mail server. They are kept as a **reference** for the TypeScript test helpers that replace them (see task P0-4 and P0-3 in [../../docs/agents/backlog.md](../../docs/agents/backlog.md)). They are not part of the build and are excluded from lint and formatting.

| File | Purpose |
| --- | --- |
| `mcp_call.py` | Drives upstream's MCP server over stdio for a list of `[tool, args]` calls. `EXTRA_ENV` (JSON) adds environment, `LAUNCHER` overrides the entry script, `MAXCHARS` limits output. Use the `fuck_data_brokers.py` launcher: `python -I` ignores `PYTHONPATH`. |
| `traced.py` | Runs an upstream CLI command with every non-loopback connection blocked and logged, to list the hosts a command tries to reach. |
| `fake_smtp.py` | STARTTLS SMTP server that accepts any login, saves each message as a numbered `.eml`, refuses recipients matching `REFUSE_RCPT` with 550, and returns 452 for subjects containing `LIMIT_SUBJECT`. Needs `aiosmtpd`, and a self-signed certificate (`CERT_FILE`, `KEY_FILE`). No certificate is stored in this repository. |
| `calls/*.json` | The MCP call lists used: setup and status, send without and with `accept_warning`, a full flow (`fdb_import_brokers`, `fdb_write_letters`, `fdb_send`), and `fdb_mark_sent` plus `fdb_read_reply` with a synthetic ID-request reply. They show the real tool names and argument shapes. |

How to point upstream at the fake server: `FDB_HOME=<dir>`, `FDB_SMTP_HOST=localhost`, `FDB_SMTP_PORT=2587`, `FDB_SMTP_SECURITY=starttls`, `FDB_SMTP_USER`, `FDB_SMTP_PASS`, `FDB_MAIL_CA_FILE=<the certificate>`. Always set the first-letter consent (`accept_warning`) in automation and close stdin, or `letters` will wait forever for a terminal.

Safety: only ever aim these at local servers and synthetic people. Treat any downloaded upstream checkout as untrusted: run Python with `-I` and keep these scripts outside it.
