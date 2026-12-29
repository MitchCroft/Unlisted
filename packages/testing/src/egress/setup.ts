import { afterAll, afterEach } from 'vitest';
import { installEgressGuard } from './egress-guard.js';

/** Vitest setup file: every package's Vitest config names it, so no test can reach another machine. */
const guard = installEgressGuard();

afterEach(() => {
  guard.check();
});

afterAll(() => {
  guard.uninstall();
  guard.check();
});
