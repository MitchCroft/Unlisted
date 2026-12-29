import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DamagedStateError } from './errors.js';
import { parseUpstreamState } from './parse-state.js';
import type { UpstreamStateView } from './state-view.js';

/**
 * Reads the `state.json` in one person's upstream folder (`FDB_HOME`). It only ever reads: upstream
 * is the sole writer. It replaces the file in one step when saving, so no lock is needed here. No
 * file means upstream has not saved anything for this person yet.
 */
export async function readUpstreamState(home: string): Promise<UpstreamStateView> {
  let bytes: Uint8Array;
  try {
    bytes = await readFile(join(home, 'state.json'));
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { requests: [], queuedMail: [] };
    }
    throw error;
  }
  return parseUpstreamState(decode(bytes));
}

/** Strict, as upstream is: replacing bad bytes would quietly change what the person sees. */
function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new DamagedStateError('it is not valid UTF-8');
  }
}
