# 0005. Encryption of credentials only

**Status:** accepted (earlier in the research)

**Decision.** Only credentials (mail passwords, notification tokens) are encrypted at rest, with AES-256-GCM and one server-held master key supplied through an environment variable or secret file and never stored with backups. Nothing else is encrypted at rest. Credentials are decrypted just before a job and passed to upstream by environment variable. They never touch the person's folder, logs or job records.

**Why.** The app is self-hosted, so the goal is protection against external data leaks while keeping automated sending and reading working. Using the login identity as a key would stop automation, so it is a later optional mode (user-held keys with unlock windows).

**Consequences.** If the key is lost, stored credentials cannot be recovered; people's folders and request history stay readable and each person must reconnect their mailbox. A key-loss runbook is part of open-source readiness. Implementation: `AesGcmSecretBox`.
