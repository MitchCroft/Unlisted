import type { ReactElement } from 'react';
import { ROUTES } from '@unlisted/core';
import { useAnswer } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { Section } from '../ui/index.js';
import { texts } from './texts.js';

/** For the admins: only how often it was. The server tells them no more either. */
export function RefusedSignIns(): ReactElement {
  const loaded = useAnswer(ROUTES.refusedSignIns, {});
  return (
    <Section title={texts.refusedTitle}>
      <WhenLoaded from={loaded} what={texts.refusedWhat}>
        {({ lastWeek, all, damaged, keptForDays }) => (
          <>
            <p>
              {all + damaged === 0 ? texts.refusedNever : texts.refusedCount(lastWeek, all)}
              {damaged === 0 ? null : ` ${texts.refusedDamaged(damaged)}`}
              {keptForDays === undefined ? null : ` ${texts.goAfter(keptForDays)}`}
            </p>
            <p className="ui-below">{texts.refusedHint}</p>
          </>
        )}
      </WhenLoaded>
    </Section>
  );
}
