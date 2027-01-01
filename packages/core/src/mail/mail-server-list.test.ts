import {
  FakeAllowedMailServers,
  FakeAuditRepository,
  FakeClock,
  RecordingLogger,
} from '@unlisted/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../access/authorise.js';
import type { NewAuditEntry } from '../audit/audit-entry.js';
import { asAccountId } from '../ids.js';
import { MailServersForAdmins } from './mail-server-list.js';

/** All data is synthetic. */
const admin: Actor = {
  accountId: asAccountId('aaaaaaaa-0000-4000-8000-000000000001'),
  role: 'admin',
};
const user: Actor = {
  accountId: asAccountId('aaaaaaaa-0000-4000-8000-000000000002'),
  role: 'user',
};
const HOME = { host: 'marker-mail.example.org', port: 587, use: 'sending' } as const;
const OWN_PORT = 5432;
const settings = {
  username: 'somebody',
  sending: { host: HOME.host, port: 587, security: 'starttls' },
  reading: { host: HOME.host, port: 993, security: 'ssl' },
};

let repository: FakeAllowedMailServers;
let logger: RecordingLogger;
let entries: NewAuditEntry[];
let failing: boolean;
let ids = 0;
let service: MailServersForAdmins;
beforeEach(() => {
  repository = new FakeAllowedMailServers();
  logger = new RecordingLogger();
  entries = [];
  failing = false;
  // With the check of the real ones.
  const audit = new FakeAuditRepository(new FakeClock(new Date('2026-12-31T12:00:00Z')));
  service = new MailServersForAdmins({
    repository,
    audit: {
      add: async (entry) => {
        if (failing) throw new Error('marker-of-the-database');
        await audit.add(entry);
        entries.push(entry);
      },
    },
    ids: { newId: () => `bbbbbbbb-0000-4000-8000-${String((ids += 1)).padStart(12, '0')}` },
    logger,
    ownPorts: [3000, OWN_PORT],
  });
});
const onlyNumber = async (): Promise<number> => (await repository.list()).servers[0]?.number ?? 0;
const noted = () => entries.map(({ action, details }) => ({ action, details }));

describe('[access] the list of allowed mail servers', () => {
  it('is for admins alone, to see and to change', async () => {
    repository.allow(HOME);
    const number = await onlyNumber();
    const no = { ok: false, reason: 'only-admins' };
    expect(await service.list(user)).toEqual(no);
    expect(await service.allow(user, { ...HOME, port: 465 })).toEqual(no);
    expect(await service.takeBack(user, number, 0)).toEqual(no);
    expect((await repository.list()).servers).toHaveLength(1);
    expect(await repository.isAllowed(HOME)).toBe(true);
    expect(entries).toEqual([]);
  });

  it('shows an admin each server, and how many mailboxes use it', async () => {
    repository.allow(HOME);
    repository.mailboxes.push(settings, settings);
    expect(await service.list(admin)).toEqual({
      ok: true,
      servers: [{ number: await onlyNumber(), ...HOME, mailboxes: 2 }],
      unreadable: [],
    });
    expect(logger.entries).toEqual([]);
  });
});

describe('[outbound-urls] allowing a mail server', () => {
  it('keeps it in the form in which a mailbox is saved', async () => {
    const typed = { ...HOME, host: ' Marker-Mail.example.ORG ' };
    expect(await service.allow(admin, typed)).toEqual({ ok: true });
    expect(await repository.isAllowed(HOME)).toBe(true);
  });

  it.each([80, 443, OWN_PORT, 0])('refuses port %d, and saves nothing', async (port) => {
    expect(await service.allow(admin, { ...HOME, port })).toMatchObject({
      ok: false,
      reason: 'invalid',
      problems: [{ field: 'port' }],
    });
    expect((await repository.list()).servers).toEqual([]);
    expect(entries).toEqual([]);
  });

  it('says when it is there already', async () => {
    await service.allow(admin, HOME);
    expect(await service.allow(admin, HOME)).toMatchObject({
      ok: false,
      reason: 'invalid',
      problems: [{ field: 'host', message: expect.stringContaining('already') as string }],
    });
    expect(noted()).toHaveLength(1);
  });
});

describe('[outbound-urls] taking a mail server back', () => {
  it('needs the number of mailboxes that use it now', async () => {
    repository.allow(HOME);
    const number = await onlyNumber();
    repository.mailboxes.push(settings);
    expect(await service.takeBack(admin, number, 0)).toEqual({
      ok: false,
      reason: 'confirm-take-back',
      mailboxes: 1,
    });
    expect(await repository.isAllowed(HOME)).toBe(true);
    expect(entries).toEqual([]);
    expect(await service.takeBack(admin, number, 1)).toEqual({ ok: true });
    expect(await repository.isAllowed(HOME)).toBe(false);
    expect(await service.takeBack(admin, number, 1)).toEqual({ ok: false, reason: 'gone' });
    expect(noted()).toHaveLength(1);
  });

  it('works for one that cannot be read, which the log tells by its number alone', async () => {
    repository.allow({ ...HOME, port: 443 });
    expect(await service.list(admin)).toEqual({ ok: true, servers: [], unreadable: [1] });
    expect(logger.entries).toMatchObject([{ level: 'warn', fields: { servers: [1] } }]);
    expect(logger.contains('marker')).toBe(false);
    expect(await service.takeBack(admin, 1, 0)).toEqual({ ok: true });
  });
});

describe('[audit-trail] changes of the list of allowed mail servers', () => {
  it('are written down with a number, and never with the name', async () => {
    await service.allow(admin, HOME);
    repository.mailboxes.push(settings);
    const server = await onlyNumber();
    await service.takeBack(admin, server, 1);
    expect(noted()).toEqual([
      { action: 'mail-server-allowed', details: { server } },
      { action: 'mail-server-taken-back', details: { server, mailboxes: 1 } },
    ]);
    for (const entry of entries) {
      expect(entry).toMatchObject({ accountId: admin.accountId, personId: undefined });
    }
    expect(JSON.stringify(entries)).not.toContain('marker');
    expect(logger.entries).toEqual([]);
  });

  it('are in the log when the entry cannot be written, also without the name', async () => {
    failing = true;
    expect(await service.allow(admin, HOME)).toEqual({ ok: true });
    expect(await service.takeBack(admin, 1, 0)).toEqual({ ok: true });
    expect(logger.entries).toMatchObject([
      { level: 'error', fields: { action: 'mail-server-allowed', server: 1 } },
      { level: 'error', fields: { action: 'mail-server-taken-back', server: 1, mailboxes: 0 } },
    ]);
    expect(logger.contains('marker')).toBe(false);
  });
});
