import { useState, type ReactElement } from 'react';
import type { RequestLine } from '@unlisted/core';
import type { Group } from '../navigation/people.js';
import { nameOfGroup } from '../navigation/places.js';
import { longDay, shortDay, startOfDay } from '../time/dates.js';
import { BUCKET_ICONS, Row, RowGroup, RowPart, Rows, ShowAll, type IconName } from '../ui/index.js';
import { texts } from './texts.js';
import { saidForGroup } from './things.js';
import { together } from './tracks.js';

export interface GroupsProps {
  readonly groups: readonly { readonly group: Group; readonly lines: readonly RequestLine[] }[];
  readonly hrefOf: (ref: string) => string;
  /** The request that is open beside the list. */
  readonly open: string | undefined;
  readonly isSearch: boolean;
  readonly now: Date;
}

/** So many are shown at first where somebody looks for one, or where all of them wait for the person. */
export const MANY = 30;
/** Where nothing is to do, a list that is longer than the first is cut to the second. */
const LONG = 12;
const FIRST = 6;

const NEEDS_SOMEBODY: ReadonlySet<Group> = new Set(['needs_you', 'needs_escalation', 'unknown']);

const { groupHint } = texts;
const HINTS: Readonly<Record<Group, string>> = {
  needs_you: groupHint.needsYou,
  needs_escalation: groupHint.canComplain,
  waiting_on_broker: groupHint.waiting,
  they_say_resolved: groupHint.settled,
  closed: groupHint.closed,
  unknown: groupHint.unknown,
};

/**
 * What is said of a group: never that a letter went of which nobody knows that, and never that a company said what
 * somebody here said.
 */
export function hintOf(group: Group, lines: readonly RequestLine[]): string {
  if (group === 'waiting_on_broker') {
    return lines.some(({ countedAsSent }) => countedAsSent === true)
      ? groupHint.waitingWithCounted
      : groupHint.waiting;
  }
  const isAnySaid = lines.some((line) => saidForGroup(line) !== undefined);
  if (isAnySaid && group === 'they_say_resolved') return groupHint.settledSaid;
  if (isAnySaid && group === 'needs_escalation') return groupHint.canComplainSaid;
  return HINTS[group];
}

export const iconOf = (group: Group): IconName =>
  group === 'unknown' ? 'warning' : BUCKET_ICONS[group];

/** The companies of each group, one short row for each. */
export function CompanyList({ groups, hrefOf, open, isSearch }: GroupsProps): ReactElement {
  /** The lists that somebody wants whole. */
  const [whole, setWhole] = useState<ReadonlySet<string>>(new Set());
  const rows = (key: string, group: Group, lines: readonly RequestLine[]) => {
    const most = isSearch || NEEDS_SOMEBODY.has(group) ? MANY : LONG;
    const isCut = lines.length > most && !whole.has(key);
    const first = isCut ? lines.slice(0, most === MANY ? MANY : FIRST) : lines;
    // What is open beside the list stays in sight.
    const opened = isCut
      ? lines.find((line) => line.ref === open && !first.includes(line))
      : undefined;
    return (
      <>
        <Rows>
          {[...first, ...(opened === undefined ? [] : [opened])].map((line) => (
            <Row
              key={line.ref}
              compact
              href={hrefOf(line.ref)}
              title={line.company}
              {...endOf(line)}
              needsYou={group === 'needs_you'}
              current={line.ref === open}
            />
          ))}
        </Rows>
        <ShowAll
          isCut={isCut}
          onPress={() => {
            setWhole(new Set([...whole, key]));
          }}
        >
          {texts.showAll(lines.length)}
        </ShowAll>
      </>
    );
  };
  return (
    <>
      {groups.map(({ group, lines }) => (
        <RowGroup
          key={group}
          bare
          title={nameOfGroup(group)}
          icon={iconOf(group)}
          hint={hintOf(group, lines)}
          count={lines.length}
        >
          {partsOf(group, lines).map(({ key, title, lines: those }) =>
            title === undefined ? (
              <div key={key}>{rows(`${group} ${key}`, group, those)}</div>
            ) : (
              <RowPart key={key} title={title} count={those.length}>
                {rows(`${group} ${key}`, group, those)}
              </RowPart>
            ),
          )}
        </RowGroup>
      ))}
    </>
  );
}

interface Part {
  readonly key: string;
  readonly title: string | undefined;
  readonly lines: readonly RequestLine[];
}

/** Those that wait by the date of what is next, and those that ended by how. */
function partsOf(group: Group, lines: readonly RequestLine[]): readonly Part[] {
  if (group === 'waiting_on_broker') {
    return together(byNextDate(lines), ({ next }) =>
      next === undefined ? '' : `${String(startOfDay(next.at))} ${next.what}`,
    ).map(({ key, lines: those }) => ({
      key,
      title: dueOf(those[0]) ?? texts.noDate,
      lines: those,
    }));
  }
  if (group === 'they_say_resolved' || group === 'needs_escalation') {
    return together(lines, ({ status }) => (status.kind === 'mapped' ? status.label : '')).map(
      ({ key, lines: those }) => ({ key, title: key, lines: those }),
    );
  }
  return [{ key: '', title: undefined, lines }];
}

/** The soonest first, and those without a date last. */
export const byNextDate = (lines: readonly RequestLine[]): readonly RequestLine[] =>
  [...lines].sort((a, b) => timeOf(a) - timeOf(b) || a.company.localeCompare(b.company));
const timeOf = ({ next }: RequestLine): number =>
  next === undefined ? Number.MAX_SAFE_INTEGER : startOfDay(next.at);

/** "Reminder on 9 January". Undefined where nothing is due. */
export function dueOf({ next }: RequestLine): string | undefined {
  return next === undefined ? undefined : texts.due[next.what](longDay(next.at));
}

/** What stands at the end of the row: what its group does not say already. */
function endOf({ status, answeredAt, countedAsSent, sentAt }: RequestLine): {
  readonly end?: string;
} {
  if (status.kind !== 'mapped') return {};
  switch (status.bucket) {
    case 'they_say_resolved':
      return answeredAt === undefined ? {} : { end: texts.answered(shortDay(answeredAt)) };
    case 'waiting_on_broker':
      if (answeredAt !== undefined) return { end: texts.answered(shortDay(answeredAt)) };
      if (sentAt === undefined) return {};
      return { end: (countedAsSent === true ? texts.counted : texts.went)(shortDay(sentAt)) };
    // The heading above them says it.
    case 'needs_escalation':
    case 'closed':
      return {};
    default:
      return { end: status.label };
  }
}
