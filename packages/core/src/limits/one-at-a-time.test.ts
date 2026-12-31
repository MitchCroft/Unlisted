import { describe, expect, it } from 'vitest';
import { OneAtATime } from './one-at-a-time.js';

/** Something that goes on until it is told to end. */
function held() {
  let end: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => (end = resolve));
  return { ended, end };
}
const settle = async (): Promise<void> => {
  for (let count = 0; count < 20; count += 1) await Promise.resolve();
};

describe('[abuse-limits] one at a time for each key', () => {
  it('does what comes for one key in order, also after a failure, and the others at once', async () => {
    const turns = new OneAtATime<string>();
    const begun: string[] = [];
    const first = held();
    const one = turns.run('ann', async () => {
      begun.push('one');
      await first.ended;
      throw new Error('made-up');
    });
    const two = turns.run('ann', () => {
      begun.push('two');
      return Promise.resolve(2);
    });
    expect(await turns.run('ben', () => Promise.resolve('ben'))).toBe('ben');
    await settle();
    expect(begun).toEqual(['one']);
    first.end();
    await expect(one).rejects.toThrow('made-up');
    expect(await two).toBe(2);
    expect(turns.size).toBe(0);
  });
});
