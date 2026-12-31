import { closeSync, openSync, readFileSync } from 'node:fs';

/** What is needed of the disk. Tests make up a /proc. */
export interface ProcessFiles {
  readonly canOpen: (path: string) => boolean;
  readonly readFile: (path: string) => string;
}

/**
 * Whether a job without limits on files could read SECRET_KEY. The key is a variable then, and Linux shows
 * the variables of a program to every program of the same user. It hides them only if that user may not
 * read the file of the program, and even then not always: the rights of whoever started it count too. So
 * this tries it. Whoever started the app has the key as well, such as a shell or the first process of a
 * container.
 *
 * The files are only opened and never read. It is true when the answer cannot be found out. If the app runs
 * as root, it is true although a job, which has given up its rights, may be refused.
 */
export function isKeyOpen(processId = process.pid, files: ProcessFiles = realFiles): boolean {
  const seen = new Set<number>();
  for (let id = processId; id !== 0; id = startedBy(id, files)) {
    if (seen.has(id) || files.canOpen(`/proc/${String(id)}/environ`)) return true;
    seen.add(id);
  }
  return false;
}

/** The process that started this one, or itself if that cannot be found out. 0 is the system. */
function startedBy(id: number, files: ProcessFiles): number {
  try {
    const text = files.readFile(`/proc/${String(id)}/stat`);
    // "<id> (<name>) <state> <started by> ...". The name can hold anything, a bracket too.
    const [, , parent = ''] = text.slice(text.lastIndexOf(')')).split(' ');
    return /^\d+$/.test(parent) ? Number(parent) : id;
  } catch {
    return id;
  }
}

const realFiles: ProcessFiles = {
  canOpen: (path) => {
    try {
      closeSync(openSync(path, 'r'));
      return true;
    } catch {
      // Refused, which is what is asked here. A process that has just ended gives nothing away either.
      return false;
    }
  },
  readFile: (path) => readFileSync(path, 'utf8'),
};
