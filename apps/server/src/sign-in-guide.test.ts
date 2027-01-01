import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadConfig, type AppConfig, type Environment } from './config.js';

const DOCS = new URL('../../../docs/', import.meta.url);
const guide = readFileSync(new URL('wiki/sign-in-service.md', DOCS), 'utf8');
const design = readFileSync(new URL('design.md', DOCS), 'utf8');

const withoutQuotes = (text: string): string => text.replace(/^'(.*)'$/, '$1');
/** What is under "All settings", with the example for each. */
const settings = new Map(
  [...guide.matchAll(/^\| `((?:OIDC|PASSWORD)_[A-Z_]+)` +\| `([^`]+)`/gm)].map(
    ([, name = '', example = '']) => [name, withoutQuotes(example)],
  ),
);
/** What is in the example for the compose file. */
const example = Object.fromEntries(
  [...guide.matchAll(/^ {9}(OIDC_[A-Z_]+): (.+)$/gm)].map(([, name = '', value = '']) => [
    name,
    withoutQuotes(value),
  ]),
);

const load = (environment: Environment): AppConfig =>
  loadConfig(
    {
      BASE_URL: 'https://unlisted.example.org',
      DATA_ROOT: '/data',
      SECRET_KEY: Buffer.alloc(32, 7).toString('base64'),
      ...environment,
    },
    () => 'marker-client-secret',
  );

describe('[auth-config] the guide for a sign-in service', () => {
  it('has the same settings as the design', () => {
    const table = design.slice(design.indexOf('### Configuration of the sign-in service'));
    const inDesign = table
      .slice(0, table.indexOf('### Matching'))
      .split('\n')
      .filter((line) => line.startsWith('| `'))
      .flatMap((line) => line.split('|')[1]?.match(/[A-Z]+_[A-Z_]+/g) ?? []);
    expect([...settings.keys()].toSorted()).toEqual(inDesign.toSorted());
  });

  it('has an example for the compose file with which the app starts', () => {
    const { service, waysToSignIn } = load(example);
    expect(service?.name).toBe('Our home');
    expect(service?.connection.redirectUri).toBe('https://unlisted.example.org/api/oidc/callback');
    expect(guide).toContain(service?.connection.redirectUri);
    // Most services at home are at an address that the app refuses without this.
    expect(service?.allowsPrivateAddress).toBe(true);
    expect(waysToSignIn.password).toBe(true);
    expect(load({ ...example, PASSWORD_SIGN_IN: 'false' }).waysToSignIn.password).toBe(false);
  });

  it.each([...settings])('has an example for %s that the app takes', (name, value) => {
    const { OIDC_CLIENT_SECRET_FILE: file, ...others } = example;
    const secret = name === 'OIDC_CLIENT_SECRET' ? {} : { OIDC_CLIENT_SECRET_FILE: file };
    expect(() => load({ ...others, ...secret, [name]: value })).not.toThrow();
  });
});
