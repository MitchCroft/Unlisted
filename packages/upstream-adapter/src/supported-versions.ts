/**
 * Upstream versions the adapter has been verified against. Upstream publishes every broker-list
 * update as a PyPI post-release while its own VERSION stays 1.0.0, so the full post-release string
 * is the identity. The app refuses to start jobs on an unsupported version.
 * See docs/upstream/versioning.md.
 */
export const SUPPORTED_UPSTREAM_VERSIONS: readonly string[] = ['1.0.0.post202612281558'];

export function isSupportedUpstreamVersion(version: string): boolean {
  return SUPPORTED_UPSTREAM_VERSIONS.includes(version);
}
