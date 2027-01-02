import {
  isPracticeSignIn,
  type AuditEntry,
  type PracticeEntry,
  type PracticeRound,
  type PracticeState,
  type PracticeSwitch,
} from '@unlisted/core';
import type { FakeAccountData } from './auth/fake-account-repository.js';
import type { FakeJobRepository } from './fake-job-repository.js';

/**
 * Practice mode in memory, for these accounts and these jobs. It passes the same contract suite as the real
 * databases (`packages/db/src/practice`).
 */
export class FakePracticeSwitch implements PracticeSwitch {
  /** What `read` says. A test may set it, also to `copy`. */
  state: PracticeState = { is: 'off' };

  constructor(
    private readonly data: FakeAccountData,
    private readonly jobs: FakeJobRepository,
  ) {
    jobs.isPractising = () => this.state.is !== 'off';
  }

  read(): Promise<PracticeState> {
    return Promise.resolve(structuredClone(this.state));
  }

  // Async, so that a refused entry is a rejection as with the real ones.
  async switchOn(
    round: PracticeRound,
    entry: PracticeEntry<'practice-mode-on'>,
  ): ReturnType<PracticeSwitch['switchOn']> {
    await Promise.resolve();
    if (this.state.is !== 'off') return 'on-already';
    if (this.jobs.hasAnyOpenJob()) return 'jobs-open';
    this.data.record(entry);
    this.state = { is: 'on', round, since: this.data.clock.now() };
    this.data.sessions.clear();
    return 'switched-on';
  }

  async switchOff(
    round: PracticeRound,
    entry: PracticeEntry<'practice-mode-off'>,
    signIns: readonly AuditEntry[],
  ): ReturnType<PracticeSwitch['switchOff']> {
    await Promise.resolve();
    if (this.state.is !== 'on' || this.state.round !== round) return undefined;
    this.data.record(entry);
    const good = signIns.filter(isPracticeSignIn);
    for (const signIn of good) {
      if (this.data.entries.some(({ id }) => id === signIn.id)) continue;
      // With its own time, which the fake notes for no other entry.
      this.data.record(signIn);
    }
    this.state = { is: 'off' };
    this.data.sessions.clear();
    return { leftOut: signIns.length - good.length };
  }
}
