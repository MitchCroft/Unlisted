/**
 * Structured logger. Implementations must scrub secrets. Callers must never pass credentials,
 * letter text or reply text as fields (see docs/design.md, Security and privacy).
 */
export interface Logger {
  debug(message: string, fields?: Readonly<Record<string, unknown>>): void;
  info(message: string, fields?: Readonly<Record<string, unknown>>): void;
  warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
  error(message: string, fields?: Readonly<Record<string, unknown>>): void;
}
