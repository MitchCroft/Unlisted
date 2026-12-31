import type { OtherTabs, TabNews } from '../../auth/tabs.js';

/** Stands in for the other tabs of the browser, and never reaches those of the real app. */
export class PretendTabs implements OtherTabs {
  /** What this page told them. */
  readonly told: TabNews[] = [];
  private readonly listeners = new Set<(news: TabNews) => void>();

  tell(news: TabNews): void {
    this.told.push(news);
  }

  listen(onNews: (news: TabNews) => void): () => void {
    this.listeners.add(onNews);
    return () => this.listeners.delete(onNews);
  }

  /** Another tab says something. */
  say(news: TabNews): void {
    for (const listener of this.listeners) listener(news);
  }
}
