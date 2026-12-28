import { describe, expect, it } from 'vitest';
import { buildJobEnvironment } from './job-environment.js';

describe('[isolation-rule-5] buildJobEnvironment', () => {
  it('contains only FDB_HOME, the allowed inherited variables and the mail variables', () => {
    const env = buildJobEnvironment({
      home: '/data/people/p1',
      mail: { FDB_SMTP_HOST: 'smtp.example.org', FDB_SMTP_PASS: 'pw' },
      inherited: { PATH: '/usr/bin', LANG: 'en_AU.UTF-8' },
    });
    expect(env).toEqual({
      FDB_HOME: '/data/people/p1',
      PATH: '/usr/bin',
      LANG: 'en_AU.UTF-8',
      FDB_SMTP_HOST: 'smtp.example.org',
      FDB_SMTP_PASS: 'pw',
    });
  });

  it('never inherits anything else from the process environment', () => {
    process.env['APP_MASTER_KEY'] = 'super-secret';
    const env = buildJobEnvironment({ home: '/data/people/p1', mail: {}, inherited: {} });
    expect(Object.keys(env)).toEqual(['FDB_HOME']);
    delete process.env['APP_MASTER_KEY'];
  });

  it('rejects a relative home folder, as upstream does', () => {
    expect(() => buildJobEnvironment({ home: 'people/p1', mail: {}, inherited: {} })).toThrow(
      /absolute/,
    );
  });
});
