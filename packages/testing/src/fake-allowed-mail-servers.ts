import type { AllowedMailServers, MailServerInUse } from '@unlisted/core';

/** The servers that an admin allowed. A test names each one, as the admin does. */
export class FakeAllowedMailServers implements AllowedMailServers {
  readonly asked: MailServerInUse[] = [];
  private readonly servers = new Set<string>();

  allow(...servers: readonly MailServerInUse[]): this {
    for (const server of servers) this.servers.add(keyOf(server));
    return this;
  }

  takeBack(server: MailServerInUse): void {
    this.servers.delete(keyOf(server));
  }

  isAllowed(server: MailServerInUse): Promise<boolean> {
    this.asked.push(server);
    return Promise.resolve(this.servers.has(keyOf(server)));
  }
}

const keyOf = ({ host, port, use }: MailServerInUse): string => JSON.stringify([host, port, use]);
