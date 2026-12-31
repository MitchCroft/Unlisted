import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { WebApp, WebFile } from './read-web-app.js';

/**
 * Answers with the web app where no route does, for anybody: the page has to come before the sign-in. It
 * adds no route, so it opens none, and a route always comes first. What it can send is in memory, and
 * the address of a request only picks from that.
 *
 * Without a web app these addresses answer "not found", as any unknown one.
 */
export function installWebApp(app: FastifyInstance, webApp: WebApp | undefined): void {
  if (webApp === undefined) return;
  app.addHook('onRequest', (request, reply, done) => {
    const isReading = request.method === 'GET' || request.method === 'HEAD';
    const file = request.is404 && isReading ? fileFor(request.url, webApp) : undefined;
    if (file === undefined) done();
    else send(file, request, reply);
  });
}

function fileFor(url: string, { files, page }: WebApp): WebFile | undefined {
  const path = url.split('?', 1)[0] ?? '';
  return files.get(path) ?? (isOfScreen(path) ? page : undefined);
}

/**
 * Whether the page may answer. It then says itself if it has no such screen. Not under `/api`, however
 * that is written, where a program expects an answer of the API. Not for a file that is missing either:
 * after an update, an open page can ask for one of the old version.
 */
function isOfScreen(path: string): boolean {
  const [before, ...parts] = path.split('/').map(decoded);
  // A slash at the end changes nothing.
  if (parts.length > 1 && parts.at(-1) === '') parts.pop();
  if (before !== '' || (parts.length > 1 && parts.includes(''))) return false;
  // Some programs in between take these for a way up, or for a slash.
  if (parts.some((part) => part === undefined || /^\.\.?$|[/\\\p{Cc}]/u.test(part))) return false;
  return !/^api(?:[;#]|$)/i.test(parts[0] ?? '') && !/\.[a-z0-9]+$/i.test(parts.at(-1) ?? '');
}

/** Decoded twice, because a program in between may have encoded the address once more. */
function decoded(part: string): string | undefined {
  const once = decodedOnce(part);
  // `/100%25` means `100%`, which cannot be decoded again.
  return once === undefined ? undefined : (decodedOnce(once) ?? once);
}

function decodedOnce(part: string): string | undefined {
  try {
    return decodeURIComponent(part);
  } catch {
    return undefined;
  }
}

function send(file: WebFile, request: FastifyRequest, reply: FastifyReply): void {
  reply.headers({
    'cache-control': file.isForever ? 'public, max-age=31536000, immutable' : 'no-cache',
    etag: file.etag,
  });
  if (hasAlready(request.headers['if-none-match'], file)) reply.code(304).send();
  else reply.type(file.type).send(file.content);
}

/** A proxy that compresses an answer puts `W/` before its tag. It still stands for the same content. */
function hasAlready(known: string | undefined, { etag }: WebFile): boolean {
  return (known ?? '').split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag);
}
