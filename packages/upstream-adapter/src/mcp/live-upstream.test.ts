import {
  chmodSync,
  chownSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { connect, createServer, type AddressInfo, type Server } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeSmtpServer, NEVER_STOPS, RecordingLogger } from '@unlisted/testing';
import { PackageFolderVersionReader } from '../install/index.js';
import type { MailEnvironment } from '../job-environment.js';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { installUpstream, type Installation } from '../person.test-helper.js';
import { readUpstreamState } from '../state/index.js';
import { SUPPORTED_UPSTREAM_VERSIONS } from '../supported-versions.js';
import { UpstreamMcpClient, type McpSession, type ToolArguments } from './client.js';

// The directory of an unpacked upstream wheel: see docs/upstream/versioning.md. These tests run
// upstream's real send, to a fake mail server on loopback.
const upstreamDirectory = liveUpstreamDirectory('the MCP client contract test', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const PASSWORD = 'synthetic-app-password';
const PROFILE = {
  name: 'Zoë Example',
  email: 'zoe@example.org',
  place: 'australia',
  city: 'Penrith',
  region: 'NSW',
  country: 'Australia',
};

/** Everything that upstream prints while it writes 12 letters, and how many it had at each save. */
const WRITE_TWELVE = `
import contextlib, io, json, sys
from fuck_data_brokers import mcp_server, storage

save, saved = storage.save, []
def counting(state):
    save(state)
    saved.append(len(state['requests']))
storage.save = counting

calls = [('fdb_setup', ${JSON.stringify(PROFILE)}), ('fdb_write_letters', {'limit': '12'})]
sys.stdin = io.StringIO('\\n'.join(
    json.dumps({'jsonrpc': '2.0', 'id': at, 'method': 'tools/call', 'params': {'name': name, 'arguments': given}})
    for at, (name, given) in enumerate(calls)))
with contextlib.redirect_stdout(io.StringIO()) as printed:
    mcp_server.mcp_serve()
answers = [json.loads(line) for line in printed.getvalue().splitlines()]
said = json.loads(answers[-1]['result']['content'][0]['text'])
print(json.dumps({'answers': [answer.get('id') for answer in answers], 'saved': saved,
                  'numbers': {key: value for key, value in said.items() if isinstance(value, int)}}))
`;

describe.skipIf(upstreamDirectory === undefined)(
  '[contract-tests] MCP client on the real upstream (skipped unless UNLISTED_UPSTREAM_DIR is set)',
  { timeout: LIVE_TEST_LIMIT_MS },
  () => {
    let upstream: Installation;
    let home: string;
    let server: FakeSmtpServer;
    let logger: RecordingLogger;
    let mail: MailEnvironment;

    beforeAll(() => {
      upstream = installUpstream(upstreamDirectory ?? '');
    });

    afterAll(() => {
      upstream.remove();
    });

    beforeEach(async () => {
      home = join(realpathSync(mkdtempSync(join(tmpdir(), 'unlisted-home-'))), 'person');
      mkdirSync(home, { mode: 0o700 });
      logger = new RecordingLogger();
      server = await FakeSmtpServer.start({
        login: { username: PROFILE.email, password: PASSWORD },
      });
      const certificate = join(home, '..', 'ca.pem');
      writeFileSync(certificate, server.certificatePem);
      mail = {
        FDB_SMTP_HOST: 'localhost',
        FDB_SMTP_PORT: String(server.port),
        FDB_SMTP_SECURITY: 'starttls',
        FDB_SMTP_USER: PROFILE.email,
        FDB_SMTP_PASS: PASSWORD,
        FDB_MAIL_CA_FILE: certificate,
      };
    });

    afterEach(async () => {
      await server.stop();
      rmSync(join(home, '..'), { recursive: true });
    });

    const run = <T>(
      work: (session: McpSession) => Promise<T>,
      settings: MailEnvironment = mail,
    ): Promise<T> =>
      new UpstreamMcpClient({ command: upstream.mcp, logger }).withSession(
        {
          home,
          mail: settings,
          mailAddresses: { sending: ['127.0.0.1'] },
          inherited: { PATH: '/usr/bin:/bin' },
        },
        work,
        NEVER_STOPS,
      );

    async function call(
      session: McpSession,
      tool: string,
      args: ToolArguments = {},
    ): Promise<unknown> {
      const result = await session.callTool(tool, args);
      if (!result.ok) throw new Error(`${tool} was refused: ${result.reason}`);
      return result.value;
    }

    const states = async (): Promise<string[]> =>
      (await readUpstreamState(home)).requests.map((request) => request.state);

    it('is the pinned version, and offers the tools the adapter needs', async () => {
      expect(await new PackageFolderVersionReader(upstreamDirectory ?? '').read()).toBe(
        SUPPORTED_UPSTREAM_VERSIONS[0],
      );
      const tools = await run((session) => session.listTools());
      expect(tools).toHaveLength(25);
      expect(tools).toContainEqual({ name: 'fdb_setup', required: ['name', 'email', 'place'] });
      expect(tools.map((tool) => tool.name)).toEqual(
        expect.arrayContaining(['fdb_status', 'fdb_write_letters', 'fdb_send', 'fdb_check_inbox']),
      );
    });

    it('fdb_setup saves the profile, which a later session still has', async () => {
      const saved = await run((session) => call(session, 'fdb_setup', PROFILE));
      expect(saved).toMatchObject({ name: PROFILE.name, email: PROFILE.email, place: 'australia' });
      const status = await run((session) => call(session, 'fdb_status'));
      expect(JSON.stringify(status)).toContain(PROFILE.name);
    });

    it('fdb_setup refuses an unknown place with a reason', async () => {
      const result = await run((session) =>
        session.callTool('fdb_setup', { ...PROFILE, place: 'atlantis' }),
      );
      expect(result).toEqual({ ok: false, reason: expect.stringMatching(/place|live/i) as string });
    });

    it('fdb_write_letters loads the list that upstream came with when the person has none', async () => {
      const written = await run(async (session) => {
        await call(session, 'fdb_setup', PROFILE);
        return call(session, 'fdb_write_letters', { limit: '2' });
      });
      expect(written).toMatchObject({ written: 2 });
      expect(await states()).toEqual(['draft', 'draft']);
      expect(server.messages).toEqual([]);
    });

    // So a page can only show how many are there, and only after each call.
    it('fdb_write_letters says nothing before it is done, and never how many are left', async () => {
      expect(await upstream.ask(WRITE_TWELVE)).toEqual({
        answers: [0, 1],
        saved: [0, 12],
        numbers: { written: 12 },
      });
    });

    it('fdb_forms loads the list too', async () => {
      const { forms } = (await run(async (session) => {
        await call(session, 'fdb_setup', PROFILE);
        return call(session, 'fdb_forms', { limit: '2' });
      })) as { readonly forms: unknown };
      expect(forms).toHaveLength(2);
    });

    it('fdb_write_letters writes drafts and sends nothing', async () => {
      const written = await run(async (session) => {
        await call(session, 'fdb_setup', PROFILE);
        await call(session, 'fdb_import_brokers');
        return call(session, 'fdb_write_letters', { limit: '2' });
      });
      expect(written).toMatchObject({ written: 2 });
      expect(await states()).toEqual(['draft', 'draft']);
      expect(server.messages).toEqual([]);
    });

    // Upstream wants to close such a folder itself, with a call that no job may make.
    it('fdb_write_letters works in a folder that was put back without its permissions', async () => {
      const write = (session: McpSession) => call(session, 'fdb_write_letters', { limit: '1' });
      await run(async (session) => {
        await call(session, 'fdb_setup', PROFILE);
        await call(session, 'fdb_import_brokers');
        await write(session);
      });
      chmodSync(join(home, 'outbox'), 0o755);
      chmodSync(join(home, 'state.json'), 0o644);
      expect(await run(write)).toMatchObject({ written: 1 });
      expect(await states()).toEqual(['draft', 'draft']);
      expect(statSync(join(home, 'outbox')).mode & 0o777).toBe(0o700);
    });

    // Such as one that a backup program made as another user. The launcher leaves those alone, because
    // outbox is the only folder that upstream uses: USED_FOLDERS in launcher.py.
    it('fdb_write_letters and fdb_send work beside a folder that the app may not change', async () => {
      const other = join(home, 'made-by-a-backup');
      mkdirSync(other);
      if (process.getuid?.() === 0) chownSync(other, 12345, 12345);
      else chmodSync(other, 0);
      try {
        await run(async (session) => {
          await call(session, 'fdb_setup', PROFILE);
          await call(session, 'fdb_import_brokers');
          await call(session, 'fdb_write_letters', { limit: '1' });
          await call(session, 'fdb_send', { accept_warning: 'yes' });
        });
      } finally {
        chmodSync(other, 0o700);
      }
      expect(await states()).toEqual(['sent']);
      const folders = readdirSync(home, { withFileTypes: true }).filter((entry) =>
        entry.isDirectory(),
      );
      expect(folders.map(({ name }) => name).sort()).toEqual(['made-by-a-backup', 'outbox']);
    });

    it('fdb_send holds first letters without accept_warning, and sends them with it', async () => {
      await run(async (session) => {
        await call(session, 'fdb_setup', PROFILE);
        await call(session, 'fdb_import_brokers');
        await call(session, 'fdb_write_letters', { limit: '2' });
        expect(await call(session, 'fdb_send')).toMatchObject({
          sent: [],
          new_letters_held: expect.any(String) as string,
        });
        expect(server.messages).toEqual([]);

        const accepted = await call(session, 'fdb_send', { accept_warning: 'yes' });
        expect(accepted).toMatchObject({
          sent: [expect.any(String) as string, expect.any(String) as string],
        });
        expect(accepted).not.toHaveProperty('new_letters_held');
      });
      expect(server.messages.map((message) => message.envelopeFrom)).toEqual([
        PROFILE.email,
        PROFILE.email,
      ]);
      expect(await states()).toEqual(['sent', 'sent']);
      expect(logger.entries.length).toBeGreaterThan(0);
      for (const secret of [PASSWORD, PROFILE.name, PROFILE.email]) {
        expect(logger.contains(secret)).toBe(false);
      }
    });

    it('a send cut off by the time limit leaves the letters queued, and a later job sends them', async () => {
      await run(async (session) => {
        await call(session, 'fdb_setup', PROFILE);
        await call(session, 'fdb_import_brokers');
        await call(session, 'fdb_write_letters', { limit: '1' });
      });
      const silent = createServer();
      await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
      const { port } = silent.address() as AddressInfo;
      const cutOff = run(
        (session) => session.callTool('fdb_send', { accept_warning: 'yes' }, { timeoutMs: 2_000 }),
        { ...mail, FDB_SMTP_PORT: String(port) },
      );
      await expect(cutOff).rejects.toMatchObject({ failure: 'timeout' });
      silent.close();
      expect(await states()).toEqual(['draft']);

      // The interrupted call never saved the consent it was given, so it has to be given again.
      await run(async (session) => {
        expect(await call(session, 'fdb_send')).toHaveProperty('new_letters_held');
        expect(await call(session, 'fdb_send', { accept_warning: 'yes' })).toMatchObject({
          sent: [expect.any(String) as string],
        });
      });
      expect(server.messages).toHaveLength(1);
    });

    describe('a send cut off after the mail server took a letter, before upstream heard so', () => {
      let relay: Server;

      /** Passes everything on to the mail server, but holds back its answer to letter `number`. */
      async function holdBackAnswerTo(number: number): Promise<MailEnvironment> {
        relay = createServer((client) => {
          const upstream = connect(server.port, server.host);
          client.pipe(upstream);
          upstream.on('data', (data) => {
            if (server.messages.length < number) client.write(data);
          });
          client.on('error', () => upstream.destroy());
          client.on('close', () => upstream.destroy());
          upstream.on('error', () => client.destroy());
        });
        await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
        return { ...mail, FDB_SMTP_PORT: String((relay.address() as AddressInfo).port) };
      }

      afterEach(() => {
        relay.close();
      });

      const subjects = (): (string | undefined)[] =>
        server.messages.map((message) => /^Subject: .*(?:\r\n[ \t].*)*/m.exec(message.raw)?.[0]);
      const messageIds = (): (string | undefined)[] =>
        server.messages.map((message) => /^Message-ID:\s*(<[^>]*>)/im.exec(message.raw)?.[1]);

      async function cutOffAtLetter(number: number, timeoutMs: number): Promise<void> {
        await run(async (session) => {
          await call(session, 'fdb_setup', PROFILE);
          await call(session, 'fdb_import_brokers');
          await call(session, 'fdb_write_letters', { limit: '2' });
        });
        const settings = await holdBackAnswerTo(number);
        await expect(
          run(
            (session) => session.callTool('fdb_send', { accept_warning: 'yes' }, { timeoutMs }),
            settings,
          ),
        ).rejects.toMatchObject({ failure: 'timeout' });
        expect(server.messages).toHaveLength(number);
      }

      it('letter 1: nothing is recorded, consent is asked again, and the letter goes twice', async () => {
        await cutOffAtLetter(1, 2_000);
        const { requests } = await readUpstreamState(home);
        expect(requests.map((request) => request.state)).toEqual(['draft', 'draft']);
        expect(requests.flatMap((request) => request.sentIds)).toEqual([]);

        await run(async (session) => {
          expect(await call(session, 'fdb_send')).toHaveProperty('new_letters_held');
          expect(server.messages).toHaveLength(1);
          await call(session, 'fdb_send', { accept_warning: 'yes' });
        });
        expect(server.messages).toHaveLength(3);
        expect(subjects()[1]).toBe(subjects()[0]);
        expect(messageIds()[1]).not.toBe(messageIds()[0]);
        const recorded = (await readUpstreamState(home)).requests.flatMap((r) => r.sentIds);
        expect(recorded).toEqual(messageIds().slice(1));
      });

      it('letter 2: letter 1 and the consent are recorded, and letter 2 goes twice', async () => {
        await cutOffAtLetter(2, 6_000);
        expect((await states()).sort()).toEqual(['draft', 'sent']);

        await run((session) => call(session, 'fdb_send'));
        expect(server.messages).toHaveLength(3);
        expect(subjects()[2]).toBe(subjects()[1]);
        expect(messageIds()[2]).not.toBe(messageIds()[1]);
        expect(await states()).toEqual(['sent', 'sent']);
      });
    });

    it('fdb_send refuses without a password', async () => {
      const result = await run(async (session) => {
        await call(session, 'fdb_setup', PROFILE);
        return session.callTool('fdb_send');
      }, {});
      expect(result).toEqual({
        ok: false,
        reason: expect.stringContaining('FDB_SMTP_PASS') as string,
      });
    });
  },
);
