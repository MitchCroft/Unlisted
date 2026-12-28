# Dependency injection

The app uses **manual constructor injection with one composition root**. There is no container library and no decorators.

## Why

- Every external thing (time, randomness, the database, upstream, mail, notifications, identity providers) is an interface, so tests substitute fakes and a future change swaps one implementation without touching callers.
- Plain constructors are fully type-checked. A missing dependency is a compile error, not a runtime failure.
- No decorators or reflection metadata, so the code works unchanged under Vitest, Vite and `tsx`.

## Rules

1. **Depend on interfaces.** A service's constructor takes the ports it needs (`Clock`, `UpstreamGateway`, repositories) and nothing else. It never calls `new` on an infrastructure class, never reads `process.env`, and never imports a concrete adapter.
2. **Ports live in `packages/core/src/ports`.** Implementations live in the package that owns the technology (database in `packages/db`, upstream in `packages/upstream-adapter`, HTTP in `apps/server`).
3. **One composition root.** `apps/server/src/compose.ts` builds the `Container` from configuration and an `Adapters` object. `main.ts` supplies production adapters. Tests supply fakes through the same `compose` function, so tests exercise the real wiring.
4. **No global state and no singletons.** Time, ids and randomness always come through `Clock`, `IdGenerator` and similar. A test that needs the current time uses `FakeClock`.
5. **Configuration is data, not a service.** `loadConfig(env, readFile)` is a pure function with injected file reading.
6. **Factories for per-request or per-job objects.** Pass a factory function (a port) rather than a container, so a service never reaches into the container for its own dependencies (no service locator).
7. **A new port needs a fake.** Add the interface in `core`, the fake in `packages/testing`, and a shared contract test that both the fake and the real implementation pass.

## Example

```ts
// core: the port
export interface Clock {
  now(): Date;
}

// a service takes the port through its constructor
export class AccessService {
  constructor(private readonly repository: AccessRepository) {}
}

// composition root: the only place that picks implementations
export function compose(config: AppConfig, adapters: Adapters): Container {
  return { /* ... */ access: new AccessService(adapters.accessRepository) };
}

// test: the same wiring with fakes
const container = compose(config, { clock: new FakeClock() /* ... */ });
```

## Shared contract tests

Every port that has more than one implementation gets a contract test suite written once and run against each implementation (the real one and the fake). This is how fakes stay honest. The design's "fakes are checked against reality" rule is met this way where the real service can be run locally (a test SMTP server, a mock OIDC provider), and by an opt-in live smoke test where it cannot.
