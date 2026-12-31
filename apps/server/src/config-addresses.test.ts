import { isIP } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { parseAddress } from './config-addresses.js';

vi.mock('node:net', { spy: true });

describe('[abuse-limits] an address with very many percent signs', () => {
  const text = `192.0.2.1${'%'.repeat(100_000)}\n`;

  /** Time on the processor, so that a busy machine makes no difference. */
  function workMs(): number {
    const from = process.cpuUsage();
    parseAddress(text);
    const { user, system } = process.cpuUsage(from);
    return (user + system) / 1_000;
  }

  it('is refused without a noticeable wait', () => {
    expect(workMs()).toBeLessThan(500);
    expect(parseAddress(text)).toBeUndefined();
  });

  it('is not slow either if a later version of Node should take it for an address', () => {
    vi.mocked(isIP).mockReturnValueOnce(4);
    expect(workMs()).toBeLessThan(500);
  });
});
