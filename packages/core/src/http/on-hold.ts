import type { PersonOnHold } from '../on-hold/people-on-hold.js';
import { route, type IsoTime } from './route.js';
import { id, object, optional, yesOrNo } from './shape.js';

/** Somebody whose work is on hold, for an admin. It has no company, no letter and no reply. */
export interface OnHoldAnswer {
  readonly id: string;
  /** Left out when it cannot be read. */
  readonly name?: string | undefined;
  readonly why: PersonOnHold['why'];
  /** When the admins were told. Left out when nobody was. */
  readonly since?: IsoTime | undefined;
  /** The folder on the machine of the app in which a copy has to be put back. */
  readonly folder: string;
  /** The day of the newest entry in what is there, such as `2026-12-01`. Left out when none has one. */
  readonly lastEntryOn?: string | undefined;
  /** Of what is there. Left out when that is nothing, so the person would begin from nothing. */
  readonly fingerprint?: string | undefined;
}

export interface OnHoldListAnswer {
  readonly people: readonly OnHoldAnswer[];
}

/** For admins, and not under `/api/people`: an admin may do this for people whom they cannot see. */
export const onHoldRoutes = {
  peopleOnHold: route<OnHoldListAnswer>()({
    method: 'GET',
    url: '/api/admin/on-hold',
    access: 'admin',
  }),
  /**
   * Goes on with what is in the folder, if that is still what the page showed. `fingerprint` is the one from
   * there. Without one, every company is written to again, so that has to be said with `fromNothing`.
   */
  useWhatIsThere: route<undefined>()({
    method: 'POST',
    url: '/api/admin/on-hold/:held/use',
    access: 'admin',
    body: object({ fingerprint: optional(id), fromNothing: optional(yesOrNo) }),
  }),
} as const;
