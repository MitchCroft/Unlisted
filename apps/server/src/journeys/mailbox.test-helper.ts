import type { MailSettings } from '@unlisted/core';
import { FakeImapServer, FakeSmtpServer } from '@unlisted/testing';
// By path, because the tests of the server as a process have it for themselves.
import { textOf } from '../../../../packages/testing/src/server-process/mail-text.test-helper.js';

/** A mailbox with mail servers of its own, on this machine. All data is synthetic. */
export interface Mailbox {
  readonly username: string;
  readonly password: string;
  readonly settings: MailSettings;
  /** What to trust to connect to it. */
  readonly certificatesPem: string;
  /** What companies got from it, in the order in which it came. */
  readonly delivered: () => readonly { readonly to: string | undefined; readonly text: string }[];
  /** A company answers a letter that it got. */
  readonly answer: (letter: { to: string; subject: string }, text: string) => void;
  readonly stop: () => Promise<void>;
}

export async function startMailbox(username: string): Promise<Mailbox> {
  const password = 'synthetic-app-password';
  const login = { username, password };
  const smtp = await FakeSmtpServer.start({ login });
  const imap = await FakeImapServer.start({ login });
  let answers = 0;
  return {
    ...login,
    settings: {
      username,
      sending: { host: 'localhost', port: smtp.port, security: 'starttls' },
      reading: { host: 'localhost', port: imap.port, security: 'ssl' },
    },
    certificatesPem: smtp.certificatePem + imap.certificatePem,
    delivered: () =>
      smtp.messages.map(({ envelopeTo, raw }) => ({ to: envelopeTo.join(), text: textOf(raw) })),
    answer: ({ to, subject }, text) => {
      answers += 1;
      const head = [
        `From: Privacy <${to}>`,
        `To: ${username}`,
        `Subject: Re: ${subject}`,
        `Message-ID: <answer-${String(answers)}-${username}>`,
        'Content-Type: text/plain; charset=utf-8',
      ];
      imap.deliver('INBOX', { raw: [...head, '', text, ''].join('\n'), receivedAt: new Date() });
    },
    stop: async () => {
      await smtp.stop();
      await imap.stop();
    },
  };
}
