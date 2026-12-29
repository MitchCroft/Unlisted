import type { Socket } from 'node:net';

/** Reads a socket as lines and counted bytes, which is all SMTP and IMAP need. */
export class LineConnection {
  private buffer: Buffer = Buffer.alloc(0);
  private closed = false;
  private wake: (() => void) | undefined;

  constructor(private readonly socket: Socket) {
    socket.on('data', this.onData);
    socket.on('close', this.onClose);
    socket.on('end', this.onClose);
    // A peer that disappears is normal in tests; readers see it as the end of the stream.
    socket.on('error', this.onClose);
  }

  /** The next line without its line ending, or undefined once the peer has gone. */
  async readLine(): Promise<string | undefined> {
    for (;;) {
      const end = this.buffer.indexOf('\n');
      if (end >= 0) {
        const line = this.take(end + 1).toString('latin1');
        return line.replace(/\r?\n$/, '');
      }
      if (this.closed) return undefined;
      await this.nextChange();
    }
  }

  async readBytes(count: number): Promise<Buffer | undefined> {
    while (this.buffer.length < count) {
      if (this.closed) return undefined;
      await this.nextChange();
    }
    return this.take(count);
  }

  write(data: string | Buffer): void {
    if (!this.socket.destroyed) this.socket.write(data);
  }

  end(): void {
    this.socket.end();
  }

  /**
   * Gives up the socket so it can be wrapped in TLS. Anything already buffered is dropped, because
   * text sent in the clear must not be treated as if it had arrived inside the encrypted session.
   */
  detach(): Socket {
    this.socket.off('data', this.onData);
    this.buffer = Buffer.alloc(0);
    return this.socket;
  }

  private readonly onData = (chunk: Buffer): void => {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    this.wake?.();
  };

  private readonly onClose = (): void => {
    this.closed = true;
    this.wake?.();
  };

  private take(count: number): Buffer {
    const taken = this.buffer.subarray(0, count);
    this.buffer = this.buffer.subarray(count);
    return taken;
  }

  private nextChange(): Promise<void> {
    return new Promise((resolve) => {
      this.wake = resolve;
    });
  }
}
