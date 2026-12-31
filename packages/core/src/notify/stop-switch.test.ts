import { describe, expect, it } from 'vitest';
import { StopSwitch } from './stop-switch.js';

describe('[notify-failure] a stop switch', () => {
  it('tells everybody who still listens, once', () => {
    const stop = new StopSwitch();
    const told: string[] = [];
    const left = (): void => void told.push('left');
    stop.addEventListener('abort', () => void told.push('one'));
    stop.addEventListener('abort', left);
    stop.addEventListener('abort', () => void told.push('two'));
    stop.removeEventListener('abort', left);
    expect(stop.aborted).toBe(false);
    stop.pull();
    stop.pull();
    expect(stop.aborted).toBe(true);
    expect(told).toEqual(['one', 'two']);
  });
});
