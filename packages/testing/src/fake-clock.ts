import type { Clock } from '@unlisted/core';

/** A clock that only moves when told to. */
export class FakeClock implements Clock {
  private current: Date;

  constructor(start: Date = new Date('2026-12-29T00:00:00Z')) {
    this.current = start;
  }

  now(): Date {
    return new Date(this.current);
  }

  advanceMs(milliseconds: number): void {
    this.current = new Date(this.current.getTime() + milliseconds);
  }
}
