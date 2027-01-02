import type { ReactElement } from 'react';
import type { ChannelsAnswer } from '@unlisted/core';
import { MESSAGES_OUTSIDE } from '../../notifications/address.js';
import { texts as outsideTexts } from '../../notifications/outside-texts.js';
import { ChannelsOf, WhatLeaves } from '../../notifications/outside.js';
import type { Loaded } from '../../server/use-server.js';
import { AppLink, Details, Section, SmallText, StepPart } from '../../ui/index.js';
import { texts } from './texts.js';

/**
 * That nothing goes unchecked, and where the messages of whoever is signed in go outside the app. Those
 * belong to the account and not to the person, so this needs no details and never holds up the set-up.
 */
export function Alerts(props: {
  readonly id: string;
  readonly number: number;
  readonly forOther: boolean;
  readonly channels: Loaded<ChannelsAnswer>;
}): ReactElement {
  const { id, number, forOther, channels } = props;
  return (
    <StepPart id={id} number={number} title={texts.title} lead={texts.lead}>
      <Section title={texts.question}>
        <p>{texts.always}</p>
        <p>{texts.more}</p>
        <SmallText>{forOther ? `${texts.toYou} ${texts.forAll}` : texts.forAll}</SmallText>
        <Details summary={outsideTexts.leaves}>
          <WhatLeaves />
        </Details>
      </Section>
      <ChannelsOf from={channels} isFolded />
      <p>
        {texts.later} <AppLink href={MESSAGES_OUTSIDE}>{outsideTexts.title}</AppLink>
      </p>
    </StepPart>
  );
}

/** Whether a message would go anywhere outside the app. */
export const goesOutside = (channels: Loaded<ChannelsAnswer>): boolean =>
  channels.state === 'there' && channels.answer.channels.some(({ isEnabled }) => isEnabled);
