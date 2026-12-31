import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeSmtpServer } from './fake-smtp-server.js';
import { createSelfSignedCertificate } from './self-signed-certificate.js';
import { describeSmtpServerContract } from './smtp-server-contract.js';
import type { SmtpTestServer, SmtpTestServerOptions } from './smtp-test-server.js';
import { SmtpTestClient, plainLogin } from './test-clients.js';

describeSmtpServerContract('FakeSmtpServer', (options) => FakeSmtpServer.start(options));

describe('[mail-contract] FakeSmtpServer', () => {
  const servers: SmtpTestServer[] = [];

  async function start(options?: SmtpTestServerOptions): Promise<SmtpTestServer> {
    const server = await FakeSmtpServer.start(options);
    servers.push(server);
    return server;
  }

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.stop()));
  });

  const letter = {
    from: 'person@example.org',
    to: ['privacy@broker.example.org'],
    raw: 'Subject: Removal request\n\nSynthetic letter.',
  };

  it('gives each server its own free port', async () => {
    const [first, second] = [await start(), await start()];

    expect(first.port).toBeGreaterThan(0);
    expect(second.port).not.toBe(first.port);
  });

  it('listens on the loopback address only, because it accepts any login', async () => {
    expect((await start()).host).toBe('127.0.0.1');
  });

  it('advertises STARTTLS before encryption and the login methods only after it', async () => {
    const server = await start();
    const client = await SmtpTestClient.connect(server);

    expect(await client.commandLines('EHLO client.example.org')).toEqual([
      '250-localhost',
      '250-8BITMIME',
      '250 STARTTLS',
    ]);
    await client.startTls(server.certificatePem);
    expect(await client.commandLines('EHLO client.example.org')).toEqual([
      '250-localhost',
      '250-8BITMIME',
      '250 AUTH PLAIN LOGIN',
    ]);
  });

  it('refuses login and mail until the connection is encrypted', async () => {
    const client = await SmtpTestClient.connect(await start());
    await client.command('EHLO client.example.org');

    expect(await client.command(plainLogin('person@example.org', 'x'))).toMatch(/^530 /);
    expect(await client.command('MAIL FROM:<person@example.org>')).toMatch(/^530 /);
  });

  it('refuses mail without a login', async () => {
    const server = await start();
    const client = await SmtpTestClient.connect(server);
    await client.startTls(server.certificatePem);
    await client.command('EHLO client.example.org');

    expect(await client.command('MAIL FROM:<person@example.org>')).toMatch(/^530 /);
  });

  it('is rejected by a client that trusts a different certificate', async () => {
    const client = await SmtpTestClient.connect(await start());

    await expect(client.startTls(createSelfSignedCertificate().certificatePem)).rejects.toThrow(
      /certificate/,
    );
  });

  it('accepts AUTH LOGIN and AUTH PLAIN sent in a second step', async () => {
    const server = await start({ login: { username: 'person@example.org', password: 'right' } });
    const base64 = (text: string): string => Buffer.from(text).toString('base64');
    const client = await SmtpTestClient.connect(server);
    await client.startTls(server.certificatePem);

    expect(await client.command('AUTH LOGIN')).toMatch(/^334 /);
    expect(await client.command(base64('person@example.org'))).toMatch(/^334 /);
    expect(await client.command(base64('right'))).toMatch(/^235 /);
    expect(await client.command('AUTH PLAIN')).toMatch(/^334/);
    expect(await client.command(base64('\0person@example.org\0right'))).toMatch(/^235 /);
  });

  it('refuses a wrong password when a login is set', async () => {
    const server = await start({ login: { username: 'person@example.org', password: 'right' } });
    const client = await SmtpTestClient.connect(server);
    await client.startTls(server.certificatePem);

    expect(await client.command(plainLogin('person@example.org', 'wrong'))).toMatch(/^535 /);
    expect(await client.command('MAIL FROM:<person@example.org>')).toMatch(/^530 /);
  });

  it('refuses even the right password with the answer that a test chose', async () => {
    const server = await start({
      login: { username: 'person@example.org', password: 'right' },
      loginAnswer: '454 4.7.0 Try again later',
    });
    const client = await SmtpTestClient.connect(server);
    await client.startTls(server.certificatePem);

    expect(await client.command(plainLogin('person@example.org', 'right'))).toMatch(/^454 /);
    expect(await client.command('MAIL FROM:<person@example.org>')).toMatch(/^530 /);
  });

  it('hangs up at the try to sign in that a test chose, in each connection', async () => {
    const server = await start({ hangUpAtLogin: 2, loginAnswer: '535 5.7.8 Not accepted' });
    const login = plainLogin('person@example.org', 'wrong');
    for (let connection = 1; connection <= 2; connection += 1) {
      const client = await SmtpTestClient.connect(server);
      await client.startTls(server.certificatePem);
      expect(await client.command(login)).toMatch(/^535 /);
      await expect(client.command(login)).rejects.toThrow();
    }
  });

  it('numbers letters and records every envelope recipient, including blind copies', async () => {
    const server = await start();
    const client = await SmtpTestClient.connectAndLogIn(server);
    await client.send(letter);
    await client.send({
      ...letter,
      from: 'broker@alias.example.org',
      to: [...letter.to, 'person@example.org'],
    });

    expect(server.messages).toEqual([
      {
        number: 1,
        envelopeFrom: 'person@example.org',
        envelopeTo: ['privacy@broker.example.org'],
        raw: 'Subject: Removal request\r\n\r\nSynthetic letter.\r\n',
      },
      expect.objectContaining({
        number: 2,
        envelopeFrom: 'broker@alias.example.org',
        envelopeTo: ['privacy@broker.example.org', 'person@example.org'],
      }),
    ]);
  });

  it('keeps lines that start with a dot and text outside ASCII', async () => {
    const server = await start();
    const client = await SmtpTestClient.connectAndLogIn(server);
    await client.send({ ...letter, raw: 'Subject: x\n\n.\n..two\nLöschung' });

    expect(server.messages[0]?.raw).toBe('Subject: x\r\n\r\n.\r\n..two\r\nLöschung\r\n');
  });

  it('limits by the Subject alone, folded or encoded, and not by the body', async () => {
    const server = await start({ limitSubjectsContaining: 'Löschung bitte' });
    const client = await SmtpTestClient.connectAndLogIn(server);
    const encoded = Buffer.from('Löschung').toString('base64');

    expect(
      await client.send({ ...letter, raw: `Subject: =?utf-8?B?${encoded}?=\n bitte\n\nx` }),
    ).toMatch(/^452 /);
    expect(
      await client.send({ ...letter, raw: 'Subject: =?utf-8?q?L=C3=B6schung_bitte?=\n\nx' }),
    ).toMatch(/^452 /);
    expect(await client.send({ ...letter, raw: 'Subject: x\n\nLöschung bitte' })).toMatch(/^250 /);
  });

  it('refuses a limited letter with the chosen answer, and still takes the others', async () => {
    const answer = '554 5.7.1 Message looks like spam';
    const server = await start({ limitSubjectsContaining: 'Removal', limitAnswer: answer });
    const client = await SmtpTestClient.connectAndLogIn(server);

    expect(await client.send(letter)).toBe(answer);
    expect(await client.send({ ...letter, raw: 'Subject: x\n\nRemoval' })).toMatch(/^250 /);
    expect(server.messages.map((message) => message.raw)).toEqual([
      'Subject: x\r\n\r\nRemoval\r\n',
    ]);
  });

  it('refuses a recipient with the answer that a test chose, by its address and its number', async () => {
    const answer = '553 5.7.1 Sender address rejected';
    const asked: [string, number][] = [];
    const server = await start({
      recipientAnswer: (address, number) => {
        asked.push([address, number]);
        return number === 2 ? answer : undefined;
      },
    });
    const client = await SmtpTestClient.connectAndLogIn(server);

    expect(await client.send(letter)).toMatch(/^250 /);
    expect(await client.send(letter)).toBe(answer);
    // Also on another connection.
    const other = await SmtpTestClient.connectAndLogIn(server);
    expect(await other.send(letter)).toMatch(/^250 /);
    expect(asked).toEqual([1, 2, 3].map((number) => [letter.to[0], number]));
    expect(server.messages).toHaveLength(2);
  });

  it('refuses the sender with the answer that a test chose', async () => {
    const answer = '553 5.7.1 Sender address rejected';
    const server = await start({ senderAnswer: answer });
    const client = await SmtpTestClient.connectAndLogIn(server);

    expect(await client.send(letter)).toBe(answer);
    expect(await client.command(`RCPT TO:<${letter.to[0] ?? ''}>`)).toMatch(/^503 /);
    expect(server.messages).toEqual([]);
  });

  it('encrypts from the start when a test asks for that', async () => {
    const server = await start({ security: 'ssl' });
    const socket = connect({
      host: server.host,
      port: server.port,
      ca: server.certificatePem,
      servername: 'localhost',
    });
    const greeting = await new Promise<string>((resolve, reject) => {
      socket.once('data', (data: Buffer) => {
        resolve(data.toString());
      });
      socket.once('error', reject);
    });
    socket.destroy();

    expect(greeting).toMatch(/^220 /);
  });

  it('lists what it was told, connection by connection', async () => {
    const server = await start();
    const client = await SmtpTestClient.connectAndLogIn(server);
    await client.send(letter);
    await client.command('QUIT');

    expect(server.talk).toEqual([
      '(connected)',
      'STARTTLS',
      'EHLO client.example.org',
      plainLogin('person@example.org', 'synthetic-password'),
      'MAIL FROM:<person@example.org>',
      'RCPT TO:<privacy@broker.example.org>',
      'DATA',
      'QUIT',
      '(left)',
    ]);
  });

  it('ends a connection with the answer that a test chose', async () => {
    const client = await SmtpTestClient.connectAndLogIn(
      await start({ quitAnswer: '421 4.3.2 Closing' }),
    );
    expect(await client.command('QUIT')).toBe('421 4.3.2 Closing');
    await expect(client.command('NOOP')).rejects.toThrow('closed');
  });

  it('writes numbered .eml files when given a directory', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'fake-smtp-'));
    try {
      const client = await SmtpTestClient.connectAndLogIn(
        await start({ saveDirectory: directory }),
      );
      await client.send(letter);
      await client.send(letter);

      expect((await readdir(directory)).sort()).toEqual(['001.eml', '002.eml']);
      expect(await readFile(join(directory, '001.eml'), 'utf8')).toBe(
        'X-Envelope-To: privacy@broker.example.org\r\nX-Envelope-From: person@example.org\r\n' +
          'Subject: Removal request\r\n\r\nSynthetic letter.\r\n',
      );
    } finally {
      await rm(directory, { recursive: true });
    }
  });

  it('does not list a letter whose file could not be written', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'fake-smtp-'));
    const server = await start({ saveDirectory: directory });
    const client = await SmtpTestClient.connectAndLogIn(server);
    await rm(directory, { recursive: true });

    await expect(client.send(letter)).rejects.toThrow('closed');
    expect(server.messages).toEqual([]);
  });

  it('answers commands it does not know or that come out of order', async () => {
    const client = await SmtpTestClient.connectAndLogIn(await start());

    expect(await client.command('VRFY person')).toMatch(/^502 /);
    expect(await client.command('RCPT TO:<privacy@broker.example.org>')).toMatch(/^503 /);
    expect(await client.command('DATA')).toMatch(/^503 /);
    expect(await client.command('MAIL FROM:nobody')).toMatch(/^501 /);
    expect(await client.command('MAIL FROM:<person@example.org>')).toMatch(/^250 /);
    expect(await client.command('MAIL FROM:<person@example.org>')).toMatch(/^503 .*Nested MAIL/);
    expect(await client.command('QUIT')).toMatch(/^221 /);
  });

  it('stops while a client is still connected', async () => {
    const server = await start();
    const client = await SmtpTestClient.connectAndLogIn(server);

    await server.stop();

    await expect(client.command('NOOP')).rejects.toThrow('closed');
    await expect(SmtpTestClient.connect(server)).rejects.toThrow('closed');
  });
});
