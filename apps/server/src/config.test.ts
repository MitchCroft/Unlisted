import { ProblemError } from '@unlisted/core';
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

  // A compose file passes on a variable that has no value as an empty one.
  it.each([undefined, '', '   ', '\n'])('logs from info on when LOG_LEVEL is %j', (level) => {
    expect(loadConfig({ ...base, SECRET_KEY: key, LOG_LEVEL: level }).logLevel).toBe('info');
  });

  it.each(['debug', 'info', 'warn', 'error'])('takes the log level %s', (level) => {
    expect(loadConfig({ ...base, SECRET_KEY: key, LOG_LEVEL: level }).logLevel).toBe(level);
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
      expect(error).toEqual(
        new ProblemError('START-02', `The file named by ${name}_FILE cannot be read (ENOENT)`),
      );
      expect((error as Error).cause).toBeUndefined();
    },
  );
});

/** The error for a setting that must be refused. */
function refusal(env: Record<string, string>): Error {
  try {
    loadConfig({ ...base, SECRET_KEY: key, ...env });
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error('expected the setting to be refused');
}

const accepted = (env: Record<string, string>) => loadConfig({ ...base, SECRET_KEY: key, ...env });

/** Compared as a whole, so a refused value cannot be in the message. */
function expectRefused(env: Record<string, string>, message: string): void {
  const error = refusal(env);
  expect(error.message).toBe(message);
  expect(error.cause).toBeUndefined();
}

const notSet = ['', '   ', '\n'];

describe('[network-exposure] where the server listens', () => {
  it('is port 3000 of every interface when nothing is set', () => {
    expect(accepted({})).toMatchObject({ listenAddress: '0.0.0.0', port: 3000 });
  });

  it.each(notSet)('is the same when the settings are %j', (empty) => {
    const config = accepted({ LISTEN_ADDRESS: empty, PORT: empty });
    expect(config).toMatchObject({ listenAddress: '0.0.0.0', port: 3000 });
  });

  it.each(['127.0.0.1', '192.0.2.10', '::', '::1', '2001:db8::10', 'fe80::1%eth0'])(
    'can be the address %s',
    (address) => {
      expect(accepted({ LISTEN_ADDRESS: ` ${address} ` }).listenAddress).toBe(address);
    },
  );

  it.each(['1', '80', '8080', '65535'])('can be the port %s', (port) => {
    expect(accepted({ PORT: ` ${port} ` }).port).toBe(Number(port));
  });
});

describe('[deployment] a wrong value for where the server listens stops the start', () => {
  it.each([
    'localhost',
    'made-up-host',
    'eth0',
    '*',
    '0',
    '127.1',
    '2130706433',
    '0177.0.0.1',
    '256.0.0.1',
    '127.0.0.1:3000',
    '[::1]',
    '10.0.0.0/24',
    '127.0.0.1,::1',
    'http://127.0.0.1',
    // A compose file that lists its settings passes on the quotes in - LISTEN_ADDRESS="127.0.0.1"
    '"127.0.0.1"',
    "'127.0.0.1'",
  ])('with the address %j', (address) => {
    expectRefused(
      { LISTEN_ADDRESS: address },
      'LISTEN_ADDRESS must be the IP address of an interface, such as 127.0.0.1, or 0.0.0.0 for ' +
        'every interface. It takes no name, port, brackets or quotes',
    );
  });

  it.each([
    '0',
    '-1',
    '65536',
    '100000',
    '3000.5',
    '3000.0',
    '3e3',
    '0xbb8',
    '03000',
    '+3000',
    '3 000',
    'made-up',
    'NaN',
    'Infinity',
    '127.0.0.1:3000',
    '３０００',
    '"3000"',
  ])('with the port %j', (port) => {
    expectRefused({ PORT: port }, 'PORT must be a whole number from 1 to 65535, without quotes');
  });
});

describe('[deployment] BASE_URL is a host name of its own', () => {
  it.each([
    ['https://unlisted.example.org', 'https://unlisted.example.org'],
    ['https://unlisted.example.org/', 'https://unlisted.example.org'],
    [' https://unlisted.example.org\n', 'https://unlisted.example.org'],
    ['HTTPS://Unlisted.Example.ORG', 'https://unlisted.example.org'],
    ['https://unlisted.example.org:443', 'https://unlisted.example.org'],
    ['https://unlisted.example.org:8443/', 'https://unlisted.example.org:8443'],
    ['http://localhost:3000', 'http://localhost:3000'],
    ['http://192.0.2.10:3000', 'http://192.0.2.10:3000'],
    ['http://[2001:db8::10]:3000', 'http://[2001:db8::10]:3000'],
  ])('uses %j as %j', (written, used) => {
    expect(accepted({ BASE_URL: written }).baseUrl).toBe(used);
  });

  it.each([
    'https://unlisted.example.org/made-up',
    'https://unlisted.example.org/made-up/',
    'https://unlisted.example.org//',
    'https://unlisted.example.org/made-up/..',
    'https://unlisted.example.org/.',
    'https://unlisted.example.org\\made-up',
    'https://unlisted.example.org?made-up',
    'https://unlisted.example.org/?',
    'https://unlisted.example.org#made-up',
    'https://unlisted.example.org/#',
    'https://made-up@unlisted.example.org',
    'https://made-up:made-up@unlisted.example.org',
    'https://@unlisted.example.org',
    'https://unlisted.example.org https://made-up.example.org',
    'https://unlisted.exa\nmple.org',
    'https://unlisted.example.org:made-up',
    'https://unlisted.example.org:65536',
    'https://',
    'https:unlisted.example.org',
    'https:/unlisted.example.org',
    'unlisted.example.org',
    'unlisted.example.org:3000',
    '//unlisted.example.org',
    'ftp://unlisted.example.org',
    'javascript:made-up',
    '"https://unlisted.example.org"',
    '   ',
  ])('refuses %j', (written) => {
    expectRefused(
      { BASE_URL: written },
      'BASE_URL must be https:// or http:// with a host name and, if needed, a port, and nothing ' +
        'after that, such as https://unlisted.example.org, without quotes. The app needs a host ' +
        'name of its own, so it cannot be under a path',
    );
  });
});

describe('[abuse-limits] TRUSTED_PROXIES', () => {
  const trusted = (value: string) =>
    accepted({ TRUSTED_PROXIES: value }).trustedProxies.map((range) => range.text);

  it('is nobody when it is not set', () => {
    expect(accepted({}).trustedProxies).toEqual([]);
  });

  it.each(notSet)('is nobody when it is %j', (empty) => {
    expect(trusted(empty)).toEqual([]);
  });

  it.each([
    ['172.20.0.2,10.0.0.0/24,fd00:20::/64', ['172.20.0.2', '10.0.0.0/24', 'fd00:20::/64']],
    [' 172.20.0.2 ,\n 10.0.0.0/24 ', ['172.20.0.2', '10.0.0.0/24']],
    ['172.20.0.2/32', ['172.20.0.2']],
    ['FD00:0020:0:0::1', ['fd00:20::1']],
    ['fd00:20::1/128', ['fd00:20::1']],
    ['172.16.0.0/12,fc00::/7,fe80::/10', ['172.16.0.0/12', 'fc00::/7', 'fe80::/10']],
    // An IPv4 address inside an IPv6 one is that IPv4 address.
    ['::ffff:172.20.0.2', ['172.20.0.2']],
    ['::ffff:172.20.0.0/112', ['172.20.0.0/16']],
    ['::ffff:ac14:2/128', ['172.20.0.2']],
    // Far more than anybody needs, but not everybody.
    ['0.0.0.0/1', ['0.0.0.0/1']],
    ['0.0.0.0/1,128.0.0.0/2,192.0.0.0/4', ['0.0.0.0/1', '128.0.0.0/2', '192.0.0.0/4']],
    ['128.0.0.0/1', ['128.0.0.0/1']],
    ['3000::/4', ['3000::/4']],
  ])('takes %j', (written, used) => {
    expect(trusted(written)).toEqual(used);
  });

  it.each([
    ['made-up-host', 1],
    ['172.20.0.2,made-up-host', 2],
    ['172.20.0.2,,10.0.0.1', 2],
    ['172.20.0.2,', 2],
    [',', 1],
    ['172.20.0.2 10.0.0.1', 1],
    ['172.20.0.2;10.0.0.1', 1],
    ['loopback', 1],
    ['true', 1],
    ['*', 1],
    ['1', 1],
    ['10', 1],
    ['10/8', 1],
    ['10.0.0/24', 1],
    ['010.0.0.1', 1],
    ['0x0a.0.0.1', 1],
    ['10.0.0.*', 1],
    ['10.0.0.1-10.0.0.9', 1],
    ['10.0.0.0/33', 1],
    ['10.0.0.0/-1', 1],
    ['10.0.0.0/', 1],
    ['10.0.0.0/08', 1],
    ['10.0.0.0/8.0', 1],
    ['10.0.0.0/8/8', 1],
    ['10.0.0.0/ 8', 1],
    ['10.0.0.0/255.0.0.0', 1],
    ['fd00::/129', 1],
    ['[fd00::1]', 1],
    ['fe80::1%eth0', 1],
    ['172.20.0.2:3000', 1],
    ['http://172.20.0.2', 1],
    ['"172.20.0.2"', 1],
    ['"172.20.0.2,10.0.0.0/24"', 1],
  ])('refuses %j, and says which entry is wrong', (written, entry) => {
    expectRefused(
      { TRUSTED_PROXIES: written },
      `Entry ${String(entry)} of TRUSTED_PROXIES is not an IP address or range, such as ` +
        '172.20.0.2 or 10.0.0.0/24. Entries are separated by commas, without quotes. It takes no ' +
        'names of hosts or containers',
    );
  });

  // "172.20.0.2/16" can be meant as one address or as 65,536 of them, so the app does not guess.
  it.each([
    ['172.20.0.2/16', 1],
    ['10.0.0.1,172.20.0.0/15,172.21.0.0/15', 3],
    ['10.0.0.1/31', 1],
    ['fd00:20::1/64', 1],
    ['::ffff:172.20.0.2/112', 1],
    ['::ffff:0:0/90', 1],
  ])('refuses the range %j, which does not start at its first address', (written, entry) => {
    expectRefused(
      { TRUSTED_PROXIES: written },
      `Entry ${String(entry)} of TRUSTED_PROXIES is a range, but the address in it is not the ` +
        'first one of that range. To name only that address, leave out the slash and the number. ' +
        'To name the whole range, write its first address',
    );
  });

  it.each([
    '0.0.0.0/0',
    '::/0',
    '172.20.0.2,0.0.0.0/0',
    '0.0.0.0/1,128.0.0.0/1',
    '128.0.0.0/1,172.20.0.2,0.0.0.0/1',
    '0.0.0.0/2,64.0.0.0/2,128.0.0.0/1',
    // Without 224.0.0.0/3, which is multicast and reserved: no visitor has such an address.
    '0.0.0.0/1,128.0.0.0/2,192.0.0.0/3',
    '::ffff:0:0/96',
    '::ffff:0.0.0.0/97,128.0.0.0/1',
    '::/1,8000::/1',
    // These hold every IPv4 address in its IPv6 form.
    '::/1',
    '::/64',
    // Every public IPv6 address.
    '2000::/3',
    '2000::/4,3000::/4',
  ])('refuses %j, which covers everybody', (written) => {
    expectRefused(
      { TRUSTED_PROXIES: written },
      'TRUSTED_PROXIES covers every address that a visitor can have over IPv4 or over IPv6, so ' +
        'anybody could pretend to be somebody else. Name only the reverse proxy',
    );
  });
});

describe('[error-codes] a start with a wrong setting names its code', () => {
  const noFile = () => {
    throw new Error('made-up');
  };

  it.each([
    ['START-01', 'no BASE_URL', { BASE_URL: '' }],
    ['START-01', 'no DATA_ROOT', { DATA_ROOT: '' }],
    ['START-01', 'no key', { SECRET_KEY: '' }],
    ['START-02', 'a file for the key that is not there', { SECRET_KEY: '', SECRET_KEY_FILE: '/x' }],
    ['START-02', 'a file for the database that is not there', { DATABASE_URL_FILE: '/x' }],
    ['START-03', 'a key that is too short', { SECRET_KEY: 'c2hvcnQ=' }],
    ['START-04', 'an unknown level', { LOG_LEVEL: 'loud' }],
    ['START-05', 'an address with a path', { BASE_URL: 'https://unlisted.example.org/app' }],
    ['START-06', 'a name to listen on', { LISTEN_ADDRESS: 'localhost' }],
    ['START-07', 'a port that is no number', { PORT: 'http' }],
    ['START-08', 'a proxy by its name', { TRUSTED_PROXIES: 'proxy' }],
    ['START-08', 'a range from the middle', { TRUSTED_PROXIES: '10.0.0.1/8' }],
    ['START-08', 'a range that is everybody', { TRUSTED_PROXIES: '0.0.0.0/0' }],
  ])('%s for %s', (problemCode, _what, env) => {
    let thrown: unknown;
    try {
      loadConfig({ ...base, SECRET_KEY: key, ...env }, noFile);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ problemCode });
  });
});
