import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StandardOutput } from './standard-output.js';

const [OUTPUT, ERRORS] = [1, 2];

beforeEach(() => {
  // Kept from the streams of the test's own process, where the listeners would pile up.
  for (const stream of [process.stdout, process.stderr]) vi.spyOn(stream, 'on').mockReturnThis();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('[logging] a log that cannot be written', () => {
  /** Stands in for the two streams of Node. This one fails with an error for each line that has the word. */
  function streams(word: string): Record<'stdout' | 'stderr', string> {
    const taken = { stdout: '', stderr: '' };
    for (const name of ['stdout', 'stderr'] as const) {
      const write = (text: string, done?: (error?: Error) => void): boolean => {
        const fails = name === 'stdout' && text.includes(word);
        if (!fails) taken[name] += text;
        done?.(fails ? new Error('made-up failure') : undefined);
        return true;
      };
      vi.spyOn(process[name], 'write').mockImplementation(write as typeof process.stdout.write);
    }
    return taken;
  }

  it('goes to the standard error for as long as that lasts', () => {
    const taken = streams('fails');
    const output = new StandardOutput();
    output.write('one');
    output.write('two fails');
    output.write('three');
    expect(taken).toEqual({ stdout: 'one\nthree\n', stderr: 'two fails\n' });
  });

  it('does not end the app, although nobody else may listen for the errors of the streams', () => {
    const listens = [process.stdout, process.stderr].map((stream) =>
      vi.spyOn(stream, 'on').mockReturnThis(),
    );
    new StandardOutput();
    for (const on of listens) {
      expect(on.mock.calls).toEqual([['error', expect.any(Function)]]);
      expect(on.mock.calls[0]?.[1]).not.toThrow();
    }
  });
});

describe('[logging] an output that another program has switched to blocking', () => {
  /** Stands in for the two streams of Node. The first one takes nothing. Gives all calls, in order. */
  function streams(setBlocking: (on: boolean) => void = () => undefined): string[] {
    const calls: string[] = [];
    for (const name of ['stdout', 'stderr'] as const) {
      const stream = {
        on: () => stream,
        write: (text: string, done?: (error?: Error) => void) => {
          calls.push(`${name} takes ${text.trimEnd()}`);
          done?.(name === 'stdout' ? new Error('made-up failure') : undefined);
        },
        _handle: {
          setBlocking: (on: boolean) => {
            calls.push(`${name} blocks: ${String(on)}`);
            setBlocking(on);
          },
        },
      };
      vi.spyOn(process, name, 'get').mockReturnValue(stream as unknown as typeof process.stdout);
    }
    return calls;
  }

  it('is switched back before each line, because that can happen at any time', () => {
    const calls = streams();
    const output = new StandardOutput();
    output.write('one');
    output.write('two');
    expect(calls).toEqual(
      ['one', 'two'].flatMap((line) => [
        'stdout blocks: false',
        `stdout takes ${line}`,
        'stderr blocks: false',
        `stderr takes ${line}`,
      ]),
    );
  });

  it('still takes the lines, and the last one, when Node cannot switch it back', () => {
    const calls = streams(() => expect.fail('made-up failure'));
    const last = vi.spyOn(fs, 'writeSync').mockReturnValue(1_000);
    const output = new StandardOutput();
    output.write('one');
    expect(calls).toEqual(expect.arrayContaining(['stdout takes one', 'stderr takes one']));
    output.finish();
    output.write('the last one');
    expect(last.mock.calls).toEqual([[OUTPUT, Buffer.from('the last one\n')]]);
  });
});

describe('[logging] the last line before the process ends', () => {
  /** Stands in for the system. Each answer is for one attempt; the last one is for all that follow. */
  function system(answers: Readonly<Record<number, readonly (number | string)[]>>): string[] {
    const taken: string[] = ['', '', ''];
    const left = new Map(Object.entries(answers).map(([fd, list]) => [Number(fd), [...list]]));
    const write = (fd: number, data: Uint8Array): number => {
      const text = Buffer.from(data).toString();
      const list = left.get(fd) ?? [];
      const answer = (list.length > 1 ? list.shift() : list[0]) ?? text.length;
      if (typeof answer === 'string') throw Object.assign(new Error('x'), { code: answer });
      taken[fd] = `${taken[fd] ?? ''}${text.slice(0, answer)}`;
      return Math.min(answer, text.length);
    };
    vi.spyOn(fs, 'writeSync').mockImplementation(write as typeof fs.writeSync);
    return taken;
  }

  function writeLast(): void {
    const output = new StandardOutput();
    output.finish();
    output.write('the last one');
  }

  it('is out before the call returns, and not left to Node', () => {
    const later = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const taken = system({});
    writeLast();
    expect(taken[OUTPUT]).toBe('the last one\n');
    expect(taken[ERRORS]).toBe('');
    expect(later).not.toHaveBeenCalled();
  });

  it('is written to its end, also when the system takes it in parts or is busy for a moment', () => {
    const taken = system({ [OUTPUT]: [5, 'EAGAIN', 3, 'EAGAIN', 'EAGAIN', 1_000] });
    writeLast();
    expect(taken[OUTPUT]).toBe('the last one\n');
    expect(taken[ERRORS]).toBe('');
  });

  it.each(['EPIPE', 'ENOSPC', 'EBADF'])('goes to the standard error at once after %s', (code) => {
    const taken = system({ [OUTPUT]: [code] });
    writeLast();
    expect(taken[ERRORS]).toBe('the last one\n');
    expect(fs.writeSync).toHaveBeenCalledTimes(2);
  });

  it('goes there also when nobody reads the output any more, after a short time', () => {
    const taken = system({ [OUTPUT]: ['EAGAIN'] });
    const from = performance.now();
    writeLast();
    expect(taken[ERRORS]).toBe('the last one\n');
    expect(performance.now() - from).toBeLessThan(4_000);
  });

  it('waits for the standard error too, when that is busy for a moment', () => {
    const taken = system({ [OUTPUT]: ['EAGAIN'], [ERRORS]: ['EAGAIN', 'EAGAIN', 1_000] });
    writeLast();
    expect(taken[ERRORS]).toBe('the last one\n');
  });

  it('holds up the end for one second at most, for both outputs together', () => {
    system({ [OUTPUT]: ['EAGAIN'], [ERRORS]: ['EAGAIN'] });
    const wait = vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
    writeLast();
    const pauses = wait.mock.calls.map((call) => call[3] ?? Number.POSITIVE_INFINITY);
    expect(pauses.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(1_000);
  });

  it('does not throw when nothing takes it', () => {
    const taken = system({ [OUTPUT]: ['EPIPE'], [ERRORS]: ['EPIPE'] });
    expect(writeLast).not.toThrow();
    expect(taken.join('')).toBe('');
  });

  it('starts on a line of its own when Node still had something to write', () => {
    vi.spyOn(process.stdout, 'writableLength', 'get').mockReturnValue(100);
    const taken = system({});
    writeLast();
    expect(taken[OUTPUT]).toBe('\nthe last one\n');
  });
});
