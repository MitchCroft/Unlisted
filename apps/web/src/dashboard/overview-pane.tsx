import type { ReactElement } from 'react';
import type { Overview, PersonLine } from '@unlisted/core';
import { CHECK_LETTERS, COMPLAIN, isOwner, pageOf } from '../navigation/people.js';
import { LeadsTo } from '../navigation/leads-to.js';
import { RequestPane } from '../request/request-pane.js';
import { longDay } from '../time/dates.js';
import { Buttons, LinkList, PageTitle, Section } from '../ui/index.js';
import { texts } from './texts.js';
import { titleOf } from './thing-rows.js';
import type { Thing } from './things.js';
import { together } from './tracks.js';

/** What is open beside the overview: several letters or complaints together, or one request. */
export function OpenThing(props: {
  readonly person: PersonLine;
  /** The last part of the address. */
  readonly open: string;
  /** Undefined while it is loading. */
  readonly overview: Overview | undefined;
  readonly things: readonly Thing[];
  readonly now: Date;
  readonly onChanged: () => void;
  readonly say: (words?: string) => void;
}): ReactElement {
  const { person, open, overview, things, now, onChanged, say } = props;
  if (open !== CHECK_LETTERS && open !== COMPLAIN) {
    const line = overview?.toDo.find(({ ref }) => ref === open);
    return (
      <RequestPane
        person={person}
        request={open}
        company={line?.company}
        now={now}
        onChanged={onChanged}
        say={say}
      />
    );
  }
  const what = open === CHECK_LETTERS ? 'check-letter' : 'complain';
  const thing = things.find((one) => one.what === what);
  if (thing === undefined) {
    return <PageTitle>{overview === undefined ? texts.overview : texts.goneFromHere}</PageTitle>;
  }
  return what === 'check-letter' ? (
    <Letters person={person} thing={thing} />
  ) : (
    <Complaints person={person} thing={thing} />
  );
}

const linksTo = (person: PersonLine, lines: Thing['lines']) =>
  lines.map(({ ref, company }) => ({ href: pageOf.open(person.id, ref), label: company }));

function Letters(props: { readonly person: PersonLine; readonly thing: Thing }): ReactElement {
  const { person, thing } = props;
  const piles = together(thing.lines, ({ status }) =>
    status.kind === 'mapped' ? status.label : texts.unknownState,
  );
  return (
    <>
      <PageTitle lead={isOwner(person) ? texts.noneGone : texts.onlyOwnerSends(person.displayName)}>
        {titleOf(thing)}
      </PageTitle>
      {isOwner(person) ? (
        <Buttons>
          <LeadsTo personId={person.id} page={pageOf.letters} label={texts.readAndSend} />
        </Buttons>
      ) : null}
      {piles.map(({ key, lines }) => (
        <Section key={key} title={texts.pile(lines.length, key)}>
          <LinkList links={linksTo(person, lines)} />
        </Section>
      ))}
    </>
  );
}

function Complaints(props: { readonly person: PersonLine; readonly thing: Thing }): ReactElement {
  const { person, thing } = props;
  return (
    <>
      <PageTitle lead={texts.complainLead}>{titleOf(thing)}</PageTitle>
      <Section title={texts.chooseCompany}>
        <LinkList links={linksTo(person, thing.lines)} />
      </Section>
    </>
  );
}

/** Beside the overview when there is nothing to do. */
export function RestPane({ overview }: { readonly overview: Overview }): ReactElement {
  const next = overview.next[0]?.next;
  return (
    <PageTitle lead={texts.closePage}>
      {next === undefined ? texts.nothingChosen : texts.untilThen(longDay(next.at))}
    </PageTitle>
  );
}
