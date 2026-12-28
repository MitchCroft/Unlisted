# 0006. Drizzle for database access

**Status:** accepted, 29 Dec 2026

**Decision.** Drizzle ORM with SQLite as the default database and Postgres optional. Schema in TypeScript, plain SQL migrations, forward-only, run at start-up after an automatic backup copy of the database.

**Alternatives considered.** Kysely (most explicit, more hand-written); Prisma (popular, but a generated client and a heavier toolchain).
