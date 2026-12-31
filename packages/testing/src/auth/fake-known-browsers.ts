import { KNOWN_BROWSER_MS, Secret, type Clock, type KnownBrowsers } from '@unlisted/core';

/** Predictable marks: browser-1, browser-2, and so on. Passes the same tests as the real one. */
export class FakeKnownBrowsers implements KnownBrowsers {
  private readonly marks = new Map<string, { readonly loginName: string; readonly at: number }>();

  constructor(private readonly clock: Clock) {}

  mark(loginName: string): Secret {
    const mark = `browser-${String(this.marks.size + 1)}`;
    this.marks.set(mark, { loginName, at: this.clock.now().getTime() });
    return new Secret(mark);
  }

  numberOf(mark: Secret, loginName: string): string | undefined {
    const known = this.marks.get(mark.reveal());
    if (known?.loginName !== loginName) return undefined;
    const age = this.clock.now().getTime() - known.at;
    return age >= 0 && age < KNOWN_BROWSER_MS ? mark.reveal() : undefined;
  }
}
