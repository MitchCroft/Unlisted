import { describe, expect, it } from 'vitest';
import {
  NOT_TESTED,
  readMailTest,
  storeMailTest,
  type MailTestResult,
} from './mail-test-result.js';

const at = new Date('2026-12-31T12:00:00Z');

describe('[mail-connection] how a test is stored', () => {
  it.each<MailTestResult>([
    { state: 'passed', refused: 0 },
    { state: 'never', refused: 1 },
    { state: 'failed', refused: 2, about: 'sending', problem: 'wrong-password' },
    {
      state: 'failed',
      refused: 0,
      about: 'reading',
      problem: 'mailbox-not-read',
      mailboxesNotFound: [1, 3],
    },
  ])('comes back as it was: %j', (result) => {
    expect(readMailTest(storeMailTest(result, at))).toEqual(result);
  });

  it('is no test at all when there is none, or when it cannot be read', () => {
    expect(readMailTest(undefined)).toEqual(NOT_TESTED);
    const texts = [
      '',
      'passed',
      'null',
      '[]',
      '{}',
      '{"state":"passed"}',
      '{"state":"passed","refused":-1}',
      '{"state":"made-up","refused":0}',
      '{"state":"failed","refused":0,"about":"sending","problem":"made-up"}',
      '{"state":"failed","refused":0,"about":"both","problem":"wrong-password"}',
      '{"state":"failed","refused":0,"about":"sending","problem":"toString"}',
    ];
    for (const result of texts) expect(readMailTest({ at, result }), result).toEqual(NOT_TESTED);
  });

  it('leaves out what says nothing', () => {
    const result =
      '{"state":"failed","refused":0,"about":"reading","problem":"mailbox-not-read","mailboxesNotFound":["marker",1.5,-1,2]}';
    expect(readMailTest({ at, result })).toMatchObject({ mailboxesNotFound: [2] });
  });
});
