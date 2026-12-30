# 0005. Encryption of credentials only

**Status:** accepted (earlier in the research)

**Decision.** Only credentials (mail passwords, notification tokens) are encrypted at rest, with AES-256-GCM and one server-held master key supplied through an environment variable or secret file and never stored with backups. Nothing else is encrypted at rest. Credentials are decrypted just before a job and passed to upstream by environment variable. They never touch the person's folder, logs or job records.

**Why.** The app is self-hosted, so the goal is protection against external data leaks while keeping automated sending and reading working. Using the login identity as a key would stop automation, so it is a later optional mode (user-held keys with unlock windows).

**Consequences.** If the key is lost, stored credentials cannot be recovered; people's folders and request history stay readable and each person must reconnect their mailbox. A key-loss runbook is part of open-source readiness. Implementation: `AesGcmSecretBox`.

## Addition: what a sealed value is tied to (issue #72)

**Decision.** `SecretBox.seal` and `open` take a context: the kind of record (`mail-connection`, `notification-channel` or `auth-provider`), its owner and its id. AES-GCM checks it as associated data, and it is not stored. A value copied to another person, another record or another use does not open. A new kind of secret adds a kind.

**Two sides.** `CredentialStore` is for requests: it saves secrets and says `none`, `stored` or `reconnect`, never the secret. `CredentialReader` is for the worker and is the only way to get a secret back. A secret in plaintext travels as a `Secret`, which prints as `[secret]` in logs, JSON and test snapshots.

**When a stored secret does not open** (another key, or a changed value), the connection says `reconnect` and the stored value stays as it is until the person connects again. Putting the right key back makes it work again. When a job or a notification needs such a secret, the log has one warning for it, with the code `KEY-01`. It comes again only when, in between, the secret has opened, a job or a notification found that it was taken away, or the app was started again (issue #300). Looking at the settings logs nothing.

**Consequences.**

- Settings and secret of a mailbox are always saved together, so changing the server means entering the password again, and a change without one is refused. Taking a password away is an action of its own. Otherwise someone who may change the settings, but does not know the password, could have it sent to a server of theirs.
- Only the secret is tied. Someone who can write to the database can still change a mailbox's server address, which is stored in plaintext. Protecting against a person with that access is not a goal of version 1.
- A tool that gives a record a new id, such as a future import, makes its secret unreadable. The person then connects again.
- Every save seals anew, so the sealed value also tells which version of the settings a login test was about. A result that arrives after a newer save is not recorded.
- A record holds one sealed text. A feature that needs two secrets in one record puts both in that text.
- What is tied, and how it is written as bytes, is part of the format. Changing it needs a new version after `v1`. Nothing was stored before this addition, so `v1` includes it.
