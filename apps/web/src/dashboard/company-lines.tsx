import { useState, type ReactElement } from 'react';
import type { RequestLine } from '@unlisted/core';
import { nameOfGroup } from '../navigation/places.js';
import { shortDay, longDay } from '../time/dates.js';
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
import { HINTS, MANY, byNextDate, dueOf, iconOf, type GroupsProps } from './company-list.js';
import { texts } from './texts.js';
import { monthsIn, placeIn, spanOf, together, trackKey, trackOf } from './tracks.js';

const SIGNS: readonly TrackSign[] = ['went', 'wrote', 'reminded', 'reminder', 'complain'];

/** The same groups as lines in time. Companies whose dates are the same share one line. */
export function CompanyLines({ groups, hrefOf, open, isSearch, now }: GroupsProps): ReactElement {
  /** The lines that somebody pressed, and the groups that somebody wants whole. */
  const [pressed, setPressed] = useState<ReadonlySet<string>>(new Set());
  const [whole, setWhole] = useState<ReadonlySet<string>>(new Set());
  const all = groups.flatMap(({ lines }) => lines);
  const span = spanOf(all, now);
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
        signs={SIGNS.map((sign) => ({ sign, says: texts.sign[sign] }))}
      />
      <TrackChart
        months={monthsIn(span).map(({ at, first }) => ({ at, name: monthName(first) }))}
        today={{ at: placeIn(span, now.getTime()), name: texts.today }}
      >
        {groups.map(({ group, lines }) => {
          const tracks = together(byNextDate(lines), trackKey);
          const isCut = tracks.length > MANY && !whole.has(group);
          return (
            <RowGroup
              key={group}
              bare
              title={nameOfGroup(group)}
              icon={iconOf(group)}
              hint={HINTS[group]}
              count={lines.length}
            >
              <Rows>
                {(isCut ? tracks.slice(0, MANY) : tracks).map(({ key, lines: those }) => {
                  const [first] = those;
                  const track = trackOf(those, span, now);
                  const inside = {
                    text: dueOf(first) ?? labelOf(first),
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
              {isCut ? (
                <ShowAll
                  onPress={() => {
                    setWhole(new Set([...whole, group]));
                  }}
                >
                  {texts.showAll(lines.length)}
                </ShowAll>
              ) : null}
            </RowGroup>
          );
        })}
      </TrackChart>
    </>
  );
}

/** "Jan". */
const monthName = (first: Date): string => longDay(first).replace(/^\d+ /, '').slice(0, 3);

const labelOf = ({ status }: RequestLine): string =>
  status.kind === 'mapped' ? status.label : texts.unknownState;

/** What stands behind the end of the line. */
function labelAt({ next, status }: RequestLine): string | undefined {
  if (next !== undefined) return shortDay(next.at);
  return status.kind === 'mapped' && status.bucket === 'needs_you' ? texts.yourTurn : undefined;
}
