import type { Stuck, WhyNotSend } from '@unlisted/core';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../ui/ui.css';
import { App } from '../../App.js';
import { NO_OTHER_TABS } from '../../auth/tabs.js';
import { giveLetters, giveRequests } from './many-requests.js';
import { ENDS } from './made-up-sends.js';
import { PretendServer } from './pretend-server.js';
import { NOW, ZOE, nameOf, run, type PersonWorld } from './world.js';

/*
 * The whole app with the pretend server, for developers: `/pretend-app.html`. In the address,
 * `at` is the page to begin with, `new` begins without any people, and `slow` waits for each answer.
 * `out` begins signed out, and `first` before there is an admin. Any password and code but "wrong" is right.
 * `companies=900` gives Zoe so many, none of them with `companies=0`. `work` is `running`, `held`, or a
 * reason why nothing goes on, such as `no-mailbox`.
 * `letters=700` gives her so many letters to check. `ends` names what a send ends with, as in `ENDS`, and
 * `why` a reason why nothing can be sent. `going=6` shows a send that is on, with so many gone.
 * Loading the page again leads to the real app, because the address is that of a page then.
 */
const asked = new URLSearchParams(window.location.search);
const pretend = new PretendServer();
if (asked.has('new')) pretend.world.people.clear();
if (asked.has('out')) pretend.world.signedIn = false;
if (asked.has('first')) Object.assign(pretend.world, { signedIn: false, needsFirstAdmin: true });
if (asked.has('slow')) pretend.behave({ kind: 'slow', ms: 1500 });
const companies = asked.get('companies');
const zoe = pretend.world.people.get(ZOE);
if (companies !== null && zoe !== undefined) giveRequests(zoe, Number(companies));
const work = asked.get('work');
if (work !== null && zoe !== undefined) zoe.work = workLike(work, companies === '0');
const letters = asked.get('letters');
if (letters !== null && zoe !== undefined) giveLetters(zoe, Number(letters));
const ends = Object.entries(ENDS).find(([name]) => name === asked.get('ends'))?.[1];
if (ends !== undefined && zoe !== undefined) zoe.sendEnds = ends;
const why = asked.get('why');
if (why !== null && zoe !== undefined) zoe.whyNotSend = why as WhyNotSend;
const going = asked.get('going');
if (going !== null && zoe !== undefined) {
  const went = zoe.letters.slice(0, Number(going)).map(nameOf);
  zoe.sending = { state: 'running', id: 'send-1', went, of: zoe.letters.length };
}
window.history.replaceState(null, '', asked.get('at') ?? '/');

const root = document.getElementById('root');
if (root === null) throw new Error('Missing #root element');
createRoot(root).render(
  <StrictMode>
    {/* It tells the tabs of the real app nothing, and hears nothing from them. */}
    <App fetch={pretend.fetch} tabs={NO_OTHER_TABS} />
  </StrictMode>,
);

function workLike(work: string, isFirst: boolean): NonNullable<PersonWorld['work']> {
  if (work === 'running') {
    return { running: { ...run('run-9', isFirst ? 'prepare' : 'read_replies'), state: 'running' } };
  }
  if (work !== 'held') return { stuck: work as Stuck };
  return { stuck: 'on-hold', hold: { why: 'cut-off', since: NOW, adminsWereTold: true } };
}
