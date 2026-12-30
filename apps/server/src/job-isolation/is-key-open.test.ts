import { describe, expect, it } from 'vitest';
import { isKeyOpen } from './is-key-open.js';

/** A made-up /proc: for each program the one that started it, and whether its environment opens. */
function processes(
  all: Readonly<Record<number, { startedBy: number; isOpen: boolean; name?: string }>>,
) {
  const opened: string[] = [];
  return {
    opened,
    canOpen: (path: string) => {
      opened.push(path);
      const id = Number(/^\/proc\/(\d+)\/environ$/.exec(path)?.[1]);
      return all[id]?.isOpen ?? false;
    },
    readFile: (path: string) => {
      const id = Number(/^\/proc\/(\d+)\/stat$/.exec(path)?.[1]);
      const found = all[id];
      if (found === undefined) throw new Error('ENOENT');
      return `${String(id)} (${found.name ?? 'node'}) S ${String(found.startedBy)} 1 1 0 -1 4194560`;
    },
  };
}

describe('[isolation-rule-6] whether a job without limits on files could read the key', () => {
  it('is so when the environment of the app itself opens', () => {
    expect(isKeyOpen(7, processes({ 7: { startedBy: 0, isOpen: true } }))).toBe(true);
  });

  it('is so when only that of a program which started the app opens', () => {
    const files = processes({
      7: { startedBy: 3, isOpen: false },
      3: { startedBy: 1, isOpen: false },
      1: { startedBy: 0, isOpen: true },
    });
    expect(isKeyOpen(7, files)).toBe(true);
  });

  it('is not so when none of them opens, and other programs are not looked at', () => {
    const files = processes({
      9: { startedBy: 1, isOpen: true },
      7: { startedBy: 1, isOpen: false },
      1: { startedBy: 0, isOpen: false },
    });
    expect(isKeyOpen(7, files)).toBe(false);
    expect(files.opened).toEqual(['/proc/7/environ', '/proc/1/environ']);
  });

  // A program chooses its own name.
  it.each(['a) S 9 (b', ') S 0', 'two\nlines'])('finds the way past the name %j', (name) => {
    const files = processes({
      7: { startedBy: 3, isOpen: false, name },
      3: { startedBy: 0, isOpen: false },
    });
    expect(isKeyOpen(7, files)).toBe(false);
    expect(files.opened).toEqual(['/proc/7/environ', '/proc/3/environ']);
  });

  it('is taken to be so when the way up cannot be followed', () => {
    expect(isKeyOpen(7, processes({}))).toBe(true);
    expect(isKeyOpen(7, processes({ 7: { startedBy: 3, isOpen: false } }))).toBe(true);
    const files = processes({ 7: { startedBy: 7, isOpen: false } });
    expect(isKeyOpen(7, files)).toBe(true);
    expect(isKeyOpen(7, { ...files, readFile: () => 'something else' })).toBe(true);
  });
});
