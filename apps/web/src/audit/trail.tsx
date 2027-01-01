import { useState, type ReactElement, type ReactNode } from 'react';
import {
  ROUTES,
  type ShownAccount,
  type ShownEntry,
  type TrailAnswer,
  type TrailLine,
} from '@unlisted/core';
import { ACCOUNT } from '../auth/address.js';
import { texts as authTexts } from '../auth/texts.js';
import { useAccount } from '../navigation/account.js';
import { isOwner, pageOf } from '../navigation/people.js';
import { OwnFrame, PersonFrame } from '../navigation/person-frame.js';
import type { Sent } from '../server/send.js';
import { useAnswer, useSaving, useServer, type Loaded } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { capital, clock, dayInWords, startOfDay } from '../time/dates.js';
import { useNow } from '../time/use-now.js';
import {
  Button,
  Columns,
  DayList,
  Earlier,
  Empty,
  Loading,
  PageTitle,
  Problem,
} from '../ui/index.js';
import { SENTENCES } from './sentences-texts.js';
import { texts } from './texts.js';

/** What was done for a person, and by whom. Only the owner of the person gets it. */
export function PersonTrail({ personId }: { readonly personId: string }): ReactElement {
  const server = useServer();
  const person = useAccount().people.find(({ id }) => id === personId);
  const mayAsk = person !== undefined && isOwner(person);
  const params = { personId };
  const loaded = useAnswer(ROUTES.personTrail, mayAsk ? { params, query: {} } : undefined);
  return (
    <PersonFrame personId={personId} current={pageOf.overview(personId)}>
      {() => (
        <Columns
          list={
            <>
              <PageTitle
                lead={mayAsk ? texts.lead : texts.onlyOwner}
                up={{ href: pageOf.overview(personId), label: texts.overview }}
              >
                {texts.title}
              </PageTitle>
              {mayAsk ? (
                <Trail
                  key={personId}
                  loaded={loaded}
                  what={texts.what}
                  nothing={texts.nothingText}
                  olderThan={(after) =>
                    server.send(ROUTES.personTrail, { params, query: { after } })
                  }
                />
              ) : null}
            </>
          }
        />
      )}
    </PersonFrame>
  );
}

/** When whoever is signed in did that, and when it was refused at their account. */
export function OwnTrail(): ReactElement {
  const server = useServer();
  const loaded = useAnswer(ROUTES.ownTrail, { query: {} });
  return (
    <OwnFrame current={ACCOUNT}>
      <Columns
        list={
          <>
            <PageTitle lead={texts.ownLead} up={{ href: ACCOUNT, label: authTexts.account }}>
              {texts.ownTitle}
            </PageTitle>
            <Trail
              loaded={loaded}
              what={texts.ownWhat}
              nothing={texts.ownNothingText}
              olderThan={(after) => server.send(ROUTES.ownTrail, { query: { after } })}
            >
              {texts.ownYou} {texts.ownHint}{' '}
            </Trail>
          </>
        }
      />
    </OwnFrame>
  );
}

function Trail(props: {
  readonly loaded: Loaded<TrailAnswer>;
  /** Ends the sentence "Loading ...". */
  readonly what: string;
  readonly nothing: string;
  readonly olderThan: (after: string) => Promise<Sent<TrailAnswer>>;
  /** Before how far the entries go back. */
  readonly children?: ReactNode;
}): ReactElement {
  const { loaded, what, nothing, olderThan, children } = props;
  const [older, setOlder] = useState<readonly TrailAnswer[]>([]);
  const { saving, failure, save } = useSaving();
  return (
    <WhenLoaded from={loaded} what={what}>
      {(newest) => {
        const { keptForDays } = newest;
        const pages = [newest, ...older];
        const lines = pages.flatMap((page) => page.lines);
        const next = pages.at(-1)?.next;
        const showOlder = (after: string) => {
          save(async () => {
            const sent = await olderThan(after);
            if (!sent.ok) return sent.failure;
            setOlder((before) => [...before, sent.answer]);
            return undefined;
          });
        };
        const startAgain = () => {
          if (loaded.state !== 'there') return;
          save(async () => {
            const failed = await loaded.again();
            if (failed === undefined) setOlder([]);
            return failed;
          });
        };
        return (
          <>
            {lines.length === 0 ? (
              <Empty title={texts.nothing}>{nothing}</Empty>
            ) : (
              <Days
                lines={lines}
                firstNew={older.length === 0 ? undefined : lines.length - lastOf(pages)}
              />
            )}
            {saving ? <Loading what={texts.loadingOlder} /> : null}
            {failure === undefined ? null : (
              <Problem
                failure={failure}
                title={texts.noOlder}
                actions={<Button onClick={startAgain}>{texts.fromNewest}</Button>}
              >
                {texts.noOlderText}
              </Problem>
            )}
            {next === undefined || saving || failure !== undefined ? null : (
              <Earlier
                onPress={() => {
                  showOlder(next);
                }}
              >
                {texts.older}
              </Earlier>
            )}
            <p className="ui-below">
              {children}
              {texts.howFarBack(keptForDays)} {texts.noProof}
            </p>
          </>
        );
      }}
    </WhenLoaded>
  );
}

const lastOf = (pages: readonly TrailAnswer[]): number => pages.at(-1)?.lines.length ?? 0;

function Days(props: {
  readonly lines: readonly TrailLine[];
  /** The number of the first line that came last, where the keys go on. */
  readonly firstNew: number | undefined;
}): ReactElement {
  const now = useNow();
  const days = new Map<number | undefined, { at: string | undefined; lines: Line[] }>();
  const lines = byWhenItWas(props.lines);
  const firstNew = lines.find(({ number }) => number >= (props.firstNew ?? Infinity))?.number;
  for (const { number, line } of lines) {
    const day = line.at === undefined ? undefined : startOfDay(line.at);
    const those = days.get(day) ?? { at: line.at, lines: [] };
    those.lines.push({
      key: String(number),
      time: line.at === undefined ? texts.noTime : clock(line.at),
      says: sentenceOf(line),
      look: line.what?.action === 'login-refused-to-account' ? texts.refused : undefined,
    });
    days.set(day, those);
  }
  return (
    <DayList
      days={[...days.values()].map(({ at, lines }) => ({
        name: at === undefined ? texts.noDay : capital(dayInWords(at, now)),
        lines,
      }))}
      startAt={firstNew === undefined ? undefined : String(firstNew)}
    />
  );
}

/**
 * The server gives them by when they were written down, and a refused sign-in is written down up to an hour
 * late. So a typing mistake would stand above the sign-in that came after it, as if it was somebody else's.
 * Each line keeps its number. One without a time stays behind the one before it.
 */
function byWhenItWas(
  lines: readonly TrailLine[],
): readonly { readonly number: number; readonly line: TrailLine }[] {
  let time = Infinity;
  return lines
    .map((line, number) => {
      if (line.at !== undefined) time = Date.parse(line.at);
      return { number, line, time };
    })
    .sort((a, b) => (a.time === b.time ? a.number - b.number : b.time - a.time));
}

interface Line {
  readonly key: string;
  readonly time: string;
  readonly says: string;
  readonly look: string | undefined;
}

function sentenceOf({ what, by }: TrailLine): string {
  // A server that is newer than the page can know more.
  if (what === undefined || !Object.hasOwn(SENTENCES, what.action)) return texts.unknown;
  // The compiler does not see that the sentence and the details are of the same action.
  const sentence = SENTENCES[what.action] as (
    details: ShownEntry['details'],
    by: ShownAccount | undefined,
  ) => string;
  return sentence(what.details, by);
}
