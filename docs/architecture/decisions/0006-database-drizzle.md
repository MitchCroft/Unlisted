# 0006. Drizzle for database access

**Status:** accepted, 29 Dec 2026

**Decision.** Drizzle ORM with SQLite as the default database and Postgres optional. Schema in TypeScript, plain SQL migrations, forward-only, run at start-up after an automatic backup copy of the database.

**Alternatives considered.** Kysely (most explicit, more hand-written); Prisma (popular, but a generated client and a heavier toolchain).

**How it is built (`packages/db`).**

- One schema file and one migrations folder per database. A test fails if the two schemas differ, or if a schema has changed without a new migration.
- Drivers: `better-sqlite3` rather than Node's own `node:sqlite`, which is still marked experimental in Node 22; `pg` for Postgres. Tests run Postgres in process with PGlite, so they need no server.
- At start-up the recorded migrations must be the beginning of the list this version ships. Anything else (a newer database, an edited or out-of-order migration) stops the start.
- The version of a database is how many migrations it has run. `database_version` has a row for each, with the app version and time. It is checked against the migration history at every start. A database where something else has that name, or where the columns of the table have other types, is refused before the backup; on SQLite the file is then unchanged, byte for byte. Databases from before migration 2, which adds the table, are version 1 and get a row with no app version or time when they are upgraded.
- The app runs the migration files itself, in one transaction with the history and the version, because Drizzle's own `migrate` has no way to add to its transaction. It keeps Drizzle's history table and file format.
- Processes that start on the same database take turns: the history is read, and the backup and migration done, while holding a lock. SQLite uses its own lock on an empty file beside the database (`<file>.start-lock`, which stays there); Postgres uses an advisory lock on a session of its own. Both go away with the process, so a crash leaves nothing locked.
- SQLite: before a pending migration, a full copy is written to `backups/` beside the database file. It gets its final name only when complete, and unfinished copies are removed at the next start. If the copy fails, nothing is migrated.
- SQLite files and the `backups/` folder are readable only by the app's user, including ones that existed before with wider permissions.
- Postgres: the app cannot copy a server's data itself, so it refuses to migrate a database that holds any table (its own or another program's) unless the caller supplies a backup step.
- PGlite has one session, so the Postgres lock is tested against a real server when `UNLISTED_TEST_POSTGRES_URL` is set (see `postgres-server.test.ts`). Those tests are skipped otherwise. CI runs them on every pull request against a Postgres 16 and a Postgres 19 container, in a step for each before the one that has no network, and fails if any is skipped.
- Supported Postgres versions are 16 to 19. CI tests the oldest and the newest, because a second container costs little and testing all four would add little. A new version is promised only once these tests pass on it: change the range in the design, this record and the CI containers together.
- Migrations run with SQLite foreign keys off, because rebuilding a table would otherwise delete the rows that refer to it. References are checked before the transaction is committed, so a migration that breaks one is undone with everything else and the backup is not needed. They are also checked at every start.
- A failed Postgres query throws `PostgresQueryError`, which holds the SQL, the error code and the names of the table, column and constraint, and nothing else. Drizzle's error lists every value of the query, and Postgres quotes values in its message, `detail` and `where`, so none of those are kept, nor is the original error. Anything written into the SQL text stays in the error, so pass values only as parameters: never through `sql.raw`, `.inlineParams()`, a plain string given to `execute`, `sql.identifier` or an alias (`.as`).
- Losing a Postgres connection fails what was running on it, with the same `PostgresQueryError`, and the next query gets a new connection. A loss that no query reports is logged as one warning. A transaction that had not reached its commit is undone by the server. If the answer to a commit is lost, nobody can tell from here whether it was saved: the error says so and has `commitUnconfirmed` set, and the app does not repeat the work. A change made outside a transaction has the same doubt, and its error does not mention it. A caller that wants to try again must first look at what is saved.
