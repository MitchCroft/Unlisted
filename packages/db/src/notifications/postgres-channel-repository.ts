import type {
  AccountId,
  Channel,
  ChannelChoice,
  ChannelList,
  ChannelRepository,
  DeliveryFailure,
} from '@unlisted/core';
import { and, asc, eq, getTableColumns, sql, type SQL } from 'drizzle-orm';
import type { PostgresDatabase } from '../postgres.js';
import * as schema from '../schema/postgres.js';
import { choiceColumns, outcomeColumns, toChannels, toRow } from './channel-row.js';

const { notificationChannel } = schema;

/** Without the secret. */
const { encryptedSecret: _secret, ...CHANNEL } = getTableColumns(notificationChannel);

export class PostgresChannelRepository implements ChannelRepository {
  constructor(private readonly db: PostgresDatabase) {}

  async list(accountId: AccountId): Promise<ChannelList> {
    return toChannels(
      await this.db
        .select(CHANNEL)
        .from(notificationChannel)
        .where(eq(notificationChannel.accountId, accountId))
        .orderBy(asc(notificationChannel.id)),
    );
  }

  async add(channel: Omit<Channel, 'failure'>): Promise<void> {
    await this.db.insert(notificationChannel).values(toRow(channel));
  }

  async choose(
    accountId: AccountId,
    id: string,
    choice: Partial<ChannelChoice>,
  ): Promise<boolean> {
    const columns = choiceColumns(choice);
    const its = own(accountId, id);
    const found = await (columns === undefined
      ? this.db.select({ id: notificationChannel.id }).from(notificationChannel).where(its)
      : this.db
          .update(notificationChannel)
          .set(columns)
          .where(its)
          .returning({ id: notificationChannel.id }));
    return found.length > 0;
  }

  async remove(accountId: AccountId, id: string): Promise<void> {
    await this.db.delete(notificationChannel).where(own(accountId, id));
  }

  async saveOutcome(
    accountId: AccountId,
    id: string,
    failure: DeliveryFailure | undefined,
  ): Promise<void> {
    await this.db
      .update(notificationChannel)
      .set(outcomeColumns(failure))
      .where(own(accountId, id));
  }
}

/**
 * Both have to fit: an id alone may be somebody else's. Postgres refuses a question with the character 0
 * in it, and nothing that is stored has it.
 */
const own = (accountId: AccountId, id: string): SQL | undefined =>
  id.includes('\0')
    ? sql`false`
    : and(eq(notificationChannel.id, id), eq(notificationChannel.accountId, accountId));
