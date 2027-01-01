import { describe, expect, it } from 'vitest';
import { describeError } from '../errors/describe-error.js';
import { SERVICE_SIGN_IN_PROBLEMS, ServiceSignInError } from './auth-provider.js';

describe('[oidc-login] why nobody could be signed in with the service', () => {
  it('has a word of its own for each cause', () => {
    expect(new Set(SERVICE_SIGN_IN_PROBLEMS).size).toBe(SERVICE_SIGN_IN_PROBLEMS.length);
    for (const problem of SERVICE_SIGN_IN_PROBLEMS) {
      const error = new ServiceSignInError(problem);
      expect(error.problem).toBe(problem);
      expect(error.message).toContain(problem);
      expect(error.cause).toBeUndefined();
    }
  });

  it('can have a code for the log', () => {
    const error = new ServiceSignInError('not-reached', 'ECONNREFUSED');
    expect(describeError(error)).toEqual({ error: 'ServiceSignInError', code: 'ECONNREFUSED' });
    expect(describeError(new ServiceSignInError('denied'))).toEqual({
      error: 'ServiceSignInError',
    });
  });
});
