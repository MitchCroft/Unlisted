import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { extname, join, relative, sep } from 'node:path';
import type { Logger, ProblemCode } from '@unlisted/core';
import { describeError } from '@unlisted/core';

/** One file of the built web app, ready to send. */
export interface WebFile {
  readonly content: Buffer;
  readonly type: string;
  /** Changes with the content, so that a browser can ask whether it still has the right one. */
  readonly etag: string;
  /** Whether its name changes with its content. A browser then never has to ask again. */
  readonly isForever: boolean;
}

/** The built web app, as it was when the server started. */
export interface WebApp {
  /** Given for the address of every screen: the app in the browser shows the right one. */
  readonly page: WebFile;
  /** Every file, the page too, by its exact address, such as `/assets/index-AbC123.js`. */
  readonly files: ReadonlyMap<string, WebFile>;
}

/** What a browser is told of a file. It believes that, and does not look into the file. */
const TYPES: Readonly<Record<string, string>> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};
const UNKNOWN_TYPE = 'application/octet-stream';

/** The build gives each file in here a new name when its content changes. The others keep theirs. */
const NAMED_BY_CONTENT = '/assets/';

/**
 * Reads the whole build into memory, once at the start. No request reads the disk, so no address can
 * reach a file outside the build, and the files always fit together. A new build needs a new start.
 *
 * Without a build the server still starts, because developers have the pages from `npm run dev:web`. The
 * log says so.
 */
export async function readWebApp(folder: string, logger: Logger): Promise<WebApp | undefined> {
  try {
    const files = await readFiles(folder);
    const page = files.get('/index.html');
    if (page !== undefined) return { page, files };
    logMissing(logger, {});
  } catch (error) {
    logMissing(logger, describeError(error));
  }
  return undefined;
}

function logMissing(logger: Logger, origin: Readonly<Record<string, string>>): void {
  const problemCode: ProblemCode = 'WEB-01';
  logger.error(
    'The pages of Unlisted are missing or cannot be read, so nobody can open it in a browser. ' +
      'Everything else goes on. Without a container, make them with npm run build -w @unlisted/web, ' +
      `and start again. The troubleshooting page says more, under ${problemCode}`,
    { ...origin, problemCode },
  );
}

async function readFiles(folder: string): Promise<ReadonlyMap<string, WebFile>> {
  const files = new Map<string, WebFile>();
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const address = `/${relative(folder, path).split(sep).join('/')}`;
    // A link is not a file here, so it cannot lead out of the build. A build has no hidden files.
    if (!entry.isFile() || address.includes('/.')) continue;
    const content = await readFile(path);
    files.set(address, {
      content,
      type: TYPES[extname(entry.name)] ?? UNKNOWN_TYPE,
      etag: `"${createHash('sha256').update(content).digest('base64url')}"`,
      isForever: address.startsWith(NAMED_BY_CONTENT),
    });
  }
  return files;
}
