import { describe, expect, it } from 'vitest';
import { readError } from './errors.js';

const plain = { statusCode: 409, error: 'Conflict', message: 'Ask first' };

describe('[http-messages] the one form of an error', () => {
  it('has a code, a reason with its details, and the fields that are wrong', () => {
    const body = {
      ...plain,
      problemCode: 'MAILBOX-02',
      waitSeconds: 30,
      problems: [{ field: 'settings.sending.host', message: 'Enter a name' }],
      reason: 'confirm-delete-replies',
      details: { texts: 4 },
    };
    expect(readError(body)).toEqual(body);
    expect(readError(plain)).toEqual(plain);
  });

  it.each([undefined, null, 'x', [], {}, { statusCode: 502 }, '<html>'])(
    'is not in %j, which came from something in between',
    (body) => {
      expect(readError(body)).toBeUndefined();
    },
  );

  it('leaves out whatever this version does not know', () => {
    const odd = {
      ...plain,
      problemCode: 'toString',
      reason: 'constructor',
      details: {},
      problems: [null, 'x', { field: 'name' }],
      waitSeconds: 'soon',
      more: 1,
    };
    expect(readError(odd)).toEqual({ ...plain, problems: [] });
    expect(readError({ ...plain, reason: 'no-consent' })).toEqual(plain);
  });
});
