import { StrictMode } from 'react';
import './ui/ui.css';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';

const root = document.getElementById('root');
if (root === null) throw new Error('Missing #root element');
createRoot(root).render(
  <StrictMode>
    <App fetch={(url, init) => window.fetch(url, init)} />
  </StrictMode>,
);
