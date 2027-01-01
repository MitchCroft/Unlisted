import type { MailUse } from '../ports/allowed-mail-servers.js';
import { route } from './route.js';
import { object, oneOf, text, wholeNumber } from './shape.js';

/** A mail server that an admin allowed, for an admin. */
export interface AllowedServerAnswer {
  /** For `takeBackMailServer`. */
  readonly number: number;
  readonly host: string;
  readonly port: number;
  readonly use: MailUse;
  /** How many mailboxes use it. Whose they are is not said. */
  readonly mailboxes: number;
}

export interface AllowedServersAnswer {
  readonly servers: readonly AllowedServerAnswer[];
  /** The numbers of those that cannot be read. They allow nothing, and can only be taken back. */
  readonly unreadable: readonly number[];
}

const url = '/api/admin/mail-servers';

/** The list "Allowed mail servers" of the page "Servers". Everybody but an admin gets a 403. */
export const mailServerRoutes = {
  allowedMailServers: route<AllowedServersAnswer>()({ method: 'GET', url, access: 'admin' }),
  allowMailServer: route<undefined>()({
    method: 'POST',
    url,
    access: 'admin',
    // `checkAllowable` has the real limits, and the words for them.
    body: object({
      host: text(1000, 0),
      port: wholeNumber(0, 1_000_000),
      use: oneOf('sending', 'reading'),
    }),
  }),
  /** `mailboxes` is how many of them the page said, and the server counts again. */
  takeBackMailServer: route<undefined>()({
    method: 'POST',
    url: '/api/admin/mail-servers/:server/take-back',
    access: 'admin',
    body: object({ mailboxes: wholeNumber(0, 1_000_000) }),
  }),
} as const;
