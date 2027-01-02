import type { ReactElement } from 'react';
import { ROUTES, type PersonLine, type RequestAnswer } from '@unlisted/core';
import { isOwner } from '../navigation/people.js';
import { useSaving, useServer } from '../server/use-server.js';
import { Button, Buttons, Card, Problem } from '../ui/index.js';
import { texts } from './texts.js';

/** That no reminder goes to this company, and the way to undo it, for whoever decides what goes. */
export function ReminderLeftOut(props: {
  readonly person: PersonLine;
  readonly request: RequestAnswer;
  /** With what there is to say about it. */
  readonly onChanged: (says: string) => void;
}): ReactElement | null {
  const { person, request, onChanged } = props;
  const { company, ref, reminderKeptBack } = request;
  const server = useServer();
  const { saving, failure, save } = useSaving();
  // What somebody said that an answer means is changed beside that answer.
  if (reminderKeptBack === undefined || reminderKeptBack === 'said' || !isOwner(person))
    return null;
  const isUnclear = reminderKeptBack === 'unclear';
  const undo = () => {
    save(async () => {
      const sent = await server.send(ROUTES.letReminderGo, {
        params: { personId: person.id, ref },
      });
      if (!sent.ok) return sent.failure;
      const isStillBack = sent.answer.stillKeptBack !== undefined;
      onChanged((isStillBack ? texts.reminderStillBack : texts.reminderMayGo)(company));
      return undefined;
    });
  };
  return (
    <Card look="soft" title={isUnclear ? texts.reminderUnclearTitle : texts.reminderOutTitle}>
      <p>{isUnclear ? texts.reminderUnclearText : texts.reminderOutText}</p>
      <Buttons>
        <Button onClick={undo}>
          {saving ? texts.saving : isUnclear ? texts.letReminderGo : texts.undoReminderOut}
        </Button>
      </Buttons>
      {failure === undefined ? null : <Problem failure={failure} title={texts.reminderStaysOut} />}
    </Card>
  );
}
