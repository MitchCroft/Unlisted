import { useState, type ReactElement } from 'react';
import {
  DEFAULT_KEPT_FOR_DAYS,
  ROUTES,
  type IsoTime,
  type KeptFor,
  type PersonAnswer,
} from '@unlisted/core';
import { useSaving, useServer } from '../server/use-server.js';
import { longDay } from '../time/dates.js';
import {
  Choices,
  Note,
  Outcome,
  Problem,
  Question,
  Section,
  SelectField,
  SmallText,
} from '../ui/index.js';
import { OTHER_TIMES, texts } from './texts.js';

type Way = 'year' | 'other' | 'until-deleted';
const wayOf = (keptFor: KeptFor): Way =>
  keptFor === 'until-deleted' ? keptFor : keptFor === DEFAULT_KEPT_FOR_DAYS ? 'year' : 'other';

const isLonger = (keptFor: KeptFor, before: KeptFor | undefined): boolean =>
  typeof keptFor === 'number' && typeof before === 'number' && keptFor > before;

interface Asking {
  readonly days: number;
  readonly texts: number;
  /** Another number than a moment ago. */
  readonly isNew: boolean;
}

/** For how long the texts of replies are kept, beside the choice how they get here. */
export function TextsKeptFor(props: {
  readonly person: PersonAnswer;
  /** Only what was chosen, because other parts of the person can be newer by then. */
  readonly onSaved: (keptFor: KeptFor) => void;
}): ReactElement {
  const { person, onSaved } = props;
  const { textsKeptFor: stored } = person;
  const server = useServer();
  const { saving, failure, save, forget } = useSaving();
  const [asking, setAsking] = useState<Asking>();
  const [saved, setSaved] = useState<string>();
  const [isUnknown, setIsUnknown] = useState(false);
  /** Somebody wants another time, and has not said which one. */
  const [wantsOther, setWantsOther] = useState(false);
  const params = { personId: person.id };

  /** `older` is undefined when nobody knows whether texts are older than that. */
  const store = (keptFor: KeptFor, older: number | undefined, stayUntil?: IsoTime) => {
    setAsking(undefined);
    setWantsOther(false);
    setSaved(
      typeof keptFor === 'number' && older !== undefined && older > 0
        ? texts.savedWithOlder(keptFor, older, stayUntil && longDay(stayUntil))
        : texts.savedTime(keptFor, older === 0 && isLonger(keptFor, stored)),
    );
    onSaved(keptFor);
  };
  const send = (keptFor: KeptFor, deletes?: number) => {
    save(async () => {
      setSaved(undefined);
      setIsUnknown(false);
      const sent = await server.send(ROUTES.chooseTextsKeptFor, {
        params,
        body: {
          ...(keptFor === 'until-deleted'
            ? ({ keep: 'until-deleted' } as const)
            : ({ keep: 'for-days', days: keptFor } as const)),
          ...(deletes === undefined ? {} : { deletes }),
        },
      });
      if (sent.ok) {
        const { textsKeptFor, older, stayUntil } = sent.answer;
        store(textsKeptFor, older, stayUntil);
        return undefined;
      }
      if (sent.error?.reason === 'confirm-delete-replies' && keptFor !== 'until-deleted') {
        const isNew = deletes !== undefined;
        setAsking({ days: keptFor, texts: sent.error.details.texts, isNew });
        return undefined;
      }
      setAsking(undefined);
      if (sent.error !== undefined) return sent.failure;
      // Only the answer may have got lost, so the server says what is so.
      const now = await server.send(ROUTES.person, { params });
      if (now.ok && now.answer.textsKeptFor === keptFor) {
        // For how long those stay was in the answer, and nobody can say it now.
        store(keptFor, deletes);
        return undefined;
      }
      setIsUnknown(!now.ok);
      return sent.failure;
    });
  };
  const choose = (keptFor: KeptFor, isOther = false) => {
    // While a choice is on its way, its answer decides what is there.
    if (saving) return;
    forget();
    setWantsOther(isOther);
    if (keptFor !== stored) send(keptFor);
  };

  const damaged = (
    <Note kind="stopped" title={texts.choiceDamaged}>
      <p>{texts.timeDamagedText}</p>
    </Note>
  );
  if (person.mayDo !== 'everything') {
    return (
      <Section title={texts.timeQuestion}>
        {stored === undefined ? damaged : <SmallText>{texts.timeForHelper(stored)}</SmallText>}
      </Section>
    );
  }
  const way = wantsOther ? 'other' : stored === undefined ? '' : wayOf(stored);
  const other = way === 'other' && typeof stored === 'number' && stored !== DEFAULT_KEPT_FOR_DAYS;
  const times = [
    ...OTHER_TIMES,
    ...(other && !OTHER_TIMES.includes(stored) ? [stored] : []),
  ].toSorted((a, b) => a - b);
  return (
    <Section title={texts.timeQuestion}>
      {stored === undefined ? damaged : null}
      <SmallText>{texts.timeText}</SmallText>
      <Choices<Way | ''>
        question={texts.timeQuestion}
        value={way}
        options={[
          { value: 'year', label: texts.forTime(DEFAULT_KEPT_FOR_DAYS) },
          {
            value: 'other',
            label: texts.forOtherTime,
            more: (
              <SelectField
                label={texts.howLong}
                hint={{ noneBecause: 'The sentence above says what a longer time means.' }}
                value={other ? String(stored) : ''}
                {...(other || stored === undefined ? {} : { below: texts.asBefore(stored) })}
                options={[
                  ...(other ? [] : [{ value: '', label: texts.chooseTime }]),
                  ...times.map((days) => ({ value: String(days), label: texts.time(days) })),
                ]}
                onChange={(days) => {
                  if (days === '' || saving) return;
                  // The field stays while it is saved, and when somebody goes back from the question.
                  choose(Number(days), true);
                }}
              />
            ),
          },
          { value: 'until-deleted', label: texts.untilIDelete, small: texts.untilIDeleteSmall },
        ]}
        onChange={(chosen) => {
          if (chosen === '' || saving) return;
          if (chosen === 'other') {
            setSaved(undefined);
            setWantsOther(true);
          } else choose(chosen === 'year' ? DEFAULT_KEPT_FOR_DAYS : chosen);
        }}
      />
      <SmallText>{texts.whatStays}</SmallText>
      <Outcome>
        {saving && asking === undefined ? (
          <p>{texts.saving}</p>
        ) : saved === undefined ? null : (
          <p>{saved}</p>
        )}
      </Outcome>
      {failure === undefined ? null : (
        <Problem failure={failure} title={isUnknown ? texts.notKnown : texts.notSaved} />
      )}
      {asking === undefined ? null : (
        <Question
          title={texts.takeOut(asking.texts)}
          yes={texts.yesTakeOut(asking.texts)}
          busy={saving}
          onYes={() => {
            send(asking.days, asking.texts);
          }}
          onClose={() => {
            setAsking(undefined);
          }}
        >
          {asking.isNew ? <p>{texts.moreNow}</p> : null}
          <p>{texts.tooOld(asking.texts, asking.days)}</p>
          <p>{texts.goneText(asking.texts)}</p>
          {typeof stored === 'number' && isLonger(asking.days, stored) ? (
            <p>{texts.ifYouGoBack(stored)}</p>
          ) : null}
        </Question>
      )}
    </Section>
  );
}
