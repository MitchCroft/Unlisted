import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConsoleLogger, type LogLevel } from './console-logger.js';

afterEach(() => {
  vi.restoreAllMocks();
});

/** The lines written when something is logged once at every level. */
function linesAt(level: LogLevel): unknown[] {
  const print = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const logger = new ConsoleLogger(level);
  logger.debug('one');
  logger.info('two', { port: 3000 });
  logger.warn('three');
  logger.error('four', { reason: 'made up' });
  return print.mock.calls.map(([line]) => JSON.parse(String(line)) as unknown);
}

describe('[configuration] ConsoleLogger', () => {
  const debug = { level: 'debug', message: 'one' };
  const info = { level: 'info', message: 'two', port: 3000 };
  const warn = { level: 'warn', message: 'three' };
  const error = { level: 'error', message: 'four', reason: 'made up' };

  it.each([
    { level: 'debug', written: [debug, info, warn, error] },
    { level: 'info', written: [info, warn, error] },
    { level: 'warn', written: [warn, error] },
    { level: 'error', written: [error] },
  ] as const)('at $level, writes that level and the more serious ones', ({ level, written }) => {
    expect(linesAt(level)).toEqual(written);
  });
});
