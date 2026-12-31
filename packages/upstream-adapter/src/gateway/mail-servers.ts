import type { MailServerInUse } from '@unlisted/core';
import type { MailEnvironment } from '../job-environment.js';

/**
 * The mail servers that a job with these settings connects to. They are read from what the job gets, and not
 * from what the person saved, so that nothing between the two can lead a job elsewhere.
 */
export function mailServersIn(mail: MailEnvironment): readonly MailServerInUse[] {
  const all = [
    { host: mail.FDB_SMTP_HOST, port: mail.FDB_SMTP_PORT, use: 'sending' },
    { host: mail.FDB_IMAP_HOST, port: mail.FDB_IMAP_PORT, use: 'reading' },
  ] as const;
  return all.flatMap(({ host, port, use }) =>
    host === undefined ? [] : [{ host, port: Number(port), use }],
  );
}
