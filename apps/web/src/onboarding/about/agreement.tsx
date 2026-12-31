import type { ReactElement } from 'react';
import { FIELD_NAMES } from '@unlisted/core';
import { Card, Checkbox, Choices, Note, Points, StepPart } from '../../ui/index.js';
import { texts } from './texts.js';
import type { About } from './use-about.js';

/** Whose requests they are, all of the text that somebody agrees to, and the yes. */
export function Agreement(props: {
  readonly id: string;
  readonly number: number;
  readonly about: About;
}): ReactElement {
  const { id, number, about } = props;
  const { givenFor, wording, mayAgree, isAgreed } = about;
  const error = isAgreed
    ? undefined
    : about.newWording
      ? texts.newWording
      : about.isOlderWording
        ? texts.newerWording
        : about.isStale
          ? texts.agreeAgain
          : undefined;
  return (
    <StepPart
      id={id}
      number={number}
      title={FIELD_NAMES.consent}
      lead={givenFor === 'self' ? texts.agreementLead : texts.agreementLeadOther}
    >
      {mayAgree ? (
        <Choices
          question={texts.whose}
          value={givenFor}
          options={[
            { value: 'self', label: texts.own },
            { value: 'guardian', label: texts.guardian, small: texts.guardianSmall },
          ]}
          onChange={about.chooseFor}
        />
      ) : null}
      {wording.notice === undefined ? null : (
        <Card look="outlined">
          <p>{wording.notice}</p>
        </Card>
      )}
      <Points points={wording.points} />
      {mayAgree ? (
        <Checkbox
          label={wording.yes}
          checked={isAgreed}
          error={error}
          strong
          onChange={about.agree}
        />
      ) : (
        <Note>{texts.onlyOwner}</Note>
      )}
    </StepPart>
  );
}
