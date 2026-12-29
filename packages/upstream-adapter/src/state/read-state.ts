import { decode } from './json.js';
import { parseUpstreamState } from './parse-state.js';
import { readStateFile } from './state-file.js';
import type { UpstreamStateView } from './state-view.js';

/**
 * Reads the `state.json` in one person's upstream folder (`FDB_HOME`) in upstream's own terms. It only
 * ever reads: upstream is the sole writer. No file means upstream has not saved anything for this
 * person yet. `readUpstreamRecord` reads it for the rest of the app.
 */
export async function readUpstreamState(home: string): Promise<UpstreamStateView> {
  const bytes = await readStateFile(home);
  return bytes === undefined ? { requests: [], queuedMail: [] } : parseUpstreamState(decode(bytes));
}
