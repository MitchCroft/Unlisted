import { connect, createServer, type AddressInfo, type Socket } from 'node:net';

/** An address of this machine that no certificate of a test server is for. */
export const ANOTHER_NAME = '127.0.0.2';

/**
 * Lets the server on this port be reached at `ANOTHER_NAME` too, and gives the port there. A client that
 * trusts the server's certificate then gets a good one, but for another name.
 */
export async function reachableAtAnotherName(
  port: number,
  cleanUp: (stop: () => void) => void,
): Promise<number> {
  const sockets = new Set<Socket>();
  const relay = createServer((client) => {
    const server = connect(port, '127.0.0.1');
    for (const [from, to] of [
      [client, server],
      [server, client],
    ] as const) {
      sockets.add(from);
      from.on('error', () => undefined);
      from.on('close', () => to.destroy());
      from.pipe(to);
    }
  });
  cleanUp(() => {
    for (const socket of sockets) socket.destroy();
    relay.close();
  });
  await new Promise<void>((resolve, reject) => {
    relay.once('error', reject);
    relay.listen(0, ANOTHER_NAME, resolve);
  });
  return (relay.address() as AddressInfo).port;
}
