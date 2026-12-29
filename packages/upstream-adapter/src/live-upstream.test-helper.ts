import type { NetworkInterfaceInfo } from 'node:os';

export interface LiveUpstreamInput {
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly networkInterfaces: Readonly<Record<string, readonly NetworkInterfaceInfo[] | undefined>>;
  readonly warn: (message: string) => void;
}

export function liveUpstreamDirectory(_what: string, input: LiveUpstreamInput): string | undefined {
  return input.environment['UNLISTED_UPSTREAM_DIR'];
}
