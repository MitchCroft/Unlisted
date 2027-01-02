import type { ReactElement, ReactNode } from 'react';
import { ROUTES, type PersonLine, type RequestAnswer } from '@unlisted/core';
import { useSaving, useServer } from '../server/use-server.js';
import { Button, Card, Problem, SmallText } from '../ui/index.js';
import { texts as meaningTexts, whoSaid } from './meaning-texts.js';
import { texts } from './texts.js';

/**
 * That somebody can complain, which nobody has to do. Who has done it, or does not want to, puts it away, and
 * can bring it back in the same place. The button is the same one, so the keys stay on it.
 */
export function Complaint(props: {
  readonly person: PersonLine;
  readonly request: RequestAnswer;
  /** With what there is to say about it. */
  readonly onChanged: (says: string) => void;
  /** What else can be done while it is not put away. */
  readonly children?: ReactNode;
}): ReactElement {
  const { person, request, onChanged, children } = props;
  const { company, ref, said } = request;
  const isPutAway = request.complaintPutAway === true;
  const server = useServer();
  const { saving, failure, save } = useSaving();
  const press = () => {
    save(async () => {
      const sent = await server.send(ROUTES.putComplaintAway, {
        params: { personId: person.id, ref },
        body: { isPutAway: !isPutAway },
      });
      if (sent.ok) onChanged(isPutAway ? texts.broughtBack(company) : texts.putAway(company));
      else if (sent.error?.reason === 'changed-since') onChanged(texts.complaintChanged);
      else return sent.failure;
      return undefined;
    });
  };
  return (
    <Card look="soft" title={isPutAway ? texts.putAwayTitle : texts.complainTitle}>
      <p>
        {isPutAway
          ? texts.putAwayText
          : said?.meaning === 'refused'
            ? `${meaningTexts.saidRefused(whoSaid(said))} ${texts.complainOffice}`
            : `${texts.complainWhy} ${texts.complainOffice}`}
      </p>
      {isPutAway ? null : <SmallText>{texts.complainLater}</SmallText>}
      {isPutAway ? null : children}
      <p>
        {isPutAway ? null : <>{texts.complainDone} </>}
        <Button look="link" onClick={press}>
          {saving ? texts.saving : isPutAway ? texts.bringBack : texts.putThisAway}
        </Button>
      </p>
      {failure === undefined ? null : (
        <Problem failure={failure} title={isPutAway ? texts.notBroughtBack : texts.notPutAway} />
      )}
    </Card>
  );
}
