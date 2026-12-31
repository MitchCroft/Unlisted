import type { ReactElement } from 'react';
import type { Screen } from '../pages/pages.js';
import { AppLink, Columns, PageTitle, SmallText } from '../ui/index.js';
import { pageOf } from './people.js';
import { PersonFrame } from './person-frame.js';
import { texts } from './texts.js';

/**
 * Pages that others already lead to and that are not built yet. **Whoever builds one takes it out here,**
 * and adds its screen to `App.tsx`: the links to it then stop saying that it is not there.
 */
const PLANNED = [
  { page: pageOf.letters, title: texts.checkAndSend, says: texts.nothingGoes },
  { page: pageOf.lettersByHand, title: texts.sendYourself, says: texts.notHereYet },
  { page: pageOf.mailbox, title: texts.mailbox, says: texts.notHereYet },
] as const;

export const plannedScreens: readonly Screen[] = PLANNED.map(({ page, title, says }) => ({
  address: page(':person'),
  title,
  show: ({ person = '' }) => (
    <PersonFrame personId={person} current={page(person)}>
      {() => (
        <Columns
          list={
            <PageTitle lead={says} up={{ href: pageOf.overview(person), label: texts.overview }}>
              {title}
            </PageTitle>
          }
        />
      )}
    </PersonFrame>
  ),
}));

/** A button that leads to a page of the person, and says so while that page is not built yet. */
export function LeadsTo(props: {
  readonly personId: string;
  readonly page: (personId: string) => string;
  readonly look?: 'main' | 'plain';
  readonly label: string;
}): ReactElement {
  const { personId, page, look = 'main', label } = props;
  return (
    <div>
      <AppLink
        href={page(personId)}
        className={look === 'main' ? 'ui-button ui-button-main' : 'ui-button'}
      >
        {label}
      </AppLink>
      {PLANNED.some((planned) => planned.page === page) ? (
        <SmallText>{texts.stillBuilt}</SmallText>
      ) : null}
    </div>
  );
}
