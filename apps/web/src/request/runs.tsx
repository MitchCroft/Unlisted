import type { ReactElement } from 'react';
import { ROUTES, type RunAnswer } from '@unlisted/core';
import { useAskAbout } from '../navigation/account.js';
import { pageOf } from '../navigation/people.js';
import { PersonFrame } from '../navigation/person-frame.js';
import { useLookAgain } from '../server/use-look-again.js';
import { useAnswer } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { capital, clock, dayInWords, startOfDay } from '../time/dates.js';
import { useNow } from '../time/use-now.js';
import { Columns, DayList, Empty, PageTitle, WithCode } from '../ui/index.js';
import { texts } from './texts.js';

/** What the app did for a person, day by day, and how each job ended. */
export function Runs({ personId }: { readonly personId: string }): ReactElement {
  const now = useNow();
  const loaded = useAnswer(ROUTES.runs, useAskAbout(personId));
  const runs = loaded.state === 'there' ? loaded.answer.runs : [];
  useLookAgain(
    runs.some(({ state }) => state === 'running' || state === 'queued'),
    loaded.state === 'there' ? loaded.again : undefined,
  );
  return (
    <PersonFrame personId={personId} current={pageOf.overview(personId)}>
      {() => (
        <Columns
          list={
            <>
              <PageTitle
                lead={texts.runsLead}
                up={{ href: pageOf.overview(personId), label: texts.overview }}
              >
                {texts.runsTitle}
              </PageTitle>
              <WhenLoaded from={loaded} what={texts.runsWhat}>
                {(answer) =>
                  answer.runs.length === 0 ? (
                    <Empty title={texts.noRuns}>{texts.noRunsText}</Empty>
                  ) : (
                    <DayList days={daysOf(answer.runs, now)} />
                  )
                }
              </WhenLoaded>
            </>
          }
        />
      )}
    </PersonFrame>
  );
}

function daysOf(runs: readonly RunAnswer[], now: Date) {
  const days = new Map<number, RunAnswer[]>();
  for (const run of runs) {
    const day = startOfDay(run.at);
    days.set(day, [...(days.get(day) ?? []), run]);
  }
  return [...days.values()].map((those) => ({
    name: capital(dayInWords(those[0]?.at ?? '', now)),
    lines: those.map((run) => ({
      key: run.id,
      time: clock(run.at),
      says: <RunLine run={run} />,
      look: run.state === 'failed' && run.needs?.reason !== 'your-ok' ? texts.failed : undefined,
    })),
  }));
}

function RunLine({ run }: { readonly run: RunAnswer }): ReactElement {
  const { kind, state, problemCode } = run;
  const hasEnded = state === 'done' || state === 'failed';
  const sentence = outcomeOf(run);
  return (
    <>
      <b>{hasEnded ? texts.job[kind] : texts.jobNow[kind]}</b>{' '}
      <p>
        {problemCode === undefined ? sentence : <WithCode sentence={sentence} code={problemCode} />}
      </p>
      {run.needs === undefined ? null : <p>{needsOf(run.needs)}</p>}
    </>
  );
}

function outcomeOf({ state, outcome }: RunAnswer): string {
  switch (state) {
    case 'queued':
      return texts.queued;
    case 'running':
      return texts.now;
    case 'done':
      return outcome ?? texts.noOutcome;
    case 'failed':
      return outcome ?? texts.noOutcomeFailed;
  }
}

function needsOf(needs: NonNullable<RunAnswer['needs']>): string {
  switch (needs.reason) {
    case 'which-request':
      return texts.needs['which-request'](needs.refs.length);
    case 'still-waits':
      return texts.needs['still-waits'];
    case 'letters-stayed':
      return texts.needs['letters-stayed'](needs.letters.map(({ company }) => company).join(', '));
    case 'your-ok':
      return texts.needs['your-ok'];
  }
}
