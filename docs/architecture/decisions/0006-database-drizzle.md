# 0006. Drizzle for database access

**Status:** accepted, 29 Dec 2026

**Decision.** Drizzle ORM with SQLite as the default database and Postgres optional. Schema in TypeScript, plain SQL migrations, forward-only, run at start-up after an automatic backup copy of the database.

**Alternatives considered.** Kysely (most explicit, more hand-written); Prisma (popular, but a generated client and a heavier toolchain).

**How it is built (`packages/db`).**

- One schema file and one migrations folder per database. A test fails if the two schemas differ, or if a schema has changed without a new migration.
- Drivers: `better-sqlite3` rather than Node's own `node:sqlite`, which is still marked experimental in Node 22; `pg` for Postgres. Tests run Postgres in process with PGlite, so they need no server.
- At start-up the recorded migrations must be the beginning of the list this version ships. Anything else (a newer database, an edited or out-of-order migration) stops the start.
- Processes that start on the same database take turns: the history is read, and the backup and migration done, while holding a lock. SQLite uses its own lock on an empty file beside the database (`<file>.start-lock`, which stays there); Postgres uses an advisory lock on a session of its own. Both go away with the process, so a crash leaves nothing locked.
- SQLite: before a pending migration, a full copy is written to `backups/` beside the database file. It gets its final name only when complete, and unfinished copies are removed at the next start. If the copy fails, nothing is migrated.
- SQLite files and the `backups/` folder are readable only by the app's user, including ones that existed before with wider permissions.
- Postgres: the app cannot copy a server's data itself, so it refuses to migrate a database that holds any table (its own or another program's) unless the caller supplies a backup step.
- PGlite has one session, so the Postgres lock is tested against a real server when `UNLISTED_TEST_POSTGRES_URL` is set (see `postgres-server.test.ts`). Those tests are skipped otherwise. CI runs them on every pull request against a Postgres 16 container, in a step of their own before the one that has no network, and fails if any is skipped.
- Migrations run with SQLite foreign keys off, because rebuilding a table would otherwise delete the rows that refer to it. References are checked afterwards and at every start.
