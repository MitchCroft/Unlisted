import { inspect } from 'node:util';
import { FakeTimers } from '@unlisted/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { Secret } from '../../credentials/secret.js';
import { MOST_KEPT } from '../../limits/allowance.js';
import { SERVICE_LOGIN_MS } from '../../ports/auth-provider.js';
import { ForAWhile } from './for-a-while.js';

describe('[account-link] what the app remembers about a browser for a while', () => {
  let timers: FakeTimers;
  let kept: ForAWhile<string>;
  const key = new Secret('key-1');
  beforeEach(() => {
    timers = new FakeTimers();
    kept = new ForAWhile(timers);
  });

  it('is gone after 15 minutes by itself, because a refresh token can be in it', async () => {
    kept.keep(key, 'first');
    await timers.advance(SERVICE_LOGIN_MS - 1);
    kept.keep(new Secret('key-2'), 'second');
    expect([kept.find(key), kept.size]).toEqual(['first', 2]);
    await timers.advance(1);
    expect([kept.find(key), kept.size]).toEqual([undefined, 1]);
    await timers.advance(SERVICE_LOGIN_MS);
    expect([kept.size, timers.count]).toEqual([0, 0]);
  });

  it('is gone at once when it was used, and leaves no timer behind', () => {
    kept.keep(key, 'first');
    kept.forget(key);
    expect([kept.find(key), kept.size, timers.count]).toEqual([undefined, 0, 0]);
  });

  it('stays for its whole time when the same key comes again', async () => {
    kept.keep(key, 'first');
    await timers.advance(SERVICE_LOGIN_MS - 1);
    kept.keep(key, 'second');
    await timers.advance(SERVICE_LOGIN_MS - 1);
    expect(kept.find(key)).toBe('second');
  });

  it('does not grow without end: the oldest one goes', () => {
    for (let index = 0; index <= MOST_KEPT; index += 1) {
      kept.keep(new Secret(`key-${String(index)}`), String(index));
    }
    expect([kept.size, timers.count]).toEqual([MOST_KEPT, MOST_KEPT]);
    expect(kept.find(new Secret('key-0'))).toBeUndefined();
    expect(kept.find(key)).toBe('1');
  });

  it('shows neither the keys nor what it keeps when it is printed', () => {
    kept.keep(key, 'marker');
    expect(inspect(kept, { depth: Infinity, showHidden: true })).not.toMatch(/key-1|marker/);
  });
});
