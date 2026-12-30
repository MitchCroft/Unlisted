import fs from 'node:fs';

const [OUTPUT, ERRORS] = [1, 2];

/**
 * Half a second for each output, so one second for both together. A server that is told to stop has two
 * left after its own limits, before Docker ends it by force.
 */
const PAUSE_MS = 10;
const MOST_PAUSES = 50;

/**
 * Where the lines of the log go. A line that the standard output does not take, because its disk is full
 * or whoever read it has gone, goes to the standard error. If that fails too, the line is lost: the log
 * never ends the app, and nothing here throws. When nobody reads, the lines wait and the app goes on.
 */
export class StandardOutput {
  private isFinishing = false;

  constructor() {
    // Without this, Node ends the process when a write fails. Others can listen too, and only for a while.
    for (const stream of [process.stdout, process.stderr]) stream.on('error', () => undefined);
  }

  readonly write = (line: string): void => {
    if (this.isFinishing) writeNow(line);
    else {
      doNotBlock(process.stdout);
      process.stdout.write(`${line}\n`, (error) => {
        if (!error) return;
        doNotBlock(process.stderr);
        process.stderr.write(`${line}\n`);
      });
    }
  };

  /**
   * Call it before the last line, when the process ends right after. From then on, a line is out when
   * `write` returns. Otherwise Node keeps what a pipe does not take at once, and loses it at the end.
   *
   * It is not for a server that goes on: it holds up the whole process when nobody reads.
   */
  finish(): void {
    this.isFinishing = true;
    for (const stream of [process.stdout, process.stderr]) doNotBlock(stream);
  }
}

/**
 * Another program with the same output can have switched it to blocking, such as the one that `tsx` starts.
 * A write would then hold up the whole process for as long as the output is full and nobody reads. That
 * can happen at any time, so call it before each write. Node has no other way to switch it back. A file
 * has no handle, and never waits.
 */
function doNotBlock(stream: NodeJS.WriteStream): void {
  try {
    const { _handle: handle } = stream as {
      _handle?: { setBlocking?: (on: boolean) => void } | null;
    };
    handle?.setBlocking?.(false);
  } catch {
    // Another version of Node may not allow it. The line can still be written.
  }
}

function writeNow(line: string): void {
  // What Node has kept is lost, and may have been cut off in the middle of a line.
  const isAfterOthers = process.stdout.writableLength > 0;
  if (!writeTo(OUTPUT, `${isAfterOthers ? '\n' : ''}${line}\n`)) writeTo(ERRORS, `${line}\n`);
}

/** Whether all of it was taken. */
function writeTo(fd: number, text: string): boolean {
  let rest = Buffer.from(text);
  let pauses = 0;
  while (rest.length > 0) {
    try {
      rest = rest.subarray(fs.writeSync(fd, rest));
    } catch (error) {
      // The pipe is full. Whoever reads it may only need a moment.
      const isFull = error instanceof Error && 'code' in error && error.code === 'EAGAIN';
      if (!isFull || pauses === MOST_PAUSES) return false;
      pauses += 1;
      pause();
    }
  }
  return true;
}

/** Holds up the whole process, so that nothing else of the app runs in between. */
function pause(): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, PAUSE_MS);
}
