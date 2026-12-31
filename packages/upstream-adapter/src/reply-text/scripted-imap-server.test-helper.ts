import { createServer, type AddressInfo, type Socket } from 'node:net';
import { createSecureContext, TLSSocket } from 'node:tls';
import { createSelfSignedCertificate } from '@unlisted/testing';

/** What the server says to one command. It gets the tag, the command and the rest of the line. */
export type Script = (tag: string, command: string, rest: string, socket: Socket) => string;

export interface ScriptedImapServer {
  readonly port: number;
  readonly certificatePem: string;
  /** Every line, with a mark in front of those that came without encryption. */
  readonly heard: readonly string[];
}

/**
 * A mail server that says what a test wants, also what no honest one would. For a server that behaves,
 * there is `FakeImapServer`.
 */
export async function scriptedImapServer(
  { security = 'ssl', script }: { security?: 'ssl' | 'starttls'; script: Script },
  cleanUp: (stop: () => void) => void,
): Promise<ScriptedImapServer> {
  const { certificatePem, privateKeyPem } = createSelfSignedCertificate();
  const secureContext = createSecureContext({ cert: certificatePem, key: privateKeyPem });
  const heard: string[] = [];
  const sockets = new Set<Socket>();

  const encrypt = (socket: Socket): Socket => {
    const encrypted = new TLSSocket(socket, { isServer: true, secureContext });
    encrypted.on('error', () => socket.destroy());
    return encrypted;
  };
  const talk = (socket: Socket, isEncrypted: boolean): void => {
    let rest = '';
    const read = (data: Buffer): void => {
      const lines = (rest + data.toString('latin1')).split('\r\n');
      rest = lines.pop() ?? '';
      for (const line of lines) {
        heard.push(isEncrypted ? line : `(open) ${line}`);
        const [tag = '', command = '', ...more] = line.split(' ');
        const answer = script(tag, command.toUpperCase(), more.join(' '), socket);
        if (answer !== '') socket.write(Buffer.from(answer, 'latin1'));
        if (
          command === 'STARTTLS' &&
          answer.split('\r\n').some((said) => said.startsWith(`${tag} OK`))
        ) {
          socket.off('data', read);
          talk(encrypt(socket), true);
        }
      }
    };
    socket.on('data', read);
  };

  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    const mine = security === 'ssl' ? encrypt(socket) : socket;
    const greeting = script('', 'HELLO', '', mine);
    if (greeting !== '') mine.write(greeting);
    talk(mine, security === 'ssl');
  });
  cleanUp(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as AddressInfo).port, certificatePem, heard };
}

/** An honest answer to each command that the reader has, for a mailbox with this one mail in the inbox. */
export const honest =
  (mail: string, capabilities = 'IMAP4rev1'): Script =>
  (tag, command, rest) => {
    const done = `${tag} OK done\r\n`;
    if (command === 'HELLO') return '* OK marker\r\n';
    if (command === 'CAPABILITY') return `* CAPABILITY ${capabilities}\r\n${done}`;
    if (command === 'LOGOUT') return `* BYE marker\r\n${done}`;
    if (command !== 'UID') return done;
    if (rest.startsWith('SEARCH')) return `* SEARCH 7\r\n${done}`;
    const id = /^message-id:.*$/im.exec(mail)?.[0] ?? '';
    const piece = rest.includes('HEADER.FIELDS') ? `${id}\r\n\r\n` : mail;
    return `* 1 FETCH (UID 7 BODY[]<0> {${String(piece.length)}}\r\n${piece})\r\n${done}`;
  };
