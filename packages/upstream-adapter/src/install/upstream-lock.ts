export interface UpstreamLock {
  readonly package: string;
  readonly version: string;
  readonly wheel: { readonly filename: string; readonly sha256: string };
}

export function parseUpstreamLock(_value: unknown): UpstreamLock {
  return { package: '', version: '', wheel: { filename: '', sha256: '' } };
}

export const UPSTREAM_LOCK: UpstreamLock = parseUpstreamLock({});

export function pipRequirement(_lock: UpstreamLock): string {
  return '';
}
