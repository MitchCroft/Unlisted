import { StrictMode } from 'react';
import './ui/ui.css';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { BrowserTabs } from './auth/tabs.js';
import { LinkInAddress } from './links/link-in-address.js';

// First of all, so that what lets somebody in does not stay in the address bar.
const links = new LinkInAddress();
const root = document.getElementById('root');
if (root === null) throw new Error('Missing #root element');
const tabs = new BrowserTabs();
createRoot(root).render(
  <StrictMode>
    <App
      fetch={(url, init) => window.fetch(url, init)}
      tabs={tabs}
      links={links}
      leaveTo={(address) => {
        window.location.assign(address);
      }}
    />
  </StrictMode>,
);
