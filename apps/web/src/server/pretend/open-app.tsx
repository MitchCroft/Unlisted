import { act, render } from '@testing-library/react';
import { App } from '../../App.js';
import { LinkInAddress } from '../../links/link-in-address.js';
import { PretendServer } from './pretend-server.js';
import { PretendTabs } from './pretend-tabs.js';

export interface Asked {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

export interface OpenedApp {
  readonly pretend: PretendServer;
  /** The other tabs of the browser. */
  readonly tabs: PretendTabs;
  /** Everything that the app asked the server for. */
  readonly asked: readonly Asked[];
  /** Only what changes something. */
  readonly changes: () => readonly Asked[];
  /** Where the page has sent the browser, outside of the app. */
  readonly left: readonly string[];
  readonly unmount: () => void;
}

/**
 * Opens the whole app at an address, for the test of a screen, and waits until it is there. Set up the
 * pretend server first where the test needs something else than Zoe and Ben: `behave` for a server that is
 * slow, fails or refuses, and `world` for what it knows.
 */
export async function openApp(address: string, pretend = new PretendServer()): Promise<OpenedApp> {
  const asked: Asked[] = [];
  const tabs = new PretendTabs();
  const left: string[] = [];
  window.history.replaceState(null, '', address);
  const links = new LinkInAddress();
  const { unmount } = render(
    <App
      tabs={tabs}
      links={links}
      leaveTo={(elsewhere) => {
        left.push(elsewhere);
      }}
      fetch={(url, init) => {
        const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
        asked.push({ method: init.method ?? 'GET', url, body });
        return pretend.fetch(url, init);
      }}
    />,
  );
  await settled();
  return {
    pretend,
    tabs,
    asked,
    changes: () => asked.filter(({ method }) => method !== 'GET'),
    left,
    unmount,
  };
}

/** Lets the pretend server answer. Use it after a press on a button that asks for something. */
export async function settled(): Promise<void> {
  await act(async () => {
    for (let turn = 0; turn < 5; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
}
