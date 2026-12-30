import type { Clock, Logger } from '@unlisted/core';

/** From the most detailed to the most serious. */
const LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LEVELS)[number];

type Fields = Readonly<Record<string, unknown>>;

/**
 * Writes each entry as one line of JSON, and drops those less serious than its level. Fields are passed
 * through as given: callers must never log secrets, at any level.
 */
export class ConsoleLogger implements Logger {
  constructor(
    private readonly level: LogLevel,
    private readonly clock: Clock,
    private readonly writeLine: (line: string) => void,
  ) {}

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
    this.writeLine(toJson({ time: this.time(), level, message }, fields));
  }

  /** In UTC. An entry without its time is better than none. */
  private time(): string | undefined {
    try {
      return this.clock.now().toISOString();
    } catch {
      return undefined;
    }
  }
}

/** The logger's own fields stand first, and one of the caller with the same name does not replace them. */
function toJson(own: Fields, fields?: Fields): string {
  try {
    return JSON.stringify({ ...own, ...fields, ...own });
  } catch {
    // Something in the fields has no form in JSON. An entry without them is better than none.
    return JSON.stringify(own);
  }
}
