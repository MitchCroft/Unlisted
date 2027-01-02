import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { LoopbackListener } from '../mail/loopback-listener.js';
import { createSelfSignedCertificate } from '../mail/self-signed-certificate.js';

export interface FakeNtfyServerOptions {
  /** With a certificate of its own for `localhost`, see `certificatePem`. */
  readonly https?: boolean;
  /** The name in its address. It has to end in `localhost`, or the tests may not connect to it. */
  readonly host?: string;
}

/** A request as it came, whatever became of it. */
export interface NtfyRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

type Answer = (request: IncomingMessage, response: ServerResponse) => void;

/** What ntfy's documentation says a topic can be. */
const TOPIC = /^[-_A-Za-z0-9]{1,64}$/;

/**
 * An ntfy server on this machine that takes messages as JSON.
 *
 * Made from ntfy's documentation ("Publish as JSON", "Authentication" and "Access control", read in January
 * 2027), and not from a real server: a message is a POST to the address itself with a `topic`, a successful
 * answer repeats the message with an `id` and `"event": "message"`, and an error has a `code` and an `http`
 * status. Whoever has no right to a topic gets 403, and somebody whom it does not know 401.
 */
export class FakeNtfyServer {
  /** Scheme, name and port. */
  readonly address: string;
  /** What to trust to connect to it. Undefined without `https`. */
  readonly certificatePem: string | undefined;
  readonly requests: NtfyRequest[] = [];
  /** The messages that it took, as they came. */
  readonly messages: Readonly<Record<string, unknown>>[] = [];
  /** The `Authorization` that it insists on. Undefined for an open server. */
  insistsOn: string | undefined;

  private instead: Answer | undefined;
  private readonly waiting = new Set<() => void>();

  private constructor(
    private readonly listener: LoopbackListener,
    host: string,
    certificatePem: string | undefined,
  ) {
    const scheme = certificatePem === undefined ? 'http' : 'https';
    this.address = `${scheme}://${host}:${String(listener.address.port)}`;
    this.certificatePem = certificatePem;
  }

  static async start({
    https = false,
    host = 'localhost',
  }: FakeNtfyServerOptions = {}): Promise<FakeNtfyServer> {
    const certificate = https ? createSelfSignedCertificate() : undefined;
    const answer: Answer = (request, response) => {
      void readBody(request).then((body) => {
        server.take(request, body, response);
      });
    };
    const listener = await LoopbackListener.listen(
      certificate === undefined
        ? createServer(answer)
        : createTlsServer(
            { cert: certificate.certificatePem, key: certificate.privateKeyPem },
            answer,
          ),
    );
    const server = new FakeNtfyServer(listener, host, certificate?.certificatePem);
    return server;
  }

  get port(): number {
    return this.listener.address.port;
  }

  stop(): Promise<void> {
    return this.listener.stop();
  }

  /** From now on it gives this answer to everything. Undefined for the usual one. */
  answersWith(answer: Answer | undefined): void {
    this.instead = answer;
  }

  /** From now on it takes what comes and never answers. */
  hangs(): void {
    this.answersWith(() => undefined);
  }

  /** From now on it refuses with this status, and repeats all that it was sent, as an unfriendly server could. */
  refuses(status: number): void {
    this.answersWith((_request, response) => {
      const { headers, body } = this.requests.at(-1) ?? {};
      send(response, status, { code: status * 100, http: status, error: 'refused', headers, body });
    });
  }

  /** Settles when something comes the next time. */
  isAsked(): Promise<void> {
    return new Promise((seen) => this.waiting.add(seen));
  }

  private take(request: IncomingMessage, body: string, response: ServerResponse): void {
    const { method = '', url: path = '', headers } = request;
    this.requests.push({ method, path, headers, body });
    for (const seen of this.waiting) seen();
    this.waiting.clear();
    if (this.instead !== undefined) {
      this.instead(request, response);
      return;
    }
    if (method !== 'POST' || path !== '/') {
      send(response, 404, { code: 40401, http: 404, error: 'page not found' });
      return;
    }
    if (this.insistsOn !== undefined && headers.authorization !== this.insistsOn) {
      const http = headers.authorization === undefined ? 403 : 401;
      send(response, http, { code: http * 100 + 1, http, error: 'no right' });
      return;
    }
    const message = asMessage(body);
    if (message === undefined) {
      send(response, 400, { code: 40_024, http: 400, error: 'invalid request' });
      return;
    }
    this.messages.push(message);
    const id = `message${String(this.messages.length)}`;
    send(response, 200, { ...message, id, time: 1_798_761_600, event: 'message' });
  }
}

function asMessage(body: string): Readonly<Record<string, unknown>> | undefined {
  let message: unknown;
  try {
    message = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof message !== 'object' || message === null || !('topic' in message)) return undefined;
  const { topic } = message;
  return typeof topic === 'string' && TOPIC.test(topic) ? { ...message } : undefined;
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage): Promise<string> {
  const parts: Buffer[] = [];
  try {
    for await (const part of request as AsyncIterable<Buffer>) parts.push(part);
  } catch {
    // The app ended the connection.
  }
  return Buffer.concat(parts).toString();
}
