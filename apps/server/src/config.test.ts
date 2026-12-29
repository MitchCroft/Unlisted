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

  const databaseSettings = { ...base, SECRET_KEY: key };
  const databaseUrl = 'postgres://app:made-up@db.example.org/unlisted';

  it('reads the database address from the environment', () => {
    const config = loadConfig({ ...databaseSettings, DATABASE_URL: databaseUrl });
    expect(config.databaseUrl).toBe(databaseUrl);
  });

  it('uses a SQLite file when no database address is set', () => {
    expect(loadConfig(databaseSettings).databaseUrl).toBe('sqlite:./data/unlisted.db');
  });

  it.each([undefined, ''])(
    'reads the database address from a file named by DATABASE_URL_FILE when DATABASE_URL is %j',
    (direct) => {
      const env = {
        ...databaseSettings,
        DATABASE_URL: direct,
        DATABASE_URL_FILE: '/run/secrets/database',
      };
      const config = loadConfig(env, (path) => {
        expect(path).toBe('/run/secrets/database');
        return `${databaseUrl}\n`;
      });
      expect(config.databaseUrl).toBe(databaseUrl);
    },
  );

  it('prefers DATABASE_URL to DATABASE_URL_FILE, as for the key', () => {
    const env = { ...databaseSettings, DATABASE_URL: databaseUrl, DATABASE_URL_FILE: '/unused' };
    expect(loadConfig(env, () => 'sqlite:other.db').databaseUrl).toBe(databaseUrl);
  });

  it('does not fall back to a new SQLite file when the address is set but empty', () => {
    // Opening the database then fails and says what the setting must be.
    const env = { ...databaseSettings, DATABASE_URL_FILE: '/run/secrets/database' };
    expect(loadConfig(env, () => '\n').databaseUrl).toBe('');
    expect(loadConfig({ ...databaseSettings, DATABASE_URL: '' }).databaseUrl).toBe('');
  });

  it.each(['SECRET_KEY', 'DATABASE_URL'])(
    'names the setting, but not the path, when the file for %s cannot be read',
    (name) => {
      const env = { ...databaseSettings, [name]: undefined, [`${name}_FILE`]: '/no/such/secret' };
      let error: unknown;
      try {
        loadConfig(env);
      } catch (caught) {
        error = caught;
      }
      expect(error).toEqual(new Error(`The file named by ${name}_FILE cannot be read (ENOENT)`));
      expect((error as Error).cause).toBeUndefined();
    },
  );
});
