import { lookup } from 'node:dns/promises';
import type { NameLookup } from '@unlisted/core';

/**
 * Asks the system, which also knows the names in its own list of hosts and those of a home network. The
 * programs that the app starts would ask it in the same way.
 */
export class SystemNameLookup implements NameLookup {
  /** `ask` is for tests. */
  constructor(private readonly ask: typeof askSystem = askSystem) {}

  async addressesOf(name: string): Promise<readonly string[]> {
    try {
      return (await this.ask(name)).map(({ address }) => address);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOTFOUND') return [];
      throw error;
    }
  }
}

/** In the order of the system, which puts first what this machine can most likely reach. */
const askSystem = (name: string): Promise<readonly { readonly address: string }[]> =>
  lookup(name, { all: true, order: 'verbatim' });
