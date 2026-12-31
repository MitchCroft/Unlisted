import { writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import type { Socket } from 'node:net';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { TLSSocket } from 'node:tls';
import { LineConnection } from './line-connection.js';
import { LoopbackListener } from './loopback-listener.js';
import { headerValues } from './message-headers.js';
import type { SelfSignedCertificate } from './self-signed-certificate.js';
import { createSelfSignedCertificate } from './self-signed-certificate.js';
import type { SavedMessage, SmtpTestServer, SmtpTestServerOptions } from './smtp-test-server.js';

/**
 * A local mail server that keeps letters instead of delivering them.
 *
 * Ported from tools/reference-lab/fake_smtp.py, the server the upstream research was run against:
 * STARTTLS and a login are required, a refused recipient gets 550 and a limited subject gets 452
 * unless the test chose another answer.
 */
export class FakeSmtpServer implements SmtpTestServer {
  /** The address the server is really bound to. */
  readonly host: string;
  readonly port: number;
  readonly certificatePem: string;

  private constructor(
    private readonly listener: LoopbackListener,
    private readonly saved: readonly SavedMessage[],
    private readonly heard: readonly string[],
    certificatePem: string,
  ) {
    this.host = listener.address.address;
    this.port = listener.address.port;
    this.certificatePem = certificatePem;
  }

  static async start(options: SmtpTestServerOptions = {}): Promise<FakeSmtpServer> {
    if (options.saveDirectory !== undefined)
      await mkdir(options.saveDirectory, { recursive: true });
    const certificate = createSelfSignedCertificate();
    const saved: SavedMessage[] = [];
    const heard: string[] = [];
    const asked = { recipients: 0 };
    const server = createServer((socket) => {
      heard.push('(connected)');
      new SmtpSession(socket, certificate, options, saved, heard, asked)
        .run()
        .catch(() => {
          // For example the save directory was removed: hang up, so the client sees a failure.
          socket.destroy();
        })
        .finally(() => heard.push('(left)'));
    });
    return new FakeSmtpServer(
      await LoopbackListener.listen(server),
      saved,
      heard,
      certificate.certificatePem,
    );
  }

  get messages(): readonly SavedMessage[] {
    return [...this.saved];
  }

  get talk(): readonly string[] {
    return [...this.heard];
  }

  stop(): Promise<void> {
    return this.listener.stop();
  }
}

class SmtpSession {
  private connection: LineConnection;
  private encrypted: boolean;
  private loggedIn = false;
  private logins = 0;
  private sender: string | undefined;
  private recipients: string[] = [];

  constructor(
    socket: Socket,
    private readonly certificate: SelfSignedCertificate,
    private readonly options: SmtpTestServerOptions,
    private readonly saved: SavedMessage[],
    private readonly heard: string[],
    /** Counts for all connections. */
    private readonly asked: { recipients: number },
  ) {
    this.encrypted = options.security === 'ssl';
    this.connection = new LineConnection(this.encrypted ? this.encrypt(socket) : socket);
  }

  async run(): Promise<void> {
    this.reply('220 localhost fake SMTP server');
    for (;;) {
      const line = await this.connection.readLine();
      if (line === undefined) return;
      this.heard.push(line);
      const [verb = '', ...rest] = line.split(' ');
      if (verb.toUpperCase() === 'QUIT') {
        this.reply(this.options.quitAnswer ?? '221 2.0.0 Bye');
        this.connection.end();
        return;
      }
      if (verb.toUpperCase() === 'AUTH' && (this.logins += 1) === this.options.hangUpAtLogin) {
        this.connection.end();
        return;
      }
      await this.handle(verb.toUpperCase(), rest.join(' ').trim());
    }
  }

  private async handle(verb: string, argument: string): Promise<void> {
    switch (verb) {
      case 'EHLO':
        this.forgetLetter();
        this.reply(
          '250-localhost',
          '250-8BITMIME',
          this.encrypted ? '250 AUTH PLAIN LOGIN' : '250 STARTTLS',
        );
        return;
      case 'HELO':
      case 'RSET':
        this.forgetLetter();
        this.reply('250 2.0.0 OK');
        return;
      case 'NOOP':
        this.reply('250 2.0.0 OK');
        return;
      case 'STARTTLS':
        this.startTls();
        return;
      case 'AUTH':
      case 'MAIL':
      case 'RCPT':
      case 'DATA':
        if (!this.encrypted) this.reply('530 5.7.0 Must issue a STARTTLS command first');
        else if (verb === 'AUTH') await this.logIn(argument);
        else if (!this.loggedIn) this.reply('530 5.7.0 Authentication required');
        else if (verb === 'MAIL') this.startLetter(argument);
        else if (verb === 'RCPT') this.addRecipient(argument);
        else await this.receiveLetter();
        return;
      default:
        this.reply('502 5.5.2 Command not recognised');
    }
  }

  private startTls(): void {
    if (this.encrypted) {
      this.reply('503 5.5.1 Already encrypted');
      return;
    }
    this.reply('220 2.0.0 Ready to start TLS');
    this.connection = new LineConnection(this.encrypt(this.connection.detach()));
    this.encrypted = true;
    this.forgetLetter();
  }

  private encrypt(socket: Socket): TLSSocket {
    return new TLSSocket(socket, {
      isServer: true,
      cert: this.certificate.certificatePem,
      key: this.certificate.privateKeyPem,
    });
  }

  private async logIn(argument: string): Promise<void> {
    const [mechanism = '', initial] = argument.split(' ');
    let username: string | undefined;
    let password: string | undefined;
    if (mechanism.toUpperCase() === 'PLAIN') {
      const answer = decodeBase64(initial ?? (await this.ask('')));
      [, username, password] = answer.split('\0');
    } else if (mechanism.toUpperCase() === 'LOGIN') {
      username = decodeBase64(initial ?? (await this.ask('Username:')));
      password = decodeBase64(await this.ask('Password:'));
    } else {
      this.reply('504 5.5.4 Unsupported authentication mechanism');
      return;
    }
    const { login: expected, loginAnswer } = this.options;
    this.loggedIn =
      loginAnswer === undefined &&
      (expected === undefined ||
        (username === expected.username && password === expected.password));
    this.reply(
      this.loggedIn
        ? '235 2.7.0 Authentication successful'
        : (loginAnswer ?? '535 5.7.8 Username and password not accepted'),
    );
  }

  private async ask(prompt: string): Promise<string> {
    this.reply(`334 ${Buffer.from(prompt).toString('base64')}`);
    return (await this.connection.readLine()) ?? '';
  }

  private startLetter(argument: string): void {
    const address = /^FROM:\s*<([^>]*)>/i.exec(argument)?.[1];
    if (address === undefined) {
      this.reply('501 5.5.4 Syntax: MAIL FROM:<address>');
      return;
    }
    if (this.sender !== undefined) {
      this.reply('503 5.5.1 Nested MAIL command');
      return;
    }
    const { senderAnswer } = this.options;
    if (senderAnswer === undefined) this.sender = address;
    this.reply(senderAnswer ?? '250 2.1.0 OK');
  }

  private addRecipient(argument: string): void {
    const address = /^TO:\s*<([^>]+)>/i.exec(argument)?.[1];
    const refused = this.options.refuseRecipientsContaining;
    if (this.sender === undefined) {
      this.reply('503 5.5.1 Need MAIL before RCPT');
    } else if (address === undefined) {
      this.reply('501 5.5.4 Syntax: RCPT TO:<address>');
    } else if (refused !== undefined && address.includes(refused)) {
      this.reply('550 5.1.1 No such user here');
    } else {
      const answer = this.options.recipientAnswer?.(address, (this.asked.recipients += 1));
      if (answer === undefined) this.recipients.push(address);
      this.reply(answer ?? '250 2.1.5 OK');
    }
  }

  private async receiveLetter(): Promise<void> {
    const envelopeFrom = this.sender;
    const envelopeTo = this.recipients;
    if (envelopeFrom === undefined || envelopeTo.length === 0) {
      this.reply('503 5.5.1 Need RCPT before DATA');
      return;
    }
    this.reply('354 End data with <CR><LF>.<CR><LF>');
    let content = '';
    for (;;) {
      const line = await this.connection.readLine();
      if (line === undefined) return;
      if (line === '.') break;
      content += `${line.startsWith('.') ? line.slice(1) : line}\r\n`;
    }
    this.forgetLetter();

    const raw = Buffer.from(content, 'latin1').toString('utf8');
    const limited = this.options.limitSubjectsContaining;
    if (
      limited !== undefined &&
      headerValues(raw, 'subject').some((subject) => subject.includes(limited))
    ) {
      this.reply(this.options.limitAnswer ?? '452 4.5.3 Too many messages, try again later');
      return;
    }
    const message: SavedMessage = {
      number: this.saved.length + 1,
      envelopeFrom,
      envelopeTo,
      raw,
    };
    // Written first, so that a letter is listed only once its file exists. Writing synchronously
    // keeps two connections from taking the same number.
    this.writeToDisk(message);
    this.saved.push(message);
    this.reply('250 2.0.0 OK');
  }

  private writeToDisk(message: SavedMessage): void {
    if (this.options.saveDirectory === undefined) return;
    writeFileSync(
      join(this.options.saveDirectory, `${String(message.number).padStart(3, '0')}.eml`),
      `X-Envelope-To: ${message.envelopeTo.join(',')}\r\n` +
        `X-Envelope-From: ${message.envelopeFrom}\r\n${message.raw}`,
    );
  }

  private forgetLetter(): void {
    this.sender = undefined;
    this.recipients = [];
  }

  private reply(...lines: readonly string[]): void {
    this.connection.write(lines.map((line) => `${line}\r\n`).join(''));
  }
}

function decodeBase64(text: string): string {
  return Buffer.from(text, 'base64').toString('utf8');
}
