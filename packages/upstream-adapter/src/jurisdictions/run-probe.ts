import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parseJurisdictionExport, type JurisdictionExport } from './export-format.js';

const PROBE = fileURLToPath(new URL('./probe.py', import.meta.url));
const TIMEOUT_MS = 170_000;

/** All the probe may see: nothing is inherited, so a developer's own mailbox settings cannot reach it. */
const ENVIRONMENT = { PATH: '/usr/local/bin:/usr/bin:/bin', LC_ALL: 'C.UTF-8' };

export interface ProbeResult {
  readonly export: JurisdictionExport;
  /** Hosts upstream tried to reach. Every attempt was refused before it left the machine. */
  readonly blockedHosts: readonly string[];
}

/** Runs probe.py against an unpacked upstream package. Takes about ten seconds. */
export async function runProbe(upstreamDirectory: string, asOf: string): Promise<ProbeResult> {
  const result = await runScript([upstreamDirectory, asOf]);
  if (
    typeof result !== 'object' ||
    result === null ||
    !('export' in result) ||
    !('blockedHosts' in result) ||
    !Array.isArray(result.blockedHosts)
  ) {
    throw new Error('probe.py printed something unexpected');
  }
  return {
    export: parseJurisdictionExport(result.export),
    blockedHosts: result.blockedHosts.map(String),
  };
}

/** The first letters and forms that upstream really makes for local brokers, for each place. */
export async function countWritten(
  upstreamDirectory: string,
  asOf: string,
  places: readonly string[],
): Promise<unknown> {
  return runScript([upstreamDirectory, asOf, ...places]);
}

async function runScript(args: readonly string[]): Promise<unknown> {
  const { stdout } = await promisify(execFile)('python3', ['-I', '-B', PROBE, ...args], {
    env: ENVIRONMENT,
    timeout: TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(stdout) as unknown;
}
