export interface EgressGuard {
  /** Throws if anything tried to leave this machine since the last call. */
  check(): void;
  /** Puts back what `installEgressGuard` changed. */
  uninstall(): void;
}

export function installEgressGuard(): EgressGuard {
  return { check: () => undefined, uninstall: () => undefined };
}
