import { fileURLToPath } from 'node:url';

/**
 * The health check of the container. Docker runs it every half a minute with Node alone, so it imports
 * nothing of the app. Docker gives it the variables of the container too, and it must not start anything:
 * the program of Node cannot be read in the image, so a job cannot get at those variables.
 */

/**
 * When the system loses the first packet of a connection, it tries again only after a second. So a limit
 * of one second would now and then call a healthy app ill.
 */
const LIMIT_MS = 3_000;

/** Where the app listens, seen from inside its container. The settings and what is usual are in config.ts. */
export function whereToAsk(env: Readonly<Record<string, string | undefined>>): URL {
  // An empty variable is the same as none, as for the app.
  const setting = (name: string, usual: string) => {
    const value = env[name]?.trim() ?? '';
    return value === '' ? usual : value;
  };
  const listensOn = setting('LISTEN_ADDRESS', '0.0.0.0');
  const host = listensOn.includes(':') ? `[${listensOn}]` : listensOn;
  // Exactly this address: any other gives the page, which says nothing about the app.
  const address = new URL(`http://${host}:${setting('PORT', '3000')}/healthz`);
  if (address.hostname === '0.0.0.0') address.hostname = '127.0.0.1';
  if (address.hostname === '[::]') address.hostname = '[::1]';
  return address;
}

export async function isHealthy(address: URL, limitMs = LIMIT_MS): Promise<boolean> {
  try {
    const signal = AbortSignal.timeout(limitMs);
    const answer = await fetch(address, { redirect: 'error', signal });
    const said = await answer.json();
    return (
      answer.status === 200 &&
      typeof said === 'object' &&
      said !== null &&
      'status' in said &&
      said.status === 'ok'
    );
  } catch {
    // No answer, one that is no JSON, or none in time. Whoever sees "unhealthy" finds the reason in the
    // log of the app, not here.
    return false;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const healthy = await isHealthy(whereToAsk(process.env));
  console.log(healthy ? 'Unlisted answers' : 'Unlisted does not answer as it should');
  process.exit(healthy ? 0 : 1);
}
