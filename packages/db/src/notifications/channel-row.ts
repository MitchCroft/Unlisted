import {
  DELIVERY_PROBLEMS,
  asAccountId,
  isEventKind,
  type Channel,
  type ChannelChoice,
  type ChannelList,
  type DeliveryFailure,
} from '@unlisted/core';
import type * as schema from '../schema/sqlite.js';

/** The same in both databases; a test keeps their schemas in step. */
type ChannelRow = typeof schema.notificationChannel.$inferInsert;

/** Whatever is in the columns. Times are dates, flags are booleans, and nothing is JSON any more. */
export type ChannelValues = Readonly<
  Record<
    'id' | 'accountId' | 'kind' | 'settings' | 'enabled' | 'eventFilters' | 'failedAt' | 'failure',
    unknown
  >
>;

/** Thrown for a value that the app cannot have written. It never leaves this file. */
class DamagedValue extends Error {
  constructor(readonly place: string) {
    super('damaged value');
  }
}

const isText = (value: unknown): value is string => typeof value === 'string';
const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function toChannel(row: ChannelValues): Channel {
  const damaged = (column: string): never => {
    throw new DamagedValue(`notification_channel.${column}`);
  };
  const { id, accountId, kind, settings, enabled, eventFilters } = row;
  if (!isText(id)) return damaged('id');
  if (!isText(accountId)) return damaged('account_id');
  if (!isText(kind)) return damaged('kind');
  if (!isObject(settings)) return damaged('settings');
  if (typeof enabled !== 'boolean') return damaged('enabled');
  if (!Array.isArray(eventFilters)) return damaged('event_filters');
  return {
    id,
    accountId: asAccountId(accountId),
    kind,
    settings,
    isEnabled: enabled,
    // A kind that this version of the app does not know never happens.
    kinds: eventFilters.filter(isEventKind),
    failure: toFailure(row),
  };
}

/** A note about the last message. When it is damaged, the channel works all the same without it. */
function toFailure({ failedAt: at, failure }: ChannelValues): DeliveryFailure | undefined {
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) return undefined;
  return { at, problem: DELIVERY_PROBLEMS.find((problem) => problem === failure) ?? 'other' };
}

export function toChannels(rows: readonly ChannelValues[]): ChannelList {
  const channels: Channel[] = [];
  const damaged: string[] = [];
  for (const row of rows) {
    try {
      channels.push(toChannel(row));
    } catch (error) {
      if (!(error instanceof DamagedValue)) throw error;
      damaged.push(error.place);
    }
  }
  return { channels, damaged };
}

export const toRow = (channel: Omit<Channel, 'failure'>): ChannelRow => {
  const { id, accountId, kind, settings, isEnabled, kinds } = channel;
  return { id, accountId, kind, settings, enabled: isEnabled, eventFilters: kinds };
};

/** Undefined when nothing was chosen, because a database refuses a change of nothing. */
export function choiceColumns({
  isEnabled,
  kinds,
}: Partial<ChannelChoice>): Partial<ChannelRow> | undefined {
  if (isEnabled === undefined && kinds === undefined) return undefined;
  return {
    ...(isEnabled === undefined ? {} : { enabled: isEnabled }),
    ...(kinds === undefined ? {} : { eventFilters: kinds }),
  };
}

export const outcomeColumns = (
  failure: DeliveryFailure | undefined,
): Pick<ChannelRow, 'failedAt' | 'failure'> => ({
  failedAt: failure?.at ?? null,
  failure: failure?.problem ?? null,
});
