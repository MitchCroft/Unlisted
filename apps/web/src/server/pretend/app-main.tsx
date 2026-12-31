import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../ui/ui.css';
import { App } from '../../App.js';
import { NO_OTHER_TABS } from '../../auth/tabs.js';
import { PretendServer } from './pretend-server.js';

/*
 * The whole app with the pretend server, for developers: `/pretend-app.html`. In the address,
 * `at` is the page to begin with, `new` begins without any people, and `slow` waits for each answer.
 * `out` begins signed out, and `first` before there is an admin. Any password and code but "wrong" is right.
 * Loading the page again leads to the real app, because the address is that of a page then.
 */
const asked = new URLSearchParams(window.location.search);
const pretend = new PretendServer();
if (asked.has('new')) pretend.world.people.clear();
if (asked.has('out')) pretend.world.signedIn = false;
if (asked.has('first')) Object.assign(pretend.world, { signedIn: false, needsFirstAdmin: true });
if (asked.has('slow')) pretend.behave({ kind: 'slow', ms: 1500 });
window.history.replaceState(null, '', asked.get('at') ?? '/');

const root = document.getElementById('root');
if (root === null) throw new Error('Missing #root element');
createRoot(root).render(
  <StrictMode>
    {/* It tells the tabs of the real app nothing, and hears nothing from them. */}
    <App fetch={pretend.fetch} tabs={NO_OTHER_TABS} />
  </StrictMode>,
);
