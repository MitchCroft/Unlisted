import { ProblemError } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { loadConfig, type Environment } from './config.js';

/** All data is synthetic. */
const messagesWith = (settings: Environment) =>
  loadConfig({
    BASE_URL: 'http://localhost:3000',
    DATA_ROOT: '/made-up-folder',
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
    ...settings,
  }).messages;
const faultOf = (settings: Environment): ProblemError => {
  try {
    messagesWith(settings);
  } catch (error) {
    if (error instanceof ProblemError) return error;
    throw error;
  }
  throw new Error('Expected it to be refused');
};

describe('[notify-settings] the settings for messages outside the app', () => {
  it('fill in no server and allow nothing, unless the operator sets them', () => {
    const nothing = { ntfyServer: undefined, allowed: [] };
    expect(messagesWith({})).toEqual(nothing);
    expect(messagesWith({ NTFY_SERVER: '', OUTBOUND_ALLOW: ' ' })).toEqual(nothing);
  });

  it('give each address in one form', () => {
    expect(
      messagesWith({
        NTFY_SERVER: 'HTTPS://Ntfy.Example.org:443/',
        OUTBOUND_ALLOW: 'http://192.168.1.20:8080, https://ntfy.home.example/,',
      }),
    ).toEqual({
      ntfyServer: 'https://ntfy.example.org',
      allowed: ['http://192.168.1.20:8080', 'https://ntfy.home.example'],
    });
  });

  it.each([
    'ntfy.example.org',
    '"https://ntfy.example.org"',
    'https://ntfy.example.org/my-topic',
    'https://zoe:marker@ntfy.example.org',
    'http://ntfy.example.org',
  ])('stop the start when the server for everybody is %s, and do not repeat it', (server) => {
    const fault = faultOf({
      NTFY_SERVER: server,
      OUTBOUND_ALLOW: 'https://ntfy.example.org, http://ntfy.example.org:8080',
    });
    expect(fault).toMatchObject({ problemCode: 'MESSAGES-02' });
    expect(fault.message).toContain('NTFY_SERVER');
    expect(fault.message).not.toMatch(/marker|my-topic/);
  });

  it('take a server without encryption only when it is allowed as well', () => {
    const address = 'http://192.168.1.20:8080';
    expect(messagesWith({ NTFY_SERVER: address, OUTBOUND_ALLOW: address }).ntfyServer).toBe(
      address,
    );
  });

  it.each(['192.168.1.20', '192.168.1.0/24', 'https://*.home.example', 'https://a.example/x', ''])(
    'stop the start when what is allowed has %j, which says nothing or too much',
    (entry) => {
      const fault = faultOf({
        OUTBOUND_ALLOW: `https://ntfy.home.example, ${entry}, https://b.example`,
      });
      expect(fault).toMatchObject({ problemCode: 'MESSAGES-02' });
      expect(fault.message).toContain('Entry 2 of OUTBOUND_ALLOW');
    },
  );
});
