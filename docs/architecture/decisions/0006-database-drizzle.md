# 0006. Drizzle for database access

**Status:** accepted, 29 Dec 2026

**Decision.** Drizzle ORM with SQLite as the default database and Postgres optional. Schema in TypeScript, plain SQL migrations, forward-only, run at start-up after an automatic backup copy of the database.

**Alternatives considered.** Kysely (most explicit, more hand-written); Prisma (popular, but a generated client and a heavier toolchain).

**How it is built (`packages/db`).**

- One schema file and one migrations folder per database. A test fails if the two schemas differ, or if a schema has changed without a new migration.
- Drivers: `better-sqlite3` rather than Node's own `node:sqlite`, which is still marked experimental in Node 22; `pg` for Postgres. Tests run Postgres in process with PGlite, so they need no server.
- At start-up the recorded migrations must be the beginning of the list this version ships. Anything else (a newer database, an edited or out-of-order migration) stops the start.
- SQLite: before a pending migration, a full copy is written to `backups/` beside the database file, readable only by the app's user. If the copy fails, nothing is migrated.
- Postgres: the app cannot copy a server's data itself, so it refuses to migrate a database that already holds data unless the caller supplies a backup step.
- Migrations run with SQLite foreign keys off, because rebuilding a table would otherwise delete the rows that refer to it. References are checked afterwards and at every start.
