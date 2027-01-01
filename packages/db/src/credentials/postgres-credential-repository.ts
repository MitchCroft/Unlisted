import type {
  AccountId,
  CredentialRepository,
  MailTest,
  PersonId,
  StoredChannelDetails,
  StoredMailConnection,
} from '@unlisted/core';
import { and, asc, eq, isNull, type SQL } from 'drizzle-orm';
import type { PostgresDatabase } from '../postgres.js';
import * as schema from '../schema/postgres.js';
import { fromRow, toRow } from './mail-connection-row.js';

const { mailConnection, notificationChannel, person } = schema;

export class PostgresCredentialRepository implements CredentialRepository {
  constructor(private readonly db: PostgresDatabase) {}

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

  addOnlyMailConnection(connection: StoredMailConnection): Promise<boolean> {
    return this.db.transaction(
      async (tx) => {
        const { personId } = connection;
        // The lock on the person comes first, so that the second of two sees what the first one added.
        await tx
          .select({ id: person.id })
          .from(person)
          .where(eq(person.id, personId))
          .for('update');
        const known = await tx
          .select({ id: mailConnection.id })
          .from(mailConnection)
          .where(eq(mailConnection.personId, personId))
          .limit(1);
        if (known.length > 0) return false;
        await tx.insert(mailConnection).values(toRow(connection));
        return true;
      },
      { isolationLevel: 'read committed' },
    );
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
