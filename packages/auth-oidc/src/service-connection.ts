import { isPublicAddress, type NameLookup, type Timers } from '@unlisted/core';

/** What the app is about to connect to. */
export interface ConnectionTarget {
  /** The name in the address, in small letters, or an IP address. */
  readonly host: string;
  readonly port: number;
  /** An IP address that the name leads to right now. The app connects to this one and no other. */
  readonly address: string;
}

/** Whether the app may connect there. It is asked before each connection, for every address of the name. */
export type ConnectionRule = (target: ConnectionTarget) => boolean;

export const onlyInternetAddresses: ConnectionRule = ({ address }) => isPublicAddress(address);

export interface ServiceConnectionParts {
  readonly names: NameLookup;
  readonly timers: Timers;
  /** `onlyInternetAddresses` unless it is set. */
  readonly mayConnect?: ConnectionRule;
  /**
   * The certificates to trust, in PEM. Those that Node trusts unless it is set, which whoever runs the app
   * can add to with `NODE_EXTRA_CA_CERTS`.
   */
  readonly certificates?: string;
}

/** From the first lookup of the name to the last byte of the answer. */
export const ANSWER_LIMIT_MS = 10_000;
/** Somebody in 5,000 groups with long names takes about a third of this. */
export const LARGEST_ANSWER_BYTES = 1024 * 1024;
