import { BUCKET_NAMES, type PersonLine, type WhoIsSignedIn } from '@unlisted/core';
import { ACCOUNT } from '../auth/address.js';
import { texts as authTexts } from '../auth/texts.js';
import { MESSAGES } from '../notifications/address.js';
import { BUCKET_ICONS, type Place } from '../ui/index.js';
import { GROUPS, pageOf, type Group } from './people.js';
import { texts } from './texts.js';

/** What a page has loaded about the person and the menu can say too. Without it the menu has no numbers. */
export interface Known {
  /** How many things there are to do, counted as the overview lists them. */
  readonly things?: number;
  readonly counts?: Readonly<Record<Group, number>>;
  /** What waits to be checked, or how many have gone while they go. Only the page for it knows that. */
  readonly letters?: Pick<Place, 'count' | 'badge'>;
}

/**
 * The menu of one person. **A screen adds its line here when it is built,** and not before: the menu has no
 * link to a page that is not there.
 */
export function placesOf({ id }: PersonLine, known?: Known): readonly Place[] {
  const things = known?.things ?? 0;
  const waits = things === 0 ? {} : { count: texts.waits(things), badge: String(things) };
  const counts = known?.counts;
  const total = counts === undefined ? 0 : GROUPS.reduce((sum, of) => sum + counts[of], 0);
  return [
    { href: pageOf.overview(id), label: texts.overview, icon: 'home', ...waits },
    {
      href: pageOf.letters(id),
      label: texts.checkAndSend,
      shortLabel: texts.checkShort,
      icon: 'letter',
      ...known?.letters,
    },
    {
      href: pageOf.companies(id),
      label: texts.companies,
      icon: 'list',
      ...(total === 0 ? {} : { count: String(total) }),
      places: GROUPS.filter((of) => of !== 'unknown' || (counts?.[of] ?? 0) > 0).map((of) => ({
        href: pageOf.group(id, of),
        label: nameOfGroup(of),
        icon: of === 'unknown' ? 'warning' : BUCKET_ICONS[of],
        ...(counts === undefined ? {} : { count: String(counts[of]) }),
      })),
    },
    {
      href: pageOf.sent(id),
      label: texts.sentLetters,
      shortLabel: texts.sentShort,
      icon: 'sent',
    },
  ];
}

export const nameOfGroup = (group: Group): string =>
  group === 'unknown' ? texts.unknownGroup : BUCKET_NAMES[group];

export const ACCOUNTS = '/admin/accounts';
/** The list of accounts leads there. */
export const INVITATIONS = '/admin/invitations';
export const ON_HOLD = '/admin/on-hold';
export const SIGN_IN = '/admin/sign-in';
export const SERVERS = '/admin/servers';
/** The last step of the first start. The menu does not lead there. */
export const START_CHECK = '/admin/start-check';

/** The foot of the menu, whoever it is about: messages, settings and the pages of an admin. */
export const footOf = ({ role }: WhoIsSignedIn, unread = 0): readonly Place[] => [
  {
    ...{ href: MESSAGES, label: texts.messages, icon: 'bell', top: true },
    ...(unread === 0 ? {} : { count: texts.unread(unread), badge: String(unread) }),
  },
  ...(role === 'admin'
    ? ([
        { href: ACCOUNTS, label: texts.accounts, icon: 'people', top: true },
        { href: SIGN_IN, label: texts.signingIn, icon: 'key', top: true },
        { href: SERVERS, label: texts.servers, icon: 'server', top: true },
        { href: ON_HOLD, label: texts.onHold, icon: 'stopped', top: true },
      ] as const)
    : []),
  { href: ACCOUNT, label: authTexts.account, icon: 'person', top: true },
];
