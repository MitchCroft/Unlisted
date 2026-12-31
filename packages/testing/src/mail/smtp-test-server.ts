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
  /** `ssl` encrypts from the start. By default a client has to ask for it with `STARTTLS`. */
  readonly security?: 'ssl' | 'starttls';
  /** The one-line refusal that every sender gets, for example "553 5.7.1 Sender address rejected". */
  readonly senderAnswer?: `${4 | 5}${string}`;
  /** Recipients containing this text are refused with a permanent 550. */
  readonly refuseRecipientsContaining?: string;
  /**
   * The one-line answer that a recipient gets in place of a yes, for example "553 5.7.1 Sender address
   * rejected". Without one, it is accepted. `number` counts the recipients that this was asked about,
   * from 1.
   */
  readonly recipientAnswer?: (address: string, number: number) => string | undefined;
  /** Letters whose Subject contains this text are refused with a temporary 452, or with `limitAnswer`. */
  readonly limitSubjectsContaining?: string;
  /** The one-line refusal those letters get, for example "554 5.7.1 Message looks like spam". */
  readonly limitAnswer?: `${4 | 5}${string}`;
  /** When set, any other login is refused. By default every login is accepted. */
  readonly login?: MailLogin;
  /** When set, every login gets this one-line refusal, for example "454 4.7.0 Try again later". */
  readonly loginAnswer?: `${4 | 5}${string}`;
  /** It hangs up at this try to sign in, in place of an answer. Counted from 1 in each connection. */
  readonly hangUpAtLogin?: number;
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
  /**
   * Every command that came in, with `(connected)` and `(left)` for the begin and the end of a connection.
   * A password is in it, as the client sent it.
   */
  readonly talk: readonly string[];
  stop(): Promise<void>;
}
