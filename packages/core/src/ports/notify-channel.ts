import type { AppEvent } from '../events/events.js';

export interface NotifyMessage {
  readonly title: string;
  readonly body: string;
  readonly event: AppEvent;
}

/**
 * A notification channel plug-in (in-app inbox, ntfy, later webhook and Apprise).
 * Each declares a settings schema and a `test()` action (docs/design.md, Notifications).
 */
export interface NotifyChannel {
  readonly kind: string;
  test(settings: Readonly<Record<string, unknown>>): Promise<void>;
  send(settings: Readonly<Record<string, unknown>>, message: NotifyMessage): Promise<void>;
}
