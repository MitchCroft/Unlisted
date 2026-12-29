import type { NetworkInterfaceInfo } from 'node:os';

export interface LiveUpstreamInput {
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly networkInterfaces: Readonly<Record<string, readonly NetworkInterfaceInfo[] | undefined>>;
  readonly warn: (message: string) => void;
}

/**
 * The directory of the unpacked upstream package, for a test that runs the real one, or undefined if
 * the test should be skipped. Every such test calls this while it is collected, so that it:
 *
 * - fails in GitHub Actions if upstream is not installed, because a skipped test proves nothing there;
 * - fails anywhere if this process can reach another machine. See docs/upstream/versioning.md.
 */
export function liveUpstreamDirectory(what: string, input: LiveUpstreamInput): string | undefined {
  const directory = input.environment['UNLISTED_UPSTREAM_DIR'];
  if (directory === undefined || directory === '') {
    if (input.environment['GITHUB_ACTIONS'] === 'true') {
      throw new Error(`${what} must run in CI, but UNLISTED_UPSTREAM_DIR is not set`);
    }
    // The default reporter does not print the name of a skipped test, so say it here.
    input.warn(
      `SKIPPED: ${what} did not run on the real upstream package, because UNLISTED_UPSTREAM_DIR is not set. See docs/upstream/versioning.md.`,
    );
    return undefined;
  }
  const outside = Object.entries(input.networkInterfaces)
    .filter(([, addresses]) => addresses?.some((address) => !address.internal))
    .map(([name]) => name);
  if (outside.length > 0) {
    throw new Error(
      `${what} runs upstream, so it must run without a network, but this process has ${outside.join(', ')}. See docs/upstream/versioning.md.`,
    );
  }
  return directory;
}
