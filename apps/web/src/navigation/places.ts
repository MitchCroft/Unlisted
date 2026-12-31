import { BUCKET_NAMES, type PersonLine, type WhoIsSignedIn } from '@unlisted/core';
import { ACCOUNT } from '../auth/address.js';
import { texts as authTexts } from '../auth/texts.js';
import { BUCKET_ICONS, type Place } from '../ui/index.js';
import { GROUPS, pageOf, type Group } from './people.js';
import { texts } from './texts.js';

/** What a page has loaded about the person and the menu can say too. Without it the menu has no numbers. */
export interface Known {
  /** How many things there are to do, counted as the overview lists them. */
  readonly things: number;
  readonly counts: Readonly<Record<Group, number>>;
}

/**
 * The menu of one person. **A screen adds its line here when it is built,** and not before: the menu has no
 * link to a page that is not there.
 */
export function placesOf({ id }: PersonLine, known?: Known): readonly Place[] {
  const things = known?.things ?? 0;
  const waits = things === 0 ? {} : { count: texts.waits(things), badge: String(things) };
  const total = known === undefined ? 0 : GROUPS.reduce((sum, of) => sum + known.counts[of], 0);
  return [
    { href: pageOf.overview(id), label: texts.overview, icon: 'home', ...waits },
    {
      href: pageOf.companies(id),
      label: texts.companies,
      icon: 'list',
      ...(total === 0 ? {} : { count: String(total) }),
      places: GROUPS.filter((of) => of !== 'unknown' || (known?.counts[of] ?? 0) > 0).map((of) => ({
        href: pageOf.group(id, of),
        label: nameOfGroup(of),
        icon: of === 'unknown' ? 'warning' : BUCKET_ICONS[of],
        ...(known === undefined ? {} : { count: String(known.counts[of]) }),
      })),
    },
  ];
}

export const nameOfGroup = (group: Group): string =>
  group === 'unknown' ? texts.unknownGroup : BUCKET_NAMES[group];

export const ON_HOLD = '/admin/on-hold';

/** The foot of the menu, whoever it is about: messages, settings and the pages of an admin. */
export const footOf = ({ role }: WhoIsSignedIn): readonly Place[] => [
  ...(role === 'admin'
    ? [{ href: ON_HOLD, label: texts.onHold, icon: 'stopped', top: true } as const]
    : []),
  { href: ACCOUNT, label: authTexts.account, icon: 'person', top: true },
];
