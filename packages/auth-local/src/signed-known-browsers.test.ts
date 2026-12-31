import { createHmac, hkdfSync } from 'node:crypto';
import { KNOWN_BROWSER_MS, Secret, type KnownBrowsers } from '@unlisted/core';
import { FakeClock, FakeKnownBrowsers } from '@unlisted/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { SignedKnownBrowsers } from './signed-known-browsers.js';

const KEY = Buffer.alloc(32, 7);
const ANN = 'ann@example.org';

const kinds: readonly (readonly [string, (clock: FakeClock) => KnownBrowsers])[] = [
  ['the real one', (clock) => new SignedKnownBrowsers(KEY, clock)],
  ['the fake', (clock) => new FakeKnownBrowsers(clock)],
];

describe.each(kinds)('[sign-in-limits] the mark of a known browser, %s', (_, make) => {
  let clock: FakeClock;
  let browsers: KnownBrowsers;
  beforeEach(() => {
    clock = new FakeClock();
    browsers = make(clock);
  });

  it('is known again for the same address, always with the same number', () => {
    const mark = browsers.mark(ANN);
    const number = browsers.numberOf(mark, ANN);
    expect(number).toBeTruthy();
    clock.advanceMs(KNOWN_BROWSER_MS - 1);
    expect(browsers.numberOf(new Secret(mark.reveal()), ANN)).toBe(number);
  });

  it('is another one each time, with a number of its own', () => {
    const marks = [browsers.mark(ANN), browsers.mark(ANN)];
    expect(new Set(marks.map((mark) => mark.reveal())).size).toBe(2);
    expect(new Set(marks.map((mark) => browsers.numberOf(mark, ANN))).size).toBe(2);
  });

  it('is not known for another address, or for none', () => {
    const mark = browsers.mark(ANN);
    for (const other of ['ben@example.org', '', `${ANN} `]) {
      expect(browsers.numberOf(mark, other)).toBeUndefined();
    }
  });

  it('is not known any more after 90 days', () => {
    const mark = browsers.mark(ANN);
    clock.advanceMs(90 * 24 * 60 * 60_000);
    expect(browsers.numberOf(mark, ANN)).toBeUndefined();
  });

  it('is not known while the clock is before the time at which it was made', () => {
    clock.advanceMs(KNOWN_BROWSER_MS);
    const mark = browsers.mark(ANN);
    clock.advanceMs(-KNOWN_BROWSER_MS);
    expect(browsers.numberOf(mark, ANN)).toBeUndefined();
  });

  it('can stand in a cookie as it is', () => {
    expect(browsers.mark(ANN).reveal()).toMatch(/^[\w.-]{1,200}$/);
  });

  it.each(['x', '.', '..', '...', 'v1', 'v1...', ' ', '\u0000', 'é', 'x'.repeat(100_000)])(
    'is not %j',
    (text) => {
      expect(browsers.numberOf(new Secret(text), ANN)).toBeUndefined();
    },
  );
});

describe('[sign-in-limits] the signature of the mark', () => {
  const clock = new FakeClock();
  const browsers = new SignedKnownBrowsers(KEY, clock);
  const mark = browsers.mark(ANN).reveal();

  it('holds after a restart, and not with another SECRET_KEY', () => {
    expect(new SignedKnownBrowsers(KEY, clock).numberOf(new Secret(mark), ANN)).toBeTruthy();
    const other = new SignedKnownBrowsers(Buffer.alloc(32, 8), clock);
    expect(other.numberOf(new Secret(mark), ANN)).toBeUndefined();
  });

  it('notices each change, also one of the time or of the number alone', () => {
    for (let place = 0; place < mark.length; place += 1) {
      const letter = mark[place] === '1' ? '2' : '1';
      const changed = `${mark.slice(0, place)}${letter}${mark.slice(place + 1)}`;
      expect(browsers.numberOf(new Secret(changed), ANN), changed).toBeUndefined();
    }
    for (const changed of [`${mark}A`, mark.slice(0, -1), ` ${mark}`, `${mark}.x`, `${mark}=`]) {
      expect(browsers.numberOf(new Secret(changed), ANN), changed).toBeUndefined();
    }
  });

  it('does not hold for parts that say the same when they are put together', () => {
    const [version = '', number = '', time = '', signature = ''] = mark.split('.');
    const moved = [version, `${number}${time.slice(0, 1)}`, time.slice(1), signature].join('.');
    expect(browsers.numberOf(new Secret(moved), ANN)).toBeUndefined();
  });

  it('has nothing of the address or of the key in it', () => {
    expect(mark).not.toContain('ann');
    for (const part of mark.split('.')) {
      const bytes = Buffer.from(part, 'base64url').toString('latin1');
      expect(bytes).not.toMatch(/ann|example/);
    }
    expect(mark).not.toContain(KEY.toString('base64url').slice(0, 20));
  });

  it('is made with a key of its own, and not with SECRET_KEY itself, which other things use too', () => {
    const [version = '', number = '', time = '', signature] = mark.split('.');
    const signedWith = (key: Buffer) =>
      createHmac('sha256', key)
        .update(JSON.stringify([version, number, time, ANN]))
        .digest('base64url');
    expect(signature).not.toBe(signedWith(KEY));
    // To see that this signs as the app does. Another key would forget all known browsers.
    const own = Buffer.from(hkdfSync('sha256', KEY, '', 'unlisted known browser v1', 32));
    expect(signature).toBe(signedWith(own));
  });
});
