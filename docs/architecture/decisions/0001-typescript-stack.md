# 0001. TypeScript stack

**Status:** accepted, 29 Dec 2026

**Context.** The first design draft suggested Python, FastAPI and HTMX. The owner prefers strongly typed languages that do not use indentation for meaning, and wants several agents developing in parallel.

**Decision.** TypeScript in strict mode on Node 22. Fastify for the API, React with Vite for the web app, Drizzle ORM (SQLite by default, Postgres optional), Vitest for tests, Playwright for end-to-end tests, npm workspaces for the monorepo. The extra-strict compiler options in `tsconfig.base.json` (no unchecked indexed access, exact optional property types) stay on.

**Consequences.** Upstream is Python, but the app only runs it as a subprocess behind one adapter, so the app's language does not matter to it. The container image needs both Node and Python (for the pinned upstream). Types shared between server and web come from `packages/core`.

**Alternatives considered.** Python with FastAPI (matches upstream's ecosystem but indentation-based and weaker types); Next.js (heavier, and its conventions work against explicit dependency injection); server-rendered pages only (fewer parts, less interactive dashboard).
