import { DamagedStateError } from './errors.js';

export type JsonRecord = Readonly<Record<string, unknown>>;

export const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export const isString = (value: unknown): value is string => typeof value === 'string';
export const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(isString);

export function parseJsonRecord(text: string): JsonRecord {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // The parser's own message quotes the file, so it is not passed on.
    throw new DamagedStateError('it is not valid JSON');
  }
  if (!isRecord(value)) throw new DamagedStateError('it does not hold a record');
  return value;
}

/** What the file has under a key, and never what every JavaScript object has, such as `toString`. */
export const own = (record: JsonRecord, key: string): unknown =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/** A mark that upstream only ever sets to true. Anything else than yes or no is refused. */
export function flag(record: JsonRecord, key: string, what: string): boolean {
  const value = own(record, key) ?? false;
  if (typeof value !== 'boolean') throw new DamagedStateError(`${what} has an odd ${key} mark`);
  return value;
}

/** Strict, as upstream is: replacing bad bytes would quietly change what the person sees. */
export function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new DamagedStateError('it is not valid UTF-8');
  }
}
