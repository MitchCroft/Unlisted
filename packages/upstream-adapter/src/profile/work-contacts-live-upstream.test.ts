import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { NEVER_STOPS, RecordingLogger } from '@unlisted/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { UpstreamMcpClient, upstreamMcpCommand, type ToolArguments } from '../mcp/client.js';
import { installUpstream, type Installation } from '../person.test-helper.js';

// What docs/research/upstream-findings.md says about sellers of work contact details. Sends nothing.
const upstreamDirectory = liveUpstreamDirectory('the work contacts test', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const PROFILE = { name: 'Zoe Example', email: 'zoe@example.org' };
const UK = { ...PROFILE, place: 'uk', country: 'United Kingdom' };
const AUSTRALIA = { ...PROFILE, place: 'australia', country: 'Australia' };
const TAIWAN = { ...PROFILE, place: 'taiwan', country: 'Taiwan' };

interface StoredState {
  readonly business?: boolean;
  readonly brokers: Readonly<Record<string, { readonly business?: boolean }>>;
  readonly requests: Readonly<Record<string, { readonly broker: string }>>;
}

describe.skipIf(upstreamDirectory === undefined)(
  '[contract-tests] sellers of work contact details on the real upstream (skipped unless UNLISTED_UPSTREAM_DIR is set)',
  { timeout: 120_000 },
  () => {
    let upstream: Installation;
    let home: string;

    beforeAll(() => {
      upstream = installUpstream(upstreamDirectory ?? '');
    });

    afterAll(() => {
      upstream.remove();
    });

    beforeEach(() => {
      home = join(realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-home-'))), 'person');
      mkdirSync(home, { mode: 0o700 });
    });

    afterEach(() => {
      rmSync(join(home, '..'), { recursive: true });
    });

    const call = (tool: string, args: ToolArguments = {}): Promise<unknown> =>
      new UpstreamMcpClient({
        command: upstreamMcpCommand(upstream.python),
        logger: new RecordingLogger(),
      }).withSession(
        { home, mail: {}, inherited: { PATH: '/usr/bin:/bin' } },
        async (session) => {
          const result = await session.callTool(tool, args);
          if (!result.ok) throw new Error(`${tool} was refused: ${result.reason}`);
          return result.value;
        },
        NEVER_STOPS,
      );

    const stored = (): StoredState =>
      JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')) as StoredState;

    /** How many requests there are to such sellers, and to all others. */
    const requests = (): { readonly sellers: number; readonly others: number } => {
      const { brokers, requests: all } = stored();
      const isSeller = Object.values(all).map(({ broker }) => brokers[broker]?.business === true);
      return {
        sellers: isSeller.filter(Boolean).length,
        others: isSeller.filter((is) => !is).length,
      };
    };

    const write = (type: string): Promise<unknown> =>
      call('fdb_write_letters', { limit: '500', type });

    it('are written to only when somebody asks for it, and unsent letters to them go when they do not any more', async () => {
      await call('fdb_setup', UK);
      await call('fdb_import_brokers');
      expect(await call('fdb_business')).toMatchObject({ written_to: false });
      await write('work-contacts');
      const without = requests();
      expect(without.sellers).toBe(0);
      expect(without.others).toBeGreaterThan(0);

      const answer = await call('fdb_business', { on: 'yes' });
      expect(answer).toMatchObject({ written_to: true, companies: expect.any(Number) as number });
      // Without that type they are left out, also when somebody asked for them.
      await write('people-search');
      expect(requests().sellers).toBe(0);
      const others = requests().others;
      await write('work-contacts');
      const { sellers } = requests();
      expect(sellers).toBeGreaterThan(0);
      // The number that upstream gives is that of all places together.
      expect(sellers).toBeLessThan((answer as { readonly companies: number }).companies);

      await call('fdb_business', { on: 'no' });
      expect(requests()).toEqual({ sellers: 0, others });
    });

    it('stay chosen after a move, except to or from a place with its own list', async () => {
      await call('fdb_setup', UK);
      await call('fdb_business', { on: 'yes' });
      await call('fdb_setup', AUSTRALIA);
      expect(stored().business).toBe(true);
      await call('fdb_setup', TAIWAN);
      expect(stored().business).toBe(false);
      await call('fdb_business', { on: 'yes' });
      await call('fdb_setup', AUSTRALIA);
      expect(stored().business).toBe(false);
    });
  },
);
