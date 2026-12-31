import { randomUUID } from 'node:crypto';
import type {
  AccessRepository,
  Clock,
  IdGenerator,
  Logger,
  SecretBox,
  UpstreamGateway,
} from '@unlisted/core';
import { AccessService } from '@unlisted/core';
import { checkSandbox } from '@unlisted/upstream-adapter';
import { AesGcmSecretBox } from './infrastructure/aes-gcm-secret-box.js';
import type { AppConfig, JobIsolation } from './config.js';
import { nobodySignedIn, type ActorSource } from './http/access/access-gate.js';
import { findJobLimits, type JobLimits } from './job-isolation/find-job-limits.js';
import { isKeyOpen } from './job-isolation/is-key-open.js';

/** Everything the application needs, built once. Services receive these through constructors. */
export interface Container {
  readonly config: AppConfig;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly ids: IdGenerator;
  readonly secretBox: SecretBox;
  readonly upstream: UpstreamGateway;
  readonly access: AccessService;
  readonly actorSource: ActorSource;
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
  /** Optional: who a request comes from. Defaults to nobody until sessions exist. */
  readonly actorSource?: ActorSource;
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
    actorSource: adapters.actorSource ?? nobodySignedIn,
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
