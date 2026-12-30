import { FakeClock } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { ConsoleLogger, type LogLevel } from './console-logger.js';

const NOW = '2026-12-30T01:02:03.004Z';
const clockAt = (time: string): FakeClock => new FakeClock(new Date(time));

/** A logger, and what it has written. */
function setup(level: LogLevel = 'info', clock: { now: () => Date } = clockAt(NOW)) {
  const lines: string[] = [];
  const logger = new ConsoleLogger(level, clock, (line) => lines.push(line));
  return { logger, entries: () => lines.map((line) => JSON.parse(line) as unknown) };
}

describe('[configuration] ConsoleLogger', () => {
  const debug = { time: NOW, level: 'debug', message: 'one' };
  const info = { time: NOW, level: 'info', message: 'two', port: 3000 };
  const warn = { time: NOW, level: 'warn', message: 'three' };
  const error = { time: NOW, level: 'error', message: 'four', reason: 'made up' };

  it.each([
    { level: 'debug', written: [debug, info, warn, error] },
    { level: 'info', written: [info, warn, error] },
    { level: 'warn', written: [warn, error] },
    { level: 'error', written: [error] },
  ] as const)('at $level, writes that level and the more serious ones', ({ level, written }) => {
    const { logger, entries } = setup(level);
    logger.debug('one');
    logger.info('two', { port: 3000 });
    logger.warn('three');
    logger.error('four', { reason: 'made up' });
    expect(entries()).toEqual(written);
  });
});

describe('[logging] fields that cannot be written', () => {
  it.each([
    ['a very large number', { port: 3000, size: 1n }],
    [
      'something that fails when it is read',
      { port: 3000, size: { toJSON: () => expect.fail('x') } },
    ],
  ])('leave the entry there without them: %s', (_what, fields) => {
    const { logger, entries } = setup();
    logger.error('one', fields);
    expect(entries()).toEqual([{ time: NOW, level: 'error', message: 'one' }]);
  });
});

describe('[logging] the time of an entry', () => {
  it('comes from the clock, for each entry again, and stands first', () => {
    const clock = clockAt(NOW);
    const { logger, entries } = setup('info', clock);
    logger.info('one');
    clock.advanceMs(1_500);
    logger.info('two', { port: 3000 });
    expect(entries()).toEqual([
      { time: NOW, level: 'info', message: 'one' },
      { time: '2026-12-30T01:02:04.504Z', level: 'info', message: 'two', port: 3000 },
    ]);
    expect(Object.keys(entries()[1] as object)).toEqual(['time', 'level', 'message', 'port']);
  });

  it('is not replaced by a field of the same name, nor are the level and the message', () => {
    const { logger, entries } = setup();
    logger.warn('one', { time: 'never', level: 'none', message: 'other', port: 3000 });
    expect(entries()).toEqual([{ time: NOW, level: 'warn', message: 'one', port: 3000 }]);
  });

  it.each([
    ['fails', () => expect.fail('made-up failure')],
    ['gives no time', () => new Date(Number.NaN)],
  ])('is missing when the clock %s, and the entry is there', (_what, now) => {
    const { logger, entries } = setup('info', { now });
    logger.error('one', { port: 3000 });
    expect(entries()).toEqual([{ level: 'error', message: 'one', port: 3000 }]);
  });
});
