import type {
  AccountId,
  CredentialRepository,
  MailTest,
  PersonId,
  StoredMailConnection,
} from '@unlisted/core';
import { and, asc, eq, type SQL } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from '../schema/sqlite.js';
import { fromRow, toRow } from './mail-connection-row.js';

const { mailConnection, notificationChannel } = schema;

export class SqliteCredentialRepository implements CredentialRepository {
  constructor(private readonly db: BetterSQLite3Database<typeof schema>) {}

  async listMailConnections(personId: PersonId): Promise<readonly StoredMailConnection[]> {
    const rows = await this.db
      .select()
      .from(mailConnection)
      .where(eq(mailConnection.personId, personId))
      .orderBy(asc(mailConnection.id));
    return rows.map((row) => fromRow(row, personId));
  }

  async findMailConnection(
    personId: PersonId,
    connectionId: string,
  ): Promise<StoredMailConnection | undefined> {
    const [row] = await this.db
      .select()
      .from(mailConnection)
      .where(ownConnection(personId, connectionId));
    return row === undefined ? undefined : fromRow(row, personId);
  }

  async saveMailConnection(connection: StoredMailConnection): Promise<void> {
    const row = toRow(connection);
    const saved = await this.db
      .insert(mailConnection)
      .values(row)
      .onConflictDoUpdate({
        target: mailConnection.id,
        set: row,
        // Never moves a mailbox to another person.
        setWhere: eq(mailConnection.personId, connection.personId),
      })
      .returning({ id: mailConnection.id });
    if (saved.length === 0) throw new Error('This mail connection belongs to another person');
  }

  async recordMailTest(personId: PersonId, connectionId: string, test: MailTest): Promise<void> {
    await this.db
      .update(mailConnection)
      .set({ lastTestAt: test.at, lastTestResult: test.result })
      .where(ownConnection(personId, connectionId));
  }

  async removeMailConnection(personId: PersonId, connectionId: string): Promise<void> {
    await this.db.delete(mailConnection).where(ownConnection(personId, connectionId));
  }

  async findChannelSecret(
    accountId: AccountId,
    channelId: string,
  ): Promise<{ readonly sealedSecret: string | undefined } | undefined> {
    const [row] = await this.db
      .select({ sealed: notificationChannel.encryptedSecret })
      .from(notificationChannel)
      .where(ownChannel(accountId, channelId));
    return row === undefined ? undefined : { sealedSecret: row.sealed ?? undefined };
  }

  async saveChannelSecret(
    accountId: AccountId,
    channelId: string,
    sealedSecret: string | undefined,
  ): Promise<void> {
    const saved = await this.db
      .update(notificationChannel)
      .set({ encryptedSecret: sealedSecret ?? null })
      .where(ownChannel(accountId, channelId))
      .returning({ id: notificationChannel.id });
    if (saved.length === 0) throw new Error('This account has no such notification channel');
  }
}

function ownConnection(personId: PersonId, connectionId: string): SQL | undefined {
  return and(eq(mailConnection.id, connectionId), eq(mailConnection.personId, personId));
}

function ownChannel(accountId: AccountId, channelId: string): SQL | undefined {
  return and(eq(notificationChannel.id, channelId), eq(notificationChannel.accountId, accountId));
}
