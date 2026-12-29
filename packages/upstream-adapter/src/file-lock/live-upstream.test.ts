import { networkInterfaces } from 'node:os';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import {
  installUpstream,
  Person,
  type Broker,
  type Installation,
} from '../mailbox/person.test-helper.js';

// The lock on a person's folder where it might not work, and the state file across versions
// (docs/research/upstream-findings.md, section 3), on the real pinned release. The lock on an
// ordinary disk is covered with the send path. A bind mount was checked by hand, because CI may not mount.
const upstreamDirectory = liveUpstreamDirectory('the file-lock contract test', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const ALPHA: Broker = { name: 'Alpha Synthetic', email: 'privacy@alpha.example.net' };
const QUESTION = 'Write to them anyway? (y/N)';

// What Linux answers on a network drive whose server offers no locks.
const NO_LOCKS = `
import errno, fcntl, os

def flock(*_):
    raise OSError(errno.ENOLCK, os.strerror(errno.ENOLCK))

fcntl.flock = flock
`;

describe
  .skipIf(upstreamDirectory === undefined)
  .concurrent(
    '[contract-tests] upstream file lock (skipped unless UNLISTED_UPSTREAM_DIR is set)',
    { timeout: 60_000 },
    () => {
      let upstream: Installation;
      let withoutLocks: Installation;

      beforeAll(() => {
        upstream = installUpstream(upstreamDirectory ?? '');
        withoutLocks = installUpstream(upstreamDirectory ?? '', NO_LOCKS);
      });
      afterAll(() => {
        upstream.remove();
        withoutLocks.remove();
      });

      it('where the file system has no locks, two runs go ahead together and one undoes the other', async (test) => {
        const person = await Person.create(withoutLocks.python, test.onTestFinished, {
          brokers: [ALPHA],
        });
        const waiting = person.start('letters', '--match', ALPHA.name);
        await vi.waitFor(() => {
          expect(waiting.output()).toContain(QUESTION);
        }, 10_000);

        const second = await person.command('add', 'Bravo Synthetic', 'privacy@bravo.example.net');
        expect(second).toMatchObject({ code: 0 });
        expect(person.savedState).toContain('Bravo Synthetic');

        waiting.closeInput();
        await waiting.finished;
        expect(person.savedState).not.toContain('Bravo Synthetic');
      });

      it('keys that this version does not know are kept when it saves', async (test) => {
        const person = await Person.create(upstream.python, test.onTestFinished, {
          brokers: [ALPHA],
        });
        const [letter] = await person.recordLetters();
        const added = { from_a_later_version: { kept: true } };
        person.editState((state) => {
          const requests = state['requests'] as Record<string, object>;
          Object.assign(state, added);
          Object.assign(requests[letter?.ref ?? ''] ?? {}, added);
        });

        const edited = person.savedState;
        await person.call('fdb_mark_sent', { refs: letter?.ref ?? '' });
        expect(person.savedState).not.toBe(edited);
        const state = JSON.parse(person.savedState) as { requests: Record<string, object> };
        expect(state).toMatchObject(added);
        expect(state.requests[letter?.ref ?? '']).toMatchObject(added);
      });
    },
  );
