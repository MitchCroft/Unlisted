import { UpstreamError } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { buildJobEnvironment, type MailEnvironment } from '../job-environment.js';
import { upstreamCommand, type JobNeeds, type SandboxedUpstream } from './upstream-command.js';

const UPSTREAM: SandboxedUpstream = {
  python: '/usr/bin/python3',
  packageFolder: '/opt/upstream',
  ownPorts: [3000, 5432],
  acceptWeaker: false,
};

const RUN = { kind: 'module', name: 'example', arguments: ['mcp'] } as const;

/** The job that the launcher is told to start for these mail settings. */
function jobFor(
  mail: MailEnvironment,
  upstream = UPSTREAM,
  needs?: JobNeeds,
): Record<string, unknown> {
  const environment = buildJobEnvironment({ home: '/data/people/p1', mail, inherited: {} });
  const { program, args } = upstreamCommand(upstream, RUN, environment, needs);
  expect(program).toBe(UPSTREAM.python);
  return JSON.parse(args.at(-1) ?? '') as Record<string, unknown>;
}

const MAILBOX = {
  FDB_SMTP_HOST: 'smtp.example.org',
  FDB_SMTP_PORT: '587',
  FDB_IMAP_HOST: 'imap.example.org',
  FDB_IMAP_PORT: '993',
} as const;

describe('[isolation-rule-5] what a job of upstream may use', () => {
  it('is the folder of the package, websites and names, when it gets no mailbox', () => {
    expect(jobFor({})).toEqual({
      run: RUN,
      readable: ['/opt/upstream'],
      ports: [443, 53],
      acceptWeaker: false,
      strict: false,
      startedBy: process.pid,
    });
  });

  it('is also the ports of the mail settings, and the file with the certificates', () => {
    expect(jobFor({ ...MAILBOX, FDB_MAIL_CA_FILE: '/etc/unlisted/mail-ca.pem' })).toMatchObject({
      readable: ['/opt/upstream', '/etc/unlisted/mail-ca.pem'],
      ports: [587, 993, 443, 53],
    });
  });

  it('has no file with certificates when the path is empty, as upstream takes it', () => {
    expect(jobFor({ FDB_MAIL_CA_FILE: '' })).toMatchObject({ readable: ['/opt/upstream'] });
  });

  it('names a port once', () => {
    expect(jobFor({ ...MAILBOX, FDB_SMTP_PORT: '993' })).toMatchObject({ ports: [993, 443, 53] });
    expect(jobFor({ ...MAILBOX, FDB_SMTP_PORT: '443' })).toMatchObject({ ports: [443, 993, 53] });
  });

  it('is no website when the job needs none, unless its mail server is on that port', () => {
    const needs = { websites: false };
    expect(jobFor(MAILBOX, UPSTREAM, needs)).toMatchObject({ ports: [587, 993, 53] });
    expect(jobFor({ ...MAILBOX, FDB_SMTP_PORT: '443' }, UPSTREAM, needs)).toMatchObject({
      ports: [443, 993, 53],
    });
  });

  it('passes on what the operator accepted, and the strict form for tests', () => {
    expect(jobFor({}, { ...UPSTREAM, acceptWeaker: true, strict: true })).toMatchObject({
      acceptWeaker: true,
      strict: true,
    });
  });

  // Upstream would take a port of its own choice, and be refused.
  it.each([
    ['FDB_SMTP_PORT', { FDB_SMTP_HOST: 'smtp.example.org' }],
    ['FDB_IMAP_PORT', { FDB_IMAP_HOST: 'imap.example.org:993' }],
  ])('needs %s for a mail server, because the sandbox lets nothing else through', (name, mail) => {
    expect(() => jobFor(mail)).toThrow(`${name} is missing`);
  });
});

describe('[isolation-rule-5] the ports of the app and its database', () => {
  it.each([
    ['sending', { ...MAILBOX, FDB_SMTP_PORT: '3000' }],
    ['reading', { ...MAILBOX, FDB_IMAP_PORT: '5432' }],
  ])('are refused for %s mail, before anything starts', (what, mail) => {
    let thrown: unknown;
    try {
      jobFor(mail);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(UpstreamError);
    expect(thrown).toMatchObject({
      problem: 'refused',
      problemCode: 'MAILBOX-01',
      message: `Not done: the port for ${what} mail is one that Unlisted or its database uses`,
    });
  });
});
