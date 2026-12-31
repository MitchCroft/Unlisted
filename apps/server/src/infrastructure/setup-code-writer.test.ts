import { Secret } from '@unlisted/core';
import { FakeClock } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { setupCodeWriter } from './setup-code-writer.js';

describe('[first-run] the line with the code for the first admin', () => {
  it('is one entry in the form of the log, with the code in a field of its own', () => {
    const lines: string[] = [];
    const clock = new FakeClock(new Date('2026-12-31T01:02:03Z'));
    setupCodeWriter(clock, (line) => lines.push(line))(new Secret('made-up-code'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('\n');
    const { message, ...rest } = JSON.parse(lines[0] ?? '') as Record<string, unknown>;
    expect(rest).toEqual({
      time: '2026-12-31T01:02:03.000Z',
      level: 'info',
      setupCode: 'made-up-code',
    });
    expect(message).toMatch(/enter this code .* works once/);
  });
});
