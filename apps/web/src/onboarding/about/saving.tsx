import type { ReactElement } from 'react';
import { pageOf } from '../../navigation/people.js';
import { AppLink, Button, Buttons, Note, Outcome, Problem, Question } from '../../ui/index.js';
import { nameOfPlace } from './details.js';
import { texts } from './texts.js';
import type { About } from './use-about.js';

/** The one button that saves both parts, what came of it, and what has to be asked before. */
export function Saving(props: {
  readonly about: About;
  /** Where the keys go on when the newest details are on the page. */
  readonly top: string;
}): ReactElement {
  const { about, top } = props;
  const { asking, failure, said, saving, typed, place, list, stopAsking } = about;
  const loadNewest = () => {
    about.loadNewest(() => document.getElementById(top)?.focus());
  };
  return (
    <>
      {failure === undefined ? null : (
        <Problem failure={failure.failure} title={failure.title}>
          {failure.text}
        </Problem>
      )}
      {asking?.what === 'changed-since' ? (
        <Note
          kind="warning"
          title={texts.changedSince}
          actions={
            <Button onClick={loadNewest}>
              {about.loadingNewest ? texts.loadingNewest : texts.loadNewest}
            </Button>
          }
        >
          {texts.changedSinceText}
        </Note>
      ) : null}
      {asking?.what === 'already-added' ? (
        <Note
          kind="warning"
          title={texts.alreadyAdded}
          actions={<AppLink href={pageOf.setUp(asking.id)}>{texts.openThem}</AppLink>}
        >
          {texts.alreadyAddedText}
        </Note>
      ) : null}
      <Buttons>
        {/* It stays on while it saves, so that the keys do not lose their place. */}
        <Button type="submit" look="main" size="big">
          {saving ? texts.saving : texts.save}
        </Button>
      </Buttons>
      <Outcome>
        {said.length === 0 ? null : said.map((sentence) => <p key={sentence}>{sentence}</p>)}
      </Outcome>
      {asking?.what === 'place' && place !== undefined ? (
        <Question
          title={texts.confirmPlace}
          yes={texts.confirmYes}
          onYes={() => {
            about.save({ place: true });
          }}
          onClose={stopAsking}
        >
          <p>
            {asking.unclear === 'country'
              ? texts.confirmCountry(typed.country)
              : texts.confirmRegion(
                  typed.region,
                  texts.inPlace(nameOfPlace(place, typed.country, list)),
                )}
          </p>
        </Question>
      ) : null}
      {asking?.what === 'take-back' ? (
        <Question
          title={texts.takeBack}
          yes={texts.takeBackYes}
          onYes={() => {
            about.save({ takeBack: true });
          }}
          onClose={stopAsking}
        >
          <p>{texts.takeBackText}</p>
        </Question>
      ) : null}
    </>
  );
}
