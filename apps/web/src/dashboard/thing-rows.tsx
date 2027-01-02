import { useState, type ReactElement } from 'react';
import type { WhatToDo } from '@unlisted/core';
import { pageOf } from '../navigation/people.js';
import { Row, Rows, ShowAll, type IconName } from '../ui/index.js';
import { whoSaid } from '../request/meaning-texts.js';
import { texts } from './texts.js';
import { saidForGroup, type Thing } from './things.js';

const ICONS: Readonly<Record<WhatToDo, IconName>> = {
  'check-letter': 'letter',
  'send-by-hand': 'pen',
  'fill-in-form': 'form',
  identity: 'shield',
  details: 'letter',
  'read-reply': 'reply',
  'reply-damaged': 'warning',
  'answer-missing': 'reply',
  complain: 'flag',
  look: 'warning',
};

/** So many are shown at first. */
const FIRST = 12;

export function titleOf({ what, lines }: Thing): string {
  if (lines.length === 1) return texts.thing[what](lines[0].company);
  return what === 'complain' ? texts.complainAbout(lines.length) : texts.checkLetters(lines.length);
}

/** Why it is to do. That a company refuses can be what somebody here said, and then it is not said as their word. */
function whyOf({ what, lines }: Thing): string {
  const said = lines.flatMap((line) => saidForGroup(line) ?? []);
  const [first] = said;
  if (what !== 'complain' || first === undefined) return texts.why[what];
  return lines.length === 1 ? texts.whySaid(whoSaid(first)) : texts.whySomeSaid;
}

/** Things to do, one row for each, which opens it beside the list. */
export function ThingRows(props: {
  /** Where no heading above says it. */
  readonly name?: string;
  readonly personId: string;
  readonly things: readonly Thing[];
  /** What is open now. */
  readonly shown: string | undefined;
}): ReactElement {
  const { name, personId, things, shown } = props;
  const [all, setAll] = useState(false);
  const listed = all || things.length <= FIRST ? things : things.slice(0, FIRST);
  return (
    <>
      <Rows {...(name === undefined ? {} : { name })}>
        {listed.map((thing) => (
          <Row
            key={thing.open}
            href={pageOf.open(personId, thing.open)}
            icon={ICONS[thing.what]}
            title={titleOf(thing)}
            text={whyOf(thing)}
            // Also while one of several is open.
            current={thing.open === shown || thing.lines.some(({ ref }) => ref === shown)}
          />
        ))}
      </Rows>
      <ShowAll
        isCut={listed.length < things.length}
        onPress={() => {
          setAll(true);
        }}
      >
        {texts.showAll(things.length)}
      </ShowAll>
    </>
  );
}
