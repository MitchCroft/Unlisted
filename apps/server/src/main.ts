import { SubprocessUpstreamGateway } from '@unlisted/upstream-adapter';
import type { AccessRepository, Logger } from '@unlisted/core';
import { buildApp } from './app.js';
import { RandomUuidGenerator, SystemClock, compose } from './compose.js';
import { loadConfig } from './config.js';

/** Writes JSON lines to the console. Fields are passed through as given; callers must never log secrets. */
class ConsoleLogger implements Logger {
  debug(message: string, fields?: Readonly<Record<string, unknown>>): void {
    this.write('debug', message, fields);
  }
  info(message: string, fields?: Readonly<Record<string, unknown>>): void {
    this.write('info', message, fields);
  }
  warn(message: string, fields?: Readonly<Record<string, unknown>>): void {
    this.write('warn', message, fields);
  }
  error(message: string, fields?: Readonly<Record<string, unknown>>): void {
    this.write('error', message, fields);
  }
  private write(level: string, message: string, fields?: Readonly<Record<string, unknown>>): void {
    console.log(JSON.stringify({ level, message, ...fields }));
  }
}

/** Placeholder until the database layer exists (Phase 1): nobody has access to anyone. */
const noAccessYet: AccessRepository = {
  findOwner: () => Promise.resolve(undefined),
  findGrant: () => Promise.resolve(undefined),
};

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const container = compose(config, {
    clock: new SystemClock(),
    logger: new ConsoleLogger(),
    ids: new RandomUuidGenerator(),
    upstream: new SubprocessUpstreamGateway(),
    accessRepository: noAccessYet,
  });
  const app = buildApp(container);
  await app.listen({ port: config.port, host: '0.0.0.0' });
  container.logger.info('Unlisted server started', { port: config.port });
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
