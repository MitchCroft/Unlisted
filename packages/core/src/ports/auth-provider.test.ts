import { describe, expect, it } from 'vitest';
import { describeError } from '../errors/describe-error.js';
import {
  LONGEST_NAMED_ISSUER,
  SERVICE_SIGN_IN_PROBLEMS,
  ServiceSignInError,
} from './auth-provider.js';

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

  it('can name the address that the service gives itself, in a form that is safe to show', () => {
    const named = (text: string): string | undefined =>
      new ServiceSignInError('another-issuer', undefined, text).namedIssuer;
    expect(named('https://id.example.org/o/unlisted/')).toBe('https://id.example.org/o/unlisted/');
    const hidden = '\0\n\r\t\x1b\x7f\x85\u2028\u2029\u202e\u2066\u200b\ud800';
    expect(named(`https://${hidden}id.example.org/${hidden}`)).toBe('https://id.example.org/');
    const longest = 'x'.repeat(LONGEST_NAMED_ISSUER);
    expect(named(longest)).toBe(longest);
    expect(named(`${longest}y`)).toBe(`${longest}…`);
    expect(new ServiceSignInError('another-issuer').namedIssuer).toBeUndefined();
  });
});
