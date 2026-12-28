import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const key = Buffer.alloc(32, 7).toString('base64');
const base = { BASE_URL: 'https://unlisted.example.org', DATA_ROOT: '/data' };

describe('[configuration] loadConfig', () => {
  it('reads a secret from the environment', () => {
    const config = loadConfig({ ...base, SECRET_KEY: key });
    expect(config.masterKey.length).toBe(32);
    expect(config.port).toBe(3000);
  });

  it('reads a secret from a file named by SECRET_KEY_FILE', () => {
    const config = loadConfig({ ...base, SECRET_KEY_FILE: '/run/secrets/key' }, (path) => {
      expect(path).toBe('/run/secrets/key');
      return `${key}\n`;
    });
    expect(config.masterKey.length).toBe(32);
  });

  it('refuses a missing key', () => {
    expect(() => loadConfig(base)).toThrow(/SECRET_KEY/);
  });

  it('refuses a key of the wrong length', () => {
    expect(() => loadConfig({ ...base, SECRET_KEY: Buffer.alloc(8).toString('base64') })).toThrow(
      /32 bytes/,
    );
  });

  it('refuses missing required settings', () => {
    expect(() => loadConfig({ SECRET_KEY: key })).toThrow(/BASE_URL/);
  });

  it('refuses an unknown log level', () => {
    expect(() => loadConfig({ ...base, SECRET_KEY: key, LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/);
  });
});
