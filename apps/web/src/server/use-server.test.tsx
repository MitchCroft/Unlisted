import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useState, type ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ROUTES } from '@unlisted/core';
import type { Failure } from '../ui/index.js';
import { PretendServer } from './pretend/pretend-server.js';
import { settled } from './pretend/open-app.js';
import { BEN, ZOE } from './pretend/world.js';
import { Server } from './send.js';
import { ServerContext, useAnswer, useSaving } from './use-server.js';
import { WhenLoaded } from './when-loaded.js';

function Person({ onAgain }: { readonly onAgain: (failure?: Failure) => void }): ReactElement {
  const [personId, setPersonId] = useState<string>();
  const person = useAnswer(
    ROUTES.person,
    personId === undefined ? undefined : { params: { personId } },
  );
  return (
    <>
      <button
        onClick={() => {
          setPersonId(ZOE);
        }}
      >
        Zoe
      </button>
      <button
        onClick={() => {
          setPersonId(BEN);
        }}
      >
        Ben
      </button>
      <button
        onClick={() => {
          if (person.state === 'there') void person.again().then(onAgain);
        }}
      >
        Newest
      </button>
      <WhenLoaded from={person} what="the person">
        {({ displayName }) => <p>{displayName} is here</p>}
      </WhenLoaded>
    </>
  );
}

async function show() {
  const waiting: (() => void)[] = [];
  const pretend = new PretendServer(() => new Promise((resolve) => waiting.push(resolve)));
  const server = new Server({ fetch: pretend.fetch, onWhoChanged: vi.fn() });
  await server.send(ROUTES.whoIsSignedIn, {});
  const onAgain = vi.fn<(failure?: Failure) => void>();
  render(
    <StrictMode>
      <ServerContext value={server}>
        <Person onAgain={onAgain} />
      </ServerContext>
    </StrictMode>,
  );
  const press = async (name: string) => {
    fireEvent.click(screen.getByRole('button', { name }));
    await settled();
  };
  return { pretend, press, waiting, onAgain };
}

describe('[ui-loading] what a screen loads', () => {
  it('waits, and shows what came', async () => {
    const { pretend, press, waiting } = await show();
    pretend.behave({ kind: 'slow', ms: 1 });
    await press('Zoe');
    expect(screen.getByRole('status')).toHaveTextContent('the person');
    waiting.forEach((go) => {
      go();
    });
    await settled();
    expect(screen.getByText('Zoe Example is here')).toBeInTheDocument();
  });

  it('never shows one person for another, however late an answer comes', async () => {
    const { pretend, press, waiting } = await show();
    pretend.behave({ kind: 'slow', ms: 1 });
    await press('Zoe');
    const zoe = waiting.splice(0);
    await press('Ben');
    waiting.forEach((go) => {
      go();
    });
    await settled();
    zoe.forEach((go) => {
      go();
    });
    await settled();
    expect(screen.getByText('Ben Example is here')).toBeInTheDocument();
    // Not even while the next one is on its way.
    await press('Zoe');
    expect(screen.queryByText('Ben Example is here')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('the person');
  });

  it('says what went wrong, and keeps the keys in place when somebody tries again', async () => {
    const { pretend, press } = await show();
    pretend.behave({ kind: 'fails', problemCode: 'APP-01' });
    await press('Zoe');
    expect(screen.getByRole('alert')).toHaveTextContent(/could not load the person/);
    pretend.behave({ kind: 'slow', ms: 1 });
    await press('Try again');
    expect(document.activeElement).not.toBe(document.body);
  });

  it('keeps what is there while it asks for the newest, and when that fails', async () => {
    const { pretend, press, onAgain } = await show();
    await press('Zoe');
    pretend.behave({ kind: 'no-connection' });
    await press('Newest');
    // Whoever asked has to say it, because the page looks as before.
    expect(onAgain.mock.calls).toEqual([[{ kind: 'no-answer' }]]);
    expect(screen.getByText('Zoe Example is here')).toBeInTheDocument();
    pretend.behave({ kind: 'works' });
    pretend.world.of(ZOE).person.displayName = 'Zoe Newer';
    await press('Newest');
    expect(screen.getByText('Zoe Newer is here')).toBeInTheDocument();
    expect(onAgain).toHaveBeenLastCalledWith(undefined);
  });

  it('keeps the newest when an older answer comes after it, and tells each who asked', async () => {
    const { pretend, press, waiting, onAgain } = await show();
    await press('Zoe');
    pretend.behave({ kind: 'slow', ms: 1 });
    await press('Newest');
    await press('Newest');
    const [older, newer] = waiting;
    pretend.world.of(ZOE).person.displayName = 'Zoe Newer';
    newer?.();
    await settled();
    pretend.world.of(ZOE).person.displayName = 'Zoe Older';
    older?.();
    await settled();
    expect(screen.getByText('Zoe Newer is here')).toBeInTheDocument();
    expect(onAgain.mock.calls).toEqual([[undefined], [undefined]]);
  });
});

describe('[ui-saving] what a screen saves', () => {
  it('does one thing at a time, and says how it went', async () => {
    const ends: ((failure: Failure | undefined) => void)[] = [];
    function Save(): ReactElement {
      const { saving, failure, save } = useSaving();
      return (
        <button
          onClick={() => {
            save(() => new Promise((resolve) => ends.push(resolve)));
          }}
        >
          {saving ? 'saving' : (failure?.kind ?? 'ready')}
        </button>
      );
    }
    render(<Save />);
    const button = screen.getByRole('button');
    fireEvent.click(button);
    fireEvent.click(button);
    expect(ends).toHaveLength(1);
    expect(button).toHaveTextContent('saving');
    await act(async () => {
      ends[0]?.({ kind: 'no-answer' });
      await Promise.resolve();
    });
    await settled();
    expect(button).toHaveTextContent('no-answer');
    fireEvent.click(button);
    expect(ends).toHaveLength(2);
    expect(button).toHaveTextContent('saving');
  });
});
