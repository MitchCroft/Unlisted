import { useState, type ReactElement } from 'react';
import type { RequestLine } from '@unlisted/core';
import { nameOfGroup } from '../navigation/places.js';
import { longDay, pastDay, shortDay } from '../time/dates.js';
import {
  Row,
  RowGroup,
  Rows,
  ShowAll,
  TrackChart,
  TrackGroup,
  TrackLegend,
  TrackRow,
  type TrackSign,
} from '../ui/index.js';
import { MANY, byNextDate, dueOf, hintOf, iconOf, type GroupsProps } from './company-list.js';
import { texts } from './texts.js';
import { monthsIn, placeIn, spanOf, together, trackKey, trackOf } from './tracks.js';

const SIGNS: readonly TrackSign[] = [
  'went',
  'counted',
  'wrote',
  'reminded',
  'reminder',
  'complain',
];

/** The same groups as lines in time. Companies whose dates are the same share one line. */
export function CompanyLines({ groups, hrefOf, open, isSearch, now }: GroupsProps): ReactElement {
  /** The lines that somebody pressed, and the groups that somebody wants whole. */
  const [pressed, setPressed] = useState<ReadonlySet<string>>(new Set());
  const [whole, setWhole] = useState<ReadonlySet<string>>(new Set());
  const all = groups.flatMap(({ lines }) => lines);
  const span = spanOf(all, now);
  // Hardly anybody has such a letter.
  const isAnyCounted = all.some(
    ({ countedAsSent, reminderCountedAsSent }) =>
      countedAsSent === true || reminderCountedAsSent === true,
  );
  const signs = SIGNS.filter((sign) => sign !== 'counted' || isAnyCounted);
  // Whoever looks for a few sees them at once.
  const opensAll = isSearch && all.length <= MANY;
  const press = (key: string) => {
    const next = new Set(pressed);
    if (!next.delete(key)) next.add(key);
    setPressed(next);
  };
  return (
    <>
      <TrackLegend
        name={texts.signs}
        signs={signs.map((sign) => ({ sign, says: texts.sign[sign] }))}
      />
      <TrackChart
        months={monthsIn(span).map(({ at, first }) => ({ at, name: monthName(first) }))}
        today={{ at: placeIn(span, now.getTime()), name: texts.today }}
      >
        {groups.map(({ group, lines }) => {
          const tracks = together(byNextDate(lines), trackKey);
          const wordsOf = wordsApart(tracks, now);
          const isCut = tracks.length > MANY && !whole.has(group);
          return (
            <RowGroup
              key={group}
              bare
              title={nameOfGroup(group)}
              icon={iconOf(group)}
              hint={hintOf(group, lines)}
              count={lines.length}
            >
              <Rows>
                {(isCut ? tracks.slice(0, MANY) : tracks).map(({ key, lines: those }) => {
                  const [first] = those;
                  const track = trackOf(those, span, now);
                  const inside = {
                    text: wordsOf(those),
                    track: track === undefined ? undefined : { ...track, label: labelAt(first) },
                    noTrack: texts.notSent,
                  };
                  if (those.length === 1) {
                    return (
                      <TrackRow
                        key={key}
                        {...inside}
                        title={first.company}
                        href={hrefOf(first.ref)}
                        current={first.ref === open}
                      />
                    );
                  }
                  const name = `${group} ${key}`;
                  return (
                    <TrackGroup
                      key={key}
                      {...inside}
                      title={texts.companies(those.length)}
                      open={opensAll !== pressed.has(name)}
                      onPress={() => {
                        press(name);
                      }}
                    >
                      {those.map(({ ref, company }) => (
                        <Row
                          key={ref}
                          compact
                          href={hrefOf(ref)}
                          title={company}
                          current={ref === open}
                        />
                      ))}
                    </TrackGroup>
                  );
                })}
              </Rows>
              <ShowAll
                isCut={isCut}
                onPress={() => {
                  setWhole(new Set([...whole, group]));
                }}
              >
                {texts.showAll(lines.length)}
              </ShowAll>
            </RowGroup>
          );
        })}
      </TrackChart>
    </>
  );
}

/** "Jan". */
const monthName = (first: Date): string => longDay(first).replace(/^\d+ /, '').slice(0, 3);

type Those = readonly [RequestLine, ...RequestLine[]];

/**
 * What a line says beside its drawing. Where several would read the same, they also say when the letters
 * went, and then when the reminders did: only the drawing shows it otherwise, and nobody can hear that.
 */
function wordsApart(
  tracks: readonly { readonly lines: Those }[],
  now: Date,
): (those: Those) => string {
  const shared = tracks.map(({ lines }) => lines).filter(({ length }) => length > 1);
  const ways: readonly ((those: Those) => string)[] = [
    ([first]) => dueOf(first) ?? labelOf(first),
    ([{ countedAsSent, sentAt }]) =>
      sentAt === undefined
        ? ''
        : (countedAsSent === true ? texts.lettersCounted : texts.lettersWent)(pastDay(sentAt, now)),
    ([{ remindedAt, reminderCountedAsSent }]) =>
      remindedAt === undefined
        ? ''
        : (reminderCountedAsSent === true ? texts.remindersCounted : texts.remindersWent)(
            pastDay(remindedAt, now),
          ),
  ];
  const upTo = (count: number) => (those: Those) =>
    ways
      .slice(0, count)
      .map((words) => words(those))
      .filter((words) => words !== '')
      .join(', ');
  return (those) => {
    const isAlone = (words: (those: Those) => string) =>
      shared.every((others) => others === those || words(others) !== words(those));
    const enough = those.length === 1 ? 1 : ways.findIndex((_, at) => isAlone(upTo(at + 1))) + 1;
    return upTo(enough === 0 ? ways.length : enough)(those);
  };
}

const labelOf = ({ status }: RequestLine): string =>
  status.kind === 'mapped' ? status.label : texts.unknownState;

/** What stands behind the end of the line. */
function labelAt({ next, status }: RequestLine): string | undefined {
  if (next !== undefined) return shortDay(next.at);
  return status.kind === 'mapped' && status.bucket === 'needs_you' ? texts.yourTurn : undefined;
}
