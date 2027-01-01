import { describe, expect, it } from 'vitest';
import type { MailServerInUse } from '../ports/allowed-mail-servers.js';
import { checkAllowable, isUsedBy, readAllowable } from './allowable-server.js';
import { checkMailSettings } from './mail-settings.js';

const SEND = { host: 'mail.example.org', port: 587, use: 'sending' } as const;
const fieldsOf = (server: MailServerInUse, ownPorts?: readonly number[]) => {
  const checked = checkAllowable(server, ownPorts);
  return checked.ok ? [] : checked.problems.map(({ field }) => field);
};

describe('[outbound-urls] a server that an admin wants to allow', () => {
  it.each([
    ['mail.example.org', 'mail.example.org'],
    [' Mail.Example.ORG ', 'mail.example.org'],
    ['192.168.1.10', '192.168.1.10'],
    ['[FD00::10]', 'fd00::10'],
    ['localhost', 'localhost'],
  ])('is kept in the form that a mailbox has as well: %j', (host, stored) => {
    expect(checkAllowable({ ...SEND, host })).toEqual({
      ok: true,
      server: { ...SEND, host: stored },
    });
    const server = { host, port: 587, security: 'ssl' };
    const settings = checkMailSettings({ username: 'u', sending: server, reading: server });
    expect(settings).toMatchObject({ ok: true, settings: { sending: { host: stored } } });
  });

  it.each([
    '',
    '*',
    '*.example.org',
    'mail.example.org:587',
    'http://x',
    '127.1',
    'a\nb',
    '10.0.0.0/8',
  ])('needs a whole name or one address: %j', (host) => {
    expect(fieldsOf({ ...SEND, host })).toEqual(['host']);
  });

  it.each([0, -1, 65_536, 587.5, Number.NaN])('needs one port: %d', (port) => {
    expect(fieldsOf({ ...SEND, port })).toEqual(['port']);
  });

  it.each([80, 443])('cannot be at port %d, and says why', (port) => {
    for (const use of ['sending', 'reading'] as const) {
      expect(checkAllowable({ ...SEND, port, use })).toEqual({
        ok: false,
        problems: [{ field: 'port', message: expect.stringContaining('for websites') as string }],
      });
    }
  });

  it('cannot be at a port of the app itself', () => {
    expect(fieldsOf({ ...SEND, port: 5432 }, [3000, 5432])).toEqual(['port']);
    expect(fieldsOf(SEND, [3000, 5432])).toEqual([]);
  });

  it('hears everything that is wrong at once, and never what was typed', () => {
    const checked = checkAllowable({ ...SEND, host: 'marker typed', port: 0 });
    expect(fieldsOf({ ...SEND, host: 'marker typed', port: 0 })).toEqual(['host', 'port']);
    expect(JSON.stringify(checked)).not.toContain('marker');
  });
});

describe('[outbound-urls] an allowed server as it is stored', () => {
  it('is read only when it is exactly what can be allowed', () => {
    expect(readAllowable({ ...SEND })).toEqual(SEND);
    const damaged: readonly (readonly [unknown, unknown, unknown])[] = [
      ['Mail.example.org', 587, 'sending'],
      [' mail.example.org', 587, 'sending'],
      ['[fd00::10]', 587, 'sending'],
      [null, 587, 'sending'],
      ['mail.example.org', '587', 'sending'],
      ['mail.example.org', 443, 'reading'],
      ['mail.example.org', 80, 'sending'],
      ['mail.example.org', 587, 'both'],
      ['mail.example.org', 587, undefined],
    ];
    for (const [host, port, use] of damaged) {
      expect(readAllowable({ host, port, use })).toBeUndefined();
    }
  });
});

describe('[outbound-urls] whether a mailbox uses a server', () => {
  const settings = {
    username: 'somebody',
    sending: { host: 'mail.example.org', port: 587, security: 'starttls' },
    reading: { host: 'mail.example.org', port: 993, security: 'ssl' },
  };

  it('depends on the name, the port and the use', () => {
    expect(isUsedBy(settings, SEND)).toBe(true);
    expect(isUsedBy(settings, { ...SEND, port: 993, use: 'reading' })).toBe(true);
    expect(isUsedBy(settings, { ...SEND, port: 993 })).toBe(false);
    expect(isUsedBy(settings, { ...SEND, use: 'reading' })).toBe(false);
    expect(isUsedBy(settings, { ...SEND, host: 'example.org' })).toBe(false);
  });

  it('is no for settings that cannot be read, because no job uses them', () => {
    for (const damaged of [undefined, null, 'text', { ...settings, username: '' }]) {
      expect(isUsedBy(damaged, SEND)).toBe(false);
    }
  });
});
