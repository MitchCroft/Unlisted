import fs from 'node:fs';
import { ProblemError } from '@unlisted/core';

/**
 * Loaded into the process of the server, before the server itself. When the test sends the name of one of
 * these, something breaks there where nothing catches it, as a mistake in the app would do.
 */
const MARKER = 'made-up-marker';

/** The marker stands for a secret, an address or a stored value. One line looks like a step of the stack. */
function broken(): Error {
  const message = `${MARKER}\n    at ${MARKER} (${import.meta.filename}-${MARKER}:1:1)`;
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

/** To the last byte, and says so. It stays full if nobody reads. */
function fillOutput(): void {
  for (const size of [4_096, 1]) {
    try {
      for (;;) fs.writeSync(1, ' '.repeat(size));
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EAGAIN')) throw error;
    }
  }
  process.send?.('full');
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
  'write a lot': writeMany,
  'fill the output': fillOutput,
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
