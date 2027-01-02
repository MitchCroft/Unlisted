import {
  ProblemError,
  describeError,
  type ErrorFields,
  type Logger,
  type ProblemCode,
  type Secret,
} from '@unlisted/core';
import type { DatabaseOptions } from '@unlisted/db';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import {
  compose,
  composeDailyLook,
  composePlacesInUse,
  composeStartCheck,
  composeWorker,
  type Adapters,
  type Container,
  type JobAdapters,
  type OpenRepositories,
  type UsedByRequests,
} from './compose.js';
import { parseAddress } from './config-addresses.js';
import type { AppConfig, JobIsolation, JobSettings } from './config.js';
import { checkKeyIsClosed } from './job-isolation/check-key-is-closed.js';
import { describeJobLimits } from './job-isolation/describe-job-limits.js';
import type { JobLimits } from './job-isolation/find-job-limits.js';
import { OpenConnections, everythingThatIsHere } from './open-connections.js';
import { whatWentWrong } from './what-went-wrong.js';

export interface ServerParts extends Omit<Adapters, UsedByRequests | 'folders'>, JobAdapters {
  /** Recorded in the database with each migration. */
  readonly appVersion: string;
  readonly openDatabase: (options: DatabaseOptions) => Promise<OpenRepositories>;
  /** Finds out what limits the jobs on this system. It never fails, and takes about a minute at most. */
  readonly findJobLimits: (settings: JobSettings) => Promise<JobLimits>;
  /** For what the operator has to see at each start, whatever LOG_LEVEL says. */
  readonly alwaysLogger: Logger;
  /** Shows the operator the code that the app has made for the first admin, whatever LOG_LEVEL says. */
  readonly showSetupCode: (code: Secret) => void;
  /** Tests use shorter times. */
  readonly stopLimits?: StopLimits;
}

export interface StopLimits {
  /**
   * How long requests in progress may take before their connections are cut. The jobs get as long as this
   * and one of the later steps together, at the same time (`JOB_LIMITS.stopWithinMs`).
   */
  readonly requestsMs: number;
  /** How long each of the two later steps may take: cutting connections, and closing the database. */
  readonly closeMs: number;
}

const WITHOUT_ENCRYPTION = [
  'People sign in without encryption, because BASE_URL is an http:// address and ALLOW_HTTP_SIGN_IN is ' +
    'true. Whoever can listen in this network can read their passwords, and take over their sessions. Use ' +
    'an https:// address as soon as you can',
  { problemCode: 'START-26' satisfies ProblemCode },
] as const;

const SERVICE_WITHOUT_ENCRYPTION = [
  'The sign-in service is asked without encryption, because OIDC_ISSUER is an http:// address and ' +
    'OIDC_ALLOW_HTTP is true. Whoever can listen in this network can read the secret of Unlisted there, ' +
    'and sign in as anybody, also as an admin. Use an https:// address as soon as you can',
  { problemCode: 'START-35' satisfies ProblemCode },
] as const;

const MESSAGES_WITHOUT_ENCRYPTION = [
  'Messages may go out without encryption, because OUTBOUND_ALLOW has an http:// address. Whoever can ' +
    'listen in this network can read them, and the topic and the token that go with them. Use an https:// ' +
    'address as soon as you can',
  { problemCode: 'MESSAGES-03' satisfies ProblemCode },
] as const;

const WITHOUT_REFRESH = [
  'When somebody last signed in through the sign-in service, it gave Unlisted no refresh token. So a change ' +
    'of somebody’s groups there counts only when they sign in again, which they have to after 8 hours at ' +
    'most. The troubleshooting page says what to switch on in the service',
  { problemCode: 'SIGNIN-14' satisfies ProblemCode },
] as const;

const withoutPasswords = (accounts: number): string =>
  `PASSWORD_SIGN_IN is false, and the sign-in service knows nobody for ${String(accounts)} of the accounts. ` +
  'Whoever has the password of one can connect it: they sign in through the service with the same address, ' +
  'and the app asks for the password once. Nobody can sign in to the others. Take PASSWORD_SIGN_IN out and ' +
  'start again, and everybody with a password can sign in as before';

const ofAnotherService = (accounts: number): string =>
  `${String(accounts)} of the accounts belong to another sign-in service than the one in OIDC_ISSUER. ` +
  'The same address is not enough to get into them through this one: only whoever has the password of one ' +
  'can connect it. Everything in them is still there. If it is the same service at a new address, put the ' +
  'address back that it had before';

const FIRST_FROM_SERVICE =
  'There is no admin yet. Whoever of the group in OIDC_ADMIN_GROUP signs in through the service first ' +
  'becomes the admin. They get an account for that, although OIDC_AUTO_ACCOUNTS is not true. From then on ' +
  'that setting decides';

/** Whether somebody gets an account that the setting for accounts does not give them. */
const isFirstFromService = ({ service, waysToSignIn }: AppConfig): boolean =>
  waysToSignIn.password &&
  service?.rules.adminGroup !== undefined &&
  !service.rules.automaticAccounts;

const USE_CHOSEN_CODE =
  'No admin has a password yet. Open the app and enter the code from SETUP_TOKEN to make the first one. ' +
  'It works once. Take the setting out afterwards';

/** At most 8 seconds in all, because containers are usually killed 10 seconds after the signal. */
const STOP_LIMITS: StopLimits = { requestsMs: 5_000, closeMs: 1_500 };

export interface RunningServer {
  readonly container: Container;
  /** Where the server answers, for example `http://127.0.0.1:3000`. */
  readonly address: string;
  /** Always settles within the stop limits. Call it once. */
  readonly stop: () => Promise<void>;
}

/**
 * Opens the database, sets up what the jobs need, answers requests, and then starts the jobs. If any step
 * fails, nothing is left open and no job has started.
 */
export async function startServer(config: AppConfig, parts: ServerParts): Promise<RunningServer> {
  const {
    openDatabase,
    findJobLimits,
    createFolders,
    createGateway,
    createMailboxTester,
    createReplyReader,
    checkUpstream,
    alwaysLogger,
    showSetupCode,
    appVersion,
    stopLimits = STOP_LIMITS,
    ...adapters
  } = parts;
  const { clock, logger, timers } = adapters;
  // Said beforehand, because waiting for a SQLite file blocks the process, timers included.
  logger.info(
    'Opening the database. This can take a while if another start is using it, if it has to be ' +
      'migrated, or if its server does not answer',
  );
  const database = await openDatabase({
    url: config.databaseUrl,
    clock,
    timers,
    appVersion,
    logger,
  }).catch((error: unknown) => {
    // Without the original as its `cause`, so that printing this error cannot show it.
    throw whyUnavailable(error);
  });
  try {
    const jobLimits = await findJobLimits(config);
    checkKeyIsClosed(jobLimits, config);
    // Without limits the server starts all the same, so that everybody can still read what is there.
    logJobLimits(jobLimits, config.jobIsolation, logger);
    if (config.isSignInWithoutEncryption) alwaysLogger.warn(...WITHOUT_ENCRYPTION);
    if (/^http:/i.test(config.service?.connection.issuer ?? '')) {
      alwaysLogger.warn(...SERVICE_WITHOUT_ENCRYPTION);
    }
    if (config.messages.allowed.some((address) => address.startsWith('http:'))) {
      alwaysLogger.warn(...MESSAGES_WITHOUT_ENCRYPTION);
    }
    const folders = createFolders(database.knownPeople);
    const container = compose(config, { ...adapters, ...database, folders });
    const stranded = config.waysToSignIn.password ? 0 : await container.accounts.countWithoutWay();
    if (stranded > 0) {
      const problemCode: ProblemCode = 'START-36';
      alwaysLogger.warn(withoutPasswords(stranded), { problemCode, accounts: stranded });
    }
    const ofOthers = await container.accounts.countOfOtherServices();
    if (ofOthers > 0) {
      const problemCode: ProblemCode = 'START-37';
      alwaysLogger.warn(ofAnotherService(ofOthers), { problemCode, accounts: ofOthers });
    }
    if (config.service && (await database.sessionRepository.cameWithoutRefreshToken())) {
      alwaysLogger.warn(...WITHOUT_REFRESH);
    }
    const { worker, keeper, outside, ...fromJobs } = composeWorker({
      ...adapters,
      folders,
      createGateway,
      createMailboxTester,
      createReplyReader,
      unclearMail: container.unclearMail,
      secretBox: container.secretBox,
      access: container.access,
      largeRecords: container.largeRecords,
      lettersSoFar: container.lettersSoFar,
      mailServers: container.mailServers,
      notifyChannels: container.notifyChannels,
      baseUrl: config.baseUrl,
      daily: config.daily,
      repositories: database,
    });
    await worker.setUp();
    // While nobody else can change or use the details.
    await composePlacesInUse(database.people, logger).follow();
    const checked = { folders, worker, repositories: database, findJobLimits, checkUpstream };
    const startCheck = composeStartCheck(container, checked);
    const app = buildApp(container, { ...fromJobs, startCheck });
    const connections = new OpenConnections(app.server);
    // Before the first request, so that nobody finds the setup closed.
    const setupCode = await container.firstAdmin.open(config.setupToken);
    const isCodeChosen = setupCode === undefined && (await container.firstAdmin.isOpen());
    const saysFirst = isFirstFromService(config) && !(await container.accounts.hasAdmin());
    const address = await app
      .listen({ port: config.port, host: config.listenAddress })
      .catch((error: unknown) => {
        throw whyNotListening(error);
      });
    logger.info('Unlisted server started', {
      port: config.port,
      listensOn: describeInterface(config.listenAddress),
    });
    if (setupCode !== undefined) showSetupCode(setupCode);
    else if (isCodeChosen) logger.info(USE_CHOSEN_CODE);
    if (saysFirst) alwaysLogger.info(FIRST_FROM_SERVICE);
    const dailyLook = composeDailyLook(container, database.auditRepository, keeper);
    dailyLook.start();
    const { failedSignIns, serviceSessions, signOutProofs } = container;
    // `outside` notes on a channel how its last message went.
    const writers = [failedSignIns, outside, serviceSessions, signOutProofs].filter(
      (one) => one !== undefined,
    );
    const closeRest = (): Promise<void> => closeDatabase(database, stopLimits, writers);
    // Last, so that no job runs when the start fails.
    worker.start();
    return {
      container,
      address,
      stop: async () => {
        // Nobody waits for what it has begun.
        dailyLook.stop();
        // At the same moment, because the jobs need most of the time that there is.
        const [requests, jobs] = await Promise.allSettled([
          closeApp(app, connections, stopLimits, logger),
          worker.stop(),
        ]);
        // Only now, because a request or a job that has just ended still writes that down.
        const failed = [requests, jobs].find((one) => one.status === 'rejected');
        if (failed !== undefined) {
          await closeRest().catch((second: unknown) => {
            // Only one of the two can be passed on.
            const message = 'Could not close the database when the server stopped';
            logger.error(message, whatWentWrong(second));
          });
          throw failed.reason;
        }
        await closeRest();
      },
    };
  } catch (error) {
    await database.close().catch((second: unknown) => {
      const message = 'Could not close the database after a failed start';
      logger.warn(message, { ...describeError(second), problemCode: 'APP-02' });
    });
    throw error;
  }
}

function logJobLimits(limits: JobLimits, setting: JobIsolation, logger: Logger): void {
  const { level, message, reason, problemCode } = describeJobLimits(limits, setting);
  if (problemCode === undefined) {
    logger[level](message);
    return;
  }
  logger[level](`${message}. The troubleshooting page says more, under ${problemCode}`, {
    ...(reason === undefined ? {} : { reason }),
    problemCode,
  });
}

/** In words, because the log holds no addresses. */
function describeInterface(listenAddress: string): string {
  const text = parseAddress(listenAddress)?.text ?? '';
  if (text === '0.0.0.0' || text === '::') return 'every interface';
  if (text === '::1' || text.startsWith('127.')) return 'this machine only';
  return 'the interface in LISTEN_ADDRESS';
}

/** The system's own error repeats the address, so it is neither quoted nor kept as the `cause`. */
function whyNotListening(error: unknown): unknown {
  if (!(error instanceof Error && 'syscall' in error && error.syscall === 'listen')) return error;
  return explainListenError(describeError(error));
}

function explainListenError(origin: ErrorFields): ProblemError {
  switch (origin.code) {
    case 'EADDRINUSE':
      return new ProblemError(
        'START-11',
        'The server cannot listen on the port in PORT (EADDRINUSE), because another program uses ' +
          'it. Stop that program, or choose another port',
        origin,
      );
    case 'EACCES':
      return new ProblemError(
        'START-12',
        'The server is not allowed to listen on the port in PORT (EACCES). Ports below 1024 often ' +
          'need special rights: choose a higher one, such as 3000',
        origin,
      );
    case 'EADDRNOTAVAIL':
    case 'EAFNOSUPPORT': // An IPv6 address where IPv6 is turned off.
      return new ProblemError(
        'START-13',
        `The server cannot listen on the address in LISTEN_ADDRESS (${origin.code}), because this ` +
          'machine does not have it. Inside a container, use an address of the container, or ' +
          '0.0.0.0 for all of them',
        origin,
      );
    default:
      return new ProblemError(
        'START-14',
        `The server cannot listen${inBrackets(origin.code)}. Check LISTEN_ADDRESS and PORT`,
        origin,
      );
  }
}

/** Stops accepting, lets the requests in progress finish, and cuts what is left after the limit. */
async function closeApp(
  app: FastifyInstance,
  connections: OpenConnections,
  { requestsMs, closeMs }: StopLimits,
  logger: Logger,
): Promise<void> {
  const close = async (): Promise<void> => {
    await everythingThatIsHere();
    await app.close();
  };
  const closing = close().catch((error: unknown) => {
    throw notClosed('The server could not finish its requests and close', error);
  });
  if (await settlesWithin(requestsMs, closing)) return;
  const problemCode: ProblemCode = 'APP-02';
  // Without an entry if all answers are sent, and the other side only keeps its connection.
  if (connections.isInUse()) {
    logger.warn('Cut the connections that were still open when the server had to stop', {
      problemCode,
    });
  }
  app.server.closeAllConnections();
  if (await settlesWithin(closeMs, closing)) return;
  logger.warn('The server did not close in time, although its connections were cut', {
    problemCode,
  });
}

/** What still uses the database when no request does any more. */
interface LastWriter {
  readonly stop: () => Promise<void>;
}

async function closeDatabase(
  database: OpenRepositories,
  { closeMs }: StopLimits,
  writers: readonly LastWriter[],
): Promise<void> {
  const close = async (): Promise<void> => {
    await Promise.all(writers.map((writer) => writer.stop()));
    await database.close();
  };
  const closing = close().catch((error: unknown) => {
    throw notClosed('The database could not be closed', error);
  });
  if (await settlesWithin(closeMs, closing)) return;
  throw new ProblemError('APP-02', 'The database did not close in time');
}

/** The error itself is not kept, because printing this one would show it. */
function notClosed(message: string, error: unknown): ProblemError {
  return new ProblemError('APP-02', message, describeError(error));
}

/** False when the time runs out first. A failure of the work is passed on. */
async function settlesWithin(limitMs: number, work: Promise<unknown>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeUp = new Promise<false>((resolve) => {
    timer = setTimeout(resolve, limitMs, false);
  });
  try {
    return await Promise.race([work.then(() => true), timeUp]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The database layer marks what it writes for the operator, and that is repeated. Errors from the
 * system, a driver or a query can hold the address, a path or a stored value, so of those the log gets
 * only the class and the code.
 */
function whyUnavailable(error: unknown): ProblemError {
  if (error instanceof ProblemError) {
    const message = `The database cannot be opened: ${error.message}`;
    return new ProblemError(error.problemCode, message, error.origin);
  }
  const origin = describeError(error);
  return new ProblemError(
    'START-09',
    `The database cannot be opened${inBrackets(origin.code)}. ` +
      'Check DATABASE_URL, and that the user the server runs as can reach and change the database.',
    origin,
  );
}

const inBrackets = (code: string | undefined): string => (code === undefined ? '' : ` (${code})`);
