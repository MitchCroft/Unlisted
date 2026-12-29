import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DamagedStateError } from './errors.js';
import { fixtureHome, fixtureNames, fixtureText } from './fixtures.test-helper.js';
import { parseUpstreamState } from './parse-state.js';
import { readUpstreamState } from './read-state.js';

describe('[read-state-defensively] readUpstreamState', () => {
  let home: string;
  let file: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'unlisted-state-'));
    file = join(home, 'state.json');
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  it.each(fixtureNames())('reads %s and leaves the folder exactly as it was', async (name) => {
    copyFileSync(join(fixtureHome(name), 'state.json'), file);
    const contents = readFileSync(file);
    const { ino, mode, mtimeMs, ctimeMs } = statSync(file);

    const view = await readUpstreamState(home);

    expect(view.requests.length).toBeGreaterThan(0);
    expect(view).toEqual(parseUpstreamState(fixtureText(name)));
    expect(readFileSync(file).equals(contents)).toBe(true);
    expect(statSync(file)).toMatchObject({ ino, mode, mtimeMs, ctimeMs });
    expect(readdirSync(home)).toEqual(['state.json']);
  });

  it('treats a missing file as a person with no requests yet, and does not create it', async () => {
    expect(await readUpstreamState(home)).toEqual({ requests: [], queuedMail: [] });
    expect(readdirSync(home)).toEqual([]);
  });

  it('refuses a damaged file and leaves it for the person to recover', async () => {
    writeFileSync(file, '{"requests": {');

    await expect(readUpstreamState(home)).rejects.toThrow(DamagedStateError);
    expect(readFileSync(file, 'utf8')).toBe('{"requests": {');
  });

  it('refuses a file that is not valid UTF-8 instead of replacing the bad bytes', async () => {
    writeFileSync(file, Buffer.from('{"profile": {"name": "Example Pers\xf8n"}}', 'latin1'));

    await expect(readUpstreamState(home)).rejects.toThrow(DamagedStateError);
  });

  it('reports any other read failure instead of showing an empty state', async () => {
    mkdirSync(file);

    await expect(readUpstreamState(home)).rejects.toThrow('EISDIR');
  });
});
