import {
  PROBLEM_CODES,
  SERVICE_SIGN_IN_PROBLEMS,
  ServiceSignInError,
  asAccountId,
  type StartCheckAnswer,
} from '@unlisted/core';
import { describe, expect, it, onTestFinished } from 'vitest';
import { serviceWorld, type ServiceWorld } from '../auth/service-world.test-helper.js';
import { composeStartCheck } from '../compose.js';
import { loadConfig } from '../config.js';
import { origin } from '../test-support.js';
import { lookAtService } from './sign-in-service.js';

/** All data is synthetic. */
const ISSUER = 'https://id.example.org/application/o/unlisted/';
const { service: settings } = loadConfig({
  BASE_URL: origin,
  DATA_ROOT: '/data',
  SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
  OIDC_ISSUER: ISSUER,
  OIDC_CLIENT_ID: 'unlisted-client',
  OIDC_CLIENT_SECRET: 'marker-secret',
});
if (settings === undefined) throw new Error('There is no service');

const lookWith = (error?: unknown, givesRefreshTokens = true) =>
  lookAtService(
    {
      check: () =>
        error === undefined
          ? Promise.resolve({ givesRefreshTokens })
          : Promise.reject(error as Error),
    },
    settings,
  );

describe('[start-check] whether the sign-in service is right', () => {
  it('is so when it answers and calls itself by the address in the settings', async () => {
    expect(await lookWith()).toEqual({ state: 'right' });
  });

  it('is weaker when nobody can be asked about later, and says what to switch on', async () => {
    expect(await lookWith(undefined, false)).toEqual({
      state: 'weaker',
      problem: {
        code: 'SIGNIN-14',
        sentence: PROBLEM_CODES['SIGNIN-14'],
        detail: expect.stringContaining('offline_access') as string,
      },
    });
  });

  it('says what the service calls itself, and where to write that', async () => {
    const named = ISSUER.slice(0, -1);
    const found = await lookWith(new ServiceSignInError('another-issuer', undefined, named));
    expect(found).toEqual({
      state: 'wrong',
      problem: {
        code: 'SIGNIN-09',
        sentence: PROBLEM_CODES['SIGNIN-09'],
        detail: expect.stringMatching(/OIDC_ISSUER/) as string,
      },
    });
    const { detail } = found.state === 'wrong' ? found.problem : { detail: '' };
    expect(detail).toContain(` ${named} `);
    expect(detail).toContain(` ${ISSUER} `);
  });

  it.each([
    ['address-not-allowed', 'SIGNIN-08', 'OIDC_ALLOW_PRIVATE_ADDRESS'],
    ['not-encrypted', 'SIGNIN-08', 'https'],
    ['not-reached', 'SIGNIN-07', 'OIDC_ISSUER'],
    ['no-answer', 'SIGNIN-07', 'OIDC_ISSUER'],
  ] as const)('says what to change for %s', async (problem, code, says) => {
    expect(await lookWith(new ServiceSignInError(problem, 'ECONNREFUSED'))).toMatchObject({
      state: 'wrong',
      problem: { code, detail: expect.stringContaining(says) as string },
    });
  });

  it.each(SERVICE_SIGN_IN_PROBLEMS)(
    'has words for every other fault, without a secret: %s',
    async (problem) => {
      const found = await lookWith(new ServiceSignInError(problem));
      expect(found).toMatchObject({
        state: 'wrong',
        problem: { detail: expect.stringMatching(/[^.]\.$/) as string },
      });
      expect(JSON.stringify(found)).not.toContain('marker');
    },
  );

  it('passes on what is no fault of the service, which then counts as not known', async () => {
    await expect(lookWith(new Error('made-up'))).rejects.toThrow('made-up');
  });
});

describe('[start-check] the service among the other points', () => {
  const admin = { accountId: asAccountId('admin'), role: 'admin' } as const;
  async function look({ container }: ServiceWorld): Promise<StartCheckAnswer['points']> {
    const startCheck = composeStartCheck(container, {
      checkUpstream: () => Promise.resolve(),
      findJobLimits: () => Promise.resolve({ kind: 'full' }),
      folders: { check: () => Promise.resolve() } as never,
      worker: { hasSetUp: true },
      repositories: {
        people: {
          listWithFolder: () => Promise.resolve([]),
          listWithoutFolder: () => Promise.resolve([]),
        } as never,
        credentialRepository: {} as never,
      },
    });
    return (await startCheck.look(admin, origin))?.points ?? [];
  }

  it('is there when one is set, and is asked anew each time', async () => {
    const its = await serviceWorld();
    onTestFinished(() => its.close());
    const states = async () =>
      (await look(its)).filter(({ what }) => what === 'service').map(({ state }) => state);
    expect(await states()).toEqual(['right']);
    its.service.metadata = { issuer: ISSUER };
    expect(await states()).toEqual(['wrong']);
    expect(its.setup.logger.entries).toMatchObject([
      { level: 'warn', fields: { problemCode: 'SIGNIN-09' } },
    ]);
    its.service.metadata = {};
    expect(await states()).toEqual(['right']);
  });
});
