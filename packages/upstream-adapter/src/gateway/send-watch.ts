import type { Timers, UpstreamRecord } from '@unlisted/core';
import { readUpstreamRecord } from '../state/index.js';
import { stampOf } from '../state/state-file.js';
import type { MailStop } from './failures.js';
import { noAnswer, type ConsentOfSend } from './send-consent.js';

/**
 * Upstream saves the record after each letter, whatever became of it, and waits this long before it
 * begins the next one. A test with the pinned release fails when either is no longer so.
 */
export const PAUSE_MS = 2_000;
const LOOK_EVERY_MS = 100;
/** With less than this left of the pause, the app waits for the next one. */
const ENOUGH_LEFT_MS = 500;

/** What the record says about a call that is under way. */
export interface SoFar {
  /** How many letters it tells the result of. */
  readonly told: number;
  /** Nothing of this call is still to come. */
  readonly isThrough: boolean;
  /** Why the rest should not go, if these results say so. */
  readonly why: MailStop | undefined;
}

interface WatchParts {
  readonly home: string;
  readonly timers: Timers;
  readonly consent: Pick<ConsentOfSend, 'whyNot'>;
  readonly soFar: (record: UpstreamRecord) => SoFar;
  /** `McpSession.interrupt` */
  readonly interrupt: (why: MailStop) => boolean;
}

/**
 * Looks at the record while one call sends, and ends the call in the pause between two letters when no
 * more should go. In the middle of a letter, nobody could tell whether that one went. So it goes by the
 * last moment at which a letter was not in the record yet: the pause after it began later than that. When
 * it notices too late, it waits for the next pause.
 *
 * It only reads. A record that cannot be read is no reason to stop, and is looked at again.
 */
export class SendWatch {
  /** The last moment at which the record told no more than what the last look found in it. */
  private before: number;
  private told = 0;
  private stamp: string | undefined;
  private fingerprint: string | undefined;
  private pauseEnds = -Infinity;
  private why: MailStop | undefined;
  private isAsking = false;
  private isOver = false;
  private forget: () => void = () => undefined;
  /**
   * The record at the moment when upstream got the interrupt, if that was between two letters. Then no
   * other letter had begun, unless upstream has written something since.
   */
  stoppedBetween: { readonly fingerprint: string | undefined } | undefined;

  /** Begins at once. The call must not have begun to send yet. */
  constructor(private readonly parts: WatchParts) {
    this.before = parts.timers.now();
    this.lookLater();
  }

  /** The call is over, or somebody else ends it. */
  end(): void {
    this.isOver = true;
    this.forget();
  }

  private lookLater(): void {
    if (this.isOver) return;
    this.forget = this.parts.timers.after(LOOK_EVERY_MS, () => {
      void this.look().then(() => {
        this.lookLater();
      });
    });
  }

  private async look(): Promise<void> {
    const { home, timers } = this.parts;
    const at = timers.now();
    try {
      const stamp = await stampOf(home);
      if (stamp !== this.stamp) {
        const record = await readUpstreamRecord(home);
        if (record === undefined) return;
        this.take(record);
        this.stamp = stamp;
      }
    } catch {
      // The record is read again once the call is over. That says what is wrong with it.
      return;
    }
    this.before = at;
    this.stopInPause();
  }

  private take(record: UpstreamRecord): void {
    const { told, isThrough, why } = this.parts.soFar(record);
    this.fingerprint = record.fingerprint;
    if (told <= this.told) return;
    this.told = told;
    if (isThrough) return;
    this.pauseEnds = this.before + PAUSE_MS;
    if (why !== undefined) this.why = why;
    else this.askForConsent();
  }

  /** The answer can come too late for this pause. Then it counts in the next one, and so does none at all. */
  private askForConsent(): void {
    if (this.why !== undefined) return;
    if (this.isAsking) {
      this.why = noAnswer();
      return;
    }
    this.isAsking = true;
    void this.parts.consent.whyNot().then((why) => {
      this.isAsking = false;
      this.why ??= why;
    });
  }

  private stopInPause(): void {
    const { timers, interrupt } = this.parts;
    if (this.why === undefined || this.isOver) return;
    if (timers.now() >= this.pauseEnds - ENOUGH_LEFT_MS) return;
    const isOut = interrupt(this.why);
    // The machine can have stood still since the last look at the clock.
    if (isOut && timers.now() < this.pauseEnds) {
      this.stoppedBetween = { fingerprint: this.fingerprint };
    }
    this.end();
  }
}
