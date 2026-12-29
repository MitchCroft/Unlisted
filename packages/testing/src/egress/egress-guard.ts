import { BlockList, Socket, isIP } from 'node:net';

const MESSAGE = 'Tests may not connect to other machines';

export interface EgressGuard {
  /** Throws if anything tried to reach another machine since the last call. */
  check(): void;
  /** Puts back what `installEgressGuard` changed. */
  uninstall(): void;
}

/** Addresses that never leave this machine. Connecting to "any address" reaches this machine too. */
const thisMachine = new BlockList();
thisMachine.addSubnet('127.0.0.0', 8, 'ipv4');
thisMachine.addAddress('0.0.0.0', 'ipv4');
thisMachine.addAddress('::1', 'ipv6');
thisMachine.addAddress('::', 'ipv6');

function isThisMachine(host: string): boolean {
  const version = isIP(host);
  if (version === 0) return /^(?:.+\.)?localhost$/i.test(host);
  return thisMachine.check(host, version === 4 ? 'ipv4' : 'ipv6');
}

/** Where a call to `connect` leads, or undefined when that is a socket file or this machine. */
function outsideTarget(args: readonly unknown[]): string | undefined {
  // `net.connect` passes its arguments on as one list.
  const [first, second] = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
  if (typeof first === 'object' && first !== null) {
    const { path, host, port } = first as { path?: unknown; host?: unknown; port?: unknown };
    if (typeof path === 'string' && path !== '') return undefined;
    return describeOutside(host, port);
  }
  // A lone text that is not a number is the path of a socket file.
  if (typeof first === 'string' && !/^\s*\d+\s*$/.test(first)) return undefined;
  return describeOutside(second, first);
}

function describeOutside(host: unknown, port: unknown): string | undefined {
  // Without a host, Node connects to localhost.
  if (typeof host !== 'string' || host === '' || isThisMachine(host)) return undefined;
  return `${host}:${String(port)}`;
}

/**
 * Refuses every TCP connection from this process to another machine, before the name is looked up.
 * `fetch`, `http` and TLS all go through the one method it replaces. It also remembers each attempt,
 * because the code under test may swallow the error.
 *
 * It does not see child processes, worker threads (each has a `net` module of its own), UDP, or a
 * name that is only looked up. In CI the whole test run has no network, which covers those.
 */
export function installEgressGuard(): EgressGuard {
  const attempts: string[] = [];
  const original = Object.getOwnPropertyDescriptor(Socket.prototype, 'connect');
  if (original === undefined) throw new Error('Socket.prototype.connect is not where it was.');
  const connect = original.value as (this: Socket, ...args: unknown[]) => Socket;

  Object.defineProperty(Socket.prototype, 'connect', {
    ...original,
    value: function (this: Socket, ...args: unknown[]): Socket {
      const target = outsideTarget(args);
      if (target === undefined) return connect.apply(this, args);

      attempts.push(target);
      const error = new Error(`${MESSAGE}: ${target}`);
      // The caller still sets up the socket after this returns, so it fails as a real one would: later.
      process.nextTick(() => {
        this.destroy(Object.assign(error, { code: 'ERR_TEST_EGRESS' }));
      });
      return this;
    },
  });

  return {
    check: () => {
      const found = attempts.splice(0);
      if (found.length > 0) {
        throw new Error(`${MESSAGE}, but something tried: ${[...new Set(found)].join(', ')}`);
      }
    },
    uninstall: () => {
      Object.defineProperty(Socket.prototype, 'connect', original);
    },
  };
}
