import { FakeTimers } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { LINK_LIMITS, LinkLimits } from './link-limits.js';

const MINUTE = 60_000;
const visitor = (number: number): string => `192.0.${String(number >> 8)}.${String(number & 255)}`;

function setup() {
  const timers = new FakeTimers();
  return { timers, limits: new LinkLimits(timers) };
}

describe('[abuse-limits] tokens that do not work', () => {
  it('are taken 10 times from one visitor, and then once a minute', async () => {
    const { timers, limits } = setup();
    for (let count = 0; count < 10; count += 1) {
      expect(limits.tryToken(visitor(1))).toMatchObject({ ok: true });
    }
    expect(limits.tryToken(visitor(1))).toEqual({ ok: false, reason: 'wait', seconds: 60 });
    // Somebody else has nothing to do with it.
    expect(limits.tryToken(visitor(2)).ok).toBe(true);
    await timers.advance(MINUTE);
    expect(limits.tryToken(visitor(1)).ok).toBe(true);
    expect(limits.tryToken(visitor(1)).ok).toBe(false);
  });

  it('do not count when they were given back', () => {
    const { limits } = setup();
    for (let count = 0; count < 50; count += 1) {
      const attempt = limits.tryToken(visitor(1));
      if (!attempt.ok) throw new Error('Expected a try');
      attempt.giveBack();
    }
  });
});

describe('[abuse-limits] asking for a link with an address', () => {
  it('sends 3 an hour for one address, whoever asks, and says nothing about it', async () => {
    const { timers, limits } = setup();
    for (let count = 0; count < 3; count += 1) {
      expect(limits.mayAsk('ann@example.org', visitor(count))).toEqual({ ok: true, sends: true });
    }
    // However it is written.
    expect(limits.mayAsk(' ANN@example.org', visitor(9))).toEqual({ ok: true, sends: false });
    await timers.advance(59 * MINUTE);
    expect(limits.mayAsk('ann@example.org', visitor(10))).toEqual({ ok: true, sends: false });
    await timers.advance(MINUTE);
    expect(limits.mayAsk('ann@example.org', visitor(11))).toEqual({ ok: true, sends: true });
  });

  it('is allowed 5 times for one visitor, and then once every 3 minutes', async () => {
    const { timers, limits } = setup();
    for (let count = 0; count < 5; count += 1) {
      expect(limits.mayAsk(`${String(count)}@example.org`, visitor(1)).ok).toBe(true);
    }
    const sixth = limits.mayAsk('six@example.org', visitor(1));
    expect(sixth).toEqual({ ok: false, reason: 'wait', seconds: 180 });
    await timers.advance(3 * MINUTE);
    expect(limits.mayAsk('six@example.org', visitor(1)).ok).toBe(true);
    expect(limits.mayAsk('six@example.org', visitor(1)).ok).toBe(false);
  });

  it('sends 60 an hour together, and tells everybody the same after that', async () => {
    const { timers, limits } = setup();
    for (let count = 0; count < LINK_LIMITS.together; count += 1) {
      const answer = limits.mayAsk(`${String(count)}@example.org`, visitor(count));
      expect(answer).toEqual({ ok: true, sends: true });
    }
    for (const typed of ['0@example.org', 'new@example.org', 'no address']) {
      expect(limits.mayAsk(typed, visitor(200))).toEqual({
        ok: false,
        reason: 'wait',
        seconds: 3600,
      });
    }
    await timers.advance(60 * MINUTE);
    expect(limits.mayAsk('new@example.org', visitor(200))).toEqual({ ok: true, sends: true });
  });

  it('uses up nothing that others need when nothing would be sent', () => {
    const { limits } = setup();
    for (let count = 0; count < 200; count += 1) {
      limits.mayAsk(count % 2 === 0 ? 'no address' : 'ann@example.org', visitor(count));
    }
    expect(limits.mayAsk('ben@example.org', visitor(500))).toEqual({ ok: true, sends: true });
  });
});
