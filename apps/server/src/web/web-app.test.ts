import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  FakeAccessRepository,
  FakeClock,
  FakeJobRepository,
  RecordingLogger,
  SequentialIdGenerator,
} from '@unlisted/testing';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { compose } from '../compose.js';
import { loadConfig } from '../config.js';
import { readWebApp } from './read-web-app.js';

/** All data is synthetic. This stands for anything on the computer that is not part of the build. */
const OUTSIDE = 'made-up-marker';
const PAGE = '<!doctype html><title>made-up page</title>';
const THEME = '// made-up theme';

let folder: string;
let build: string;
let logger: RecordingLogger;
let apps: FastifyInstance[];

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'unlisted-web-'));
  build = join(folder, 'dist');
  logger = new RecordingLogger();
  apps = [];
  await put('secret.txt', OUTSIDE);
  await put('dist-old/index.html', OUTSIDE);
  await put('dist/index.html', PAGE);
  await put('dist/theme-start.js', THEME);
  await put('dist/fonts/made-up.woff2', 'made-up font');
  await put('dist/assets/index-AbC_1-2x.js', '// made-up code');
  await put('dist/assets/index-AbC_1-2x.css', '/* made-up style */');
});

afterEach(async () => {
  for (const app of apps) await app.close();
  await rm(folder, { recursive: true, force: true });
});

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(join(folder, path)), { recursive: true });
  await writeFile(join(folder, path), text);
}

async function start(): Promise<FastifyInstance> {
  const config = loadConfig({
    BASE_URL: 'http://localhost:3000',
    DATA_ROOT: folder,
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
  });
  const webApp = await readWebApp(build, logger);
  const app = buildApp(
    compose(config, {
      clock: new FakeClock(new Date('2026-12-31T01:02:03Z')),
      logger,
      ids: new SequentialIdGenerator(),
      jobRepository: new FakeJobRepository(),
      accessRepository: new FakeAccessRepository(),
      ...(webApp && { webApp }),
    }),
  );
  apps.push(app);
  return app;
}

const notFound = { statusCode: 404, error: 'Not Found', message: 'Not found' };

/** Over a real connection, with the address exactly as it is written here: `fetch` would tidy it up. */
async function askExactly(
  app: FastifyInstance,
  path: string,
  method = 'GET',
): Promise<{ status: number | undefined; body: string }> {
  if (!app.server.listening) await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, path, method, agent: false }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (text: string) => (body += text));
      response.on('end', () => {
        resolve({ status: response.statusCode, body });
      });
      response.on('error', reject);
    })
      .on('error', reject)
      .end();
  });
}

describe('[deployment-web] the built web app', () => {
  it.each([
    ['/', PAGE, 'text/html; charset=utf-8'],
    ['/index.html', PAGE, 'text/html; charset=utf-8'],
    ['/theme-start.js', THEME, 'text/javascript; charset=utf-8'],
    ['/fonts/made-up.woff2', 'made-up font', 'font/woff2'],
    ['/assets/index-AbC_1-2x.js', '// made-up code', 'text/javascript; charset=utf-8'],
    ['/assets/index-AbC_1-2x.css', '/* made-up style */', 'text/css; charset=utf-8'],
  ])('is served without signing in: %s', async (url, body, type) => {
    const response = await (await start()).inject(url);
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe(body);
    expect(response.headers['content-type']).toBe(type);
  });

  it.each([
    '/people',
    '/people/33333333-3333-4333-8333-333333333333/letters',
    '/people/',
    '/people?show=all&file=../secret.txt',
    '/apiary',
    // Copied from a letter, with the full stop of the sentence. The app itself says that there is no such page.
    '/people.',
    '/%C3%A4',
    '/100%25',
  ])('gives the page at the address of a screen, known to it or not: %s', async (url) => {
    const response = await (await start()).inject(url);
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe(PAGE);
    expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
  });

  it.each([
    '/api',
    '/api/',
    '/api/made-up',
    '/api/made-up/deeper?x=1',
    '/API/made-up',
    '/%61pi/made-up',
    '/api%2Fmade-up',
    '//api/made-up',
    '/./api/made-up',
    '/x/../api/made-up',
    '/%2e/api/made-up',
    '/api;x',
    '/api;x/made-up',
    '/api#x',
    '/api%23x',
    '/%2561pi/made-up',
    '/api%252Fmade-up',
  ])('leaves the answer of the API alone: %s', async (path) => {
    const { status, body } = await askExactly(await start(), path);
    expect(status).toBe(404);
    expect(JSON.parse(body)).toEqual(notFound);
  });

  it.each(['/assets/index-old.js', '/favicon.ico', '/parts.html', '/fonts/made-up.woff'])(
    'gives no page in the place of a file that is not there: %s',
    async (url) => {
      const response = await (await start()).inject(url);
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual(notFound);
    },
  );

  it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const)(
    'can only be read, not sent to: %s',
    async (method) => {
      const app = await start();
      for (const url of ['/', '/people', '/theme-start.js']) {
        const response = await app.inject({ method, url });
        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual(notFound);
      }
    },
  );

  it('answers HEAD as it answers GET, without the content', async () => {
    const app = await start();
    for (const url of ['/', '/people', '/theme-start.js']) {
      const [get, head] = [await app.inject(url), await app.inject({ method: 'HEAD', url })];
      expect(head.statusCode).toBe(200);
      expect(head.body).toBe('');
      expect({ ...head.headers, date: '' }).toEqual({ ...get.headers, date: '' });
      expect(await askExactly(app, url, 'HEAD')).toEqual({ status: 200, body: '' });
    }
  });

  it('opens no route: what anybody may use stays the same as without it', async () => {
    const app = await start();
    app.get('/api/made-up', { config: { access: 'signed-in' } }, () => 'made-up');
    app.get('/made-up', { config: { access: 'signed-in' } }, () => 'made-up');
    await app.ready();
    const open = app.declaredRoutes.filter(({ access }) => access === 'public');
    expect(open.map(({ url }) => url)).toEqual(['/healthz', '/healthz']);
    for (const url of ['/api/made-up', '/made-up']) {
      expect((await app.inject(url)).statusCode).toBe(401);
    }
    expect((await app.inject('/healthz')).json()).toMatchObject({ status: 'ok' });
  });
});

describe('[deployment-web] nothing from outside the build', () => {
  it.each([
    '/../secret.txt',
    '/assets/../../secret.txt',
    '/%2e%2e/secret.txt',
    '/%2e%2e%2fsecret.txt',
    '/..%2fsecret.txt',
    '/%252e%252e%252fsecret.txt',
    '/..%5csecret.txt',
    '/..\\secret.txt',
    '/%c0%ae%c0%ae/secret.txt',
    '/../dist-old/index.html',
    '/assets//../../secret.txt',
    '/secret.txt%00.js',
    '/theme-start.js/../../secret.txt',
    '//secret.txt',
    '/file:///secret.txt',
    'http://localhost/../secret.txt',
    '/__proto__',
    '/constructor',
  ])('is served at %s', async (path) => {
    const app = await start();
    for (const address of [path, path.replace('secret.txt', join(folder, 'secret.txt'))]) {
      const { status, body } = await askExactly(app, address);
      expect(body).not.toContain(OUTSIDE);
      // Never a file: only the page itself, or a refusal in the server's own words.
      if (status === 200) expect(body).toBe(PAGE);
      else expect([400, 404]).toContain(status);
    }
  });

  it.each([
    ['a link to a file', () => symlink(join(folder, 'secret.txt'), join(build, 'x.txt')), '/x.txt'],
    [
      'a link to a folder',
      () => symlink(join(folder, 'dist-old'), join(build, 'x')),
      '/x/index.html',
    ],
    ['a hidden file', () => put('dist/.env', OUTSIDE), '/.env'],
    ['a hidden folder', () => put('dist/.vite/manifest.json', OUTSIDE), '/.vite/manifest.json'],
  ])('is served through %s in the build', async (_what, make, url) => {
    await make();
    const app = await start();
    expect((await app.inject(url)).json()).toEqual(notFound);
    // The rest is served as always.
    expect((await app.inject('/')).body).toBe(PAGE);
  });

  it('is served when a file is put or changed there while the app runs', async () => {
    const app = await start();
    await put('dist/late.txt', OUTSIDE);
    await put('dist/theme-start.js', OUTSIDE);
    expect((await app.inject('/late.txt')).json()).toEqual(notFound);
    expect((await app.inject('/theme-start.js')).body).toBe(THEME);
  });
});

describe('[deployment-web] what a browser keeps', () => {
  it('keeps what gets a new name with each change', async () => {
    const app = await start();
    for (const url of ['/assets/index-AbC_1-2x.js', '/assets/index-AbC_1-2x.css']) {
      const { headers } = await app.inject(url);
      expect(headers['cache-control']).toBe('public, max-age=31536000, immutable');
    }
  });

  it.each(['/', '/people', '/index.html', '/theme-start.js', '/fonts/made-up.woff2'])(
    'asks again each time whether this has changed: %s',
    async (url) => {
      const app = await start();
      const first = await app.inject(url);
      expect(first.headers['cache-control']).toBe('no-cache');
      const etag = String(first.headers.etag);
      expect(etag).toMatch(/^"[\w-]{20,}"$/);

      // A proxy that compresses the answer marks it as weak, and a browser can name several.
      for (const known of [etag, `W/${etag}`, `"made-up", W/${etag}`]) {
        const again = await app.inject({ url, headers: { 'if-none-match': known } });
        expect(again.statusCode).toBe(304);
        expect(again.body).toBe('');
        expect(again.headers).toMatchObject({ etag, 'cache-control': 'no-cache' });
      }
      const other = await app.inject({ url, headers: { 'if-none-match': '"made-up"' } });
      expect(other.statusCode).toBe(200);
      expect(other.body).toBe(first.body);
    },
  );

  it('gets the new content after an update', async () => {
    const before = await (await start()).inject('/theme-start.js');
    // As long as the old one, so the length alone does not tell them apart.
    const changed = THEME.replace('theme', 'THEME');
    await put('dist/theme-start.js', changed);
    const known = { 'if-none-match': String(before.headers.etag) };
    const after = await (await start()).inject({ url: '/theme-start.js', headers: known });
    expect(after.statusCode).toBe(200);
    expect(after.body).toBe(changed);
  });
});

describe('[deployment-web] a build that is missing', () => {
  it.each([
    ['the whole folder', () => rm(build, { recursive: true }), { error: 'Error', code: 'ENOENT' }],
    ['the page', () => rm(join(build, 'index.html')), {}],
  ])('is said once at the start, without a path: %s', async (_what, remove, origin) => {
    await remove();
    const app = await start();
    expect(logger.entries).toEqual([
      {
        level: 'error',
        message: expect.stringMatching(
          /pages.*missing.*npm run build -w @unlisted\/web.*WEB-01$/s,
        ) as unknown,
        fields: { ...origin, problemCode: 'WEB-01' },
      },
    ]);
    expect(logger.contains(folder)).toBe(false);
    for (const url of ['/', '/people', '/theme-start.js', '/api/made-up']) {
      expect((await app.inject(url)).json()).toEqual(notFound);
    }
    expect((await app.inject('/healthz')).statusCode).toBe(200);
  });

  it('is not said when it is there', async () => {
    await start();
    expect(logger.entries).toEqual([]);
  });
});
