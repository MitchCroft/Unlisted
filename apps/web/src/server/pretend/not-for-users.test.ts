import { build } from 'vite';
import { describe, expect, it } from 'vitest';

describe('[pretend-server] the build for users', () => {
  it('holds nothing of it', { timeout: 60_000 }, async () => {
    const root = import.meta.dirname.replace(/src.server.pretend$/, '');
    const built = await build({ root, logLevel: 'silent', build: { write: false } });
    const files = [built].flat().flatMap((bundle) => ('output' in bundle ? bundle.output : []));
    const code = files.map((file) => ('code' in file ? file.code : String(file.source))).join('\n');
    // So nobody can take a pretend sign-in for the real one.
    const pages = files.map(({ fileName }) => fileName).filter((name) => name.endsWith('.html'));
    expect(pages).toEqual(['index.html']);
    // It is really the app.
    expect(code).toContain('Unlisted');
    expect(code).not.toMatch(/pretend|Zoe Example|made-up/i);
  });

  it('cannot get it by accident: only tests and its own page name it', () => {
    const app = import.meta.glob<string>(
      ['../../**/*.{ts,tsx}', '!./**', '!../../**/*.test.{ts,tsx}', '../../../index.html'],
      { query: '?raw', import: 'default', eager: true },
    );
    expect(Object.keys(app).length).toBeGreaterThan(10);
    for (const [name, code] of Object.entries(app)) {
      expect(code, name).not.toMatch(/(from|import\(?) ?['"][^'"]*pretend|pretend[\w-]*\.html/);
    }
  });
});
