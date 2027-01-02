import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { setImmediate as turn } from 'node:timers/promises';

/**
 * Closes each connection as soon as nothing goes over it any more, once the server has begun to stop.
 * Most browsers and reverse proxies keep theirs open for the next request, so the server would wait for
 * them until its time is up. Make one before the server listens.
 *
 * Node has two ways of its own, and neither is right for this:
 *
 * - It looks for idle connections only once, when the stop begins. It also takes one for idle whose answer
 *   is complete but not yet sent, and cuts off the rest of a large answer.
 * - It closes a connection for good right after the answer. When something else still comes in, the system
 *   then throws away what the other side has not read. So here only the sending ends, and the other side
 *   closes the connection when it has everything.
 *
 * Whoever does not do that is for the time limit of the stop, as is a request that never ends.
 */
export class OpenConnections {
  /** Each one with the answers that are not sent to their end, in the order of their requests. */
  private readonly open = new Map<Socket, Set<ServerResponse>>();
  /** Those to which everything is sent. */
  private readonly done = new WeakSet<Socket>();
  private readonly destroyIdle: () => void;
  private isStopping = false;

  constructor(server: Server) {
    this.destroyIdle = server.closeIdleConnections.bind(server);
    // Called by `server.close()`.
    server.closeIdleConnections = () => void this.finish();
    server.on('connection', (socket: Socket) => {
      this.open.set(socket, new Set());
      socket.once('close', () => this.open.delete(socket));
      if (this.isStopping) this.endInsteadOfClosing(socket);
    });
    server.on('request', (request: IncomingMessage, answer: ServerResponse) => {
      const { socket } = request;
      const answers = this.open.get(socket);
      answers?.add(answer);
      answer.once('finish', () => {
        answers?.delete(answer);
        this.endIfIdle(socket);
      });
      // It can come after the answer.
      request.once('close', () => {
        this.endIfIdle(socket);
      });
    });
  }

  /** Whether somebody still sends a request or waits for an answer, or has not sent anything yet. */
  isInUse(): boolean {
    return [...this.open.keys()].some((socket) => !this.done.has(socket));
  }

  private async finish(): Promise<void> {
    if (this.isStopping) return;
    this.isStopping = true;
    for (const [socket, answers] of this.open) {
      this.endInsteadOfClosing(socket);
      // Only on the last one, because Node sends nothing after an answer that says this. To a request
      // that comes from here on, Fastify says it.
      const last = [...answers].at(-1);
      if (last?.headersSent === false) last.setHeader('Connection', 'close');
    }
    await everythingThatIsHere();
    for (const socket of this.idle()) if (!this.done.has(socket)) socket.destroy();
  }

  private endIfIdle(socket: Socket): void {
    if (this.isStopping && this.idle().includes(socket)) this.end(socket);
  }

  private end(socket: Socket): void {
    this.done.add(socket);
    socket.end();
  }

  /** Node calls this after an answer that says that the connection closes. */
  private endInsteadOfClosing(socket: Socket): void {
    socket.destroySoon = () => {
      this.end(socket);
    };
  }

  /**
   * Those over which nothing goes in either direction. Only Node knows whether a part of a request is
   * there, and it tells by destroying the others. So for that moment, they only say that they were asked.
   */
  private idle(): Socket[] {
    const idle: Socket[] = [];
    for (const [socket, answers] of this.open) {
      socket.destroy = () => {
        if (answers.size === 0) idle.push(socket);
        return socket;
      };
    }
    try {
      this.destroyIdle();
    } finally {
      for (const socket of this.open.keys()) Reflect.deleteProperty(socket, 'destroy');
    }
    return idle;
  }
}

/** Lets the server read what has arrived so far. It reads between two turns of the event loop. */
export async function everythingThatIsHere(): Promise<void> {
  await turn();
  await turn();
}
