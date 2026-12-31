import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../ui/ui.css';
import { App } from '../../App.js';
import { PretendServer } from './pretend-server.js';

/*
 * The whole app with the pretend server, for developers: `/pretend-app.html`. In the address,
 * `at` is the page to begin with, `new` begins without any people, and `slow` waits for each answer.
 * Loading the page again leads to the real app, because the address is that of a page then.
 */
const asked = new URLSearchParams(window.location.search);
const pretend = new PretendServer();
if (asked.has('new')) pretend.world.people.clear();
if (asked.has('slow')) pretend.behave({ kind: 'slow', ms: 1500 });
window.history.replaceState(null, '', asked.get('at') ?? '/');

const root = document.getElementById('root');
if (root === null) throw new Error('Missing #root element');
createRoot(root).render(
  <StrictMode>
    <App fetch={pretend.fetch} />
  </StrictMode>,
);
