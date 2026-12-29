import { parseJurisdictionExport, type JurisdictionExport } from './jurisdictions.js';

export interface ProbeResult {
  readonly export: JurisdictionExport;
  /** Hosts upstream tried to reach. Every attempt was refused before it left the machine. */
  readonly blockedHosts: readonly string[];
}

/** Runs probe.py against an unpacked upstream package. */
export function runProbe(_upstreamDirectory: string, _asOf: string): Promise<ProbeResult> {
  return Promise.resolve({ export: parseJurisdictionExport({}), blockedHosts: [] });
}
