import fs from 'node:fs';
import { ProblemError } from '@unlisted/core';

/**
 * Loaded into the process of the server, before the server itself. When the test sends the name of one of
 * these, something breaks there where nothing catches it, as a mistake in the app would do.
 */
const MARKER = 'made-up-marker';

/** The marker stands for a secret, an address or a stored value. Two lines look like steps of the stack. */
function broken(): Error {
  const step = `    at ${MARKER} (${import.meta.filename}`;
  const message = `${MARKER}\n${step}-${MARKER}:1:1)\n${step}:999999:1)`;
  const error = new RangeError(message, { cause: new Error(MARKER) });
  return Object.assign(error, { code: 'EMADEUP', path: `/${MARKER}`, name: MARKER });
}

const cannotBeAsked = new Proxy(new Error(MARKER), {
  get: () => broken().message,
  getPrototypeOf: () => {
    throw broken();
  },
});

/** Far more than a pipe holds. */
function writeMany(): void {
  for (let line = 0; line < 5_000; line += 1) console.log(`{"filler":"${'x'.repeat(200)}"}`);
}

/** To the last byte, and says so. An output stays full if nobody reads it. */
function fill(...outputs: readonly (NodeJS.WriteStream & { fd: number })[]): void {
  for (const output of outputs) {
    setBlocking(output, false);
    for (const size of [4_096, 1]) {
      try {
        for (;;) fs.writeSync(output.fd, ' '.repeat(size));
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'EAGAIN')) throw error;
      }
    }
    // As when another program has the same output. `tsx` starts one that has the standard error.
    setBlocking(output, true);
  }
  process.send?.('full');
}

/** Whether a write waits for the reader when there is no room. Node has no other way to say so. */
function setBlocking(output: NodeJS.WriteStream, isBlocking: boolean): void {
  (output as unknown as { _handle: { setBlocking(on: boolean): void } })._handle.setBlocking(
    isBlocking,
  );
}

const breaks: Readonly<Record<string, () => void>> = {
  throw: () => {
    throw broken(); // thrown here
  },
  reject: () => {
    void Promise.reject(broken()); // rejected here
  },
  'reject with nothing': () => {
    void Promise.reject(undefined as unknown as Error);
  },
  'reject with a text': () => {
    void Promise.reject(MARKER as unknown as Error);
  },
  'throw what cannot be asked': () => {
    throw cannotBeAsked;
  },
  'throw the app’s own': () => {
    throw new ProblemError('START-14', 'made-up words of the app', { error: 'Error', code: 'EIO' });
  },
  'throw twice': () => {
    process.nextTick(() => {
      throw broken();
    });
    throw broken();
  },
  'throw when nothing can be logged': () => {
    JSON.stringify = () => {
      throw broken();
    };
    throw broken();
  },
  'fill the output': () => {
    fill(process.stdout);
  },
  'fill the standard error': () => {
    fill(process.stderr);
  },
  'fill both outputs': () => {
    fill(process.stdout, process.stderr);
  },
  'say whether entries wait': () => {
    const waiting = process.stdout.writableLength + process.stderr.writableLength;
    process.send?.(waiting > 0 ? 'they wait' : 'none');
  },
  'write a lot and throw': () => {
    writeMany();
    throw broken();
  },
};

process.on('message', (name) => {
  breaks[String(name)]?.();
});
// The test has gone without stopping the server, so nobody else would.
process.on('disconnect', () => process.kill(process.pid, 'SIGKILL'));
