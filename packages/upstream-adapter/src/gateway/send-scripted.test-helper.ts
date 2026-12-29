import { asRequestRef, type UpstreamRecord, type WaitingLetter } from '@unlisted/core';
import type { ToolResult } from '../mcp/index.js';
import { readUpstreamRecord } from '../state/index.js';
import type { Answers, EditedState, ScriptedUpstream } from './scripted-upstream.test-helper.js';

/** What the mail server does with a letter. Upstream writes each of these down before the next one. */
export type Taken = 'taken' | 'no such address' | 'not now' | 'kept back by upstream';

/**
 * `fdb_send` as the pinned release does it, without mail: follow-ups, then as many first letters as it
 * may, each saved before the next. `server` can end the run with a failure of the tool, or by throwing.
 */
export const sending =
  (server: (letter: WaitingLetter) => Taken | ToolResult = () => 'taken'): Answers =>
  async ({ limit }, scripted) => {
    const waiting = (await recordOf(scripted)).waiting.filter(({ byHandOnly }) => !byHandOnly);
    const first = waiting.filter(({ followUp }) => followUp === undefined).slice(0, Number(limit));
    for (const letter of waiting) {
      if (letter.followUp === undefined && !first.includes(letter)) continue;
      const what = server(letter);
      if (typeof what === 'object') return what;
      if (what === 'kept back by upstream') continue;
      scripted.edit((state) => {
        note(state, letter, what);
      });
    }
    return { ok: true, value: { sent: ['marker'] } };
  };

export async function recordOf({ home }: ScriptedUpstream): Promise<UpstreamRecord> {
  const record = await readUpstreamRecord(home);
  if (record === undefined) throw new Error('Expected a record');
  return record;
}

function note(state: EditedState, { ref, followUp, to }: WaitingLetter, what: Taken): void {
  const request = state.requests[ref] ?? {};
  const lines: string[] = [];
  /** Takes them off the queue. */
  const clear = (which: (label: unknown) => boolean, how: string): void => {
    const those = state.mail.filter((mail) => mail['ref'] === ref && which(mail['label']));
    state.mail = state.mail.filter((mail) => !those.includes(mail));
    for (const { label } of those) {
      const words = String(label).replaceAll(/[-_]/g, ' ');
      lines.push(`${words.charAt(0).toUpperCase()}${words.slice(1)} ${how}.`);
    }
  };
  if (what === 'not now') {
    request['send_refused'] = true;
    lines.push('Your mail server refused this email: 554 marker');
  } else {
    delete request['send_refused'];
    if (what === 'no such address') {
      clear(() => true, 'set aside, not sent');
      Object.assign(request, { state: 'bounced', bounced_to: to });
      lines.push(`Bounced: ${to} does not exist.`);
    } else if (followUp !== undefined) {
      clear((label) => label === followUp, 'sent');
    } else {
      Object.assign(request, { state: 'sent', sent_at: 1_798_506_900, due_at: 1_801_098_900 });
      lines.push('Sent. They have until 2027-01-28.');
      clear(() => true, 'sent');
    }
  }
  const log = request['log'] as string[];
  log.push(...lines.map((line) => `2026-12-29  ${line}`));
}

/** The first letter that waits in the recorded folder, as often as this. */
export function writeFirstLetters(scripted: ScriptedUpstream, count: number): void {
  scripted.edit((state) => {
    const [letter] = Object.values(state.requests).filter(
      (request) => request['state'] === 'draft' && request['via'] !== 'form',
    );
    if (letter === undefined) throw new Error('Expected a letter that waits');
    for (let number = 1; number < count; number += 1) {
      const ref = asRequestRef(`req-${number.toString(16).padStart(8, '0')}`);
      state.requests[ref] = { ...structuredClone(letter), ref };
    }
  });
}
