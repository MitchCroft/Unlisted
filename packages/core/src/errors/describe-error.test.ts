import { describe, expect, it } from 'vitest';
import { asPersonId, asRequestRef } from '../ids.js';
import { DatabaseError, UNREADABLE_VALUE } from '../ports/database-error.js';
import { PersonFolderError } from '../ports/person-folders.js';
import { UnreadablePersonError } from '../ports/person-repository.js';
import { UnreadableRequestError } from '../ports/request-repository.js';
import { UpstreamError } from '../ports/upstream.js';
import { RecordReplacedError } from '../record-check/run-records.js';
import { describeError } from './describe-error.js';

/** Stands for anything private: a stored value, SQL, a path or a secret. */
const MARKER = 'made-up-private-value';

class MadeUpError extends DatabaseError {
  constructor(
    readonly place: string | undefined,
    readonly code: string,
    options?: ErrorOptions,
  ) {
    super(`Failed query: select "${MARKER}"`, options);
  }
}

const ann = asPersonId('person-ann');
const damaged = new MadeUpError('account.created_at', UNREADABLE_VALUE);
const damage = { ref: asRequestRef('alpha'), place: 'letter.recipient' };

describe('[logging] what the log may know about an error', () => {
  it.each<[string, unknown, object]>([
    [
      'names the table and the column of a damaged value',
      damaged,
      { error: 'MadeUpError', code: 'UNREADABLE_VALUE', column: 'account.created_at' },
    ],
    [
      'also when another error is around it',
      new Error(MARKER, { cause: new TypeError(MARKER, { cause: damaged }) }),
      { error: 'Error', code: 'UNREADABLE_VALUE', column: 'account.created_at' },
    ],
    [
      'names no column when no value is at fault',
      new MadeUpError(undefined, 'SQLITE_BUSY'),
      { error: 'MadeUpError', code: 'SQLITE_BUSY' },
    ],
    [
      'names the column of a person',
      new UnreadablePersonError(ann, 'person.other_emails'),
      { error: 'UnreadablePersonError', code: 'UNREADABLE_VALUE', column: 'person.other_emails' },
    ],
    [
      'names the column of a letter',
      new UnreadableRequestError(ann, damage),
      { error: 'UnreadableRequestError', code: 'UNREADABLE_VALUE', column: 'letter.recipient' },
    ],
    [
      'takes the fixed words about a folder',
      new PersonFolderError('missing', MARKER, 'this-person'),
      { error: 'PersonFolderError', problem: 'missing', affects: 'this-person' },
    ],
    [
      'takes the words of the app about upstream',
      new UpstreamError('unreadable-record', 'The record is damaged'),
      { error: 'UpstreamError', failure: 'unreadable-record', reason: 'The record is damaged' },
    ],
    [
      'names the code of a problem with upstream that somebody can solve',
      new UpstreamError('no-sandbox', 'The job was not started', 'JOB-01'),
      {
        error: 'UpstreamError',
        failure: 'no-sandbox',
        reason: 'The job was not started',
        problemCode: 'JOB-01',
      },
    ],
    [
      'takes the words of the app about a call that was not made',
      new RecordReplacedError(),
      {
        error: 'RecordReplacedError',
        reason:
          "Upstream was not called: the record in the person's folder is another one than the app " +
          'expects there',
      },
    ],
    // Postgres sends such fields with its errors, and a library can put anything there.
    [
      'takes no names from another error',
      Object.assign(new RangeError(MARKER), { table: MARKER, column: MARKER, place: MARKER }),
      { error: 'RangeError' },
    ],
    ['takes nothing from what is no error', { place: MARKER, code: 'CODE' }, { error: 'object' }],
  ])('%s', (_name, thrown, expected) => {
    const described = describeError(thrown);
    expect(described).toEqual(expected);
    expect(JSON.stringify(described)).not.toContain(MARKER);
  });

  it('takes a code only when it looks like one', () => {
    // Ten digits can be a phone number.
    for (const code of [MARKER, '1'.repeat(10), 'A'.repeat(65), 23505, undefined]) {
      expect(describeError(Object.assign(new Error(MARKER), { code }))).toEqual({ error: 'Error' });
    }
    for (const code of ['ENOENT', '23505', 'SQLITE_CONSTRAINT_UNIQUE', 'A'.repeat(64)]) {
      expect(describeError(Object.assign(new Error(MARKER), { code }))).toEqual({
        error: 'Error',
        code,
      });
    }
  });

  it('ends also when an error is its own cause', () => {
    const error = new Error(MARKER);
    error.cause = error;
    expect(describeError(error)).toEqual({ error: 'Error' });
  });

  it('never throws, whatever was thrown', () => {
    const trap = (): never => {
      throw new Error(MARKER);
    };
    const closed = new Proxy(new Error(MARKER), { get: trap, getPrototypeOf: trap });
    const unreadable = (name: string): unknown =>
      Object.defineProperty(new RangeError(MARKER), name, { get: trap });
    expect(describeError(closed)).toEqual({ error: 'object' });
    for (const name of ['name', 'message', 'code', 'cause', 'constructor']) {
      expect(describeError(unreadable(name))).toEqual({ error: 'RangeError' });
    }
    for (const thrown of [undefined, null, MARKER, Symbol(MARKER), trap]) {
      expect(describeError(thrown)).toEqual({ error: typeof thrown });
    }
  });
});
