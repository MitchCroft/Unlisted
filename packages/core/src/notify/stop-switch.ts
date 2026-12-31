import type { StopSignal } from '../jobs/job-handler.js';

/** Tells whoever has it to stop, once. For `AbortController`, which core does not have. */
export class StopSwitch implements StopSignal {
  private readonly listeners = new Set<() => void>();
  private isPulled = false;

  get aborted(): boolean {
    return this.isPulled;
  }

  addEventListener(_type: 'abort', listener: () => void): void {
    this.listeners.add(listener);
  }

  removeEventListener(_type: 'abort', listener: () => void): void {
    this.listeners.delete(listener);
  }

  pull(): void {
    if (this.isPulled) return;
    this.isPulled = true;
    const listeners = [...this.listeners];
    this.listeners.clear();
    for (const listener of listeners) listener();
  }
}
