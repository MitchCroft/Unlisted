/** One letter the server accepted. Numbers start at 1 and count accepted letters only. */
export interface SavedMessage {
  readonly number: number;
  readonly envelopeFrom: string;
  readonly envelopeTo: readonly string[];
  /** The message as it was sent, after dot-unstuffing, with CRLF line endings. */
  readonly raw: string;
}

export interface MailLogin {
  readonly username: string;
  readonly password: string;
}

export interface SmtpTestServerOptions {
  /** Recipients containing this text are refused with a permanent 550. */
  readonly refuseRecipientsContaining?: string;
  /**
   * The one-line refusal that a recipient gets, for example "553 5.7.1 Sender address rejected". Without
   * one, it is accepted. `number` counts the recipients that this was asked about, from 1.
   */
  readonly recipientAnswer?: (address: string, number: number) => `${4 | 5}${string}` | undefined;
  /** Letters whose Subject contains this text are refused with a temporary 452, or with `limitAnswer`. */
  readonly limitSubjectsContaining?: string;
  /** The one-line refusal those letters get, for example "554 5.7.1 Message looks like spam". */
  readonly limitAnswer?: `${4 | 5}${string}`;
  /** When set, any other login is refused. By default every login is accepted. */
  readonly login?: MailLogin;
  /** When set, every login gets this one-line refusal, for example "454 4.7.0 Try again later". */
  readonly loginAnswer?: `${4 | 5}${string}`;
  /** The one-line answer to `QUIT`, for example "421 4.3.2 Closing". By default it is a 221. */
  readonly quitAnswer?: `${2 | 4 | 5}${string}`;
  /** When set, each accepted letter is also written here as 001.eml, 002.eml and so on. */
  readonly saveDirectory?: string;
}

/** What the shared contract test needs from a test SMTP server. */
export interface SmtpTestServer {
  readonly host: string;
  readonly port: number;
  /** The self-signed certificate a client has to trust. */
  readonly certificatePem: string;
  readonly messages: readonly SavedMessage[];
  stop(): Promise<void>;
}
