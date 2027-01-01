import type { ReactElement } from 'react';
import { ROUTES, type PersonLine, type RequestAnswer } from '@unlisted/core';
import { useAccount } from '../navigation/account.js';
import { useAnswer } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { fullDay, longDay } from '../time/dates.js';
import {
  Details,
  EventNotes,
  Facts,
  PageTitle,
  Said,
  Section,
  StatusLabel,
  useSaid,
} from '../ui/index.js';
import { notesIn } from './events.js';
import { ReplyWords } from './reply.js';
import { Timeline } from './timeline.js';
import { ToDoCard } from './to-do-card.js';
import { texts } from './texts.js';

/**
 * One request, beside a list: where it stands, what there is to do, and what happened. Give it a `key` made
 * of the request, so that nothing of one company stays when another is opened.
 */
export function RequestPane(props: {
  readonly person: PersonLine;
  /** The reference of the request, from the address. */
  readonly request: string;
  /** Its name, if the list has it already. */
  readonly company: string | undefined;
  readonly now: Date;
  /** The list beside it is older now. */
  readonly onChanged?: () => void;
  /** For a list that takes this away when it is done, so that what there is to say about it stays. */
  readonly say?: (words?: string) => void;
}): ReactElement {
  const { person, request, company, now, onChanged } = props;
  const { peopleChanged } = useAccount();
  const [said, sayHere] = useSaid();
  const say = props.say ?? sayHere;
  const loaded = useAnswer(ROUTES.request, { params: { personId: person.id, ref: request } });
  if (
    loaded.state === 'failed' &&
    loaded.failure.kind === 'answer' &&
    loaded.failure.status === 404
  ) {
    return <PageTitle lead={texts.notThereText}>{texts.notThere}</PageTitle>;
  }
  return (
    <>
      <PageTitle>
        {(loaded.state === 'there' ? loaded.answer.company : company) ?? texts.request}
      </PageTitle>
      <WhenLoaded from={loaded} what={texts.what}>
        {(answer) => (
          <Whole
            person={person}
            request={answer}
            now={now}
            onChanged={(says) => {
              say(says);
              if (loaded.state === 'there') void loaded.again();
              onChanged?.();
              peopleChanged();
            }}
          />
        )}
      </WhenLoaded>
      <Said>{said}</Said>
    </>
  );
}

function Whole(props: {
  readonly person: PersonLine;
  readonly request: RequestAnswer;
  readonly now: Date;
  /** With what there is to say about it. */
  readonly onChanged: (says?: string) => void;
}): ReactElement {
  const { person, request, now, onChanged } = props;
  // Whoever has to act on their words needs them first.
  const above = ['read-reply', 'answer-missing', 'fill-in-form'].includes(request.toDo ?? '')
    ? request.timeline.findLast((entry) => entry.kind === 'reply')?.reply
    : undefined;
  return (
    <>
      <StatusLabel status={request.status} />
      {above === undefined ? null : (
        <Section title={texts.wroteOn(longDay(above.receivedAt))}>
          <ReplyWords personId={person.id} reply={above} />
        </Section>
      )}
      <ToDoCard person={person} request={request} onChanged={onChanged} />
      <Timeline person={person} request={request} above={above?.id} now={now} />
      <ForExperts request={request} />
    </>
  );
}

/** The words of the removal tool, as it wrote them. They are nowhere else. */
function ForExperts({ request }: { readonly request: RequestAnswer }): ReactElement {
  const { ref, expert } = request;
  const notes = notesIn(request);
  const facts = [
    { name: texts.ref, value: ref },
    { name: texts.state, value: expert.state },
    { name: texts.law, value: expert.law },
    { name: texts.theirRef, value: expert.theirRef },
    { name: texts.bouncedTo, value: expert.bouncedTo },
  ];
  return (
    <Details summary={texts.details}>
      <Facts facts={facts.filter(({ value }) => value !== undefined)} />
      {notes.length === 0 ? null : (
        <Section title={texts.notes}>
          <EventNotes
            notes={notes.map(({ at, text }) => ({
              date: at === undefined ? texts.noDay : fullDay(at),
              text,
            }))}
          />
        </Section>
      )}
    </Details>
  );
}
