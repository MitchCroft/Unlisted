# 0002. Manual dependency injection

**Status:** accepted, 29 Dec 2026

**Decision.** Constructor injection with a single composition root (`apps/server/src/compose.ts`). No container library, no decorators. Details and rules: [../dependency-injection.md](../dependency-injection.md).

**Why.** Full type checking, no runtime magic, and fakes slot in through the same `compose` function the production app uses.

**Alternatives considered.** Awilix (automatic wiring by name, weaker type checking); tsyringe or InversifyJS (decorator metadata, the most magic).
