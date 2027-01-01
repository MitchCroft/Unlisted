import { isSameServer, isUsedBy, readAllowable } from '@unlisted/core';
import type { MailServerInUse, MailServerList, MailServerListRepository } from '@unlisted/core';

/**
 * The servers that an admin allowed. A test names each one, as the admin does. It passes the same contract
 * suite as the real databases (`packages/db/src/mail-servers`).
 */
export class FakeAllowedMailServers implements MailServerListRepository {
  readonly asked: MailServerInUse[] = [];
  /** The settings of all mailboxes that are saved. */
  readonly mailboxes: unknown[] = [];
  private readonly servers = new Map<number, MailServerInUse>();
  private last = 0;

  allow(...servers: readonly MailServerInUse[]): this {
    for (const server of servers) this.put(server);
    return this;
  }

  disallow(server: MailServerInUse): void {
    for (const [number, its] of this.servers) {
      if (isSameServer(its, server)) this.servers.delete(number);
    }
  }

  isAllowed(server: MailServerInUse): Promise<boolean> {
    this.asked.push(server);
    return Promise.resolve(this.has(server));
  }

  list(): Promise<MailServerList> {
    const all = [...this.servers].map(([number, its]) => ({ number, its: readAllowable(its) }));
    return Promise.resolve({
      servers: all.flatMap(({ number, its }) =>
        its === undefined ? [] : [{ number, ...its, mailboxes: this.countOf(its) }],
      ),
      unreadable: all.flatMap(({ number, its }) => (its === undefined ? [number] : [])),
    });
  }

  add(server: MailServerInUse): Promise<number | undefined> {
    return Promise.resolve(this.has(server) ? undefined : this.put(server));
  }

  takeBack(number: number, mailboxes: number): ReturnType<MailServerListRepository['takeBack']> {
    const its = this.servers.get(number);
    if (its === undefined) return Promise.resolve(undefined);
    const now = this.countOf(its);
    const taken = now === mailboxes;
    if (taken) this.servers.delete(number);
    return Promise.resolve({ taken, mailboxes: now });
  }

  private put(server: MailServerInUse): number {
    this.last += 1;
    this.servers.set(this.last, server);
    return this.last;
  }

  private has(server: MailServerInUse): boolean {
    return [...this.servers.values()].some(
      (its) => isSameServer(its, server) && readAllowable(its) !== undefined,
    );
  }

  private countOf(server: MailServerInUse): number {
    return this.mailboxes.filter((settings) => isUsedBy(settings, server)).length;
  }
}
