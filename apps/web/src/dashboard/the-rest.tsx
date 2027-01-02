import { useState, type ReactElement } from 'react';
import type { Overview, PersonLine, RequestLine } from '@unlisted/core';
import { useAccount } from '../navigation/account.js';
import { pageOf, type Group } from '../navigation/people.js';
import { longDay, startOfDay, until } from '../time/dates.js';
import { BUCKET_ICONS, DateRow, ListPart, Row, Rows, ShowAll, type IconName } from '../ui/index.js';
import { texts } from './texts.js';
import { groupOf, saidForGroup } from './things.js';
import { spanOf, together, trackOf } from './tracks.js';

/** More dates than this are not shown at first. */
const MOST_DATES = 5;
const FIRST_DATES = 4;

/** Where everything stands that asks for nothing. For somebody who only looks, that is everything. */
export function TheRest(props: {
  readonly person: PersonLine;
  readonly overview: Overview;
  readonly hasThings: boolean;
  readonly now: Date;
}): ReactElement | null {
  const { person, overview, hasThings, now } = props;
  const onlyLooks = person.mayDo === 'view';
  const busy = onlyLooks ? [] : overview.toDo;
  /** Those of the group that are not among the things to do. */
  const left = (group: Group): number =>
    (group === 'unknown' ? overview.unknown : overview.counts[group]) -
    busy.filter((line) => groupOf(line) === group).length;
  const total = (
    [
      'needs_you',
      'needs_escalation',
      'waiting_on_broker',
      'they_say_resolved',
      'closed',
      'unknown',
    ] as const
  ).reduce((sum, group) => sum + left(group), 0);
  const row = (group: Group, title: (count: number) => string, icon: IconName, text?: string) =>
    left(group) <= 0 ? null : (
      <Row
        href={pageOf.group(person.id, group)}
        icon={icon}
        title={title(left(group))}
        {...(text === undefined ? {} : { text })}
      />
    );
  /** Those that are here because of what somebody said that an answer means. */
  const saidIn = (group: 'they_say_resolved' | 'needs_escalation'): string[] => {
    const count =
      overview.saidHere[group] -
      busy.filter((line) => saidForGroup(line) !== undefined && groupOf(line) === group).length;
    return count <= 0 ? [] : [texts.saidHere(count, left(group))];
  };
  const [canComplain] = saidIn('needs_escalation');
  const settledHere = saidIn('they_say_resolved');
  const settled = [...settledHere, texts.cannotCheck].join(' ');
  if (total === 0) return null;
  const { waitingForCounted: counted } = overview;
  return (
    <ListPart title={hasThings ? texts.nothingFor(total) : texts.whereAllStand}>
      <Rows>
        {row('needs_you', texts.waitForSomebody, BUCKET_ICONS.needs_you)}
        {row('needs_escalation', texts.canComplain, BUCKET_ICONS.needs_escalation, canComplain)}
        {counted === undefined
          ? row('waiting_on_broker', texts.haveTime, BUCKET_ICONS.waiting_on_broker)
          : row(
              'waiting_on_broker',
              texts.waitWithCounted,
              BUCKET_ICONS.waiting_on_broker,
              texts.countedOf(counted, left('waiting_on_broker')),
            )}
        <NextDates personId={person.id} next={overview.next} now={now} />
        {row(
          'they_say_resolved',
          settledHere.length === 0 ? texts.settled : texts.countsAsSettled,
          BUCKET_ICONS.they_say_resolved,
          settled,
        )}
        {row('closed', texts.closed, BUCKET_ICONS.closed)}
        {row('unknown', texts.unknown, 'warning')}
      </Rows>
    </ListPart>
  );
}

/** The dates that come, one row for each day and for what is due then. */
function NextDates(props: {
  readonly personId: string;
  readonly next: readonly RequestLine[];
  readonly now: Date;
}): ReactElement | null {
  const { personId, next, now } = props;
  const [all, setAll] = useState(false);
  const dates = together(next, ({ next: due }) =>
    due === undefined ? '' : `${String(startOfDay(due.at))} ${due.what}`,
  );
  if (dates.length === 0) return null;
  const listed = all || dates.length <= MOST_DATES ? dates : dates.slice(0, FIRST_DATES);
  const span = spanOf(next, now);
  return (
    <li>
      <Rows>
        {listed.map(({ key, lines }) => {
          const [first] = lines;
          return first.next === undefined ? null : (
            <DateRow
              key={key}
              href={pageOf.group(personId, groupOf(first))}
              date={longDay(first.next.at)}
              when={until(first.next.at, now)}
              who={texts.companies(lines.length)}
              what={texts.then[first.next.what]}
              track={trackOf(lines, span, now)}
            />
          );
        })}
      </Rows>
      <ShowAll
        isCut={listed.length < dates.length}
        onPress={() => {
          setAll(true);
        }}
      >
        {texts.showAllDates(dates.length)}
      </ShowAll>
    </li>
  );
}

/** The other people for whom something waits, so that nobody has to go through all of them. */
export function OthersWhoNeedSomething({
  personId,
}: {
  readonly personId: string;
}): ReactElement | null {
  const { people } = useAccount();
  const others = people.filter(
    ({ id, mayDo, needsYou }) => id !== personId && mayDo !== 'view' && needsYou > 0,
  );
  return others.length === 0 ? null : (
    <ListPart title={texts.otherPeople}>
      <Rows>
        {others.map(({ id, displayName, needsYou }) => (
          <Row
            key={id}
            href={pageOf.overview(id)}
            icon="person"
            title={displayName}
            text={texts.needsYou(needsYou)}
          />
        ))}
      </Rows>
    </ListPart>
  );
}
