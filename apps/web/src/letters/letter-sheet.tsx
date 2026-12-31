import type { ReactElement } from 'react';
import type { PersonAnswer } from '@unlisted/core';
import { LetterSheetOf, Switch } from '../ui/index.js';
import { toldBy } from './letters.js';
import { texts } from './texts.js';

/** Whether the letters show what they tell about the person. Everybody begins with the marks on. */
export function MarkSwitch(props: {
  readonly isOwn: boolean;
  readonly marks: boolean;
  readonly onMarks: (marks: boolean) => void;
}): ReactElement {
  const { isOwn, marks, onMarks } = props;
  return <Switch label={isOwn ? texts.mark : texts.markOther} checked={marks} onChange={onMarks} />;
}

/** A whole letter: to whom, from whom, and every word of it. */
export function WholeLetter(props: {
  readonly letter: {
    readonly company: string;
    readonly to?: string | undefined;
    readonly subject?: string | undefined;
    readonly law?: string | undefined;
    readonly text: string;
  };
  /** Only for one that waits. Of one that went, nobody knows from which address: today's can be another. */
  readonly from?: PersonAnswer;
  readonly sentAt?: string | undefined;
  readonly marks: boolean;
  readonly told: PersonAnswer['details'];
}): ReactElement {
  const { letter, from, sentAt, marks, told } = props;
  const { company, to, subject, law, text } = letter;
  return (
    <LetterSheetOf
      facts={[
        {
          name: texts.to,
          value: (
            <>
              <b>{company}</b> {to === undefined ? null : <span>{to}</span>}
            </>
          ),
        },
        ...(from?.details === undefined
          ? []
          : [
              {
                name: texts.from,
                value: (
                  <>
                    {from.details.name} <span>{from.details.email}</span>
                  </>
                ),
              },
            ]),
        ...(sentAt === undefined ? [] : [{ name: texts.sentAt, value: sentAt }]),
        ...(subject === undefined ? [] : [{ name: texts.subject, value: subject }]),
        ...(law === undefined ? [] : [{ name: texts.law, hint: texts.lawHint, value: law }]),
      ]}
      text={text}
      marked={marks ? toldBy(told) : []}
    />
  );
}
