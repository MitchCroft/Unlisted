import { useState, type ReactElement } from 'react';
import { FIELD_NAMES, suggestPlace } from '@unlisted/core';
import {
  Checkbox,
  Details,
  FieldGroup,
  Note,
  SelectField,
  StepPart,
  TextArea,
  TextField,
} from '../../ui/index.js';
import { PlaceFacts } from './place-facts.js';
import { aboutTexts, texts } from './texts.js';
import type { About } from './use-about.js';

/** The names of the fields come from `packages/core`, because it names them when something is wrong. */
const NAMES = FIELD_NAMES;
/** The hint of the group explains these three. */
const inGroup = { noneBecause: 'The group of fields has one.' };

/** Who the person is and where they live: what every letter states. */
export function AboutYou(props: {
  readonly id: string;
  readonly number: number;
  readonly about: About;
}): ReactElement {
  const { id, number, about } = props;
  const { typed, errors, change, forOther, list, places } = about;
  const words = forOther ? aboutTexts.them : aboutTexts.you;
  // The browser knows the details of whoever sits in front of it, and not those of somebody else.
  const fill = <const What extends string>(what: What) => (forOther ? 'off' : what);

  const laws = suggestPlace(list, typed).options;
  const hasLaws = laws.length > 1;
  const countries = [...new Set([...places.countries.map(({ name }) => name), typed.country])]
    .filter((name) => name !== '')
    .sort((one, other) => one.localeCompare(other));

  const [isMoreOpen, setMoreOpen] = useState<boolean>();
  const hasMore = typed.others !== '' || typed.displayName !== '';

  return (
    <StepPart id={id} number={number} title={words.title} lead={words.lead}>
      {about.isDamaged ? (
        <Note kind="warning" title={texts.damaged}>
          {texts.damagedText}
        </Note>
      ) : null}
      <TextField
        label={NAMES.name}
        hint={words.nameHint}
        value={typed.name}
        error={errors.name}
        autoComplete={fill('name')}
        onChange={(name) => {
          change({ name });
        }}
      />
      <TextField
        label={NAMES.email}
        hint={words.emailHint}
        type="email"
        value={typed.email}
        error={errors.email}
        autoComplete={fill('email')}
        onChange={(email) => {
          change({ email });
        }}
      />
      <FieldGroup label={words.where} hint={words.whereHint} below={words.whereBelow}>
        <SelectField
          label={NAMES.country}
          hint={inGroup}
          value={typed.country}
          error={errors.country ?? (hasLaws ? undefined : errors.place)}
          options={[
            { value: '', label: texts.chooseCountry },
            ...countries.map((name) => ({ value: name, label: name })),
          ]}
          autoComplete={fill('country-name')}
          onChange={about.changeCountry}
        />
        <TextField
          label={NAMES.region}
          hint={inGroup}
          value={typed.region}
          error={errors.region}
          autoComplete={fill('address-level1')}
          onChange={about.changeRegion}
        />
        <TextField
          label={NAMES.city}
          hint={inGroup}
          value={typed.city}
          error={errors.city}
          autoComplete={fill('address-level2')}
          onChange={(city) => {
            change({ city });
          }}
        />
      </FieldGroup>
      {hasLaws ? (
        <SelectField
          label={texts.law}
          hint={texts.lawHint}
          value={about.place?.place ?? ''}
          error={errors.place}
          options={[
            { value: '', label: texts.chooseLaw },
            ...places.places
              .filter(({ place }) => laws.includes(place))
              .map(({ place, name }) => ({ value: place, label: name })),
          ]}
          onChange={(place) => {
            change({ place: place === '' ? undefined : place });
          }}
        />
      ) : null}
      <PlaceFacts about={about} />
      <Details summary={words.more} boxed open={isMoreOpen ?? hasMore} onToggle={setMoreOpen}>
        <TextArea
          label={NAMES.otherEmails}
          hint={words.othersHint}
          rows={2}
          value={typed.others}
          error={errors.others}
          onChange={(others) => {
            change({ others });
          }}
        />
        <Checkbox
          label={NAMES.replyOnly}
          hint={texts.replyOnlyHint}
          checked={typed.replyOnly}
          error={errors.replyOnly}
          onChange={(replyOnly) => {
            change({ replyOnly });
          }}
        />
        <TextField
          label={NAMES.displayName}
          hint={words.shownHint}
          value={typed.displayName}
          error={errors.displayName}
          onChange={(displayName) => {
            change({ displayName });
          }}
        />
      </Details>
    </StepPart>
  );
}
