import { FakeTimers } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { AnswerLimit, NoAnswerError, TooManyUnansweredError } from './answer-limit.js';

/** A database whose answers the test gives, one after another. */
function setUp(): {
  timers: FakeTimers;
  ask: (name: string) => Promise<string>;
  sent: string[];
  answer: (name: string, error?: Error) => void;
} {
  const timers = new FakeTimers();
  const answers = new AnswerLimit(timers, 10_000, 2);
  const sent: string[] = [];
  const open = new Map<string, (error?: Error) => void>();
  return {
    timers,
    sent,
    answer: (name, error) => open.get(name)?.(error),
    ask: (name) =>
      answers.ask(() => {
        sent.push(name);
        return new Promise((resolve, reject) => {
          open.set(name, (error) => {
            if (error === undefined) resolve(`answer to ${name}`);
            else reject(error);
          });
        });
      }),
  };
}

/** What has become of a call by now. */
function outcome(call: Promise<string>): () => string {
  let now = 'open';
  call.then(
    (answer) => (now = answer),
    (error: unknown) => (now = error instanceof Error ? error.constructor.name : 'odd'),
  );
  return () => now;
}

describe('[job-cycle] AnswerLimit', () => {
  it('gives up a call after its time, and keeps its place until the answer comes', async () => {
    const { timers, ask, answer, sent } = setUp();
    const calls = ['one', 'two', 'three'].map((name) => outcome(ask(name)));
    await timers.advance(9_999);
    expect(calls.map((call) => call())).toEqual(['open', 'open', 'open']);
    expect(sent).toEqual(['one', 'two']);
    await timers.advance(1);
    expect(calls.map((call) => call())).toEqual([
      NoAnswerError.name,
      NoAnswerError.name,
      TooManyUnansweredError.name,
    ]);

    const next = outcome(ask('four'));
    await timers.advance(5_000);
    expect(sent).toEqual(['one', 'two']);
    answer('one');
    await timers.advance(0);
    expect(sent).toEqual(['one', 'two', 'four']);
    answer('four');
    await timers.advance(0);
    expect(next()).toBe('answer to four');
    expect(timers.count).toBe(0);
  });

  it('sends those that wait in their order, each with its full time, also after an error', async () => {
    const { timers, ask, answer, sent } = setUp();
    const calls = ['one', 'two', 'three', 'four'].map((name) => outcome(ask(name)));
    await timers.advance(8_000);
    answer('two', new TypeError('marker'));
    await timers.advance(1_000);
    answer('one');
    await timers.advance(0);
    expect(sent).toEqual(['one', 'two', 'three', 'four']);
    await timers.advance(8_000);
    expect(calls.map((call) => call())).toEqual(['answer to one', 'TypeError', 'open', 'open']);
    answer('three');
    answer('four');
    await timers.advance(0);
    expect(calls.map((call) => call()).slice(2)).toEqual(['answer to three', 'answer to four']);
  });

  it('takes an error that comes too late as an answer, and nothing else', async () => {
    const { timers, ask, answer, sent } = setUp();
    const calls = ['one', 'two'].map((name) => outcome(ask(name)));
    await timers.advance(20_000);
    // Vitest fails the run when nobody takes this error.
    answer('one', new Error('connection closed'));
    await timers.advance(0);
    expect(calls.map((call) => call())).toEqual([NoAnswerError.name, NoAnswerError.name]);
    const next = outcome(ask('three'));
    await timers.advance(0);
    expect(sent).toEqual(['one', 'two', 'three']);
    answer('three');
    await timers.advance(0);
    expect(next()).toBe('answer to three');
  });

  it('is not blocked by a call that fails before there is a promise', async () => {
    const timers = new FakeTimers();
    const answers = new AnswerLimit(timers, 10_000, 1);
    const broken = (): Promise<string> => {
      throw new TypeError('marker');
    };
    await expect(answers.ask(broken)).rejects.toThrow(TypeError);
    await expect(answers.ask(() => Promise.resolve('fine'))).resolves.toBe('fine');
  });
});
