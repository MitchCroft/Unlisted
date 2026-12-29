import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseUpstreamState } from './parse-state.js';
import type { UpstreamStateView } from './state-view.js';

/**
 * Reads the `state.json` in one person's upstream folder (`FDB_HOME`). It only ever reads: upstream
 * is the sole writer. It replaces the file in one step when saving, so no lock is needed here. No
 * file means upstream has not saved anything for this person yet.
 */
export async function readUpstreamState(home: string): Promise<UpstreamStateView> {
  let text: string;
  try {
    text = await readFile(join(home, 'state.json'), 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { requests: [], queuedMail: [] };
    }
    throw error;
  }
  return parseUpstreamState(text);
}
