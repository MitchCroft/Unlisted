import { useEffect, useRef, type ReactElement } from 'react';
import {
  Button,
  Buttons,
  Card,
  Checkbox,
  Choices,
  Note,
  Outcome,
  Problem,
  StepPart,
  type Failure,
} from '../../ui/index.js';
import { texts as aboutTexts } from '../about/texts.js';
import { companiesTexts, texts } from './texts.js';
import type { CompaniesPart } from './use-companies.js';

/** Which companies get a letter. More than now need a yes from the owner to their number. */
export function WhichCompanies(props: {
  readonly id: string;
  readonly number: number;
  readonly part: CompaniesPart;
  readonly forOther: boolean;
  /** Puts the newest details on the page, and then does `onThere`. */
  readonly loadNewest: (onThere: () => void) => void;
  /** Loading them has failed. */
  readonly notLoaded: Failure | undefined;
}): ReactElement {
  const { id, number, part, forOther } = props;
  const words = forOther ? companiesTexts.them : companiesTexts.you;
  const { person, place, shown, asking, mayChooseMore, addedByWorkContacts } = part;
  const inside = useRef<HTMLDivElement>(null);
  const counts = place?.hasLetters === true ? place.companies : undefined;
  const isAboutAll = asking?.settings.includes('startingSet') === true;

  /** What was answered. The buttons go away then, and the keys go on from the choice they were about. */
  const answered = useRef<'radio' | 'checkbox'>(undefined);
  const isAsking = asking !== undefined;
  useEffect(() => {
    const type = answered.current;
    if (isAsking || type === undefined) return;
    answered.current = undefined;
    const which = type === 'radio' ? '[type=radio]:checked' : '[type=checkbox]';
    inside.current?.querySelector<HTMLElement>(which)?.focus();
  }, [isAsking]);
  const answer = (say: () => void) => {
    answered.current = isAboutAll ? 'radio' : 'checkbox';
    say();
  };

  const question =
    asking === undefined ? null : (
      <Card look="soft" title={texts.askTitle}>
        {asking.isNewNumber ? <p>{texts.newNumber}</p> : null}
        <p>
          {asking.companies === 0
            ? isAboutAll
              ? words.askAllLater
              : shown.startingSet === 'all'
                ? texts.askWorkLater
                : texts.askNobody
            : asking.isAfterMove && place !== undefined
              ? words.moved(aboutTexts.inPlace(place.name), asking.companies)
              : words.ask(asking.companies)}
        </p>
        <Buttons>
          <Button
            onClick={() => {
              answer(part.yes);
            }}
          >
            {!isAboutAll
              ? texts.yesWork
              : asking.companies === 0
                ? texts.yesAllLater
                : texts.yesAll}
          </Button>
          <Button
            onClick={() => {
              answer(part.no);
            }}
          >
            {isAboutAll ? texts.noAll : texts.noWork}
          </Button>
        </Buttons>
      </Card>
    );

  return (
    <StepPart id={id} number={number} title={texts.title} lead={words.lead}>
      {person === undefined ? (
        <Note>{texts.saveFirst}</Note>
      ) : (
        <div ref={inside}>
          {counts === undefined ? <Note>{texts.noLetters}</Note> : null}
          <Choices
            question={texts.question}
            value={shown.startingSet}
            options={[
              {
                value: 'people-search',
                label: counts === undefined ? texts.fewNoNumber : texts.few(counts.peopleSearch),
                small: texts.fewSmall,
              },
              {
                value: 'all',
                label:
                  counts === undefined
                    ? texts.allNoNumber
                    : texts.all(shown.workContacts ? counts.allWithWorkContacts : counts.all),
                small: texts.allSmall,
                disabled: !mayChooseMore && shown.startingSet !== 'all',
              },
            ]}
            onChange={(startingSet) => {
              part.choose({ startingSet });
            }}
          />
          {/* Each question comes into a place that is there, so that a screen reader reads it out. */}
          <div role="status">{isAboutAll ? question : null}</div>
          <Checkbox
            label={texts.workContacts}
            hint={words.workContactsHint}
            small={
              addedByWorkContacts === undefined
                ? texts.addsNobody
                : addedByWorkContacts === 0
                  ? texts.addsNobodyYet
                  : texts.addsSome(addedByWorkContacts)
            }
            checked={shown.workContacts}
            disabled={!mayChooseMore && !shown.workContacts}
            onChange={(workContacts) => {
              part.choose({ workContacts });
            }}
          />
          <div role="status">{isAboutAll ? null : question}</div>
          {mayChooseMore ? null : <Note>{texts.onlyOwner}</Note>}
          <Outcome>
            {part.saving ? <p>{texts.saving}</p> : part.isSaved ? <p>{texts.saved}</p> : null}
          </Outcome>
          {part.changedSince ? (
            <Note
              kind="warning"
              title={texts.changedSince}
              actions={
                <Button
                  onClick={() => {
                    props.loadNewest(() => {
                      part.startOver();
                      document.getElementById(id)?.focus();
                    });
                  }}
                >
                  {texts.loadNewest}
                </Button>
              }
            >
              {texts.changedSinceText}
            </Note>
          ) : null}
          {part.changedSince && props.notLoaded !== undefined ? (
            <Problem failure={props.notLoaded} title={texts.notLoaded} />
          ) : null}
          {part.failure === undefined ? null : (
            <Problem
              failure={part.failure}
              title={part.isUnknown ? texts.notKnown : texts.notSaved}
            />
          )}
        </div>
      )}
    </StepPart>
  );
}
