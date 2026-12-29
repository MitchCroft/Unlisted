import { execFileSync, spawn } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeSmtpServer, RecordingLogger, type SmtpTestServerOptions } from '@unlisted/testing';
import { buildJobEnvironment, type JobEnvironmentInput } from '../job-environment.js';
import {
  UpstreamMcpClient,
  upstreamMcpCommand,
  type ToolArguments,
  type ToolResult,
} from '../mcp/index.js';
import { readUpstreamState, type RequestView } from '../state/index.js';

const PASSWORD = 'synthetic-app-password';
export const EMAIL = 'zoe@example.org';

/** A virtual environment that finds the unpacked wheel, so upstream is started as the app does it. */
export function installUpstream(directory: string): {
  readonly python: string;
  readonly remove: () => void;
} {
  const installation = realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-upstream-')));
  execFileSync('python3', ['-I', '-m', 'venv', '--without-pip', installation]);
  const [version = ''] = readdirSync(join(installation, 'lib'));
  writeFileSync(
    join(installation, 'lib', version, 'site-packages', 'upstream.pth'),
    `${directory}\n`,
  );
  return {
    python: join(installation, 'bin', 'python'),
    remove: () => {
      rmSync(installation, { recursive: true });
    },
  };
}

export interface Broker {
  readonly name: string;
  readonly email: string;
  readonly website?: string;
}

export interface Letter {
  readonly ref: string;
  readonly to: string;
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

/** The parts of `state.json` that tests change by hand. Everything else is left as it was. */
export interface RawState {
  profile: Record<string, unknown>;
  requests: Record<string, Record<string, unknown>>;
  letters_warning_accepted?: boolean;
}

/** One made-up person with a folder and a mail server of their own, so tests can run side by side. */
export class Person {
  readonly home: string;
  private server: FakeSmtpServer | undefined;
  private port: number | undefined;

  private constructor(private readonly python: string) {
    this.home = join(realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-home-'))), 'person');
    mkdirSync(this.home, { mode: 0o700 });
  }

  /** A person with a profile and these brokers. `cleanUp` is given what removes it all again. */
  static async create(
    python: string,
    brokers: readonly Broker[],
    cleanUp: (remove: () => Promise<void>) => void,
  ): Promise<Person> {
    const person = new Person(python);
    cleanUp(async () => {
      await person.server?.stop();
      rmSync(join(person.home, '..'), { recursive: true });
    });
    await person.startMail();
    await person.call('fdb_setup', {
      name: 'Zoë Example',
      email: EMAIL,
      place: 'australia',
      country: 'Australia',
    });
    for (const broker of brokers) await person.addBroker(broker);
    return person;
  }

  /** The person adds it, not an assistant: upstream holds back letters to one an assistant added. */
  async addBroker({ name, email, website }: Broker): Promise<void> {
    const added = await this.command(
      'add',
      name,
      email,
      ...(website === undefined ? [] : [website]),
    );
    if (added.code !== 0) throw new Error(`Could not add the broker: ${added.output}`);
  }

  /** Starts an empty mail server. It replaces the earlier one. */
  async startMail(options: SmtpTestServerOptions = {}): Promise<FakeSmtpServer> {
    await this.server?.stop();
    this.server = await FakeSmtpServer.start({
      ...options,
      login: { username: EMAIL, password: PASSWORD },
    });
    this.port = undefined;
    writeFileSync(this.certificate, this.server.certificatePem);
    return this.server;
  }

  /** Sends through this port on loopback, instead of straight to the mail server. */
  useRelay(port: number): void {
    this.port = port;
  }

  get mail(): FakeSmtpServer {
    if (this.server === undefined) throw new Error('The mail server is not running');
    return this.server;
  }

  /** Who each letter went to, in the order the mail server took them. */
  get delivered(): (string | undefined)[] {
    return this.mail.messages.map((message) => message.envelopeTo[0]);
  }

  /** Calls one tool that must be refused, and gives the reason. */
  async refusal(name: string, args: ToolArguments = {}): Promise<string> {
    const result = await this.session(name, args);
    if (result.ok) throw new Error(`${name} was not refused`);
    return result.reason;
  }

  /** Calls one tool in a server of its own, as one job does. */
  async call(name: string, args: ToolArguments = {}): Promise<unknown> {
    const result = await this.session(name, args);
    if (!result.ok) throw new Error(`${name} was refused: ${result.reason}`);
    return result.value;
  }

  /** Writes a first letter to every broker that has none, in the order the brokers were added. */
  async writeLetters(args: ToolArguments = {}): Promise<Letter[]> {
    const { letters } = (await this.call('fdb_write_letters', args)) as { letters: Letter[] };
    return letters.map(({ ref, to }) => ({ ref, to }));
  }

  /** The broker asks for ID, so upstream queues an answer. It also records the letter as sent. */
  async receiveIdDemand({ ref }: Letter): Promise<void> {
    await this.call('fdb_read_reply', {
      ref,
      text: 'Please send a copy of your government-issued photo ID.',
    });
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
    const child = spawn(this.python, ['-I', '-m', 'fuck_data_brokers', ...args], {
      cwd: this.home,
      env: buildJobEnvironment(this.job),
    });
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

  async request({ ref }: Letter): Promise<RequestView> {
    const { requests } = await readUpstreamState(this.home);
    const found = requests.find((request) => request.ref === ref);
    if (found === undefined) throw new Error('No such request');
    return found;
  }

  async states(letters: readonly Letter[]): Promise<string[]> {
    return (await Promise.all(letters.map((letter) => this.request(letter)))).map((r) => r.state);
  }

  rawState(): RawState {
    return JSON.parse(readFileSync(this.stateFile, 'utf8')) as RawState;
  }

  editState(change: (state: RawState) => void): void {
    const state = this.rawState();
    change(state);
    writeFileSync(this.stateFile, JSON.stringify(state));
  }

  private session(name: string, args: ToolArguments): Promise<ToolResult> {
    return new UpstreamMcpClient({
      command: upstreamMcpCommand(this.python),
      logger: new RecordingLogger(),
    }).withSession(this.job, (session) => session.callTool(name, args));
  }

  private get job(): JobEnvironmentInput {
    return {
      home: this.home,
      mail: {
        FDB_SMTP_HOST: 'localhost',
        FDB_SMTP_PORT: String(this.port ?? this.mail.port),
        FDB_SMTP_SECURITY: 'starttls',
        FDB_SMTP_USER: EMAIL,
        FDB_SMTP_PASS: PASSWORD,
        FDB_MAIL_CA_FILE: this.certificate,
      },
      inherited: { PATH: '/usr/bin:/bin' },
    };
  }

  private get certificate(): string {
    return join(this.home, '..', 'ca.pem');
  }

  private get stateFile(): string {
    return join(this.home, 'state.json');
  }
}
