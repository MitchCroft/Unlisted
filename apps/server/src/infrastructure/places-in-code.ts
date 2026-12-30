import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The folder of the whole repository, or of the installed app, with a `/` at its end. */
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/** As in `    at async stop (/app/apps/server/src/main.ts:12:3)`. */
const STEP = /^ +at (?:.*\()?((?:file:\/)?\/.*):(\d{1,6}):\d+\)?$/;
const LONGEST_STEP = 1_000;

/** The code of the app itself, below `ROOT`. */
const OWN_FILE = /^(?:apps|packages)\/[\w-]+\/src\/(?:[\w-]+\/)*[\w.-]+\.[cm]?[jt]sx?$/;

/** As many as Node keeps of a stack. */
const MOST_PLACES = 10;

/**
 * The file and line of each step in the app's own code on the way to an error, as in
 * `apps/server/src/main.ts:12`, beginning where it was made. It is for the log, and never throws.
 *
 * The stack of an error begins with its name and message, which can hold anything, also a line that looks
 * like a step. So they are left out. That needs the message of the error to be the one in the stack. If it
 * was changed after somebody had looked at the stack, there are no places. Only if the new message fits
 * there by chance can a line of the old one count, and then only as a file of the app that is really there.
 */
export function placesInCode(error: unknown): readonly string[] {
  try {
    if (!(error instanceof Error)) return [];
    const { stack, message } = error;
    if (typeof stack !== 'string') return [];
    // The first step stands right after the message.
    const start = stack.indexOf(`${message}\n    at `);
    if (start === -1) return [];
    const steps = stack.slice(start + message.length);
    return steps.split('\n').flatMap(placeOf).slice(-MOST_PLACES);
  } catch {
    return [];
  }
}

function placeOf(line: string): string[] {
  const [, path, number] = (line.length <= LONGEST_STEP ? STEP.exec(line) : null) ?? [];
  if (path === undefined || number === undefined) return [];
  const file = path.startsWith('file:') ? fileURLToPath(path) : path;
  if (!file.startsWith(ROOT)) return [];
  const own = file.slice(ROOT.length);
  return OWN_FILE.test(own) && existsSync(file) ? [`${own}:${number}`] : [];
}
