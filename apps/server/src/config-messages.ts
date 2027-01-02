import { ProblemError } from '@unlisted/core';
import { readServerAddress } from '@unlisted/outbound';

/** What the operator has set for messages outside the app. Each address is a scheme, a name and a port. */
export interface MessageSettings {
  /** The ntfy server for everybody who enters no other one. Undefined when people have to enter theirs. */
  readonly ntfyServer: string | undefined;
  /** Servers that may be in the home network, and without encryption if they begin with `http`. */
  readonly allowed: readonly string[];
}

/** A fault stops the start. Each one names the setting, and none repeats what stands in it. */
export function readMessageSettings(
  optional: (name: string) => string | undefined,
): MessageSettings {
  const allowed = (optional('OUTBOUND_ALLOW') ?? '').split(',').flatMap((entry, index, all) => {
    // Nothing at all, or a comma at the end.
    if (entry.trim() === '' && index === all.length - 1) return [];
    // A star would look as if it stood for many, and would stand for none.
    const address = entry.includes('*') ? undefined : readServerAddress(entry);
    if (address !== undefined) return [address];
    throw fault(
      `Entry ${String(index + 1)} of OUTBOUND_ALLOW is not the address of a server, such as ` +
        'https://ntfy.home.example or http://192.168.1.20:8080. Write http or https, the name and the ' +
        'port, with nothing after them, commas between the entries, and no quotes or *. Each stands only ' +
        'for itself',
    );
  });
  return { ntfyServer: readNtfyServer(optional('NTFY_SERVER'), allowed), allowed };
}

function readNtfyServer(typed: string | undefined, allowed: readonly string[]): string | undefined {
  if (typed === undefined) return undefined;
  const server = readServerAddress(typed);
  if (server === undefined) {
    throw fault(
      'NTFY_SERVER must be the address of an ntfy server with nothing after it, such as ' +
        'https://ntfy.example.org, without quotes. Leave it out, and people enter their own',
    );
  }
  if (server.startsWith('http:') && !allowed.includes(server)) {
    throw fault(
      'NTFY_SERVER begins with http, so others in the network could read the messages and the secrets that ' +
        'go with them. Use the https address of the server. Only for a network where you trust everybody, ' +
        'write the same address into OUTBOUND_ALLOW as well',
    );
  }
  return server;
}

const fault = (message: string): ProblemError => new ProblemError('MESSAGES-02', message);
