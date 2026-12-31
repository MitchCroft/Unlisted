import { randomUUID } from 'node:crypto';
import type {
  AccessRepository,
  AllowedMailServers,
  Clock,
  IdGenerator,
  Logger,
  NameLookup,
  SecretBox,
  Timers,
  UpstreamGateway,
} from '@unlisted/core';
import { AccessService, MailServerCheck, NO_MAIL_SERVER_ALLOWED } from '@unlisted/core';
import { NodeTimers } from '@unlisted/jobs';
import { checkSandbox } from '@unlisted/upstream-adapter';
import { AesGcmSecretBox } from './infrastructure/aes-gcm-secret-box.js';
import { SystemNameLookup } from './infrastructure/system-name-lookup.js';
import type { AppConfig, JobIsolation } from './config.js';
import { nobodySignedIn, type ActorSource } from './http/access/access-gate.js';
import { findJobLimits, type JobLimits } from './job-isolation/find-job-limits.js';
import { isKeyOpen } from './job-isolation/is-key-open.js';
import type { WebApp } from './web/read-web-app.js';

/** Everything the application needs, built once. Services receive these through constructors. */
export interface Container {
  readonly config: AppConfig;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly ids: IdGenerator;
  readonly secretBox: SecretBox;
  readonly upstream: UpstreamGateway;
  readonly access: AccessService;
  /** Goes before everything that connects to a mail server that somebody typed in. */
  readonly mailServers: MailServerCheck;
  readonly actorSource: ActorSource;
  /** Undefined when it was not built. */
  readonly webApp: WebApp | undefined;
}

/**
 * The ports the composition root cannot build on its own. Production wiring in main.ts supplies
 * real ones. Tests supply fakes, so nothing else in the app ever chooses an implementation.
 */
export interface Adapters {
  readonly clock: Clock;
  readonly logger: Logger;
  readonly ids: IdGenerator;
  readonly upstream: UpstreamGateway;
  readonly accessRepository: AccessRepository;
  /** Optional: defaults to AES-256-GCM with the configured master key. */
  readonly secretBox?: SecretBox;
  /** Optional: defaults to the timers of Node. */
  readonly timers?: Timers;
  /** Optional: defaults to asking the system. */
  readonly names?: NameLookup;
  /** Optional: which mail servers an admin allowed. Defaults to none until there is a list (#460). */
  readonly allowedMailServers?: AllowedMailServers;
  /** Optional: who a request comes from. Defaults to nobody until sessions exist. */
  readonly actorSource?: ActorSource;
  /** Optional: the built web app. Without it the server has no pages. */
  readonly webApp?: WebApp | undefined;
}

/**
 * The composition root: the only place that chooses concrete implementations (manual constructor
 * injection, no container library or decorators). See docs/architecture/dependency-injection.md.
 */
export function compose(config: AppConfig, adapters: Adapters): Container {
  return {
    config,
    clock: adapters.clock,
    logger: adapters.logger,
    ids: adapters.ids,
    secretBox: adapters.secretBox ?? new AesGcmSecretBox(config.masterKey),
    upstream: adapters.upstream,
    access: new AccessService(adapters.accessRepository),
    mailServers: new MailServerCheck({
      names: adapters.names ?? new SystemNameLookup(),
      allowed: adapters.allowedMailServers ?? NO_MAIL_SERVER_ALLOWED,
      timers: adapters.timers ?? new NodeTimers(),
      logger: adapters.logger,
    }),
    actorSource: adapters.actorSource ?? nobodySignedIn,
    webApp: adapters.webApp,
  };
}

/** The Python that runs the jobs. It becomes a setting with the jobs themselves (#170). */
const PYTHON = '/usr/bin/python3';

/** What limits the jobs on this system, for the server at its start and for the check command. */
export function findJobLimitsHere(setting: JobIsolation): Promise<JobLimits> {
  return findJobLimits(setting, {
    check: (acceptWeaker) => checkSandbox({ python: PYTHON, acceptWeaker }),
    isKeyOpen: () => isKeyOpen(),
  });
}

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}

export class RandomUuidGenerator implements IdGenerator {
  newId(): string {
    return randomUUID();
  }
}
