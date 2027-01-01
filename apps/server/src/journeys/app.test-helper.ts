import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeOidcService } from '@unlisted/testing';
import { NodeTimers } from '@unlisted/jobs';
import {
  findJobLimitsHere,
  jobAdaptersFor,
  openRepositories,
  RandomUuidGenerator,
  SystemClock,
} from '../compose.js';
import { loadConfig, type Environment } from '../config.js';
import { ConsoleLogger } from '../infrastructure/console-logger.js';
import { setupCodeWriter } from '../infrastructure/setup-code-writer.js';
import { startServer, type RunningServer } from '../start-server.js';
import { startMailbox, type Mailbox } from './mailbox.test-helper.js';
import { Visitor } from './visitor.test-helper.js';

/** Everything around the app that a journey needs, on this machine. All data is synthetic. */
export interface Surroundings {
  /** An empty folder, which is gone afterwards. */
  readonly folder: string;
  readonly service: FakeOidcService;
  readonly mailboxes: readonly Mailbox[];
  /** The settings of the app, as an operator writes them, with its data in this folder. */
  readonly settingsFor: (dataRoot: string) => Record<string, string>;
  readonly end: () => Promise<void>;
}

/** With one mailbox for each of these addresses. */
export async function surroundings(
  upstreamFolder: string,
  baseUrl: string,
  addresses: readonly string[],
): Promise<Surroundings> {
  const folder = mkdtempSync(join(tmpdir(), 'unlisted-journey-'));
  const service = await FakeOidcService.start({ redirectUri: `${baseUrl}/api/oidc/callback` });
  const mailboxes = await Promise.all(addresses.map(startMailbox));
  const certificates = join(folder, 'mail-servers.pem');
  writeFileSync(certificates, mailboxes.map(({ certificatesPem }) => certificatesPem).join(''));
  const TZ = zoneAroundNoon(new Date());
  return {
    ...{ folder, service, mailboxes },
    settingsFor: (dataRoot) => ({
      BASE_URL: baseUrl,
      DATA_ROOT: dataRoot,
      // In the same folder, as the container has it.
      DATABASE_URL: `sqlite:${join(dataRoot, 'unlisted.db')}`,
      LISTEN_ADDRESS: '127.0.0.1',
      SECRET_KEY: Buffer.from('made-up-secret-of-32-characters!').toString('base64'),
      UPSTREAM_FOLDER: upstreamFolder,
      MAIL_CERTIFICATES: certificates,
      PATH: process.env['PATH'] ?? '',
      LANG: 'C.UTF-8',
      OIDC_ISSUER: service.issuer,
      OIDC_CLIENT_ID: service.clientId,
      OIDC_CLIENT_SECRET: service.clientSecret,
      OIDC_NAME: 'Our home',
      OIDC_ALLOW_HTTP: 'true',
      OIDC_ALLOW_PRIVATE_ADDRESS: 'true',
      OIDC_AUTO_ACCOUNTS: 'true',
      OIDC_USER_GROUP: 'family',
      OIDC_ADMIN_GROUP: 'parents',
      // Letters leave two seconds apart, so a journey sends few.
      LETTERS_A_DAY: '2',
      TZ,
    }),
    end: async () => {
      await service.stop();
      await Promise.all(mailboxes.map((mailbox) => mailbox.stop()));
      rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

/** Where it is about noon, because the letters of a day count from midnight and no journey may run over that. */
function zoneAroundNoon(now: Date): string {
  const ahead = 12 - now.getUTCHours();
  // The names have it the other way round: Etc/GMT-5 is five hours ahead of UTC.
  return ahead > 0 ? `Etc/GMT-${String(ahead)}` : `Etc/GMT+${String(-ahead)}`;
}

export interface StartedApp {
  /** Everything in the log so far. */
  readonly log: () => string;
  /** From the log, where the operator finds it. */
  readonly setupCode: () => string;
  /** Somebody new opens it in their browser. */
  readonly visitor: () => Visitor;
  readonly stop: RunningServer['stop'];
}

/** The app as `main.ts` starts it, in this process, at a free port. */
export async function startApp(settings: Environment): Promise<StartedApp> {
  const config = loadConfig(settings);
  const clock = new SystemClock();
  const lines: string[] = [];
  const write = (line: string): void => void lines.push(line);
  const logger = new ConsoleLogger('info', clock, write);
  const server = await startServer(
    { ...config, port: 0 },
    {
      ...{ clock, logger, alwaysLogger: logger, timers: new NodeTimers() },
      ids: new RandomUuidGenerator(),
      appVersion: '0.0.0-test',
      openDatabase: openRepositories,
      findJobLimits: findJobLimitsHere,
      ...jobAdaptersFor(config),
      showSetupCode: setupCodeWriter(clock, write),
    },
  );
  return {
    log: () => lines.join('\n'),
    setupCode: () => setupCodeIn(lines.join('\n')),
    visitor: () => new Visitor(server.address, config.baseUrl),
    stop: server.stop,
  };
}

/** The code for the first admin, as somebody finds it in the log. */
export function setupCodeIn(log: string): string {
  const code = /"setupCode":"([^"]+)"/.exec(log)?.[1];
  if (code === undefined) throw new Error('There is no code in the log');
  return code;
}
