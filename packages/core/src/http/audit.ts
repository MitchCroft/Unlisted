import type { ShownAccount, ShownEntry } from '../audit/shown-entry.js';
import { route, type IsoTime } from './route.js';
import { id, object, optional } from './shape.js';

/**
 * Something that was done, for a page. It has no id of anything. Without `what`, the entry is damaged or from
 * another version of the app: it is there all the same, so that nobody takes the list for complete without it.
 */
export type TrailLine = {
  /** Left out when it cannot be read. Of refused sign-ins, when the first one was (`triedAt`). */
  readonly at?: IsoTime | undefined;
} & (
  | {
      readonly what: ShownEntry;
      /** Left out when nobody knows, or when the sign-in service decided it. */
      readonly by?: ShownAccount | undefined;
    }
  | { readonly what?: undefined; readonly by?: undefined }
);

export interface TrailAnswer {
  /**
   * The newest first, by when they were written down. Refused sign-ins are written down up to an hour late,
   * so the time of such a line can be earlier than that of the lines after it.
   */
  readonly lines: readonly TrailLine[];
  /** Ask with this as `after` for the older ones. Left out when there are none. */
  readonly next?: string | undefined;
  /** Entries go some time after so many days (`AUDIT_KEPT_FOR_DAYS`). Left out when they stay for good. */
  readonly keptForDays?: number | undefined;
}

/** How often signing in was refused, without at which account. */
export interface RefusedSignInsAnswer {
  readonly lastWeek: number;
  /** In all entries that are still there. */
  readonly all: number;
  /** Entries about refused sign-ins that cannot be read, so these are missing in both numbers. */
  readonly damaged: number;
  readonly keptForDays?: number | undefined;
}

/** 404 when nothing of theirs has the id `after`, whoever else has it, or when it is not there any more. */
const query = object({ after: optional(id) });

export const auditRoutes = {
  /** What was done for a person, and by whom. */
  personTrail: route<TrailAnswer>()({
    method: 'GET',
    url: '/api/people/:personId/trail',
    access: { person: 'view' },
    ownerOnly: true,
    query,
  }),
  /** When whoever asks has signed in, when that was refused, and what was done to their account. */
  ownTrail: route<TrailAnswer>()({
    method: 'GET',
    url: '/api/account/trail',
    access: 'signed-in',
    query,
  }),
  refusedSignIns: route<RefusedSignInsAnswer>()({
    method: 'GET',
    url: '/api/admin/refused-sign-ins',
    access: 'admin',
  }),
} as const;
