import type {
  AccountId,
  CredentialRepository,
  MailTest,
  PersonId,
  StoredChannelDetails,
  StoredMailConnection,
} from '@unlisted/core';
import { and, asc, eq, isNull, type SQL } from 'drizzle-orm';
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

  async addMailConnection(connection: StoredMailConnection): Promise<void> {
    await this.db.insert(mailConnection).values(toRow(connection));
  }

  async addOnlyMailConnection(connection: StoredMailConnection): Promise<boolean> {
    // Nothing else can write between the two, because the driver does all of it without a pause.
    const added = this.db.transaction(
      (tx) => {
        const its = eq(mailConnection.personId, connection.personId);
        const known = tx.select({ id: mailConnection.id }).from(mailConnection).where(its).get();
        if (known !== undefined) return false;
        tx.insert(mailConnection).values(toRow(connection)).run();
        return true;
      },
      { behavior: 'immediate' },
    );
    return Promise.resolve(added);
  }

  async replaceMailConnection(
    connection: StoredMailConnection,
    whileItHas?: Pick<StoredMailConnection, 'sealedSecret'>,
  ): Promise<boolean> {
    const replaced = await this.db
      .update(mailConnection)
      .set(toRow(connection))
      .where(and(ownConnection(connection.personId, connection.id), whileItHas && has(whileItHas)))
      .returning({ id: mailConnection.id });
    return replaced.length > 0;
  }

  async recordMailTest(
    personId: PersonId,
    connectionId: string,
    testedSealedSecret: string,
    test: MailTest,
  ): Promise<boolean> {
    const recorded = await this.db
      .update(mailConnection)
      .set({ lastTestAt: test.at, lastTestResult: test.result })
      .where(
        and(
          ownConnection(personId, connectionId),
          eq(mailConnection.encryptedSecret, testedSealedSecret),
        ),
      )
      .returning({ id: mailConnection.id });
    return recorded.length > 0;
  }

  async removeMailSecret(personId: PersonId, connectionId: string): Promise<void> {
    await this.db
      .update(mailConnection)
      .set({ encryptedSecret: null, lastTestAt: null, lastTestResult: null })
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

  async replaceChannel(
    accountId: AccountId,
    channelId: string,
    { settings, sealedSecret }: StoredChannelDetails,
  ): Promise<boolean> {
    const replaced = await this.db
      .update(notificationChannel)
      .set({ settings, encryptedSecret: sealedSecret ?? null, failedAt: null, failure: null })
      .where(ownChannel(accountId, channelId))
      .returning({ id: notificationChannel.id });
    return replaced.length > 0;
  }
}

const has = ({ sealedSecret }: Pick<StoredMailConnection, 'sealedSecret'>): SQL =>
  sealedSecret === undefined
    ? isNull(mailConnection.encryptedSecret)
    : eq(mailConnection.encryptedSecret, sealedSecret);

function ownConnection(personId: PersonId, connectionId: string): SQL | undefined {
  return and(eq(mailConnection.id, connectionId), eq(mailConnection.personId, personId));
}

function ownChannel(accountId: AccountId, channelId: string): SQL | undefined {
  return and(eq(notificationChannel.id, channelId), eq(notificationChannel.accountId, accountId));
}
