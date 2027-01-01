import { ProblemError, ROUTES, checkShape } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { loadConfig, type Environment, type FileReader } from './config.js';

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

describe('[deployment] whether the app runs in its container', () => {
  const inContainer = (value?: string) =>
    loadConfig({ ...base, SECRET_KEY: key, UNLISTED_CONTAINER: value }).isContainer;

  it('knows it from the image alone, whatever the value is', () => {
    expect([undefined, ''].map(inContainer)).toEqual([false, false]);
    expect(['1', 'false'].map(inContainer)).toEqual([true, true]);
  });
});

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
  ])('uses %j as %j', (written, used) => {
    expect(accepted({ BASE_URL: written }).baseUrl).toBe(used);
  });

  it.each(['http://192.0.2.10:3000', 'http://[2001:db8::10]:3000', 'http://unlisted.example.org'])(
    'uses %j as it is, when signing in over http is allowed',
    (written) => {
      expect(accepted({ BASE_URL: written, ALLOW_HTTP_SIGN_IN: 'true' }).baseUrl).toBe(written);
    },
  );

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

describe('[session-cookie] signing in without encryption', () => {
  const NOT_SET = [undefined, '', '  ', 'false'];
  const isWithout = (address: string, allowed?: string): boolean =>
    loadConfig({ ...base, SECRET_KEY: key, BASE_URL: address, ALLOW_HTTP_SIGN_IN: allowed })
      .isSignInWithoutEncryption;

  it.each([
    'https://unlisted.example.org',
    'https://192.0.2.10:3000',
    'https://localhost',
    // What a browser sends to this computer itself goes over no network.
    'http://localhost:3000',
    'http://LOCALHOST',
    'http://127.0.0.1:3000',
    'http://127.8.9.10',
    'http://127.1:3000',
    'http://[::1]:3000',
  ])('never happens at %s, whatever the setting says', (address) => {
    for (const allowed of [...NOT_SET, 'true']) expect(isWithout(address, allowed)).toBe(false);
  });

  it.each([
    'http://unlisted.example.org',
    'http://192.0.2.10:3000',
    // At home too, others can listen: a guest in the Wi-Fi, or a device that somebody has taken over.
    'http://10.0.0.5',
    'http://172.16.0.5:3000',
    'http://192.168.1.20:3000',
    'http://169.254.10.20',
    'http://100.64.0.5',
    'http://[fd00::10]:3000',
    'http://[fe80::10]',
    'http://unlisted.local',
    'http://0.0.0.0:3000',
    'http://[2001:db8::10]',
    'http://localhost.example.org',
    'http://127.0.0.1.example.org',
    'http://localhost.',
    'http://app.localhost',
    'http://[::ffff:127.0.0.1]',
  ])('happens at %s only when the operator has allowed it', (address) => {
    for (const allowed of NOT_SET) {
      expect(() => isWithout(address, allowed)).toThrow(
        expect.objectContaining({
          problemCode: 'START-25',
          message: expect.stringContaining('ALLOW_HTTP_SIGN_IN') as unknown,
        }) as Error,
      );
    }
    expect(isWithout(address, 'true')).toBe(true);
  });

  it.each(['True', 'yes', '1', 'on', '"true"', 'true false', 'made-up'])(
    'is refused with the setting %j, also with https',
    (allowed) => {
      const message =
        'ALLOW_HTTP_SIGN_IN must be true or false, in small letters and without quotes. Leave it out ' +
        'for false';
      expectRefused({ ALLOW_HTTP_SIGN_IN: allowed }, message);
      expectRefused({ ALLOW_HTTP_SIGN_IN: allowed, BASE_URL: 'http://192.0.2.10' }, message);
    },
  );
});

describe('[first-run] SETUP_TOKEN', () => {
  const code = 'made-up-code-of-the-operator';

  it('is not set unless somebody sets it', () => {
    expect(accepted({}).setupToken).toBeUndefined();
    expect(accepted({ SETUP_TOKEN: '', SETUP_TOKEN_FILE: '' }).setupToken).toBeUndefined();
  });

  it('comes from the setting or from a file, without the line break at the end', () => {
    expect(accepted({ SETUP_TOKEN: code }).setupToken?.reveal()).toBe(code);
    const env = { ...base, SECRET_KEY: key, SETUP_TOKEN_FILE: '/run/secrets/code' };
    const config = loadConfig(env, (path) => {
      expect(path).toBe('/run/secrets/code');
      return `${code}\n`;
    });
    expect(config.setupToken?.reveal()).toBe(code);
  });

  it('shows nowhere when the settings are printed', () => {
    const { setupToken } = accepted({ SETUP_TOKEN: code });
    expect(JSON.stringify({ setupToken })).not.toContain(code);
  });

  it.each(['short', 'x'.repeat(15), `${'x'.repeat(15)}  `, '   '])(
    'is refused when it is as short as %j, without repeating it',
    (value) => {
      expectRefused(
        { SETUP_TOKEN: value },
        'SETUP_TOKEN must have at least 16 characters, because whoever has it can make themselves the ' +
          'admin. Leave it out, and the app makes one and shows it in its log',
      );
    },
  );

  it('is refused when it is longer than the page to set up takes, without repeating it', () => {
    const page = { displayName: 'Ann Example', email: 'ann@example.org', password: 'made-up' };
    const canBeTyped = (typed: string): boolean =>
      checkShape(ROUTES.makeFirstAdmin.body, { ...page, code: typed }).ok;
    // Counted as that check does: a letter that needs two places in memory is one.
    for (const letter of ['x', '\u{1F600}']) {
      const longest = letter.repeat(200);
      expect(canBeTyped(longest)).toBe(true);
      expect(accepted({ SETUP_TOKEN: ` ${longest}\n` }).setupToken?.reveal()).toBe(longest);
      expect(canBeTyped(longest + letter)).toBe(false);
      expectRefused(
        { SETUP_TOKEN: longest + letter },
        'SETUP_TOKEN can have at most 200 characters, because the page to make the first admin takes ' +
          'no more. Leave it out, and the app makes one and shows it in its log',
      );
    }
  });
});

describe('[sessions] how long somebody stays signed in', () => {
  const HOUR = 60 * 60_000;

  it('is 7 days without use and 30 days in all, unless it is set', () => {
    expect(accepted({}).sessionLimits).toEqual({ idleMs: 168 * HOUR, absoluteMs: 720 * HOUR });
    expect(accepted({ SESSION_IDLE_HOURS: '', SESSION_MAX_HOURS: ' ' }).sessionLimits).toEqual(
      accepted({}).sessionLimits,
    );
  });

  it('is what the two settings say, in hours', () => {
    const { sessionLimits } = accepted({ SESSION_IDLE_HOURS: '1', SESSION_MAX_HOURS: ' 8760 ' });
    expect(sessionLimits).toEqual({ idleMs: HOUR, absoluteMs: 8760 * HOUR });
  });

  it.each(['0', '-1', '1.5', '8761', '99999', '1e3', '012', '7 days', '"24"', 'never'])(
    'is refused as %j',
    (hours) => {
      for (const name of ['SESSION_IDLE_HOURS', 'SESSION_MAX_HOURS']) {
        expectRefused(
          { [name]: hours },
          `${name} must be a whole number of hours from 1 to 8760, without quotes`,
        );
      }
    },
  );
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
    ['JOB-06', 'a Python that is not a full path', { JOB_PYTHON: 'python3' }],
    ['START-22', 'an unknown word for the protection of jobs', { JOB_ISOLATION: 'off' }],
    [
      'START-23',
      'a file that a job could read',
      { JOB_ISOLATION: 'weaker', SECRET_KEY_FILE: '/x' },
    ],
    ['START-25', 'an address without https', { BASE_URL: 'http://unlisted.example.org' }],
    ['START-27', 'an unknown word for signing in', { ALLOW_HTTP_SIGN_IN: 'yes' }],
    ['START-28', 'a code that is short', { SETUP_TOKEN: 'short' }],
    ['START-28', 'a code that is long', { SETUP_TOKEN: 'x'.repeat(201) }],
    ['START-02', 'a file for the code that is not there', { SETUP_TOKEN_FILE: '/x' }],
    ['START-29', 'no number of hours', { SESSION_IDLE_HOURS: 'a week' }],
    ['START-32', 'no number of letters', { LETTERS_A_DAY: 'many' }],
    ['START-38', 'no number of days', { AUDIT_KEPT_FOR_DAYS: 'a year' }],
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

describe('[abuse-limits] how many letters go in a day, and when a day begins', () => {
  const daily = (env: Environment) => loadConfig({ ...base, SECRET_KEY: key, ...env }).daily;

  it.each([undefined, '', ' '])('is 50 when LETTERS_A_DAY is %j', (value) => {
    expect(daily({ LETTERS_A_DAY: value }).letters).toBe(50);
  });

  it.each(['1', '20', '500', ' 80\n'])('takes %j', (value) => {
    expect(daily({ LETTERS_A_DAY: value }).letters).toBe(Number(value));
  });

  // With 0 nothing would ever go, and an approval that can never be carried out helps nobody.
  it.each(['0', '-1', '1.5', '501', '1e2', '"50"', '050', 'unlimited'])('refuses %j', (value) => {
    expect(() => daily({ LETTERS_A_DAY: value })).toThrow(/LETTERS_A_DAY must be a whole number/);
  });

  it.each([
    ['Pacific/Auckland', 'Pacific/Auckland'],
    // How some systems write it.
    [':Europe/London', 'Europe/London'],
    [' Europe/London\n', 'Europe/London'],
  ])('counts the days of %j', (value, zone) => {
    expect(daily({ TZ: value }).timeZone).toBe(zone);
  });

  // The jobs need some zone. A wrong one moves midnight, and must not keep every letter from going.
  it.each([undefined, '', 'Middle/Earth', 'CET-1CEST'])(
    'counts the days of the system when TZ is %j',
    (value) => {
      const { timeZone } = daily({ TZ: value });
      expect(() => new Intl.DateTimeFormat('en', { timeZone })).not.toThrow();
      expect(timeZone).toBe(new Intl.DateTimeFormat('en').resolvedOptions().timeZone);
    },
  );
});

describe('[audit-trail] [retention] how long audit entries are kept', () => {
  const kept = (value: string | undefined) =>
    accepted(value === undefined ? {} : { AUDIT_KEPT_FOR_DAYS: value }).auditKeptForDays;

  it.each([undefined, '', ' ', '\n'])('has no limit when AUDIT_KEPT_FOR_DAYS is %j', (value) => {
    expect(kept(value)).toBeUndefined();
  });

  it.each(['7', '365', '36500', ' 400\n'])('takes %j', (value) => {
    expect(kept(value)).toBe(Number(value));
  });

  // Nothing is guessed, because what has gone does not come back.
  it.each([
    ...['0', '6', '36501', '-365', '+365', '365.5', '1e3', '0365', '0x16d', '36,500', '٣٦٥'],
    ...['365d', '12 months', '"365"', 'never', 'true', 'NaN', 'Infinity', '9'.repeat(400)],
  ])('refuses %j', (value) => {
    expectRefused(
      { AUDIT_KEPT_FOR_DAYS: value },
      'AUDIT_KEPT_FOR_DAYS must be a whole number of days from 7 to 36500, without quotes. Leave it ' +
        'out to keep all entries of the audit trail',
    );
  });
});

describe('[upstream-version] the paths that jobs need', () => {
  const settings = { ...base, SECRET_KEY: key };
  const PATHS = [
    ['JOB_PYTHON', 'jobPython', '/usr/bin/python3', 'file'],
    ['UPSTREAM_FOLDER', 'upstreamFolder', '/opt/unlisted/upstream', 'folder'],
    ['MAIL_CERTIFICATES', 'mailCertificates', '/etc/ssl/certs/ca-certificates.crt', 'file'],
  ] as const;

  it.each(PATHS)('has a default for %s, also when it is empty', (name, field, usual) => {
    for (const value of [undefined, '', ' \n']) {
      expect(loadConfig({ ...settings, [name]: value })[field]).toBe(usual);
    }
  });

  it.each(PATHS)('takes a full path in %s', (name, field) => {
    expect(loadConfig({ ...settings, [name]: '/made/up path' })[field]).toBe('/made/up path');
    expect(loadConfig({ ...settings, [name]: ' /made-up\n' })[field]).toBe('/made-up');
  });

  // Jobs run in the folder of a person. Any other path would be looked for there.
  it.each(
    PATHS.flatMap(([name, , usual, what]) =>
      ['made-up', './made-up', '../made-up', '~/made-up', '"/made-up"'].map(
        (value) => [name, value, usual, what] as const,
      ),
    ),
  )('stops the start when %s is %j', (name, value, usual, what) => {
    expect(failure({ ...settings, [name]: value })).toMatchObject({
      problemCode: 'JOB-06',
      message:
        `${name} must be the full path of a ${what}, from the first / on, such as ${usual}, ` +
        'without quotes',
    });
  });
});

describe('[isolation-rule-5] what jobs get from the environment of the app', () => {
  it('is only these four, so nothing else can be passed on by mistake', () => {
    const all = { PATH: '/usr/bin', LANG: 'C.UTF-8', LC_ALL: 'C', TZ: 'UTC' };
    const { inheritedByJobs } = loadConfig({
      ...base,
      SECRET_KEY: key,
      DATABASE_URL: databaseAddress,
      ...all,
      SETUP_TOKEN: 'made-up-code-of-the-operator',
      PGPASSWORD: 'made-up',
      LD_PRELOAD: 'made-up',
    });
    expect(inheritedByJobs).toEqual(all);
  });

  it('leaves out what is not set', () => {
    const { inheritedByJobs } = loadConfig({ ...base, SECRET_KEY: key, TZ: undefined });
    expect(Object.keys(inheritedByJobs)).toEqual([]);
  });
});

const databaseAddress = 'postgres://app:made-up@db.example.org/unlisted';

describe('[isolation-rule-5] JOB_ISOLATION', () => {
  const settings = { ...base, SECRET_KEY: key };

  it('is `required` when nobody has set it', () => {
    expect(loadConfig(settings).jobIsolation).toBe('required');
  });

  it.each(['required', 'weaker'])('takes the word %s', (word) => {
    expect(loadConfig({ ...settings, JOB_ISOLATION: word }).jobIsolation).toBe(word);
  });

  // Nobody gets weaker protection, or thinks that they have chosen it, by a slip.
  it.each([
    ['nothing', ''],
    ['only spaces', '  '],
    ['a space before it', ' weaker'],
    ['a space after it', 'weaker '],
    ['the end of a line after it', 'weaker\n'],
    ['quotes', '"weaker"'],
    ['other capitals', 'Weaker'],
    ['a typing error', 'weakre'],
    ['a part of it', 'weak'],
    ['both words', 'required,weaker'],
    ['a letter that only looks the same', 'we\u0430ker'],
    ['a try to switch it off', 'none'],
    ['the other word with a slip', 'Required'],
    ['a name that every object has', 'constructor'],
  ])('stops the start when it has %s', (_what, value) => {
    const refused = failure({ ...settings, JOB_ISOLATION: value });
    expect(refused).toMatchObject({
      problemCode: 'START-22',
      message:
        'JOB_ISOLATION must be exactly required or weaker, in small letters, without spaces or ' +
        'quotes. Leave the whole setting out for required: it may not be empty',
    });
  });

  // Every secret has such a second setting. This one is no secret, so a file for it would only confuse.
  it('is not taken from a file', () => {
    const env = { ...settings, JOB_ISOLATION_FILE: '/x' };
    const readFile = () => {
      throw new Error('opened a file');
    };
    expect(loadConfig(env, readFile).jobIsolation).toBe('required');
  });

  it('is read before anything else could go wrong, without a word of the value', () => {
    const refused = failure({ JOB_ISOLATION: 'made-up-marker' });
    expect(refused).toMatchObject({ problemCode: 'START-22' });
    expect(refused.message).not.toContain('made-up-marker');
  });
});

describe('[isolation-rule-6] with weaker protection, a job could read a file with a secret', () => {
  const weaker = { ...base, JOB_ISOLATION: 'weaker' };
  const postgres = 'postgres://app:made-up-marker@db.example.org/unlisted';
  const inFiles = (path: string) => (path.endsWith('key') ? key : postgres);
  const keyFile = { SECRET_KEY_FILE: '/made-up-marker/key' };
  const databaseFile = { DATABASE_URL_FILE: '/made-up-marker/database' };

  it.each([
    ['the key', keyFile, 'SECRET_KEY', 'the key'],
    // The variable is the one that counts then, but the file is still there to read.
    ['the key, beside the variable', { ...keyFile, SECRET_KEY: key }, 'SECRET_KEY', 'the key'],
    [
      'the address of Postgres',
      { ...databaseFile, SECRET_KEY: key },
      'DATABASE_URL',
      'the address of the database',
    ],
    ['both', { ...keyFile, ...databaseFile }, 'SECRET_KEY', 'the key'],
    [
      'the code for the first admin',
      { SETUP_TOKEN_FILE: '/made-up-marker/code', SECRET_KEY: key },
      'SETUP_TOKEN',
      'the code for the first admin',
    ],
  ])('so the app does not start with %s in one, and says what to change', (_, env, name, what) => {
    const refused = failure({ ...weaker, ...env }, inFiles);
    expect(refused).toMatchObject({ problemCode: 'START-23' });
    expect(refused.message).toBe(
      `JOB_ISOLATION is weaker, so a job could read the file with ${what}. Put it into the ` +
        `variable ${name} itself, without ${name}_FILE. The troubleshooting page says how to do that ` +
        `without losing it. Whoever manages Docker on this computer can then see ${what}`,
    );
    expect(JSON.stringify([refused, refused.message, refused.stack])).not.toContain('marker');
  });

  it.each(['postgresql://app@db.example.org/x', ' \nPostgres://app@db.example.org/x'])(
    'takes %j for an address of Postgres',
    (address) => {
      const env = { ...weaker, ...databaseFile, SECRET_KEY: key };
      expect(failure(env, () => address)).toMatchObject({ problemCode: 'START-23' });
    },
  );

  it('says so also when the file cannot be read, and does not open the one with the key', () => {
    const refused = failure({ ...weaker, ...keyFile }, () => {
      throw new Error('opened a file');
    });
    expect(refused).toMatchObject({ problemCode: 'START-23' });
  });

  it.each([
    ['both in variables', { SECRET_KEY: key, DATABASE_URL: postgres }, postgres],
    ['the default database', { SECRET_KEY: key }, 'sqlite:./data/unlisted.db'],
    // Such an address holds no password.
    [
      'the address of a SQLite file in a file',
      { SECRET_KEY: key, DATABASE_URL_FILE: '/sqlite' },
      'sqlite:/data/x.db',
    ],
    [
      'the name of a file that is empty',
      { SECRET_KEY: key, SECRET_KEY_FILE: '', DATABASE_URL_FILE: '' },
      'sqlite:./data/unlisted.db',
    ],
  ])('but it starts with %s', (_what, env, databaseUrl) => {
    const config = loadConfig({ ...weaker, ...env }, () => 'sqlite:/data/x.db\n');
    expect(config).toMatchObject({ jobIsolation: 'weaker', databaseUrl });
  });

  it.each([undefined, 'required'])('and files are fine with JOB_ISOLATION=%s', (word) => {
    const env = { ...base, ...keyFile, ...databaseFile, JOB_ISOLATION: word };
    expect(loadConfig(env, inFiles)).toMatchObject({
      jobIsolation: 'required',
      databaseUrl: postgres,
    });
  });
});

/** The error of settings that must stop the start. */
function failure(env: Environment, readFile?: FileReader): Error {
  try {
    loadConfig(env, readFile);
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error('expected the settings to be refused');
}
