import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { UpstreamError, type MailServerCheck, type StopSignal } from '@unlisted/core';
import { mailServersIn } from '../gateway/mail-servers.js';
import { buildJobEnvironment, type JobEnvironmentInput } from '../job-environment.js';
import { sandboxRefusal, upstreamCommand, type SandboxedUpstream } from '../sandbox/index.js';
import { runToEnd, type Ended } from '../sandbox/run-to-end.js';
import { codeOf } from '../state/state-file.js';

export interface MailProgramParts {
  readonly upstream: SandboxedUpstream;
  /** The app's own environment. `buildJobEnvironment` picks what the program gets of it. */
  readonly inherited: JobEnvironmentInput['inherited'];
  /** As `mailCertificates` of the gateway: it has to trust the servers that upstream trusts. */
  readonly certificates: string;
  /** As `mailServers` of the gateway. It is asked before each run, because a name can lead elsewhere by then. */
  readonly mailServers: Pick<MailServerCheck, 'check'>;
  /** Where the empty folder is made that each run gets. Never a person's folder. */
  readonly temporaryFolder: string;
}

/** A Python script of this repository that talks to a mail server. */
export interface MailProgram {
  /** Absolute path. */
  readonly script: string;
  /** What it is called in an error, such as "the check of the mail server". */
  readonly name: string;
  /** How the names of its folders begin. */
  readonly folder: string;
  /** The most letters that it may print. */
  readonly mostOutput: number;
}

export interface MailProgramRun {
  /** The settings for the one server that it talks to, and the password. */
  readonly mail: JobEnvironmentInput['mail'];
  /** Goes to its standard input. Nothing about the person is on its command line. */
  readonly input: string;
  /** It is killed after that. */
  readonly killMs: number;
  readonly stop: StopSignal;
}

/** Nothing was started, because the app may not use this server. The words are for the person. */
export interface ServerNotUsable {
  readonly notUsable: string;
}

/** For the constructor of what runs such a program. */
export function checkPaths(
  { upstream, certificates, temporaryFolder }: MailProgramParts,
  what: string,
): void {
  for (const path of [upstream.packageFolder, certificates, temporaryFolder]) {
    if (!isAbsolute(path)) {
      throw new Error(`Each path that ${what} gets must be an absolute path`);
    }
  }
}

/**
 * Runs a script in the sandbox, with a folder of its own. The password is only in the environment of that
 * one process, and all else goes through its standard input: other users of the machine can read a command
 * line. It may use the port of its mail server and the one for looking up names, and reaches that server only
 * at the addresses that were checked right before.
 *
 * When the server may not be used, nothing is made or started. `MailServerCheck` has logged why then, so the
 * caller logs nothing.
 *
 * Throws an `UpstreamError` when the script did not run, or was told to stop.
 */
export async function runMailProgram(
  parts: MailProgramParts,
  { script, name, folder: prefix, mostOutput }: MailProgram,
  { mail, input, killMs, stop }: MailProgramRun,
): Promise<Ended | ServerNotUsable> {
  const toldToStop = (): UpstreamError =>
    new UpstreamError('not-finished', `${name.replace(/^t/, 'T')} was told to stop`);
  if (stop.aborted) throw toldToStop();
  const servers = await parts.mailServers.check(mailServersIn(mail), stop);
  if (!servers.usable) return { notUsable: servers.message };
  const folder = await onDisk(`make a folder for ${name}`, async () => {
    // The launcher takes only a path without a link in it.
    const parent = await realpath(parts.temporaryFolder);
    return mkdtemp(join(parent, prefix));
  });
  try {
    const environment = buildJobEnvironment({
      home: folder,
      mail,
      mailAddresses: servers.addresses,
      inherited: parts.inherited,
    });
    const run = { kind: 'script', name: script, arguments: [] } as const;
    const command = upstreamCommand(parts.upstream, run, environment, { websites: false });
    const options = { folder, environment, input, timeoutMs: killMs, stop, mostOutput };
    const ended = await runToEnd(command, options).catch((error: unknown): never => {
      // Node quotes what it refuses, which can be the password, so its error is dropped.
      const why = codeOf(error) ?? 'unknown error';
      throw new UpstreamError('not-finished', `Could not start ${name}: ${why}`, 'JOB-02');
    });
    if (ended.killedFor === 'stop') throw toldToStop();
    if (ended.output === '' && ended.killedFor !== 'time') refuseIfNotSafe(ended);
    return ended;
  } finally {
    await onDisk(`remove the folder of ${name}`, () =>
      rm(folder, { recursive: true, force: true }),
    );
  }
}

/** Throws why the launcher did not start a program, if that is how it ended. */
export function refuseIfNotSafe({ code, problem }: Ended): void {
  const refusal = sandboxRefusal(code, problem);
  if (refusal === undefined) return;
  throw new UpstreamError(
    'no-sandbox',
    `The job was not started, because it could not be limited: ${refusal.reason}`,
    refusal.outcome === 'no-support' ? 'JOB-01' : 'JOB-02',
  );
}

/** An error of Node names the path, so only its code is passed on. */
async function onDisk<T>(what: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const why = codeOf(error) ?? 'unknown error';
    throw new UpstreamError('disk', `The app cannot ${what} (${why})`, 'DISK-01');
  }
}
