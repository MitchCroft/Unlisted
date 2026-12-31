import { useState, type ReactElement } from 'react';
import { ROUTES, type Route, type RouteName } from '@unlisted/core';
import { Button, DoorFrame, PageTitle, Problem, SelectField } from '../../ui/index.js';
import { Server, type Sent } from '../send.js';
import { PretendServer, type Behaviour } from './pretend-server.js';
import { ZOE } from './world.js';

const noHint = { noneBecause: 'The word says it.' };

/** What each kind of answer looks like. `signed-out` is about the made-up people, not about an answer. */
const WAYS: Readonly<Record<string, { readonly label: string; readonly behaviour: Behaviour }>> = {
  works: { label: 'It works', behaviour: { kind: 'works' } },
  slow: { label: 'It is slow', behaviour: { kind: 'slow', ms: 3000 } },
  fails: { label: 'It fails', behaviour: { kind: 'fails', problemCode: 'DATABASE-02' } },
  refuses: {
    label: 'It refuses',
    behaviour: { kind: 'refuses', refusal: { reason: 'changed-since', details: {} } },
  },
  'no-connection': { label: 'No connection', behaviour: { kind: 'no-connection' } },
  'signed-out': { label: 'Signed out', behaviour: { kind: 'works' } },
};

const routes = Object.entries(ROUTES) as [RouteName, Route][];
const questions = routes.filter(
  ([, { method, url }]) => method === 'GET' && !/:(?!person)/.test(url),
);

/**
 * For developers, reached with `npm run dev:web` at `/pretend.html`: ask the pretend server something, and
 * see what a screen gets. The build for users does not have it.
 */
export function PretendPage(): ReactElement {
  const [pretend] = useState(() => new PretendServer());
  const [server] = useState(
    () => new Server({ fetch: pretend.fetch, onWhoChanged: () => undefined }),
  );
  const [name, setName] = useState('people');
  const [way, setWay] = useState('works');
  const [sent, setSent] = useState<Sent<unknown> | 'asking'>();

  const ask = async (): Promise<void> => {
    setSent('asking');
    pretend.behave(WAYS[way]?.behaviour ?? { kind: 'works' });
    pretend.world.signedIn = way !== 'signed-out';
    const route = questions.find(([known]) => known === name)?.[1] ?? ROUTES.people;
    const query = route === ROUTES.consentWording ? { givenFor: 'self' } : {};
    setSent(await server.send<Route>(route, { params: { personId: ZOE }, query }));
  };

  return (
    <DoorFrame>
      <PageTitle lead="Everything here is made up.">The pretend server</PageTitle>
      <SelectField
        label="Question"
        hint={noHint}
        value={name}
        onChange={setName}
        options={questions.map(([value, { url }]) => ({ value, label: url }))}
      />
      <SelectField
        label="How it answers"
        hint={noHint}
        value={way}
        onChange={setWay}
        options={Object.entries(WAYS).map(([value, { label }]) => ({ value, label }))}
      />
      <Button onClick={() => void ask()}>Ask</Button>
      {sent === undefined ? null : sent === 'asking' ? (
        <p role="status">Waiting for an answer</p>
      ) : sent.ok ? (
        <pre>{JSON.stringify(sent.answer, null, 2)}</pre>
      ) : (
        <Problem failure={sent.failure} />
      )}
    </DoorFrame>
  );
}
