import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { connect } from 'node:tls';
import { Secret, type MailboxLogin, type MailCheck } from '@unlisted/core';
import {
  FakeImapServer,
  FakeSmtpServer,
  NEVER_STOPS,
  RecordingLogger,
  type SmtpTestServerOptions,
} from '@unlisted/testing';
import {
  buildJobEnvironment,
  type JobEnvironmentInput,
  type MailEnvironment,
} from './job-environment.js';
import { SubprocessMailCheck } from './mail-check/index.js';
import type { GatewayParts } from './gateway/job.js';
import { LOOPBACK, mailServersOnLoopback } from './mail-servers.test-helper.js';
import {
  UpstreamMcpClient,
  upstreamMcpCommand,
  type CallOptions,
  type JobCommand,
  type ToolArguments,
  type ToolResult,
} from './mcp/index.js';
import { anyCommand } from './sandbox/any-command.test-helper.js';
import { upstreamCommand, type SandboxedJob, type SandboxedUpstream } from './sandbox/index.js';
import { runUpstreamScript } from './sandbox/run-script.js';
import { pythonOnThisMachine } from './sandbox/sandbox-for-tests.test-helper.js';
import { readUpstreamState, type RequestView } from './state/index.js';

const PASSWORD = 'synthetic-app-password';
const LOGIN = { username: 'zoe@example.org', password: PASSWORD };
export const EMAIL = LOGIN.username;

/** Upstream as the app starts it: through the launcher, and in the strict form, where a refusal ends it. */
export interface Installation {
  /** Starts its MCP server. */
  readonly mcp: JobCommand;
  /** Starts one of its own commands. */
  readonly run: (...args: readonly string[]) => JobCommand;
  /**
   * Runs Python that can import the package, in a sandbox of its own, and gives the JSON that it prints.
   * It gets these variables unchecked, also those that the app refuses.
   */
  readonly ask: (code: string, environment?: Readonly<Record<string, string>>) => Promise<unknown>;
  /** Asks mail servers with a certificate from this file, before a send. */
  readonly mailCheck: (
    certificates: string,
    mailServers?: GatewayParts['mailServers'],
  ) => MailCheck;
  readonly remove: () => void;
}

/**
 * Upstream from the folder of its unpacked wheel. `startUp` is Python that runs before upstream, in the
 * same process and with the same limits, to stand in for a system that behaves differently.
 */
export function installUpstream(directory: string, startUp?: string): Installation {
  const python = pythonOnThisMachine();
  if (python === undefined) throw new Error('These tests need python3');
  const scripts = realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-upstream-')));
  const upstream: SandboxedUpstream = {
    python,
    packageFolder: resolve(directory),
    ownPorts: [],
    acceptWeaker: false,
    strict: true,
  };
  const started = join(scripts, 'start_up.py');
  if (startUp !== undefined) writeFileSync(started, startUp + THEN_UPSTREAM);
  const run = (...args: readonly string[]): JobCommand => {
    const what: SandboxedJob['run'] =
      startUp === undefined
        ? { kind: 'module', name: 'fuck_data_brokers', arguments: args }
        : { kind: 'script', name: started, arguments: args };
    return (environment) => upstreamCommand(upstream, what, environment);
  };
  let asked = 0;
  return {
    mcp: startUp === undefined ? upstreamMcpCommand(upstream) : run('mcp'),
    run,
    ask: (code, environment = {}) => {
      asked += 1;
      const script = join(scripts, `ask_${String(asked)}.py`);
      writeFileSync(script, code);
      const { packageFolder: upstreamDirectory } = upstream;
      return runUpstreamScript({
        python,
        script,
        upstreamDirectory,
        environment,
        timeoutMs: 30_000,
      });
    },
    mailCheck: (certificates, mailServers = mailServersOnLoopback()) =>
      new SubprocessMailCheck({
        upstream,
        inherited: {},
        certificates,
        mailServers,
        temporaryFolder: scripts,
      }),
    remove: () => {
      rmSync(scripts, { recursive: true });
    },
  };
}

const THEN_UPSTREAM = `
import runpy
runpy.run_module('fuck_data_brokers', run_name='__main__', alter_sys=True)
`;

/**
 * For `installUpstream`: the disk is full from the moment that this method of a mail connection is done,
 * for example `sendmail` of `smtplib.SMTP`. With `times`, it has room again after so many failures.
 */
export const diskFullAfter = (name: string, method: string, times = 1_000_000): string => `
import errno, os, ${name.split('.')[0] ?? ''}
work, replace, left = ${name}.${method}, os.replace, ${String(times)}

def then_full(*args, **more):
    answer = work(*args, **more)
    os.replace = full
    return answer

def full(*args, **more):
    global left
    left -= 1
    if left < 0:
        return replace(*args, **more)
    raise OSError(errno.ENOSPC, os.strerror(errno.ENOSPC), 'marker')

${name}.${method} = then_full
`;

export interface Broker {
  readonly name: string;
  readonly email: string;
  readonly website?: string;
}

export interface Letter {
  readonly ref: string;
  readonly to: string;
}

export interface SentLetter extends Letter {
  readonly messageId: string;
}

/** What `fdb_check_inbox` answers. */
export interface InboxAnswer {
  readonly new_replies: number;
  readonly replies: readonly {
    readonly ref: string;
    readonly kind: string;
    readonly answer: { readonly kind: string; readonly body: string } | null;
  }[];
  readonly folders_not_found?: readonly string[];
  readonly set_aside_earlier?: readonly string[];
}

export interface Mail {
  readonly from: string;
  readonly subject?: string;
  readonly body: string;
  readonly messageId?: string;
  /** More header lines, for example `In-Reply-To: <...>`. */
  readonly headers?: readonly string[];
}

export interface CommandResult {
  readonly code: number | null;
  readonly output: string;
  readonly elapsedMs: number;
}

export interface RunningCommand {
  /** Everything printed so far. */
  output(): string;
  /** Gives it this text, if any, and then nothing more. */
  closeInput(text?: string): void;
  readonly finished: Promise<CommandResult>;
}

export interface PersonOptions {
  readonly brokers?: readonly Broker[];
  /** Added to the profile given to `fdb_setup`. */
  readonly profile?: ToolArguments;
}

/** The parts of `state.json` that tests change by hand. Everything else is left as it was. */
export interface RawState {
  profile: Record<string, unknown>;
  requests: Record<string, Record<string, unknown>>;
  brokers: Record<string, Record<string, unknown>>;
  letters_warning_accepted?: boolean;
}

/** One made-up person with a folder and mail servers of their own, so tests can run side by side. */
export class Person {
  readonly home: string;
  /** Mail settings that replace the working ones, for example a wrong password or the port of a relay. */
  settings: MailEnvironment = {};
  /** Variables that a tool call gets although the app refuses them, to see what upstream does. */
  refusedByTheApp: Readonly<Record<string, string>> = {};

  private constructor(
    private readonly upstream: Installation,
    private smtpServer: FakeSmtpServer,
    readonly imap: FakeImapServer,
  ) {
    this.home = join(realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-home-'))), 'person');
    mkdirSync(this.home, { mode: 0o700 });
    this.trustServers();
  }

  /** A person with a profile and these brokers. `cleanUp` is given what removes it all again. */
  static async create(
    upstream: Installation,
    cleanUp: (remove: () => Promise<void>) => void,
    { brokers = [], profile = {} }: PersonOptions = {},
  ): Promise<Person> {
    const person = new Person(
      upstream,
      await FakeSmtpServer.start({ login: LOGIN }),
      // It could do all that upstream asks for, so a test can show that it asks for nothing.
      await FakeImapServer.start({ login: LOGIN, takesChanges: true }),
    );
    cleanUp(async () => {
      await Promise.all([person.smtp.stop(), person.imap.stop()]);
      rmSync(join(person.home, '..'), { recursive: true });
    });
    await person.call('fdb_setup', {
      name: 'Zoë Example',
      email: EMAIL,
      place: 'australia',
      ...profile,
    });
    for (const broker of brokers) await person.addBroker(broker);
    return person;
  }

  /** The person adds it, not an assistant: upstream holds back letters to one an assistant added. */
  async addBroker({ name, email, website }: Broker): Promise<void> {
    const site = website === undefined ? [] : [website];
    const added = await this.command('add', name, email, ...site);
    if (added.code !== 0) throw new Error(`Could not add the broker: ${added.output}`);
  }

  /** The server that takes the person's letters. */
  get smtp(): FakeSmtpServer {
    return this.smtpServer;
  }

  /** Replaces the server that takes letters with an empty one, for example one that refuses some. */
  async replaceSmtp(options: SmtpTestServerOptions = {}): Promise<void> {
    await this.smtpServer.stop();
    this.smtpServer = await FakeSmtpServer.start({ ...options, login: LOGIN });
    this.trustServers();
  }

  /** The login that both mail servers take, as the app has it. */
  get mailbox(): MailboxLogin {
    return {
      settings: {
        username: EMAIL,
        sending: { host: 'localhost', port: this.smtp.port, security: 'starttls' },
        reading: { host: 'localhost', port: this.imap.port, security: 'ssl' },
      },
      password: new Secret(PASSWORD),
    };
  }

  /** Who each letter went to, in the order the mail server took them. */
  get delivered(): (string | undefined)[] {
    return this.smtp.messages.map((message) => message.envelopeTo[0]);
  }

  /** Writes a first letter to every broker that has none, in the order they were added. */
  async writeLetters(args: ToolArguments = {}): Promise<Letter[]> {
    const { letters } = (await this.call('fdb_write_letters', args)) as { letters: Letter[] };
    return letters.map(({ ref, to }) => ({ ref, to }));
  }

  /**
   * Writes the letters and says that the person sent them by hand. That is quicker than sending,
   * because upstream waits two seconds between letters, but upstream then knows no Message-ID.
   */
  async recordLetters(): Promise<Letter[]> {
    const letters = await this.writeLetters();
    await this.call('fdb_mark_sent', { refs: letters.map(({ ref }) => ref).join(',') });
    return letters;
  }

  /** Writes one letter and sends it. */
  async sendLetter(): Promise<SentLetter> {
    const [letter] = await this.writeLetters({ limit: '1' });
    await this.call('fdb_send', { accept_warning: 'yes' });
    const raw = this.smtp.messages[0]?.raw ?? '';
    const messageId = /^Message-ID:\s*(<[^>]*>)/im.exec(raw)?.[1];
    if (letter === undefined || messageId === undefined) throw new Error('No letter was sent');
    return { ...letter, messageId };
  }

  /** The broker asks for ID, so upstream queues an answer. It also records the letter as sent. */
  async receiveIdDemand({ ref }: Letter): Promise<void> {
    await this.call('fdb_read_reply', {
      ref,
      text: 'Please send a copy of your government-issued photo ID.',
    });
  }

  /** Puts a mail in the person's mailbox. */
  receive(
    { from, subject = 'Your request', body, messageId, headers = [] }: Mail,
    folder = 'INBOX',
  ): void {
    this.received += 1;
    const id = messageId ?? `<received-${String(this.received)}@example.com>`;
    this.imap.deliver(folder, {
      raw: [
        `From: ${from}`,
        `To: ${EMAIL}`,
        `Subject: ${subject}`,
        `Message-ID: ${id}`,
        'Content-Type: text/plain; charset=utf-8',
        ...headers,
        '',
        body,
        '',
      ].join('\n'),
      receivedAt: new Date(),
    });
  }
  private received = 0;

  /** How many mails in the inbox no mail program has marked as read. */
  async unread(): Promise<number> {
    const socket = connect({
      port: this.imap.port,
      host: this.imap.host,
      ca: this.imap.certificatePem,
    });
    let answer = '';
    socket.setEncoding('utf8').on('data', (text: string) => {
      answer += text;
    });
    socket.write(`a LOGIN "${EMAIL}" "${PASSWORD}"\r\nb STATUS INBOX (UNSEEN)\r\nc LOGOUT\r\n`);
    await once(socket, 'close');
    const count = /\(UNSEEN (\d+)\)/.exec(answer)?.[1];
    if (count === undefined) throw new Error('The mailbox did not say how many mails are unread');
    return Number(count);
  }

  async checkInbox(options?: CallOptions): Promise<InboxAnswer> {
    return (await this.call('fdb_check_inbox', {}, options)) as InboxAnswer;
  }

  /** Calls one tool that must be refused, and gives the reason. */
  async refusal(name: string, args: ToolArguments = {}): Promise<string> {
    const result = await this.session(name, args);
    if (result.ok) throw new Error(`${name} was not refused`);
    return result.reason;
  }

  /** Calls one tool in a server of its own, as one job does. */
  async call(name: string, args: ToolArguments = {}, options?: CallOptions): Promise<unknown> {
    const result = await this.session(name, args, options);
    if (!result.ok) throw new Error(`${name} was refused: ${result.reason}`);
    return result.value;
  }

  /** Runs a command to its end, with nothing to read as input. */
  command(...args: readonly string[]): Promise<CommandResult> {
    const running = this.start(...args);
    running.closeInput();
    return running.finished;
  }

  /** Starts a command whose input stays open but is not a terminal. */
  start(...args: readonly string[]): RunningCommand {
    const started = performance.now();
    const environment = buildJobEnvironment(this.job);
    const { program, args: all } = this.upstream.run(...args)(environment);
    const child = spawn(program, all, { cwd: this.home, env: environment });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8').on('data', (text: string) => {
        output += text;
      });
    }
    return {
      output: () => output,
      closeInput: (text = '') => child.stdin.end(text),
      finished: new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('close', (code) => {
          resolve({ code, output, elapsedMs: performance.now() - started });
        });
      }),
    };
  }

  async request({ ref }: Pick<Letter, 'ref'>): Promise<RequestView> {
    const { requests } = await readUpstreamState(this.home);
    const found = requests.find((request) => request.ref === ref);
    if (found === undefined) throw new Error('No such request');
    return found;
  }

  async states(letters: readonly Letter[]): Promise<string[]> {
    return (await Promise.all(letters.map((letter) => this.request(letter)))).map((r) => r.state);
  }

  /** The whole of `state.json` as text, to see that nothing changed. */
  get savedState(): string {
    return existsSync(this.stateFile) ? readFileSync(this.stateFile, 'utf8') : '';
  }

  /** The files that upstream wrote for the person to send. */
  get outbox(): string[] {
    return readdirSync(join(this.home, 'outbox'));
  }

  rawState(): RawState {
    return JSON.parse(readFileSync(this.stateFile, 'utf8')) as RawState;
  }

  editState(change: (state: RawState) => void): void {
    const state = this.rawState();
    change(state);
    writeFileSync(this.stateFile, JSON.stringify(state));
  }

  private session(name: string, args: ToolArguments, options?: CallOptions): Promise<ToolResult> {
    const variables = Object.entries(this.refusedByTheApp).map(([key, value]) => `${key}=${value}`);
    return new UpstreamMcpClient({
      command: (environment) => {
        const { program, args: all } = this.upstream.mcp(environment);
        return anyCommand('/usr/bin/env', [...variables, program, ...all]);
      },
      logger: new RecordingLogger(),
    }).withSession(this.job, (session) => session.callTool(name, args, options), NEVER_STOPS);
  }

  private get job(): JobEnvironmentInput {
    return {
      home: this.home,
      mail: {
        FDB_SMTP_HOST: 'localhost',
        FDB_SMTP_PORT: String(this.smtp.port),
        FDB_SMTP_SECURITY: 'starttls',
        FDB_SMTP_USER: EMAIL,
        FDB_SMTP_PASS: PASSWORD,
        FDB_IMAP_HOST: 'localhost',
        FDB_IMAP_PORT: String(this.imap.port),
        FDB_MAIL_CA_FILE: this.certificates,
        ...this.settings,
      },
      mailAddresses: { sending: [LOOPBACK], reading: [LOOPBACK] },
      inherited: { PATH: '/usr/bin:/bin' },
    };
  }

  private trustServers(): void {
    writeFileSync(this.certificates, this.smtp.certificatePem + this.imap.certificatePem);
  }

  /** The file with the certificates of both mail servers. */
  get certificates(): string {
    return join(this.home, '..', 'ca.pem');
  }

  private get stateFile(): string {
    return join(this.home, 'state.json');
  }
}
