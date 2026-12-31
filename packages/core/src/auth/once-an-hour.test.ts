import { FakeTimers } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { OnceAnHour } from './once-an-hour.js';

describe('[logging] what strangers can bring about', () => {
  it('is done once, and again after an hour', async () => {
    const timers = new FakeTimers();
    const once = new OnceAnHour(timers);
    let count = 0;
    const work = (): void => {
      count += 1;
    };
    for (let index = 0; index < 5; index += 1) once.run(work);
    expect(count).toBe(1);
    await timers.advance(60 * 60_000 - 1);
    once.run(work);
    expect(count).toBe(1);
    await timers.advance(1);
    once.run(work);
    once.run(work);
    expect(count).toBe(2);
  });
});
