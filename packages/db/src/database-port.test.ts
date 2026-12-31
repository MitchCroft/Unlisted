import { afterEach, describe, expect, it, vi } from 'vitest';
import { databasePort } from './database-port.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

/** A job may not connect to it, so it has to be the one that the driver uses. */
describe('[isolation-rule-5] the port of the database', () => {
  it.each([
    ['postgres://app@db.example.org/x', 5432],
    ['postgresql://app@db.example.org/x', 5432],
    ['postgres://app:made-up@db.example.org:6543/x', 6543],
    ['postgres://app@db.example.org/x?port=6544', 6544],
    ['postgres://app@db.example.org:6543/x?port=6544', 6544],
    ['postgres://app@[::1]:6545/x', 6545],
    // Postgres mostly listens on the port with the same number too.
    ['postgres:///x?host=/run/postgresql&port=6546', 6546],
  ])('is read from %s as the driver reads it', (url, port) => {
    vi.stubEnv('PGPORT', undefined);
    expect(databasePort(url)).toBe(port);
  });

  it('can come from the variable that the driver looks at', () => {
    vi.stubEnv('PGPORT', '6547');
    expect(databasePort('postgres://app@db.example.org/x')).toBe(6547);
  });

  it.each(['sqlite:./data/unlisted.db', 'sqlite::memory:', 'sqlite:///data/unlisted.db'])(
    'is none for %s',
    (url) => {
      expect(databasePort(url)).toBeUndefined();
    },
  );
});
