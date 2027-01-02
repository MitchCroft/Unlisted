import { FakeTimers, FakeTokenGenerator, RecordingLogger } from '@unlisted/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { inspect } from 'node:util';
import { Secret } from '../../credentials/secret.js';
import { asAccountId, type AccountId } from '../../ids.js';
import { MOST_SESSIONS } from '../../ports/session-repository.js';
import { LONGEST_PROOF, LOOK_EVERY_MS, MOST_PROOFS, SignOutProofs } from './sign-out-proofs.js';

/** All data is synthetic. */
const ADA = asAccountId('5d0f3c1e-2b7a-4e96-8c41-a9b8c7d6e5f4');
const BEN = asAccountId('6e1f4d2f-3c8b-4fa7-9d52-bac9d8e7f605');
const accountNumber = (number: number): AccountId =>
  asAccountId(`5d0f3c1e-2b7a-4e96-8c41-${String(number).padStart(12, '0')}`);
const session = (name: string) => new Secret(`session-${name}`);

describe('[oidc-sign-out] the proofs of those who are signed in through the service', () => {
  let timers: FakeTimers;
  let logger: RecordingLogger;
  let tokens: FakeTokenGenerator;
  let proofs: SignOutProofs;
  /** The names of the sessions that are open. */
  let open: Set<string>;
  const whichGoOn = vi.fn<(hashes: readonly string[]) => Promise<ReadonlySet<string>>>();

  beforeEach(() => {
    [timers, logger, tokens, open] = [
      new FakeTimers(),
      new RecordingLogger(),
      new FakeTokenGenerator(),
      new Set(),
    ];
    whichGoOn.mockReset().mockImplementation((hashes) => {
      const now = new Set([...open].map((name) => tokens.hashOf(session(name))));
      return Promise.resolve(new Set(hashes.filter((each) => now.has(each))));
    });
    proofs = new SignOutProofs({ sessions: { whichGoOn }, tokens, timers, logger });
  });
  const begins = async (name: string, accountId = ADA): Promise<void> => {
    open.add(name);
    await proofs.keep(session(name), accountId, new Secret(`proof-${name}`));
  };
  const taken = (name: string): string | undefined => proofs.take(session(name))?.reveal();

  it('gives the one of this session, once', async () => {
    await begins('ada');
    await begins('ben', BEN);
    expect([taken('ada'), taken('ada')]).toEqual(['proof-ada', undefined]);
    expect([taken('ben'), taken('made-up')]).toEqual(['proof-ben', undefined]);
  });

  it('forgets it within a minute after the session has ended, however it did', async () => {
    await begins('ada');
    await begins('other');
    await timers.advance(LOOK_EVERY_MS);
    expect(proofs.size).toBe(2);
    open.delete('ada');
    await timers.advance(LOOK_EVERY_MS);
    expect(proofs.size).toBe(1);
    expect([taken('ada'), taken('other')]).toEqual([undefined, 'proof-other']);
  });

  it('looks only while there is something to forget', async () => {
    expect(timers.count).toBe(0);
    await begins('ada');
    await begins('other');
    expect(timers.count).toBe(1);
    open.clear();
    await timers.advance(LOOK_EVERY_MS);
    expect([timers.count, whichGoOn.mock.calls.length]).toEqual([0, 1]);
    await begins('ada');
    await timers.advance(3 * LOOK_EVERY_MS);
    expect([timers.count, whichGoOn.mock.calls.length]).toEqual([1, 4]);
  });

  it('does not forget one that begins while it looks', async () => {
    await begins('ada');
    let answer: (found: ReadonlySet<string>) => void = () => undefined;
    whichGoOn.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    await timers.advance(LOOK_EVERY_MS);
    await begins('new');
    answer(new Set());
    await timers.advance(0);
    expect([taken('ada'), taken('new')]).toEqual([undefined, 'proof-new']);
  });

  it('keeps none that the login did not give, or that is too long for an address', async () => {
    await proofs.keep(session('none'), ADA, undefined);
    expect([proofs.size, timers.count]).toEqual([0, 0]);
    await proofs.keep(session('long'), ADA, new Secret('x'.repeat(LONGEST_PROOF)));
    await proofs.keep(session('longer'), ADA, new Secret('x'.repeat(LONGEST_PROOF + 1)));
    expect([taken('long')?.length, taken('longer')]).toEqual([LONGEST_PROOF, undefined]);
  });

  it('lets only those of the same account go when it has more than its sessions', async () => {
    await begins('ben', BEN);
    for (let number = 1; number <= MOST_SESSIONS; number += 1) await begins(String(number));
    expect(whichGoOn).not.toHaveBeenCalled();
    // The database has ended the one that was not used for the longest time, which is not the oldest one.
    open.delete('7');
    await begins('more');
    expect(proofs.size).toBe(MOST_SESSIONS + 1);
    expect([taken('7'), taken('1'), taken('more'), taken('ben')]).toEqual([
      ...[undefined, 'proof-1', 'proof-more', 'proof-ben'],
    ]);
  });

  it('has no more for an account also while the database does not answer', async () => {
    await begins('ben', BEN);
    whichGoOn.mockRejectedValue(new Error('made-up'));
    for (let number = 1; number <= 3 * MOST_SESSIONS; number += 1) await begins(String(number));
    expect(proofs.size).toBe(MOST_SESSIONS + 1);
    expect([taken('1'), taken(String(3 * MOST_SESSIONS)), taken('ben')]).toEqual([
      ...[undefined, `proof-${String(3 * MOST_SESSIONS)}`, 'proof-ben'],
    ]);
  });

  it('never lets one of somebody else go when it is full', async () => {
    for (let number = 1; number <= MOST_PROOFS; number += 1) {
      await begins(String(number), accountNumber(number));
    }
    await begins('late', ADA);
    expect(proofs.size).toBe(MOST_PROOFS);
    expect(taken('late')).toBeUndefined();
    // Somebody who has one already gets the new one in its place.
    await begins('again', accountNumber(1));
    expect(proofs.size).toBe(MOST_PROOFS);
    expect([taken('1'), taken('2'), taken('again')]).toEqual([undefined, 'proof-2', 'proof-again']);
    await begins('now', ADA);
    expect(taken('now')).toBe('proof-now');
  });

  it('goes on when it could not look, and the log says so once an hour', async () => {
    await begins('ada');
    whichGoOn.mockRejectedValue(new Error('marker'));
    await timers.advance(5 * LOOK_EVERY_MS);
    expect(logger.entries).toMatchObject([{ level: 'error', fields: { problemCode: 'APP-01' } }]);
    expect(logger.contains('marker')).toBe(false);
    expect(logger.contains('proof-ada')).toBe(false);
    whichGoOn.mockResolvedValue(new Set());
    await timers.advance(LOOK_EVERY_MS);
    expect(proofs.size).toBe(0);
  });

  it('asks nothing any more after a stop, which waits for the last question', async () => {
    await begins('ada');
    let fail: (error: Error) => void = () => undefined;
    whichGoOn.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    await timers.advance(LOOK_EVERY_MS);
    let isOver = false;
    const stopped = proofs.stop().then(() => {
      isOver = true;
    });
    await timers.advance(0);
    expect([isOver, proofs.size]).toEqual([false, 0]);
    fail(new Error('The database is closed'));
    await stopped;
    await begins('late');
    await timers.advance(2 * LOOK_EVERY_MS);
    expect([proofs.size, timers.count, whichGoOn.mock.calls.length]).toEqual([0, 0, 1]);
    expect(logger.entries).toEqual([]);
  });

  it('has nothing of them in the object itself', async () => {
    await begins('ada');
    // What it was given is not its own, and the pretend generator remembers each session.
    const { parts: _parts, ...own } = proofs as unknown as Record<string, unknown>;
    for (const all of [inspect(own, { depth: Infinity }), inspect(proofs, { showHidden: true })]) {
      expect(all).not.toContain('proof-ada');
    }
  });
});
