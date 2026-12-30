import { constants } from 'node:os';
import { SANDBOX_EXIT_CODES } from './command.js';

/**
 * Why the launcher did not start a job. `no-support`: this system lacks something that the limits need.
 * `failed`: anything else, which accepting weaker protection does not solve.
 */
export interface SandboxRefusal {
  readonly outcome: 'no-support' | 'failed';
  readonly reason: string;
}

/**
 * Reads how a process ended that was started through the launcher, or gives undefined if the launcher
 * did not end it. Ask only while the process has answered nothing.
 *
 * A job can end with the same code and print the same words. So this explains what happened, and proves
 * nothing: never take from it that upstream did not run. Only sentences of the launcher are passed on,
 * because a job could print what it knows about a person.
 */
export function sandboxRefusal(code: number | null, problem: string): SandboxRefusal | undefined {
  if (code !== SANDBOX_EXIT_CODES.noSupport && code !== SANDBOX_EXIT_CODES.notSafe) {
    return undefined;
  }
  const said = [...problem.matchAll(/^sandbox: (.+)$/gm)].map(([, sentence = '']) => sentence);
  return {
    outcome: code === SANDBOX_EXIT_CODES.noSupport ? 'no-support' : 'failed',
    reason: said.find(isOfLauncher) ?? 'the launcher gave no reason',
  };
}

function isOfLauncher(sentence: string): boolean {
  if (SENTENCES.has(sentence)) return true;
  const [step = '', code = '', ...more] = sentence.split(': ');
  return STEPS.has(step) && more.length === 0 && Object.hasOwn(constants.errno, code);
}

/** What launcher.py says, word for word. A test compares the two. */
const SENTENCES: ReadonlySet<string> = new Set([
  'jobs run only on 64-bit Linux, on an Intel, AMD or ARM processor',
  'jobs need glibc, and this system has another C library',
  'Landlock, which limits files, is too old in this kernel',
  'Landlock, which limits files, is not part of this kernel',
  'Landlock, which limits files, is switched off on this system',
  'this kernel cannot filter system calls',

  'the description of the job is not valid',
  'Python must be started with -I and -S',
  'there is an environment variable that a job may not get',
  'this process has more than one thread',
  'a file that this process was given could not be closed',
  'the input and output of a job must not be a terminal',
  "FDB_HOME must be the full path of the job's folder, with no link in it",
  "the job's folder must belong to its user and be closed to all others",
  "a folder in the job's folder belongs to another user",
  'something that the job has to read is missing, or its path is not absolute',
  "the job's folder and what the job may read must lie apart",
  'this process still belongs to the program that started it',
  'the app that started this job has ended',

  'the limits do not hold: this process still has rights that it gave up',
  'the limits do not hold: this process would go on without the app',
  ...[
    'start a program',
    'reach other programs on this computer',
    'read /proc',
    'see the folder around its own',
    'connect to any port',
  ].map((what) => `the limits do not hold: this process can still ${what}`),

  // The errors of Python that nobody has foreseen there.
  ...[
    'AttributeError',
    'ImportError',
    'IndexError',
    'KeyError',
    'KeyboardInterrupt',
    'MemoryError',
    'ModuleNotFoundError',
    'NameError',
    'OSError',
    'OverflowError',
    'PermissionError',
    'RecursionError',
    'RuntimeError',
    'StopIteration',
    'TypeError',
    'UnicodeDecodeError',
    'UnicodeEncodeError',
    'ValueError',
    'error',
  ].map((kind) => `${kind} while the limits were set`),
]);

/** What it says before the name that the system has for an error, such as EACCES. */
const STEPS: ReadonlySet<string> = new Set(
  [
    'ask for Landlock',
    'look at this process',
    "open the job's folder",
    "close the folders in the job's folder",
    'leave the group of the program that started this one',
    'give up special rights',
    'close this process to others of the same user',
    'tie this job to the app',
    'limit files and ports',
    'limit system calls',
    'limit system calls strictly',
    "use the job's own folder",
  ].map((step) => `could not ${step}`),
);
