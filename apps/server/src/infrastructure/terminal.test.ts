import { PassThrough } from 'node:stream';
import { Secret } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { ProcessTerminal, goesToContainerLog } from './terminal.js';

function terminal(isInputTTY = true, isOutputTTY = true) {
  const [input, output] = [new PassThrough(), new PassThrough()];
  let written = '';
  output.on('data', (text: Buffer) => (written += text.toString()));
  const streams = {
    input: Object.assign(input, { isTTY: isInputTTY }),
    output: Object.assign(output, { isTTY: isOutputTTY }),
  };
  return { input, written: () => written, terminal: new ProcessTerminal(streams) };
}

describe('[way-back] the terminal of a command', () => {
  it('asks only where somebody can read the question and answer it', () => {
    expect(terminal().terminal.canAsk).toBe(true);
    expect(terminal(false, true).terminal.canAsk).toBe(false);
    expect(terminal(true, false).terminal.canAsk).toBe(false);
  });

  it('gives each answer, and none when somebody ends the input', async () => {
    const { input, written, terminal: one } = terminal();
    const first = one.ask('Which one? ');
    input.write('2\n');
    expect(await first).toBe('2');
    const second = one.ask('Again? ');
    input.end();
    expect(await second).toBeUndefined();
    expect(written()).toContain('Which one? ');
  });

  it('shows a link whole, on a line of its own', () => {
    const { written, terminal: one } = terminal();
    one.write('Here it is:');
    one.showLink(new Secret('https://unlisted.example.org/link#marker'));
    expect(written()).toBe('Here it is:\n\nhttps://unlisted.example.org/link#marker\n\n');
  });
});

describe('[way-back] the log of a container', () => {
  const links =
    (own: string, first: string) =>
    (path: string): string =>
      path === '/proc/1/fd/1' ? first : path === '/proc/self/fd/1' ? own : '';

  it('is where the output of its first process goes, and of whatever has the same one', () => {
    expect(goesToContainerLog(links('pipe:[1]', 'pipe:[1]'))).toBe(true);
    expect(goesToContainerLog(links('pipe:[2]', 'pipe:[1]'))).toBe(false);
    expect(goesToContainerLog(links('/dev/pts/0', 'pipe:[1]'))).toBe(false);
  });

  it('is not guessed when nobody may look', () => {
    const refuses = (): never => {
      throw new Error('EACCES');
    };
    expect(goesToContainerLog(refuses)).toBe(false);
  });
});
