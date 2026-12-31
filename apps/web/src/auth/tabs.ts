/** All that the tabs of one browser tell each other. Never who it is: each tab asks the server for that. */
export type TabNews = 'signed-in' | 'signed-out';

export interface OtherTabs {
  /** Reaches all others with the app open, and not this one. */
  readonly tell: (news: TabNews) => void;
  /** Gives back what stops it. */
  readonly listen: (onNews: (news: TabNews) => void) => () => void;
}

/** With the browser itself. Only pages at the same address can use it. */
export class BrowserTabs implements OtherTabs {
  private readonly channel = new BroadcastChannel('unlisted-sign-in');

  tell(news: TabNews): void {
    this.channel.postMessage(news);
  }

  listen(onNews: (news: TabNews) => void): () => void {
    const hear = ({ data }: MessageEvent<unknown>) => {
      if (data === 'signed-in' || data === 'signed-out') onNews(data);
    };
    this.channel.addEventListener('message', hear);
    return () => {
      this.channel.removeEventListener('message', hear);
    };
  }
}

/** For a page that has nothing to do with the others, such as the one with the pretend server. */
export const NO_OTHER_TABS: OtherTabs = {
  tell: () => undefined,
  listen: () => () => undefined,
};
