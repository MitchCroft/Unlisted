import type { AccessRepository } from '@unlisted/core';
import type { DatabaseOptions } from '@unlisted/db';
import { buildApp } from './app.js';
import { compose, type Adapters, type Container } from './compose.js';
import type { AppConfig } from './config.js';

/** The parts of an open database that the server uses. */
export interface OpenDatabase {
  readonly accessRepository: AccessRepository;
  readonly close: () => Promise<void>;
}

export interface ServerParts extends Omit<Adapters, 'accessRepository'> {
  /** Recorded in the database with each migration. */
  readonly appVersion: string;
  readonly openDatabase: (options: DatabaseOptions) => Promise<OpenDatabase>;
}

export interface RunningServer {
  readonly container: Container;
  /** Where the server answers, for example `http://127.0.0.1:3000`. */
  readonly address: string;
  readonly stop: () => Promise<void>;
}

export async function startServer(config: AppConfig, parts: ServerParts): Promise<RunningServer> {
  const container = compose(config, {
    ...parts,
    accessRepository: {
      findOwner: () => Promise.resolve(undefined),
      findGrant: () => Promise.resolve(undefined),
    },
  });
  const app = buildApp(container);
  const address = await app.listen({ port: config.port, host: '0.0.0.0' });
  container.logger.info('Unlisted server started', { port: config.port });
  return {
    container,
    address,
    stop: async () => {
      await app.close();
    },
  };
}
