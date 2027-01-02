import {
  AtMost,
  type AccountId,
  type OutsideMessages,
  type TestResult,
  type Timers,
} from '@unlisted/core';

export const MOST_TESTS = 5;
export const TESTS_IN_MS = 60 * 60 * 1000;

/**
 * "Send a test message". An account has only so many in an hour, because each one asks an address that somebody
 * typed in. One to a channel that is not there counts too, so that nothing tells them apart.
 */
export class ChannelTests {
  private readonly tests = new AtMost(MOST_TESTS, TESTS_IN_MS);

  constructor(
    /** The one that sends what the jobs tell, because it remembers what is in the log. */
    private readonly outside: Pick<OutsideMessages, 'sendTest'>,
    private readonly timers: Pick<Timers, 'now'>,
  ) {}

  async send(
    accountId: AccountId,
    channelId: string,
  ): Promise<
    TestResult | { readonly ok: false; readonly reason: 'wait'; readonly seconds: number }
  > {
    const now = this.timers.now();
    const wait = this.tests.waitFor(accountId, now);
    if (wait > 0) return { ok: false, reason: 'wait', seconds: Math.ceil(wait / 1000) };
    // Before it goes, so that many at the same moment are counted as well.
    this.tests.take(accountId, now);
    return this.outside.sendTest(accountId, channelId);
  }
}
