import { useDeferredValue, useState, type ReactElement } from 'react';
import { ROUTES, type PersonLine, type RequestsAnswer } from '@unlisted/core';
import { useAskAbout } from '../navigation/account.js';
import { GROUPS, pageOf, type Group } from '../navigation/people.js';
import { PersonFrame } from '../navigation/person-frame.js';
import { nameOfGroup } from '../navigation/places.js';
import { RequestPane } from '../request/request-pane.js';
import { useAnswer } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { useNow } from '../time/use-now.js';
import {
  Button,
  Columns,
  Empty,
  FilterSelect,
  ListTools,
  PageTitle,
  SearchField,
  Segments,
  SmallText,
  useFocusOnNew,
  useNarrow,
} from '../ui/index.js';
import { CompanyLines } from './company-lines.js';
import { CompanyList } from './company-list.js';
import { texts } from './texts.js';
import { groupOf, knownFromRequests } from './things.js';
import { Damaged } from './work.js';

type Shown = 'list' | 'timeline';

/**
 * Every company, or one group of them. The browser has all of them and does the search and the filter
 * itself, so both are done as fast as somebody types.
 */
export function Companies(props: {
  readonly personId: string;
  /** Left out, all of them. */
  readonly group?: Group;
  /** The request that is open beside the list. */
  readonly open?: string;
}): ReactElement {
  const { personId, open } = props;
  const now = useNow();
  const narrow = useNarrow();
  const loaded = useAnswer(ROUTES.requests, useAskAbout(personId));
  // A phone changes it above the list, and stays on this page.
  const [group, setGroup] = useState<Group | 'all'>(props.group ?? 'all');
  const [shown, setShown] = useState<Shown>('list');
  const answer = loaded.state === 'there' ? loaded.answer : undefined;
  const known = answer === undefined ? undefined : knownFromRequests(answer.requests);
  const base =
    props.group === undefined ? pageOf.companies(personId) : pageOf.group(personId, props.group);
  return (
    <PersonFrame
      personId={personId}
      current={group === 'all' ? pageOf.companies(personId) : pageOf.group(personId, group)}
      known={known}
    >
      {(person) => (
        <Columns
          list={
            <>
              <PageTitle
                {...(answer?.requests.length === 0 ? { lead: texts.noCompaniesLead } : {})}
              >
                {titleFor(answer, group)}
              </PageTitle>
              <WhenLoaded from={loaded} what={texts.companiesWhat}>
                {({ requests, damaged, damagedReplies }) => (
                  <>
                    <Damaged requests={damaged} replies={damagedReplies} />
                    {requests.length === 0 || known?.counts === undefined ? null : (
                      <Found
                        answer={{ requests }}
                        counts={known.counts}
                        group={group}
                        onGroup={setGroup}
                        hrefOf={(ref) => `${base}/${ref}`}
                        shown={shown}
                        onShown={setShown}
                        open={open}
                        now={now}
                      />
                    )}
                  </>
                )}
              </WhenLoaded>
            </>
          }
          width={shown === 'timeline' ? 'wide' : 'normal'}
          pane={{
            name: texts.chosenCompany,
            back: { href: base, label: texts.companiesTitle },
            open: open !== undefined,
          }}
        >
          {open !== undefined ? (
            <Opened
              person={person}
              open={open}
              answer={answer}
              now={now}
              onChanged={() => {
                if (loaded.state === 'there') void loaded.again();
              }}
            />
          ) : narrow ? null : (
            <PageTitle lead={texts.chooseOneText}>{texts.chooseOne}</PageTitle>
          )}
        </Columns>
      )}
    </PersonFrame>
  );
}

function titleFor(answer: RequestsAnswer | undefined, group: Group | 'all'): string {
  if (group !== 'all') return nameOfGroup(group);
  if (answer === undefined) return texts.companiesTitle;
  return answer.requests.length === 0 ? texts.noCompanies : texts.companies(answer.requests.length);
}

function Opened(props: {
  readonly person: PersonLine;
  readonly open: string;
  readonly answer: RequestsAnswer | undefined;
  readonly now: Date;
  readonly onChanged: () => void;
}): ReactElement {
  const { person, open, answer, now, onChanged } = props;
  const line = answer?.requests.find(({ ref }) => ref === open);
  return (
    <RequestPane
      key={open}
      person={person}
      request={open}
      company={line?.company}
      now={now}
      onChanged={onChanged}
    />
  );
}

/** The search and the filter, and below them what they leave. */
function Found(props: {
  readonly answer: Pick<RequestsAnswer, 'requests'>;
  readonly counts: Readonly<Record<Group, number>>;
  readonly group: Group | 'all';
  readonly onGroup: (group: Group | 'all') => void;
  readonly hrefOf: (ref: string) => string;
  readonly shown: Shown;
  readonly onShown: (shown: Shown) => void;
  readonly open: string | undefined;
  readonly now: Date;
}): ReactElement {
  const { answer, counts, group, onGroup, hrefOf, shown, onShown, open, now } = props;
  const [typed, setTyped] = useState('');
  const focusOnNew = useFocusOnNew();
  // The letters that somebody types come first, and the list follows as soon as it can.
  const search = useDeferredValue(typed).trim().toLowerCase();
  const inGroup =
    group === 'all' ? answer.requests : answer.requests.filter((line) => groupOf(line) === group);
  const found =
    search === ''
      ? inGroup
      : inGroup.filter(({ company }) => company.toLowerCase().includes(search));
  const groups = GROUPS.map((name) => ({
    group: name,
    lines: found.filter((line) => groupOf(line) === name),
  })).filter(({ lines }) => lines.length > 0);
  const Part = shown === 'list' ? CompanyList : CompanyLines;
  return (
    <>
      <ListTools>
        <Segments
          question={texts.howShown}
          value={shown}
          options={[
            { value: 'list', label: texts.list, icon: 'list' },
            { value: 'timeline', label: texts.timeline, icon: 'waiting' },
          ]}
          onChange={onShown}
        />
        <SearchField label={texts.find} value={typed} onChange={setTyped} />
        <FilterSelect
          label={texts.show}
          value={group}
          options={[
            { value: 'all', label: texts.allOf(answer.requests.length) },
            ...GROUPS.filter((name) => name !== 'unknown' || counts[name] > 0).map((name) => ({
              value: name,
              label: texts.groupOption(nameOfGroup(name), counts[name]),
            })),
          ]}
          onChange={onGroup}
        />
      </ListTools>
      {/* Always there, so that a screen reader reads what comes into it. */}
      <SmallText said>{search === '' ? null : texts.found(found.length)}</SmallText>
      {found.length === 0 ? (
        search === '' ? (
          <Empty>{texts.noneInGroup}</Empty>
        ) : (
          <Empty
            action={
              <Button
                onClick={({ currentTarget }) => {
                  focusOnNew(currentTarget.closest('.ui-list'));
                  setTyped('');
                  onGroup('all');
                }}
              >
                {texts.showEvery}
              </Button>
            }
          >
            {texts.noneFound}
          </Empty>
        )
      ) : (
        <Part groups={groups} hrefOf={hrefOf} open={open} isSearch={search !== ''} now={now} />
      )}
    </>
  );
}
