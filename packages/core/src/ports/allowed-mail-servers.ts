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

/** A server on the list. */
export interface AllowedMailServer extends MailServerInUse {
  /** What the audit trail and the log call it. No other server ever gets this number, also not later. */
  readonly number: number;
  /** How many mailboxes are saved with exactly this name, port and use. */
  readonly mailboxes: number;
}

export interface MailServerList {
  /** In the order in which they were allowed. */
  readonly servers: readonly AllowedMailServer[];
  /** The numbers of those that cannot be read. They allow nothing, and can only be taken back. */
  readonly unreadable: readonly number[];
}

/**
 * The list as it is stored. Every answer is from the database at that moment, and nothing is remembered.
 * An entry that `checkAllowable` would not let in allows nothing, whatever wrote it. It does not check who asks.
 */
export interface MailServerListRepository extends AllowedMailServers {
  list(): Promise<MailServerList>;
  /** Gives the number of the new entry. Undefined when the list has this one already. */
  add(server: MailServerInUse): Promise<number | undefined>;
  /**
   * Removes an entry if exactly so many mailboxes use it. Otherwise nothing changes, and the answer is how
   * many do. For one that cannot be read, that is none. Undefined when there is no such entry.
   */
  takeBack(
    number: number,
    mailboxes: number,
  ): Promise<{ readonly taken: boolean; readonly mailboxes: number } | undefined>;
}
