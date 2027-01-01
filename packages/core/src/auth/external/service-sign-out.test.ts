import {
  FakeServiceAuthProvider,
  FakeTimers,
  FakeTokenGenerator,
  RecordingLogger,
} from '@unlisted/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { inspect } from 'node:util';
import { Secret } from '../../credentials/secret.js';
import { ServiceSignInError } from '../../ports/auth-provider.js';
import {
  LONGEST_PROOF,
  MOST_PROOFS,
  SIGN_OUT_WAIT_MS,
  ServiceSignOut,
} from './service-sign-out.js';

/** All data is synthetic. */
const DAY = 24 * 60 * 60_000;
const session = (name: string) => new Secret(`session-${name}`);
const proof = (name: string) => new Secret(`signed-${name}`);

describe('[oidc-sign-out] signing out at the service', () => {
  let provider: FakeServiceAuthProvider;
  let timers: FakeTimers;
  let logger: RecordingLogger;
  let signOut: ServiceSignOut;
  beforeEach(() => {
    provider = new FakeServiceAuthProvider();
    timers = new FakeTimers();
    logger = new RecordingLogger();
    const limits = { absoluteMs: 30 * DAY };
    signOut = new ServiceSignOut({
      ...{ provider, timers, logger, limits },
      tokens: new FakeTokenGenerator(),
    });
  });
  /** Which proof the service gets to see when this session signs out. */
  const shown = async (name: string): Promise<string | null> => {
    const address = await signOut.addressFor(session(name));
    return new URL(address?.redirectUrl ?? '').searchParams.get('proof');
  };

  it('shows the service the proof of this session, once', async () => {
    signOut.keep(session('ada'), proof('ada'));
    signOut.keep(session('ben'), proof('ben'));
    expect(await shown('ada')).toBe('signed-ada');
    expect(await shown('ada')).toBeNull();
    expect(await shown('ben')).toBe('signed-ben');
    expect(await shown('made-up')).toBeNull();
  });

  it('has none any more for a session that ended in another way', async () => {
    signOut.keep(session('ada'), proof('ada'));
    signOut.forget(session('ada'));
    expect(await shown('ada')).toBeNull();
  });

  it('goes without one that is too long for an address', async () => {
    signOut.keep(session('ada'), new Secret('x'.repeat(LONGEST_PROOF)));
    signOut.keep(session('ben'), new Secret('x'.repeat(LONGEST_PROOF + 1)));
    expect(await shown('ada')).toHaveLength(LONGEST_PROOF);
    expect(await shown('ben')).toBeNull();
  });

  it('keeps each for as long as a session can last, and only so many', async () => {
    signOut.keep(session('ada'), proof('ada'));
    await timers.advance(30 * DAY);
    signOut.keep(session('ben'), proof('ben'));
    expect(await shown('ada')).toBeNull();
    for (let number = 1; number < MOST_PROOFS; number += 1) {
      signOut.keep(session(String(number)), proof(String(number)));
    }
    signOut.keep(session('last'), proof('last'));
    expect(await shown('ben')).toBeNull();
    expect(await shown('1')).toBe('signed-1');
    expect(await shown('last')).toBe('signed-last');
  });

  it('has nothing of it in the object itself', () => {
    signOut.keep(session('ada'), proof('ada'));
    // What it was given is not its own, and the pretend generator remembers each session.
    const { parts: _parts, ...own } = signOut as unknown as Record<string, unknown>;
    for (const all of [inspect(own, { depth: Infinity }), inspect(signOut, { showHidden: true })]) {
      expect(all).not.toContain('signed-ada');
    }
  });

  it('waits for the service for a moment only', async () => {
    vi.spyOn(provider, 'signOutAddress').mockReturnValue(new Promise(() => undefined));
    let answer: unknown = 'waiting';
    void signOut.addressFor(session('ada')).then((address) => {
      answer = address;
    });
    await timers.advance(SIGN_OUT_WAIT_MS - 1);
    expect(answer).toBe('waiting');
    await timers.advance(1);
    expect(answer).toBeUndefined();
    expect(logger.entries).toMatchObject([
      { level: 'warn', fields: { problemCode: 'SIGNIN-07', problem: 'no-answer' } },
    ]);
  });

  it('leaves no timer behind', async () => {
    await signOut.addressFor(session('ada'));
    expect(timers.count).toBe(0);
  });

  it('never fails, and the log says once an hour what is wrong, without the proof', async () => {
    signOut.keep(session('ada'), proof('ada'));
    const asked = vi.spyOn(provider, 'signOutAddress');
    asked.mockRejectedValue(new ServiceSignInError('not-encrypted', 'OAUTH_HTTP'));
    for (const name of ['ada', 'ben']) {
      expect(await signOut.addressFor(session(name))).toBeUndefined();
    }
    expect(logger.entries).toMatchObject([
      {
        level: 'warn',
        fields: { problemCode: 'SIGNIN-08', problem: 'not-encrypted', code: 'OAUTH_HTTP' },
      },
    ]);
    asked.mockRejectedValue(new TypeError('marker'));
    expect(await signOut.addressFor(session('ada'))).toBeUndefined();
    expect(logger.entries[1]).toMatchObject({
      level: 'error',
      fields: { problemCode: 'APP-01', error: 'TypeError' },
    });
    expect(logger.contains('marker')).toBe(false);
    expect(logger.contains('signed-ada')).toBe(false);
  });

  it('says in the log that the service names no address', async () => {
    vi.spyOn(provider, 'signOutAddress').mockResolvedValue(undefined);
    for (const name of ['ada', 'ben']) {
      expect(await signOut.addressFor(session(name))).toBeUndefined();
    }
    expect(logger.entries).toMatchObject([
      { level: 'info', message: expect.stringContaining('names no address') as unknown },
    ]);
  });
});
