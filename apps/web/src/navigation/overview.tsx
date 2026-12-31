import type { ReactElement } from 'react';
import type { PersonLine } from '@unlisted/core';
import { AppLink, Buttons, Columns, PageTitle } from '../ui/index.js';
import { pageOf } from './people.js';
import { PersonFrame } from './person-frame.js';
import { texts } from './texts.js';

/** The first page of a person. For now it says how far the set-up is; #181 puts the overview here. */
export function Overview({ personId }: { readonly personId: string }): ReactElement {
  return (
    <PersonFrame personId={personId} current={pageOf.overview(personId)}>
      {(person) => (
        <Columns
          list={
            <>
              <PageTitle lead={leadFor(person)}>{texts.requestsOf(person.displayName)}</PageTitle>
              {person.mayDo === 'view' ? null : (
                <Buttons>
                  <AppLink href={pageOf.setUp(person.id)} className="ui-button ui-button-main">
                    {person.setUp === 'none' && person.hasConsent ? texts.change : texts.goOn}
                  </AppLink>
                </Buttons>
              )}
            </>
          }
        />
      )}
    </PersonFrame>
  );
}

function leadFor({ setUp, hasConsent }: PersonLine): string {
  if (setUp !== 'none') return texts.setUpWaits;
  return hasConsent ? texts.setUpDone : texts.noConsentWaits;
}
