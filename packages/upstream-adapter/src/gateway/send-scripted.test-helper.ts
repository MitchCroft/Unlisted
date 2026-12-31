import { asRequestRef, type UpstreamRecord, type WaitingLetter } from '@unlisted/core';
import { expect, vi } from 'vitest';
import type { ToolResult } from '../mcp/index.js';
import { readUpstreamRecord } from '../state/index.js';
import type { Answers, EditedState, ScriptedUpstream } from './scripted-upstream.test-helper.js';

/** What the mail server does with a letter. Upstream writes each of these down before the next one. */
export type Taken = 'taken' | 'no such address' | 'not now' | 'kept back by upstream';

/**
 * `fdb_send` as the pinned release does it, without mail: follow-ups, then as many first letters as it
 * may, each saved before the next. It ends after three refusals in a row. `server` can end the run with a
 * failure of the tool, or by throwing. `atTheEnd` is what upstream says when the mail server answers the
 * end of the connection with an error: that takes the place of what it would have said. Unless a failure
 * says how many letters upstream recorded in this call, that is put before it.
 */
export const sending =
  (
    server: (letter: WaitingLetter) => Taken | ToolResult = () => 'taken',
    atTheEnd?: string,
  ): Answers =>
  async ({ limit }, scripted) => {
    const waiting = (await recordOf(scripted)).waiting.filter(({ byHandOnly }) => !byHandOnly);
    const first = waiting.filter(({ followUp }) => followUp === undefined).slice(0, Number(limit));
    let recorded = 0;
    let refusedInARow = 0;
    let isFirst = true;
    const failure = (words: string): ToolResult => {
      const reason = atTheEnd ?? words;
      const isCounted = recorded === 0 || /^\d+ (?:recorded|sent) /.test(reason);
      return {
        ok: false,
        reason: isCounted ? reason : `${String(recorded)} recorded before stopping. ${reason}`,
      };
    };
    for (const letter of waiting) {
      if (letter.followUp === undefined && !first.includes(letter)) continue;
      if (!isFirst) await scripted.betweenLetters?.();
      if (scripted.isInterrupted) return failure('marker');
      const what = server(letter);
      if (typeof what === 'object') return what.ok ? what : failure(what.reason);
      if (what === 'kept back by upstream') continue;
      isFirst = false;
      scripted.edit((state) => {
        const { ref, followUp } = letter;
        // It does not count a follow-up that a bounce took off the queue before.
        const isQueued =
          followUp === undefined ||
          state.mail.some((mail) => mail['ref'] === ref && mail['label'] === followUp);
        if (what === 'no such address' || (what === 'taken' && isQueued)) recorded += 1;
        note(state, letter, what);
      });
      refusedInARow = what === 'not now' ? refusedInARow + 1 : 0;
      if (refusedInARow === 3) {
        return failure('Your mail server refused 3 letters in a row, the last with "554 marker".');
      }
    }
    return atTheEnd === undefined ? { ok: true, value: { sent: ['marker'] } } : failure(atTheEnd);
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
      const hasPage = 'website' in (state.brokers[String(request['broker'])] ?? {});
      Object.assign(request, hasPage ? { state: 'form', via: 'form' } : { state: 'bounced' });
      request['bounced_to'] = to;
      lines.push(`Bounced: ${to} does not exist.`);
    } else if (followUp !== undefined) {
      clear((label) => label === followUp, 'sent');
    } else if (request['state'] !== 'bounced') {
      const how = request['state'] === 'form' ? 'Form submitted' : 'Sent';
      Object.assign(request, { state: 'sent', sent_at: 1_798_506_900, due_at: 1_801_098_900 });
      lines.push(`${how}. They have until 2027-01-28.`);
      clear(() => true, 'sent');
    }
  }
  const log = request['log'] as string[];
  log.push(...lines.map((line) => `2026-12-29  ${line}`));
}

/** The first letter that waits in the recorded folder, as often as this, each to a broker of its own. */
export function writeFirstLetters(scripted: ScriptedUpstream, count: number): void {
  scripted.edit((state) => {
    const [letter] = Object.values(state.requests).filter(
      (request) => request['state'] === 'draft' && request['via'] !== 'form',
    );
    if (letter === undefined) throw new Error('Expected a letter that waits');
    for (let number = 1; number < count; number += 1) {
      const ref = asRequestRef(`req-${number.toString(16).padStart(8, '0')}`);
      const broker = `me-copy-${String(number)}`;
      state.brokers[broker] = {
        ...state.brokers[String(letter['broker'])],
        email: `privacy@copy-${String(number)}.example.org`,
      };
      state.requests[ref] = { ...structuredClone(letter), ref, broker };
    }
  });
}

/** What upstream waits after each letter, whatever became of it. */
export const PAUSE_MS = 2_000;

/** How often the app gets to look while upstream waits. */
const STEP_MS = 100;

/**
 * Lets the time between two letters pass, bit by bit. The app has done what it wants to do at each moment
 * before the next one comes. `during` gets how much of the pause is over.
 */
export function waitsBetweenLetters(
  scripted: ScriptedUpstream,
  during: (passed: number) => void | Promise<void> = () => undefined,
): void {
  const { timers } = scripted;
  let isWatched = false;
  scripted.betweenLetters = async () => {
    // No time passed before the first letter, so whoever watches this call waits for the time to pass.
    isWatched ||= timers.count > 0;
    if (!isWatched) return;
    // While it looks, it has no timer.
    const lookIsDone = (): Promise<void> =>
      vi.waitFor(
        () => {
          expect(timers.count > 0 || scripted.isGivenUp).toBe(true);
        },
        { interval: 1, timeout: 10_000 },
      );
    await lookIsDone();
    for (let passed = 0; passed < PAUSE_MS && !scripted.isGivenUp; passed += STEP_MS) {
      await during(passed);
      await timers.advance(STEP_MS);
      await lookIsDone();
    }
  };
}

/** Reminders in place of the follow-ups that wait, each to a broker of its own. Gives them in order. */
export async function writeReminders(
  scripted: ScriptedUpstream,
  count: number,
): Promise<readonly WaitingLetter[]> {
  scripted.edit((state) => {
    const [answer] = state.mail;
    const request = state.requests[String(answer?.['ref'])];
    state.mail = Array.from({ length: count }, (_, at) => {
      const ref = asRequestRef(`req-${(at + 0x1000).toString(16).padStart(8, '0')}`);
      const broker = `me-reminded-${String(at + 1)}`;
      state.brokers[broker] = {
        ...state.brokers[String(request?.['broker'])],
        email: `privacy@reminded-${String(at + 1)}.example.org`,
      };
      state.requests[ref] = {
        ...structuredClone(request),
        ref,
        broker,
        state: 'sent',
        reminded: 1_801_098_900,
      };
      return { ...answer, ref, label: 'reminder' };
    });
  });
  const { waiting } = await recordOf(scripted);
  return waiting.filter(({ followUp }) => followUp === 'reminder');
}
