import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DamagedStateError } from './errors.js';
import { readSender } from './sender.js';

describe('[read-state-defensively] the address that letters go from', () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'unlisted-sender-'));
  });
  afterEach(() => {
    rmSync(home, { recursive: true });
  });

  const senderIn = (profile: unknown): Promise<string | undefined> => {
    writeFileSync(join(home, 'state.json'), JSON.stringify({ profile }));
    return readSender(home);
  };

  it("is the person's own", async () => {
    expect(await senderIn({ email: 'zoe@example.org', alias_domain: '' })).toBe('zoe@example.org');
  });

  it('is not one address when each company gets a letter from another one', async () => {
    const profile = { email: 'zoe@example.org', alias_domain: 'optout.example.org' };
    expect(await senderIn(profile)).toBeUndefined();
  });

  it.each([
    ['no profile', null],
    ['no address', { name: 'marker' }],
    ['an odd address', { email: ['marker'] }],
    ['an odd domain', { email: 'zoe@example.org', alias_domain: ['marker'] }],
  ])('is refused with %s, without quoting the record', async (_, profile) => {
    const error: unknown = await senderIn(profile).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(DamagedStateError);
    expect(String(error)).not.toContain('marker');
  });

  it('is refused without a record', async () => {
    await expect(readSender(home)).rejects.toBeInstanceOf(DamagedStateError);
  });
});
