import { fileURLToPath } from 'node:url';
import { runUpstreamScript, SYSTEM_PYTHON } from '../sandbox/run-script.js';
import { parseJurisdictionExport, type JurisdictionExport } from './export-format.js';

const PROBE = fileURLToPath(new URL('./probe.py', import.meta.url));
/** A little less than LIVE_TEST_LIMIT_MS, so that a live test says what took too long. */
const TIMEOUT_MS = 290_000;

export interface ProbeResult {
  readonly export: JurisdictionExport;
  /** Hosts upstream tried to reach. Every attempt was refused before it left the machine. */
  readonly blockedHosts: readonly string[];
}

/** Runs probe.py against an unpacked upstream package. Takes about ten seconds. */
export async function runProbe(
  upstreamDirectory: string,
  asOf: string,
  python = SYSTEM_PYTHON,
): Promise<ProbeResult> {
  const result = await runScript(python, upstreamDirectory, [asOf]);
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

/** The first letters and forms that upstream really makes for each place, counted in several ways. */
export async function countWritten(
  upstreamDirectory: string,
  asOf: string,
  places: readonly string[],
  python = SYSTEM_PYTHON,
): Promise<unknown> {
  return runScript(python, upstreamDirectory, [asOf, ...places]);
}

function runScript(python: string, directory: string, args: readonly string[]): Promise<unknown> {
  return runUpstreamScript({
    python,
    script: PROBE,
    upstreamDirectory: directory,
    // The script takes the folder as an argument too, because its own test runs it without the sandbox.
    arguments: [directory, ...args],
    timeoutMs: TIMEOUT_MS,
  });
}
