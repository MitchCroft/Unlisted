import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { runInstallCommand } from './command.js';
import { buildWheel } from './synthetic-wheel.test-helper.js';
import { parseUpstreamLock, pipRequirement } from './upstream-lock.js';

const OLD = '1.0.0.post202601010000';
const NEW = '1.0.0.post202601020000';
const pinned = buildWheel(OLD);
const wheels: Readonly<Record<string, Buffer>> = {
  'pinned.whl': pinned,
  'new.whl': buildWheel(NEW, { 'fuck_data_brokers/data/brokers.json': '[]' }),
};
const lock = parseUpstreamLock({
  package: 'fuck-data-brokers',
  version: OLD,
  wheel: {
    filename: `fuck_data_brokers-${OLD}-py3-none-any.whl`,
    sha256: createHash('sha256').update(pinned).digest('hex'),
  },
});

function run(...args: string[]): string {
  return runInstallCommand(args, {
    lock,
    readFile: (path) => wheels[path] ?? Buffer.alloc(0),
  });
}

describe('[upstream-upgrade] install command', () => {
  it('prints how a candidate wheel differs from the pinned one', () => {
    expect(JSON.parse(run('classify', 'pinned.whl', 'new.whl'))).toMatchObject({
      kind: 'data-only',
      from: OLD,
      to: NEW,
    });
  });

  it('refuses to compare against a wheel that is not the pinned one', () => {
    expect(() => run('classify', 'new.whl', 'pinned.whl')).toThrow(/upstream\.lock\.json/);
  });

  it('prints the requirement for pip', () => {
    expect(run('requirement')).toBe(pipRequirement(lock));
  });

  it.each([[[]], [['classify', 'pinned.whl']], [['other']]])('explains itself for %j', (args) => {
    expect(() => run(...args)).toThrow(/^Usage: /);
  });
});
