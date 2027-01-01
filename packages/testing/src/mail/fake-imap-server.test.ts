import { afterEach, describe, expect, it } from 'vitest';
import type { FakeImapServerOptions, ImapMessage } from './fake-imap-server.js';
import { FakeImapServer } from './fake-imap-server.js';
import { ImapTestClient } from './test-clients.js';

function reply(subject: string, day: string, body = 'We received your request.'): ImapMessage {
  return {
    raw: `From: Broker <privacy@broker.example.org>\nTo: person@example.org\nSubject: ${subject}\n\n${body}`,
    receivedAt: new Date(`${day}T10:30:00Z`),
  };
}

describe('[mail-contract] FakeImapServer', () => {
  const servers: FakeImapServer[] = [];

  async function connect(
    options: FakeImapServerOptions,
  ): Promise<{ server: FakeImapServer; client: ImapTestClient }> {
    const server = await FakeImapServer.start(options);
    servers.push(server);
    return { server, client: await ImapTestClient.connectAndLogIn(server) };
  }

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.stop()));
  });

  const inbox = [
    reply('Re: request [req-1]', '2026-12-01'),
    reply('Re: request [req-2]', '2026-12-20', 'Ihre Löschung ist erledigt.'),
  ];

  it('listens on the loopback address only, because it accepts any login', async () => {
    const { server } = await connect({});

    expect(server.host).toBe('127.0.0.1');
  });

  it('serves a scripted reply unchanged over TLS', async () => {
    const { client } = await connect({ inbox });

    expect(await client.command('EXAMINE INBOX')).toEqual(
      expect.arrayContaining(['* 2 EXISTS', expect.stringMatching(/^OK \[READ-ONLY\]/)]),
    );
    const raw = inbox[1]?.raw.replaceAll('\n', '\r\n') ?? '';
    expect(await client.command('FETCH 2 (BODY.PEEK[])')).toEqual([
      `* 2 FETCH (BODY[] {${String(Buffer.byteLength(raw))}}\r\n${raw})`,
      'OK FETCH completed',
    ]);
  });

  it('serves the spam folder separately and lists it', async () => {
    const { client, server } = await connect({ spam: [reply('In spam', '2026-12-05')] });

    expect(server.spamFolder).toBe('[Gmail]/Spam');
    expect(await client.command('LIST "" "*"')).toEqual([
      '* LIST (\\HasNoChildren) "/" "INBOX"',
      '* LIST (\\HasNoChildren \\Junk) "/" "[Gmail]/Spam"',
      'OK LIST completed',
    ]);
    expect(await client.command('EXAMINE INBOX')).toContain('* 0 EXISTS');
    expect(await client.command('EXAMINE "[Gmail]/Spam"')).toContain('* 1 EXISTS');
    expect(await client.command('SEARCH SUBJECT "in spam"')).toContain('* SEARCH 1');
  });

  it('can name the spam folder as another provider does', async () => {
    const { client } = await connect({ spamFolder: 'Junk' });

    expect((await client.command('SELECT Junk')).at(-1)).toMatch(/^OK/);
  });

  it('reports a folder that does not exist', async () => {
    const { client } = await connect({});

    expect((await client.command('SELECT "No such folder"')).at(-1)).toMatch(/^NO \[NONEXISTENT\]/);
    expect((await client.command('SEARCH ALL')).at(-1)).toMatch(/^BAD/);
  });

  it('serves replies delivered while the server is running', async () => {
    const { client, server } = await connect({ inbox });
    await client.command('SELECT INBOX');

    server.deliver('INBOX', reply('Re: request [req-3]', '2026-12-28'));

    expect(await client.command('NOOP')).toContain('* 3 EXISTS');
    expect(await client.command('SEARCH SUBJECT req-3')).toContain('* SEARCH 3');
    expect(() => {
      server.deliver('No such folder', reply('x', '2026-12-28'));
    }).toThrow('No such folder');
  });

  it('can lose its messages, and never gives the number of one to another', async () => {
    const { client, server } = await connect({ inbox });
    await client.command('SELECT INBOX');
    const [last] = /\d+$/.exec((await client.command('UID SEARCH SUBJECT req-2'))[0] ?? '') ?? [];

    server.empty('INBOX');
    expect(await client.command('SEARCH ALL')).toContain('* SEARCH');
    server.deliver('INBOX', reply('Re: request [req-3]', '2026-12-28'));
    expect(await client.command('UID SEARCH ALL')).toContain(
      `* SEARCH ${String(Number(last) + 1)}`,
    );
  });

  it.each([
    ['ALL', '1 2'],
    ['SINCE 20-Dec-2026', '2'],
    ['BEFORE "20-Dec-2026"', '1'],
    ['ON 1-Dec-2026', '1'],
    ['FROM "broker.example.org"', '1 2'],
    ['TO person SUBJECT req-2', '2'],
    ['HEADER Subject "[req-1]"', '1'],
    ['BODY received', '1'],
    ['TEXT req-2', '2'],
    ['NOT SUBJECT req-2', '1'],
    ['OR SUBJECT req-1 SUBJECT req-2', '1 2'],
    ['(UNSEEN SINCE 1-Dec-2026) 2:*', '2'],
    ['UID 101', '1'],
    ['CHARSET UTF-8 SUBJECT req-1', '1'],
    ['SEEN', ''],
  ])('searches by %s', async (criteria, expected) => {
    const { client } = await connect({ inbox });
    await client.command('EXAMINE INBOX');

    expect(await client.command(`SEARCH ${criteria}`)).toEqual([
      `* SEARCH ${expected}`.trimEnd(),
      'OK SEARCH completed',
    ]);
  });

  it('accepts a search term sent as a literal', async () => {
    const { client } = await connect({ inbox });
    await client.command('EXAMINE INBOX');

    expect(await client.commandWithLiteral('SEARCH CHARSET UTF-8 BODY', 'Löschung')).toContain(
      '* SEARCH 2',
    );
  });

  it('keeps UIDs distinct from sequence numbers', async () => {
    const { client } = await connect({ inbox });
    await client.command('EXAMINE INBOX');

    expect(await client.command('UID SEARCH SUBJECT req-2')).toContain('* SEARCH 102');
    expect(await client.command('UID FETCH 102 (FLAGS)')).toEqual([
      '* 2 FETCH (UID 102 FLAGS ())',
      'OK FETCH completed',
    ]);
    expect(await client.command('UID FETCH 2 (FLAGS)')).toEqual(['OK FETCH completed']);
  });

  it('gives the UID once when a UID FETCH also asks for it', async () => {
    const { client } = await connect({ inbox });
    await client.command('EXAMINE INBOX');

    expect(await client.command('UID FETCH 101 (UID FLAGS)')).toContain(
      '* 1 FETCH (UID 101 FLAGS ())',
    );
  });

  it('sends the exact bytes when a partial fetch cuts a character in two', async () => {
    const { client } = await connect({ inbox: [reply('x', '2026-12-01', 'ö!')] });
    await client.command('EXAMINE INBOX');

    const [half] = await client.command('FETCH 1 BODY.PEEK[TEXT]<1.1>');
    expect(half).toBe('* 1 FETCH (BODY[TEXT]<1> {1}\r\n\ufffd)');
    expect((await client.command('NOOP')).at(-1)).toBe('OK NOOP completed');
  });

  it('serves headers, parts of the text, size and arrival time', async () => {
    const { client } = await connect({ inbox });
    await client.command('EXAMINE INBOX');

    const [headers] = await client.command('FETCH 1 BODY.PEEK[HEADER.FIELDS (SUBJECT)]');
    expect(headers).toContain('\r\nSubject: Re: request [req-1]\r\n\r\n)');
    const [text] = await client.command('FETCH 1 BODY[TEXT]<3.8>');
    expect(text).toBe('* 1 FETCH (BODY[TEXT]<3> {8}\r\nreceived)');
    const [header] = await client.command('FETCH 1 RFC822.HEADER');
    expect(header).toMatch(/Subject: Re: request \[req-1\]\r\n\r\n\)$/);
    expect(await client.command('FETCH 1 (INTERNALDATE RFC822.SIZE)')).toContain(
      `* 1 FETCH (INTERNALDATE "01-Dec-2026 10:30:00 +0000" RFC822.SIZE ${String(
        inbox[0]?.raw.replaceAll('\n', '\r\n').length ?? 0,
      )})`,
    );
  });

  it('marks a letter read only when it is fetched without PEEK from a writable folder', async () => {
    const { client } = await connect({ inbox });

    await client.command('EXAMINE INBOX');
    await client.command('FETCH 1 (BODY[])');
    expect(await client.command('SEARCH SEEN')).toContain('* SEARCH');

    await client.command('SELECT INBOX');
    await client.command('FETCH 1 (BODY.PEEK[])');
    expect(await client.command('SEARCH SEEN')).toContain('* SEARCH');
    await client.command('FETCH 1 (RFC822)');
    expect(await client.command('SEARCH SEEN')).toContain('* SEARCH 1');
    expect(await client.command('STATUS INBOX (MESSAGES UNSEEN)')).toContain(
      '* STATUS "INBOX" (MESSAGES 2 UNSEEN 1)',
    );
  });

  it('needs a login, and refuses a wrong password when one is set', async () => {
    const server = await FakeImapServer.start({
      login: { username: 'person@example.org', password: 'a "quoted" \\ password' },
    });
    servers.push(server);
    const client = await ImapTestClient.connect(server);

    expect((await client.command('SELECT INBOX')).at(-1)).toMatch(/^BAD/);
    expect((await client.command('LOGIN person@example.org wrong')).at(-1)).toMatch(
      /^NO \[AUTHENTICATIONFAILED\]/,
    );
    expect(
      (await client.command('LOGIN person@example.org "a \\"quoted\\" \\\\ password"')).at(-1),
    ).toMatch(/^OK/);
  });

  it('says so when asked for something it does not support, instead of guessing', async () => {
    const { client } = await connect({ inbox });
    await client.command('EXAMINE INBOX');

    for (const command of [
      'SEARCH LARGER 10',
      'SEARCH SINCE yesterday',
      'SEARCH SUBJECT',
      'FETCH 1 (BODYSTRUCTURE)',
      'FETCH one (FLAGS)',
      'STORE 1 +FLAGS (\\Deleted)',
      'SEARCH (ALL',
    ]) {
      expect((await client.command(command)).at(-1), command).toMatch(/^BAD/);
    }
    expect((await client.command('SEARCH ALL')).at(-1)).toMatch(/^OK/);
  });

  it('keeps what it was asked, and shows what a client changed', async () => {
    const { client, server } = await connect({ inbox });
    const before = server.contents;
    await client.command('SELECT INBOX');
    await client.command('FETCH 1 (BODY.PEEK[])');
    expect(server.talk.slice(1)).toEqual(['SELECT INBOX', 'FETCH 1 (BODY.PEEK[])']);
    expect(server.contents).toEqual(before);

    await client.command('FETCH 1 (BODY[])');
    expect(server.contents).not.toEqual(before);
  });

  it('lets a client make folders and move letters only when it is told to', async () => {
    const closed = await connect({ inbox });
    expect(await closed.client.command('CAPABILITY')).toContain('* CAPABILITY IMAP4rev1');
    await closed.client.command('SELECT INBOX');
    for (const command of ['CREATE Filed', 'SUBSCRIBE Filed', 'UID MOVE 101 INBOX']) {
      expect((await closed.client.command(command)).at(-1), command).toMatch(/^BAD/);
    }

    const { client, server } = await connect({ inbox, takesChanges: true });
    expect(await client.command('CAPABILITY')).toContain('* CAPABILITY IMAP4rev1 MOVE');
    expect((await client.command('CREATE Filed')).at(-1)).toMatch(/^OK/);
    expect((await client.command('SUBSCRIBE Filed')).at(-1)).toMatch(/^OK/);
    await client.command('EXAMINE INBOX');
    const before = server.contents;
    expect((await client.command('UID MOVE 101 Filed')).at(-1)).toMatch(/^NO \[READ-ONLY\]/);
    expect(server.contents).toEqual(before);
    await client.command('SELECT INBOX');
    expect((await client.command('UID MOVE 101 Elsewhere')).at(-1)).toMatch(/^NO \[TRYCREATE\]/);
    expect(await client.command('UID MOVE 101 Filed')).toEqual([
      '* 1 EXPUNGE',
      'OK MOVE completed',
    ]);
    expect(await client.command('SEARCH ALL')).toContain('* SEARCH 1');
    expect(await client.command('EXAMINE Filed')).toContain('* 1 EXISTS');
    expect(await client.command('SEARCH SUBJECT req-1')).toContain('* SEARCH 1');
  });

  it('logs out, and stops while a client is still connected', async () => {
    const { client, server } = await connect({});
    const other = await ImapTestClient.connectAndLogIn(server);

    expect(await client.command('LOGOUT')).toEqual([
      expect.stringMatching(/^\* BYE/),
      'OK LOGOUT completed',
    ]);
    await server.stop();

    await expect(other.command('NOOP')).rejects.toThrow('closed');
  });
});
