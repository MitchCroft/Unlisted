import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  asRequestRef,
  Secret,
  type FoundMail,
  type LetterThatWent,
  type MailboxLogin,
  type FoundTexts,
} from '@unlisted/core';
import {
  FakeImapServer,
  NEVER_STOPS,
  RecordingLogger,
  type FakeImapServerOptions,
  type ImapMessage,
} from '@unlisted/testing';
import { mailServersOnLoopback } from '../mail-servers.test-helper.js';
import { sandboxOnThisMachine } from '../sandbox/sandbox-for-tests.test-helper.js';
import {
  SubprocessReplyTextReader,
  type ReplyTextReaderParts,
} from './subprocess-reply-text-reader.js';

export const machine = await sandboxOnThisMachine();

export const ZOE = 'zoe@example.org';
export const PASSWORD = 'synthetic-marker-password';
export const REF = asRequestRef('req-1a2b3c4d');
export const OTHER_REF = asRequestRef('req-5e6f7a8b');
export const LETTER = '<letter-1@example.org>';

/** Two letters that went: one with an id, and one that somebody sent by hand. */
export const LETTERS: readonly LetterThatWent[] = [
  {
    ref: REF,
    sentAt: new Date('2026-12-01T10:00:00Z'),
    mailIds: ['<letter-0@example.org>', LETTER],
  },
  { ref: OTHER_REF, sentAt: new Date('2026-12-02T10:00:00Z'), mailIds: [] },
];

export const ARRIVED = new Date('2026-12-20T10:30:00Z');

/** A mail with this id. By default it names the request in its subject. */
export function mail(
  id: string | undefined,
  body: string,
  {
    subject = `Re: [${REF}]`,
    headers = [],
    from = 'Alpha <privacy@alpha.example.net>',
  }: {
    readonly subject?: string;
    readonly headers?: readonly string[];
    readonly from?: string;
  } = {},
): ImapMessage {
  return {
    raw: [
      `From: ${from}`,
      `To: ${ZOE}`,
      `Subject: ${subject}`,
      ...(id === undefined ? [] : [`Message-ID: ${id}`]),
      ...headers,
      '',
      body,
    ].join('\n'),
    receivedAt: ARRIVED,
  };
}

/** A folder for one test, with what the reader needs. */
export class Bench {
  readonly logger = new RecordingLogger();
  readonly root = realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-replies-test-')));
  readonly temporary = join(this.root, 'temporary');
  readonly certificates = join(this.root, 'certificates.pem');

  constructor(private readonly cleanUp: (work: () => Promise<void> | void) => void) {
    mkdirSync(this.temporary, { mode: 0o700 });
    mkdirSync(join(this.root, 'package'));
    writeFileSync(this.certificates, '');
    cleanUp(() => {
      rmSync(this.root, { recursive: true });
    });
  }

  get upstream(): ReplyTextReaderParts['upstream'] {
    return {
      python: machine?.python ?? '',
      packageFolder: join(this.root, 'package'),
      ownPorts: [],
      acceptWeaker: false,
      strict: true,
    };
  }

  reader(more: Partial<ReplyTextReaderParts> = {}): SubprocessReplyTextReader {
    return new SubprocessReplyTextReader({
      upstream: this.upstream,
      inherited: {},
      certificates: this.certificates,
      mailServers: mailServersOnLoopback(),
      temporaryFolder: this.temporary,
      logger: this.logger,
      ...more,
    });
  }

  trust(certificatePem: string): void {
    writeFileSync(this.certificates, certificatePem);
  }

  async server(options: FakeImapServerOptions = {}): Promise<FakeImapServer> {
    const server = await FakeImapServer.start({
      login: { username: ZOE, password: PASSWORD },
      ...options,
    });
    this.cleanUp(() => server.stop());
    this.trust(server.certificatePem);
    return server;
  }

  read(
    server: { readonly port: number },
    mailIds: readonly string[],
    more: Partial<ReplyTextReaderParts> = {},
  ): Promise<FoundTexts> {
    return this.reader(more).read(
      mailboxAt(server.port),
      { mailIds, letters: LETTERS },
      NEVER_STOPS,
    );
  }

  /** What is found for each of these mails, which all have an id of their own. */
  async readAll(mails: readonly ImapMessage[]): Promise<readonly FoundMail[]> {
    const ids = mails.map(({ raw }) => /^Message-ID: (.*)$/m.exec(raw)?.[1] ?? '');
    return (await this.read(await this.server({ inbox: mails }), ids)).mails;
  }

  /** The command lines of all readers of this test that run now. */
  running(): string[] {
    return this.processes().map(({ line }) => line);
  }

  /** What the system lets each reader of this test have, one limit in a line. */
  limits(): string[] {
    return this.processes().map(({ id }) => readFileSync(`/proc/${id}/limits`, 'utf8'));
  }

  private processes(): { readonly id: string; readonly line: string }[] {
    return readdirSync('/proc')
      .filter((name) => /^\d+$/.test(name))
      .map((id) => {
        try {
          return { id, line: readFileSync(`/proc/${id}/cmdline`, 'utf8') };
        } catch {
          return { id, line: '' };
        }
      })
      .filter(({ line }) => line.includes('read_replies.py') && line.includes(this.root));
  }
}

export const mailboxAt = (
  port: number,
  {
    security = 'ssl',
    host = 'localhost',
    mailboxes,
  }: {
    readonly security?: 'ssl' | 'starttls';
    readonly host?: string;
    readonly mailboxes?: readonly string[];
  } = {},
): MailboxLogin => ({
  settings: {
    username: ZOE,
    sending: { host: 'mail.example.org', port: 587, security: 'starttls' },
    reading: { host, port, security },
    ...(mailboxes === undefined ? {} : { mailboxes }),
  },
  password: new Secret(PASSWORD),
});
