import { connect as connectTcp } from 'node:net';
import { connect as connectTls } from 'node:tls';
import { LineConnection } from './line-connection.js';

interface ServerAddress {
  readonly host: string;
  readonly port: number;
  readonly certificatePem: string;
}

/** A bare SMTP client for tests: sends one command, returns the last line of the reply. */
export class SmtpTestClient {
  private constructor(private connection: LineConnection) {}

  /** Connects in the clear and reads the greeting. */
  static async connect(server: ServerAddress): Promise<SmtpTestClient> {
    const client = new SmtpTestClient(
      new LineConnection(connectTcp({ host: server.host, port: server.port })),
    );
    await client.reply();
    return client;
  }

  /** Connects, upgrades to TLS while verifying the certificate, and logs in. */
  static async connectAndLogIn(server: ServerAddress): Promise<SmtpTestClient> {
    const client = await SmtpTestClient.connect(server);
    await client.startTls(server.certificatePem);
    await client.command('EHLO client.example.org');
    await client.command(plainLogin('person@example.org', 'synthetic-password'));
    return client;
  }

  async startTls(certificatePem: string): Promise<void> {
    await this.command('STARTTLS');
    const socket = connectTls({
      socket: this.connection.detach(),
      ca: certificatePem,
      servername: 'localhost',
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('secureConnect', resolve);
      socket.once('error', reject);
    });
    this.connection = new LineConnection(socket);
  }

  async command(line: string): Promise<string> {
    return (await this.commandLines(line)).at(-1) ?? '';
  }

  /** Every line of the reply, for commands such as EHLO that answer with several. */
  async commandLines(line: string): Promise<string[]> {
    this.connection.write(Buffer.from(`${line}\r\n`));
    return this.reply();
  }

  /** Sends one letter and returns the first refusal, or the reply to the finished letter. */
  async send(letter: { from: string; to: readonly string[]; raw: string }): Promise<string> {
    const steps = [
      `MAIL FROM:<${letter.from}>`,
      ...letter.to.map((address) => `RCPT TO:<${address}>`),
      'DATA',
    ];
    for (const step of steps) {
      const reply = await this.command(step);
      if (!/^[23]/.test(reply)) {
        await this.command('RSET');
        return reply;
      }
    }
    const stuffed = letter.raw.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
    return this.command(`${stuffed}\r\n.`);
  }

  close(): void {
    this.connection.end();
  }

  private async reply(): Promise<string[]> {
    const lines: string[] = [];
    for (;;) {
      const line = await this.connection.readLine();
      if (line === undefined) throw new Error('The SMTP server closed the connection');
      lines.push(line);
      if (!/^\d{3}-/.test(line)) return lines;
    }
  }
}

export function plainLogin(username: string, password: string): string {
  return `AUTH PLAIN ${Buffer.from(`\0${username}\0${password}`).toString('base64')}`;
}

/** A bare IMAP client for tests: returns everything the server said for one command. */
export class ImapTestClient {
  private nextTag = 1;

  private constructor(private readonly connection: LineConnection) {}

  static async connect(server: ServerAddress): Promise<ImapTestClient> {
    const socket = connectTls({
      host: server.host,
      port: server.port,
      ca: server.certificatePem,
      servername: 'localhost',
    });
    const client = new ImapTestClient(new LineConnection(socket));
    if ((await client.connection.readLine()) === undefined) {
      throw new Error('The IMAP server closed the connection');
    }
    return client;
  }

  static async connectAndLogIn(server: ServerAddress): Promise<ImapTestClient> {
    const client = await ImapTestClient.connect(server);
    await client.command('LOGIN person@example.org "synthetic-password"');
    return client;
  }

  /** The final line is the tagged result with the tag removed. */
  async command(text: string): Promise<string[]> {
    const tag = `A${String(this.nextTag++)}`;
    this.connection.write(`${tag} ${text}\r\n`);
    return this.readUntilTagged(tag);
  }

  /** Sends a command whose last argument is a literal, waiting for the server to ask for it. */
  async commandWithLiteral(text: string, literal: string): Promise<string[]> {
    const tag = `A${String(this.nextTag++)}`;
    this.connection.write(`${tag} ${text} {${String(Buffer.byteLength(literal))}}\r\n`);
    const goAhead = await this.connection.readLine();
    if (goAhead?.startsWith('+') !== true)
      throw new Error('The server did not ask for the literal');
    this.connection.write(`${literal}\r\n`);
    return this.readUntilTagged(tag);
  }

  close(): void {
    this.connection.end();
  }

  private async readUntilTagged(tag: string): Promise<string[]> {
    const lines: string[] = [];
    for (;;) {
      let line = await this.connection.readLine();
      if (line === undefined) throw new Error('The IMAP server closed the connection');
      const literal = /\{(\d+)\}$/.exec(line);
      if (literal !== null) {
        const bytes = await this.connection.readBytes(Number(literal[1]));
        const rest = await this.connection.readLine();
        line = `${line}\r\n${bytes?.toString('utf8') ?? ''}${rest ?? ''}`;
      }
      if (line.startsWith(`${tag} `)) return [...lines, line.slice(tag.length + 1)];
      lines.push(line);
    }
  }
}
