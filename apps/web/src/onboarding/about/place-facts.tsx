import type { ReactElement } from 'react';
import { Details, Facts, Note } from '../../ui/index.js';
import { nameOfPlace } from './details.js';
import { aboutTexts, texts } from './texts.js';
import type { About } from './use-about.js';

/** What the place that was chosen means for the letters. Nothing until there is one. */
export function PlaceFacts({ about }: { readonly about: About }): ReactElement | null {
  const { place, typed, list, forOther } = about;
  if (place === undefined) return null;
  const name = texts.inPlace(nameOfPlace(place, typed.country, list));
  const words = forOther ? aboutTexts.them : aboutTexts.you;
  if (!place.hasLetters) return <Note kind="stopped">{words.noLetters(name)}</Note>;

  const { law, localCompanies: there } = place;
  const isInUnitedStates = place.countries !== 'any' && place.countries.includes('US');
  return (
    <Details summary={texts.means(name)} boxed open>
      <Facts
        facts={[
          // A law that has not started yet is not there, and neither is its regulator.
          ...(law === undefined
            ? []
            : [{ name: texts.factLaw, hint: texts.factLawHint, value: law.name }]),
          { name: texts.factWait, value: texts.wait(place.reminderAfterDays) },
          ...(law === undefined || law.regulator === null
            ? []
            : [{ name: texts.factComplain, value: law.regulator }]),
          {
            name: texts.factCompanies,
            value: texts.companies(name, there.byEmail, there.byForm),
          },
        ]}
      />
      {isInUnitedStates ? null : <p>{words.honest(name)}</p>}
    </Details>
  );
}
