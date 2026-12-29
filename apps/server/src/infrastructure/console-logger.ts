import type { Logger } from '@unlisted/core';

/** From the most detailed to the most serious. */
const LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LEVELS)[number];

type Fields = Readonly<Record<string, unknown>>;

/**
 * Writes JSON lines to the console, and drops those less serious than its level. Fields are passed
 * through as given: callers must never log secrets, at any level.
 */
export class ConsoleLogger implements Logger {
  constructor(private readonly level: LogLevel) {}

  debug(message: string, fields?: Fields): void {
    this.write('debug', message, fields);
  }
  info(message: string, fields?: Fields): void {
    this.write('info', message, fields);
  }
  warn(message: string, fields?: Fields): void {
    this.write('warn', message, fields);
  }
  error(message: string, fields?: Fields): void {
    this.write('error', message, fields);
  }

  private write(level: LogLevel, message: string, fields?: Fields): void {
    if (LEVELS.indexOf(level) < LEVELS.indexOf(this.level)) return;
    console.log(JSON.stringify({ level, message, ...fields }));
  }
}
