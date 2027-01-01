import { StrictMode } from 'react';
import './ui/ui.css';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { BrowserTabs } from './auth/tabs.js';

const root = document.getElementById('root');
if (root === null) throw new Error('Missing #root element');
const tabs = new BrowserTabs();
createRoot(root).render(
  <StrictMode>
    <App
      fetch={(url, init) => window.fetch(url, init)}
      tabs={tabs}
      leaveTo={(address) => {
        window.location.assign(address);
      }}
    />
  </StrictMode>,
);
