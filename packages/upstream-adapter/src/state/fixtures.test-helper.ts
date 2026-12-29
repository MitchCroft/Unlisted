import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../fixtures/upstream-states/', import.meta.url));

/** The parts of a recorded state the tests compare with the adapter's view, as upstream wrote them. */
export interface RawState {
  readonly requests: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly mail: readonly Readonly<Record<string, unknown>>[];
  readonly brokers: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

export const fixtureNames = (): string[] =>
  readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

/** The person folder (`FDB_HOME`) a fixture stands for. */
export const fixtureHome = (name: string): string => join(root, name);

export const fixtureText = (name: string): string =>
  readFileSync(join(fixtureHome(name), 'state.json'), 'utf8');

export const rawFixture = (name: string): RawState => JSON.parse(fixtureText(name)) as RawState;
