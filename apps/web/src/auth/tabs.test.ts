import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { BrowserTabs, type TabNews } from './tabs.js';

const tab = () => {
  const tabs = new BrowserTabs();
  const heard = vi.fn<(news: TabNews) => void>();
  onTestFinished(tabs.listen(heard));
  return { tabs, heard };
};

describe('[sessions] what the tabs of a browser tell each other', () => {
  it('reaches the others and not the one that says it', async () => {
    const [one, other] = [tab(), tab()];
    one.tabs.tell('signed-out');
    await vi.waitFor(() => {
      expect(other.heard.mock.calls).toEqual([['signed-out']]);
    });
    expect(one.heard).not.toHaveBeenCalled();
  });

  it('is only one of two words', async () => {
    const { heard, tabs } = tab();
    const stranger = new BroadcastChannel('unlisted-sign-in');
    onTestFinished(() => {
      stranger.close();
    });
    stranger.postMessage({ odd: true });
    stranger.postMessage('signed-in');
    await vi.waitFor(() => {
      expect(heard).toHaveBeenCalled();
    });
    expect(heard.mock.calls).toEqual([['signed-in']]);
    expect(tabs).toBeDefined();
  });
});
