import { FakeServiceAuthProvider, FakeTimers, RecordingLogger } from '@unlisted/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Secret } from '../../credentials/secret.js';
import { ServiceSignInError } from '../../ports/auth-provider.js';
import { SIGN_OUT_WAIT_MS, ServiceSignOut } from './service-sign-out.js';

/** All data is synthetic. */
const session = (name: string) => new Secret(`session-${name}`);

describe('[oidc-sign-out] signing out at the service', () => {
  let provider: FakeServiceAuthProvider;
  let timers: FakeTimers;
  let logger: RecordingLogger;
  /** By the token of the session. */
  let proofs: Map<string, Secret>;
  let signOut: ServiceSignOut;
  beforeEach(() => {
    provider = new FakeServiceAuthProvider();
    timers = new FakeTimers();
    logger = new RecordingLogger();
    proofs = new Map();
    const take = (token: Secret): Secret | undefined => {
      const proof = proofs.get(token.reveal());
      proofs.delete(token.reveal());
      return proof;
    };
    signOut = new ServiceSignOut({ provider, timers, logger, proofs: { take } });
  });
  /** Which proof the service gets to see when this session signs out. */
  const shown = async (name: string): Promise<string | null> => {
    const address = await signOut.addressFor(session(name));
    return new URL(address?.redirectUrl ?? '').searchParams.get('proof');
  };

  it('shows the service the proof of this session, once', async () => {
    proofs
      .set('session-ada', new Secret('signed-ada'))
      .set('session-ben', new Secret('signed-ben'));
    expect(await shown('ada')).toBe('signed-ada');
    expect(await shown('ada')).toBeNull();
    expect(await shown('ben')).toBe('signed-ben');
    expect(await shown('made-up')).toBeNull();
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
    proofs.set('session-ada', new Secret('signed-ada'));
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
