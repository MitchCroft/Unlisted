import type {
  AccountId,
  Channel,
  ChannelChoice,
  ChannelList,
  ChannelRepository,
  DeliveryFailure,
} from '@unlisted/core';
import { and, asc, eq, sql, type Column, type SQL } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from '../schema/sqlite.js';
import { choiceColumns, outcomeColumns, toChannels, toRow } from './channel-row.js';
import { fromJson } from './stored-json.js';

const { notificationChannel } = schema;

/** As in `sqlite-event-repository.ts`: `channel-row.ts` checks each row by itself. */
const asStored = (column: Column): SQL => sql<unknown>`${column}`;
const CHANNEL = {
  id: asStored(notificationChannel.id),
  accountId: asStored(notificationChannel.accountId),
  kind: asStored(notificationChannel.kind),
  settings: asStored(notificationChannel.settings),
  enabled: asStored(notificationChannel.enabled),
  eventFilters: asStored(notificationChannel.eventFilters),
  failedAt: asStored(notificationChannel.failedAt),
  failure: asStored(notificationChannel.failure),
};

export class SqliteChannelRepository implements ChannelRepository {
  constructor(private readonly db: BetterSQLite3Database<typeof schema>) {}

  async list(accountId: AccountId): Promise<ChannelList> {
    const rows = await this.db
      .select(CHANNEL)
      .from(notificationChannel)
      .where(eq(notificationChannel.accountId, accountId))
      .orderBy(asc(notificationChannel.id));
    return toChannels(
      rows.map((row) => ({
        ...row,
        settings: fromJson(row.settings),
        eventFilters: fromJson(row.eventFilters),
        enabled: row.enabled === 0 || row.enabled === 1 ? row.enabled === 1 : row.enabled,
        failedAt: typeof row.failedAt === 'number' ? new Date(row.failedAt) : row.failedAt,
      })),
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

/** Both have to fit: an id alone may be somebody else's. */
const own = (accountId: AccountId, id: string): SQL | undefined =>
  and(eq(notificationChannel.id, id), eq(notificationChannel.accountId, accountId));
