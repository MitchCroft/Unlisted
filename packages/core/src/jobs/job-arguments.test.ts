import { describe, expect, it } from 'vitest';
import { JobArgumentError, checkJobArguments, type JobArguments } from './job-arguments.js';

describe('[isolation-rule-6] checkJobArguments', () => {
  it.each<[JobArguments]>([
    [{}],
    [{ approved: ['req-549c0580', 'req-549c0580:final-notice', 'req-1:answer-wants_id'] }],
    [{ fingerprint: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' }],
    [{ mailbox: '3f2b8c1e-0d4a-4b6f-9a57-1c2d3e4f5a6b', limit: 10, all: false, skip: [] }],
  ])('accepts references and fingerprints: %j', (given) => {
    expect(() => {
      checkJobArguments(given);
    }).not.toThrow();
  });

  it.each<[string, unknown]>([
    ['a sentence', { note: 'Please delete marker' }],
    ['an email address', { to: 'marker@example.org' }],
    ['a phone number', { to: '+61491570156' }],
    ['a path', { folder: '/marker/people' }],
    ['a path that goes up', { folder: '../marker' }],
    ['a letter in a list', { approved: ['req-1', 'marker\nmarker'] }],
    ['an empty text', { to: '' }],
    ['a very long text', { to: 'marker'.repeat(30) }],
    ['text in the name', { 'marker name': true }],
    ['something inside something', { person: { name: 'marker' } }],
    ['a list of other things', { approved: [{ name: 'marker' }] }],
    ['no value', { to: null }],
    ['a number that JSON does not have', { count: Number.NaN }],
  ])('refuses %s, without repeating it', (_what, given) => {
    let error: unknown;
    try {
      checkJobArguments(given as JobArguments);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(JobArgumentError);
    expect(String(error)).not.toContain('marker');
  });
});
