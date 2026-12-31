/** What SQLite has in a column for JSON. Undefined for what is none. Nothing of it gets into an error. */
export function fromJson(value: unknown): unknown {
  if (typeof value !== 'string') return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}
