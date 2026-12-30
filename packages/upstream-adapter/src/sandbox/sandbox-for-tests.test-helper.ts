import { execFileSync } from 'node:child_process';
import { checkSandbox, type SandboxCheck } from './check.js';

export interface SandboxForTests {
  /** Absolute path of the Python that the tests start. */
  readonly python: string;
  /** The version of Landlock, or 0 where the system cannot limit files. */
  readonly landlock: number;
}

export interface SandboxForTestsInput {
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  readonly findPython: () => string | undefined;
  readonly check: (python: string) => Promise<SandboxCheck>;
  readonly warn: (message: string) => void;
}

/**
 * What the tests of the sandbox can use on this machine, or undefined if they should be skipped.
 *
 * - In GitHub Actions it fails unless every limit can be set, because a skipped test proves nothing.
 * - Elsewhere it says what is skipped and why. A launcher that fails for another reason than the
 *   system is a fault, and is never skipped.
 */
export async function sandboxForTests(
  input: SandboxForTestsInput,
): Promise<SandboxForTests | undefined> {
  const { usable, gap } = await look(input);
  if (gap !== undefined) {
    if (input.environment['GITHUB_ACTIONS'] === 'true') {
      throw new Error(`The tests of the sandbox must run in full in CI, but ${gap.why}`);
    }
    // The default reporter does not print the name of a skipped test, so say it here.
    input.warn(
      `SKIPPED: ${gap.skipped}, because ${gap.why}. See docs/architecture/testing.md, The sandbox.`,
    );
  }
  return usable;
}

interface Found {
  readonly usable?: SandboxForTests;
  /** What does not run, and why. */
  readonly gap?: { readonly skipped: string; readonly why: string };
}

async function look({ platform, findPython, check }: SandboxForTestsInput): Promise<Found> {
  const nothing = (why: string): Found => ({ gap: { skipped: 'the tests of the sandbox', why } });
  if (platform !== 'linux') return nothing('this is not Linux');
  const python = findPython();
  if (python === undefined) return nothing('python3 was not found');
  const found = await check(python);
  if (found.outcome !== 'limited') {
    if (found.outcome === 'no-support') return nothing(found.reason);
    throw new Error(`The sandbox does not work on this machine: ${found.reason}`);
  }
  const usable = { python, landlock: found.landlock };
  if (!found.files) {
    const skipped = 'the tests of the limits on files and network ports';
    return { usable, gap: { skipped, why: 'this kernel cannot limit files' } };
  }
  if (!found.ports) {
    const skipped = 'the tests of the limits on network ports';
    return { usable, gap: { skipped, why: 'this kernel cannot limit network ports' } };
  }
  return { usable };
}

/** The Python of this machine, by the path under which it knows itself, or undefined without one. */
export function pythonOnThisMachine(): string | undefined {
  try {
    const print = 'import sys; print(sys.executable)';
    return execFileSync('python3', ['-I', '-S', '-c', print], { encoding: 'utf8' }).trim();
  } catch {
    return undefined;
  }
}

/** Looks at this machine. Call it while the tests are collected. */
export function sandboxOnThisMachine(): Promise<SandboxForTests | undefined> {
  return sandboxForTests({
    environment: process.env,
    platform: process.platform,
    findPython: pythonOnThisMachine,
    check: async (python) => {
      const found = await checkSandbox({ python, acceptWeaker: false });
      // Asked for only here, so that a launcher which gives less than it could is not skipped.
      return found.outcome === 'no-support' ? checkSandbox({ python, acceptWeaker: true }) : found;
    },
    warn: console.warn,
  });
}
