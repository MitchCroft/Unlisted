import { fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JOB_KINDS } from '@unlisted/core';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { NOW, ZOE, run } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

const AT = `/people/${ZOE}/history`;
const items = () => screen.getAllByRole('listitem').map(({ textContent }) => textContent);

describe('[dashboard] what Unlisted did', () => {
  it('is one press away from the overview, the newest first, day by day', async () => {
    await openApp(`/people/${ZOE}`);
    fireEvent.click(screen.getByRole('link', { name: 'What Unlisted did' }));
    await settled();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('What Unlisted did');
    expect(
      screen.getAllByRole('heading', { level: 2 }).map(({ textContent }) => textContent),
    ).toEqual(['Yesterday', '20 December', '1 December']);
  });

  it('says how each job ended in plain words, with the code of what went wrong', async () => {
    await openApp(AT);
    expect(items()).toEqual([
      expect.stringMatching(/Looked for replies.*There is no new reply\./),
      expect.stringMatching(
        /Did not work:.*Looked for replies.*did not accept the password.*\(MAILBOX-02\)/,
      ),
      expect.stringMatching(/Looked for replies.*Everything went as it should\./),
      expect.stringMatching(/Looked for letters to write.*Everything went as it should\./),
    ]);
  });

  it('leaves it to the result whether a letter was written, or went', async () => {
    const pretend = new PretendServer();
    pretend.world.of(ZOE).runs = [
      { ...run('run-2', 'send_approved'), outcome: 'No letter went.' },
      { ...run('run-1', 'prepare'), outcome: '3 new letters were written.' },
    ];
    await openApp(AT, pretend);
    expect(items()).toEqual([
      expect.stringMatching(/Sending letters.*No letter went\./),
      expect.stringMatching(/Looked for letters to write.*3 new letters were written\./),
    ]);
  });

  it.each(JOB_KINDS)('has words of its own for every kind of job: %s', async (kind) => {
    const pretend = new PretendServer();
    pretend.world.of(ZOE).runs = [
      { ...run('run-2', kind), state: 'running', outcome: undefined },
      { ...run('run-1', kind), state: 'queued', outcome: undefined },
    ];
    await openApp(AT, pretend);
    expect(items()).toEqual([
      expect.stringContaining('Is on now'),
      expect.stringContaining('Waits for its turn'),
    ]);
    expect(document.body.textContent).not.toContain(kind);
  });

  it('says of a send that nobody agrees to any more that it waits, and not that it failed', async () => {
    const pretend = new PretendServer();
    const [state, needs] = ['failed', { reason: 'your-ok' }] as const;
    pretend.world.of(ZOE).runs = [{ ...run('run-1', 'send_approved'), state, needs }];
    await openApp(AT, pretend);
    expect(items()).toEqual([expect.stringContaining('The letters are waiting for your OK.')]);
    expect(document.body.textContent).not.toContain('Did not work');
  });

  it('says that nothing was done yet, and what went wrong', async () => {
    const pretend = new PretendServer();
    pretend.world.of(ZOE).runs = [];
    const { unmount } = await openApp(AT, pretend);
    expect(document.body).toHaveTextContent('Nothing yet');
    unmount();
    pretend.behave({ kind: 'no-connection' }, 'runs');
    await openApp(AT, pretend);
    expect(screen.getByRole('alert')).toHaveTextContent('could not load');
  });
});
