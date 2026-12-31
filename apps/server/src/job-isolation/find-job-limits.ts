import type { SandboxCheck } from '@unlisted/upstream-adapter';
import type { JobIsolation } from '../config.js';

/** What limits the jobs on this system. Reasons are sentences of the app, without a path or a value. */
export type JobLimits =
  | { readonly kind: 'full' }
  /** Linux 6.7 or newer, before version 10 of Landlock: nearly every system of today. */
  | { readonly kind: 'no-udp-limits' }
  /** Linux 5.13 to 6.6. This counts as protected. */
  | { readonly kind: 'no-port-limits' }
  /** The operator has accepted it, and this system cannot limit files, for this reason. */
  | {
      readonly kind: 'weaker';
      readonly reason: string;
      /** Whether a job could read SECRET_KEY: see is-key-open.ts. */
      readonly isKeyOpen: boolean;
    }
  /** This system lacks something, so no job starts. */
  | { readonly kind: 'none'; readonly reason: string }
  /** Nobody knows what this system can do. */
  | { readonly kind: 'check-failed'; readonly reason: string };

export interface JobLimitsParts {
  readonly check: (acceptWeaker: boolean) => Promise<SandboxCheck>;
  readonly isKeyOpen: () => boolean;
}

const UNEXPECTED = 'the check of the sandbox gave an unexpected answer';

/**
 * Finds out whether jobs can run here, and in which form. Weaker protection is tried only where it was
 * accepted and this system lacks the full one. So it can never hide a failure, and the reason is known.
 */
export async function findJobLimits(
  setting: JobIsolation,
  { check, isKeyOpen }: JobLimitsParts,
): Promise<JobLimits> {
  const found = await check(false);
  if (found.outcome === 'limited') {
    // Weaker protection was not asked for. The launcher never answers so, and nothing may rest on that.
    if (!found.files) return { kind: 'check-failed', reason: UNEXPECTED };
    if (!found.ports) return { kind: 'no-port-limits' };
    return { kind: found.udp ? 'full' : 'no-udp-limits' };
  }
  if (found.outcome === 'failed') return { kind: 'check-failed', reason: found.reason };
  if (setting === 'required') return { kind: 'none', reason: found.reason };

  const weaker = await check(true);
  switch (weaker.outcome) {
    case 'limited':
      return { kind: 'weaker', reason: found.reason, isKeyOpen: isKeyOpen() };
    case 'no-support':
      return { kind: 'none', reason: weaker.reason };
    case 'failed':
      return { kind: 'check-failed', reason: weaker.reason };
  }
}
