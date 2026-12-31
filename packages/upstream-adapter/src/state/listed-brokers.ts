import { DamagedStateError } from './errors.js';
import { decode, flag, isRecord, isStrings, own, parseJsonRecord } from './json.js';
import { readStateFile } from './state-file.js';

/** What the person's own copy of the broker list says about one of them. */
export interface ListedBroker {
  /** Its name, and its other one, or an empty text. Upstream looks for a broker by a part of either. */
  readonly names: readonly string[];
  /** It is never written to: the person left it out. */
  readonly isLeftOut: boolean;
  /** It sells the contact details of people at work. */
  readonly sellsWorkContacts: boolean;
}

/** The person's brokers, by upstream's key. Refused when it is not clear who is left out. */
export async function readListedBrokers(home: string): Promise<ReadonlyMap<string, ListedBroker>> {
  const bytes = await readStateFile(home);
  const state = bytes === undefined ? undefined : parseJsonRecord(decode(bytes));
  const brokers = state && own(state, 'brokers');
  // Upstream writes the list of those that are left out only once there is one.
  const leftOut = (state && own(state, 'skip')) ?? [];
  if (!isRecord(brokers) || !isStrings(leftOut)) {
    throw new DamagedStateError('it does not say which brokers there are, or which are left out');
  }
  const isLeftOut = new Set(leftOut);
  return new Map(
    Object.entries(brokers).map(([key, broker]) => {
      const names = isRecord(broker) ? [own(broker, 'name'), own(broker, 'alias') ?? ''] : [];
      if (!isRecord(broker) || !isStrings(names)) {
        throw new DamagedStateError('a broker in it has an odd name');
      }
      const sellsWorkContacts = flag(broker, 'business', 'a broker in it');
      return [key, { names, isLeftOut: isLeftOut.has(key), sellsWorkContacts }];
    }),
  );
}
