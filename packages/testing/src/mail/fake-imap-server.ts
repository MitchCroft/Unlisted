import type { MailLogin } from './smtp-test-server.js';

export interface ImapMessage {
  /** Headers, a blank line, then the body. Bare newlines are sent as CRLF. */
  readonly raw: string;
  /** When the mailbox received it (IMAP INTERNALDATE), which SINCE and BEFORE compare. */
  readonly receivedAt: Date;
}

export interface FakeImapServerOptions {
  readonly inbox?: readonly ImapMessage[];
  readonly spam?: readonly ImapMessage[];
  /** Name of the spam folder. Defaults to Gmail's English name. */
  readonly spamFolder?: string;
  /** When set, any other login is refused. By default every login is accepted. */
  readonly login?: MailLogin;
}

export class FakeImapServer {
  readonly host = '127.0.0.1';
  readonly port = 0;
  readonly certificatePem = '';
  readonly spamFolder = '';

  static start(_options: FakeImapServerOptions = {}): Promise<FakeImapServer> {
    return Promise.reject(new Error('FakeImapServer is not implemented yet'));
  }

  deliver(_folder: string, _message: ImapMessage): void {
    throw new Error('FakeImapServer is not implemented yet');
  }

  stop(): Promise<void> {
    return Promise.resolve();
  }
}
