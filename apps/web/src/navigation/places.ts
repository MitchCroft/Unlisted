import type { PersonLine } from '@unlisted/core';
import { ACCOUNT } from '../auth/address.js';
import { texts as authTexts } from '../auth/texts.js';
import type { Place } from '../ui/index.js';
import { pageOf } from './people.js';
import { texts } from './texts.js';

/**
 * The menu of one person. **A screen adds its line here when it is built,** and not before: the menu has no
 * link to a page that is not there.
 */
export function placesOf({ id, needsYou }: PersonLine): readonly Place[] {
  const waits = needsYou === 0 ? {} : { count: texts.toDo(needsYou), badge: String(needsYou) };
  return [{ href: pageOf.overview(id), label: texts.overview, icon: 'home', ...waits }];
}

/** The foot of the menu, which is the same for everybody: messages, settings and the pages of an admin. */
export const FOOT: readonly Place[] = [
  { href: ACCOUNT, label: authTexts.account, icon: 'person', top: true },
];
