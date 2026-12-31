/** What a mail server is for: to send the letters, or to read the replies. */
export type MailUse = 'sending' | 'reading';

export interface MailServerInUse {
  /** A name or an IP address as `checkMailSettings` gives it. */
  readonly host: string;
  readonly port: number;
  readonly use: MailUse;
}

/** Which mail servers an admin allowed although they are on a private network or at an unusual port. */
export interface AllowedMailServers {
  /** Only for exactly this name, port and use. The answer can change, so ask each time. */
  isAllowed(server: MailServerInUse): Promise<boolean>;
}
